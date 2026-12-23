#pragma once

#include "CoreMinimal.h"
#include "Dom/JsonObject.h"
#include "HAL/CriticalSection.h"
#include "WasdConnection.h"
#include "WasdLogs.h"
#include "WasdPython.h"
#include <atomic>

class UWorld;

/**
 * What a game and a windowless editor share toward WASD Engine: the connection, the log, the sign of life while the
 * main loop is busy, and the requests that run console commands and Python. The process quits when the app is gone.
 * Every message goes out from the main loop but `busy`, which the connection's thread sends while the main loop is busy,
 * and the frames of a stream, which go out once the frame that they show is in memory: the app takes any other message
 * for the end of a busy frame. The entries that a request logged go out before its answer.
 */
class FWasdHarness
{
public:
	virtual ~FWasdHarness();

	/**
	 * Connect to the app, which hears of this process once it is ready.
	 * @param Port the app's loopback port.
	 * @param Token the secret that the app passed to this process.
	 * @return whether the app accepted the connection.
	 */
	bool Start(int32 Port, const FString& InToken);

protected:
	/**
	 * Get this role ready for the app's requests; called each frame until it is.
	 * @return whether it is ready.
	 */
	virtual bool GetReady() = 0;

	/** Add what this role tells about itself to the first message. */
	virtual void Describe(FJsonObject& Hello) const = 0;

	/** Run once per frame from then on, after the messages that arrived. */
	virtual void Tick(double Now) = 0;

	/** Give the requests that wait more time: the part of one frame that was so long that the app heard of it as busy. */
	virtual void Spare(double) {}

	/** Answer a request of this role. @return whether it knows the type. */
	virtual bool Handle(const FString& Type, int64 Id, const TSharedRef<FJsonObject>& Message) = 0;

	/** The world that console commands and Python code work in. */
	virtual UWorld* FindWorld() const = 0;

	/**
	 * Run Python code for the app in that world.
	 * @param bLevelChanges whether the code may change the open level, whose actors that it changed the editor then marks as
	 * changed; false for code that only saves.
	 */
	virtual FWasdPythonResult RunCode(const FString& Code, UWorld* World, [[maybe_unused]] bool bLevelChanges) { return RunWasdPython(Code, World); }

	/**
	 * Answer a request with fields of its type. An answer larger than a message may be becomes an error answer that says so.
	 * @param Less the sentence of that error answer that says how to ask for less, if any.
	 */
	void Answer(int64 Id, const TSharedRef<FJsonObject>& Fields, const TCHAR* Less = nullptr);

	/** Answer that a request failed; the answer keeps the first 16,384 characters of the message. */
	void Refuse(int64 Id, const FString& Message);

	/** Say that what a message would carry, of so many bytes, is more than a message may hold, and how to ask for less. */
	static FString TooLarge(const FString& What, int64 Bytes, const TCHAR* Less);

	FWasdConnection Connection;

private:
	/**
	 * Run what the app asked for, once per frame. Unreal's core ticker must not do that: a request may bake materials or
	 * build a level of detail, for which Unreal ticks the core ticker itself while it waits, and that may not happen
	 * within one of its own ticks.
	 */
	void TickFrame();
	void SayHello();
	void Dispatch(const TSharedRef<FJsonObject>& Message);
	void Evaluate(int64 Id, const FJsonObject& Message);
	void Quit();
	void SayGoodbye();
	void SendLogs();
	/** Send entries in one message, or where that would be too large, each half in turn. */
	void SendLogs(TConstArrayView<TSharedPtr<FJsonValue>> Entries);
	void SendBusy();

	FString Token;
	TUniquePtr<FWasdLogs> Logs;
	FDelegateHandle FrameHandle;
	FDelegateHandle ExitHandle;
	FDelegateHandle MapHandle;
	/** The app knows this process, so it takes messages. */
	std::atomic<bool> bSaidHello{false};
	/** Held while a frame begins and while `busy` goes out, so no `busy` follows a message of the next frame. */
	FCriticalSection FrameLock;
	std::atomic<double> LastFrame{0};
	std::atomic<uint64> LastFrameNumber{0};
	double LastBusy = 0;
	/** The requests of a frame run now. */
	bool bInFrame = false;
	bool bQuitting = false;
	bool bHostQuit = false;
	bool bSaidGoodbye = false;

protected:
	int32 DroppedLogs() const { return Logs.IsValid() ? Logs->Dropped() : 0; }
};
