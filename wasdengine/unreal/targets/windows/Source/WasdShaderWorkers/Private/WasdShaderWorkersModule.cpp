#include "CoreMinimal.h"
#include "DistributedBuildControllerInterface.h"
#include "Interfaces/IShaderFormat.h"
#include "Interfaces/ITargetPlatformManagerModule.h"
#include "Misc/Paths.h"
#include "Misc/QueuedThreadPool.h"
#include "Modules/ModuleManager.h"
#include "Serialization/MemoryWriter.h"
#include "ShaderCompileWorkerUtil.h"
#include "ShaderCompilerCore.h"
#include "ShaderCompilerJobTypes.h"

DEFINE_LOG_CATEGORY_STATIC(LogWasdShaderWorkers, Log, All);

namespace
{
	/** Writes names as text, as the engine reads the results of a batch of shaders. */
	class FResultWriter final : public FMemoryWriter
	{
	public:
		using FMemoryWriter::FMemoryWriter;
		using FMemoryWriter::operator<<;
		virtual FArchive& operator<<(FName& Name) override { return FArchive::operator<<(Name); }
	};

	/** One batch of shaders, compiled on a thread of this process. */
	class FShaderBatch final : public IQueuedWork
	{
	public:
		FShaderBatch(const TArray<FShaderCommonCompileJobPtr>& InJobs, TPromise<FDistributedBuildTaskResult>&& InPromise)
			: Jobs(InJobs), Promise(MoveTemp(InPromise))
		{
		}

		virtual void DoThreadedWork() override
		{
			FDistributedBuildTaskResult Result;
			Result.ReturnCode = 0;
			Result.bCompleted = true;
			Compile(Result.OutputData);
			Promise.SetValue(MoveTemp(Result));
			delete this;
		}

		/** Gives the batch back to the engine's queue, as when the process ends before a thread took it. */
		virtual void Abandon() override
		{
			Promise.SetValue({ 0, false, {} });
			delete this;
		}

	private:
		TArray<FShaderCommonCompileJobPtr> Jobs;
		TPromise<FDistributedBuildTaskResult> Promise;

		/** Compiles the batch and writes its results in the format of the engine's worker programs. */
		void Compile(TArray<uint8>& Output)
		{
			const TArray<const IShaderFormat*>& Formats = GetTargetPlatformManagerRef().GetShaderFormats();
			TArray<FShaderCompileJob*> Singles;
			TArray<FShaderPipelineCompileJob*> Pipelines;
			int32 Compiled = 0;
			for (const FShaderCommonCompileJobPtr& Job : Jobs)
			{
				if (FShaderCompileJob* Single = Job->GetSingleShaderJob())
				{
					CompileShader(Formats, *Single, &Compiled);
					Singles.Add(Single);
				}
				else if (FShaderPipelineCompileJob* Pipeline = Job->GetShaderPipelineJob())
				{
					CompileShaderPipeline(Formats, Pipeline, &Compiled);
					Pipelines.Add(Pipeline);
				}
			}

			FResultWriter Writer(Output);
			FShaderCompileWorkerDiagnostics Diagnostics;
			Diagnostics.ErrorCode = FSCWErrorCode::Success;
			const int64 SizePosition = FShaderCompileWorkerUtil::WriteOutputFileHeader(Writer, FString(), Diagnostics, Compiled, 0, nullptr, 0, nullptr);

			int32 Header = ShaderCompileWorkerSingleJobHeader;
			int32 Count = Singles.Num();
			Writer << Header << Count;
			for (FShaderCompileJob* Single : Singles)
			{
				Single->SerializeWorkerOutput(Writer);
			}

			Header = ShaderCompileWorkerPipelineJobHeader;
			Count = Pipelines.Num();
			Writer << Header << Count;
			for (FShaderPipelineCompileJob* Pipeline : Pipelines)
			{
				FString Name = Pipeline->Key.ShaderPipeline->GetName();
				bool bSucceeded = Pipeline->bSucceeded;
				int32 Stages = Pipeline->StageJobs.Num();
				Writer << Name << bSucceeded << Stages;
				for (const TRefCountPtr<FShaderCompileJob>& Stage : Pipeline->StageJobs)
				{
					Stage->SerializeWorkerOutput(Writer);
				}
			}
			FShaderCompileWorkerUtil::UpdateFileSize(Writer, SizePosition);
		}
	};
}

/**
 * Compiles shaders on this process's threads instead of in the engine's worker programs, which load only the shader
 * compilers that Epic built for them.
 */
class FWasdShaderWorkersModule final : public IDistributedBuildController
{
public:
	virtual void StartupModule() override
	{
		IModularFeatures::Get().RegisterModularFeature(GetModularFeatureType(), this);
	}

	virtual void ShutdownModule() override
	{
		IModularFeatures::Get().UnregisterModularFeature(GetModularFeatureType(), this);
		if (Threads)
		{
			Threads->Destroy();
		}
	}

	virtual bool IsSupported() override { return true; }
	virtual bool SupportsLocalWorkers() override { return true; }
	virtual bool SupportsVirtualFiles() const override { return true; }
	virtual const FString GetName() override { return TEXT("WASD shader workers"); }

	virtual void SetMaxLocalWorkers(int32 Count) override
	{
		if (Threads)
		{
			return;
		}
		Threads = TUniquePtr<FQueuedThreadPool>(FQueuedThreadPool::Allocate());
		// The DirectX compiler recurses deeply, so each thread gets a stack as large as a program's main thread.
		verify(Threads->Create(FMath::Max(1, Count), 16 * 1024 * 1024, TPri_BelowNormal, TEXT("WasdShaderWorker")));
		UE_LOGF(LogWasdShaderWorkers, Display, "Compiling shaders on %d threads", FMath::Max(1, Count));
	}

	virtual void InitializeController() override
	{
		// The modules of the shader formats load on the main thread, before another thread asks for them.
		GetTargetPlatformManagerRef().GetShaderFormats();
	}

	virtual FString CreateUniqueFilePath() override
	{
		// Nothing is written there, since the batches stay in memory.
		return FPaths::ProjectIntermediateDir() / TEXT("WasdShaders") / FString::FromInt(Batches++);
	}

	virtual TFuture<FDistributedBuildTaskResult> EnqueueTask(const FTaskCommandData& Data) override
	{
		// The engine hands over the array that keeps the batch's jobs, through a pointer without a type.
		const TArray<FShaderCommonCompileJobPtr>* Jobs = static_cast<const TArray<FShaderCommonCompileJobPtr>*>(Data.SourceDataOwner.Get());
		check(Jobs && Threads);
		TPromise<FDistributedBuildTaskResult> Promise;
		TFuture<FDistributedBuildTaskResult> Future = Promise.GetFuture();
		Threads->AddQueuedWork(new FShaderBatch(*Jobs, MoveTemp(Promise)));
		return Future;
	}

private:
	TUniquePtr<FQueuedThreadPool> Threads;
	std::atomic<int32> Batches{0};
};

IMPLEMENT_MODULE(FWasdShaderWorkersModule, WasdShaderWorkers)
