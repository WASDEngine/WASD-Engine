#pragma once

#include "Containers/Array.h"
#include "Containers/Set.h"
#include "CoreMinimal.h"
#include "Dom/JsonValue.h"
#include "HAL/CriticalSection.h"
#include "Misc/OutputDevice.h"
#include <atomic>

/**
 * The log lines that concern the game: every error, every warning but those the engine prints on each start, and, once
 * the project runs, the other messages of its own log categories, Blueprint's Print String, and LogTemp.
 */
class FWasdLogs final : public FOutputDevice
{
public:
	/** @param ProjectCategories the log categories that the project's code defines. */
	explicit FWasdLogs(const TArray<FString>& ProjectCategories);
	virtual ~FWasdLogs() override;

	virtual void Serialize(const TCHAR* Text, ELogVerbosity::Type Verbosity, const FName& Category) override;
	virtual bool CanBeUsedOnAnyThread() const override { return true; }
	virtual bool CanBeUsedOnMultipleThreads() const override { return true; }

	/** The project runs from now on; the engine's own modules also write to LogTemp while they load. */
	void ProjectRuns() { bProjectRuns = true; }

	/** Take the entries since the last call, as the harness protocol writes them; of more than 2,000, the oldest went, 500 at a time. */
	TArray<TSharedPtr<FJsonValue>> Take();

	/** How many of the oldest entries were left out because too many came between two calls of Take. */
	int32 Dropped() const;

	/**
	 * Keep the lines of this thread from now on, for the output of a console command: of a failed ensure the heading, and
	 * none that is an entry of the game's own categories.
	 */
	void BeginCapture();

	/**
	 * Stop keeping them.
	 * @param Dropped receives how many lines came after the first 400.
	 * @return the lines, at most 400.
	 */
	TArray<FString> EndCapture(int32& Dropped);

private:
	struct FEntry
	{
		const TCHAR* Level;
		FString Message;
	};

	/** Add a failed ensure, with its call stack, as one entry. */
	void AddEnsure(const ANSICHAR* Expression, const ANSICHAR* File, int32 Line, const TCHAR* Reason, const TCHAR* Message);

	/** Add an entry while this holds the lock. */
	void Add(const TCHAR* Level, const FString& Message);

	TSet<FName> Own;
	mutable FCriticalSection Lock;
	TArray<FEntry> Entries;
	int32 DroppedEntries = 0;
	std::atomic<bool> bProjectRuns{false};
	TOptional<uint32> CapturingThread;
	TArray<FString> Captured;
	int32 DroppedCaptured = 0;
	/** The threads that are logging a failed ensure or a crash line by line, and the level of the lines. */
	TMap<uint32, const TCHAR*> Reporting;
	FDelegateHandle EnsureHandle;
};
