#include "Engine/GameEngine.h"
#include "Framework/Application/SlateApplication.h"
#include "HAL/PlatformMisc.h"
#include "IImageWrapperModule.h"
#include "Misc/CommandLine.h"
#include "Misc/Parse.h"
#include "Modules/ModuleManager.h"
#include "WasdEditorHarness.h"
#include "WasdGameHarness.h"
#include "WasdGameView.h"

DEFINE_LOG_CATEGORY_STATIC(LogWasdEngineModule, Log, All);

/**
 * Starts this process's side of WASD Engine when the app started the process, which `-WasdPort=` and `-WasdToken=` on
 * the command line say. Any other start of Unreal leaves this module idle.
 */
class FWasdEngineModule final : public IModuleInterface
{
public:
	virtual void StartupModule() override
	{
		int32 Port = 0;
		FString Token;
		if (!FParse::Value(FCommandLine::Get(), TEXT("-WasdPort="), Port) || !FParse::Value(FCommandLine::Get(), TEXT("-WasdToken="), Token))
		{
			return;
		}
		Harness = GIsEditor ? MakeUnique<FWasdEditorHarness>() : MakeGame();
		if (Harness.IsValid() && Harness->Start(Port, Token))
		{
			return;
		}
		UE_LOG(LogWasdEngineModule, Error, TEXT("%s"), Harness.IsValid() ? TEXT("WASD Engine, which started this process, does not answer.") : TEXT("The game has no window that WASD Engine can show."));
		GLog->Flush();
		// Nobody could see or stop this process, and it has nothing to save yet. An orderly exit here would still open the game's map.
		FPlatformMisc::RequestExitWithStatus(true, 1, TEXT("WasdEngine"));
	}

	virtual void ShutdownModule() override
	{
		Harness.Reset();
	}

private:
	static TUniquePtr<FWasdHarness> MakeGame()
	{
		const UGameEngine* Game = Cast<UGameEngine>(GEngine);
		const TSharedPtr<SWindow> Window = Game == nullptr ? nullptr : Game->GameViewportWindow.Pin();
		if (!Window.IsValid() || !FSlateApplication::IsInitialized())
		{
			return nullptr;
		}
		// Pictures are encoded on other threads, which cannot load the module.
		FModuleManager::LoadModuleChecked<IImageWrapperModule>(TEXT("ImageWrapper"));
		TUniquePtr<FWasdGameView> View = FWasdGameView::Create(Window.ToSharedRef());
		return View.IsValid() ? TUniquePtr<FWasdHarness>(MakeUnique<FWasdGameHarness>(MoveTemp(View))) : nullptr;
	}

	TUniquePtr<FWasdHarness> Harness;
};

IMPLEMENT_MODULE(FWasdEngineModule, WasdEngine)
