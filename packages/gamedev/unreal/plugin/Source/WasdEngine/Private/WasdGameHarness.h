#pragma once

#include "CoreMinimal.h"
#include "WasdApplication.h"
#include "WasdFrameStream.h"
#include "WasdGameView.h"
#include "WasdHarness.h"
#include "WasdInput.h"
#include "WasdPicture.h"

/** The game's side: its picture, its input, pausing, waiting, and its state. */
class FWasdGameHarness final : public FWasdHarness
{
public:
	explicit FWasdGameHarness(const TSharedRef<SWindow>& Window);
	virtual ~FWasdGameHarness() override;

	/** Whether the picture of the window can be read; without it this must not start. */
	bool HasView() const { return View.IsValid(); }

protected:
	virtual bool GetReady() override;
	virtual void Describe(FJsonObject& Hello) const override;
	virtual void Tick(double Now) override;
	virtual void Spare(double Seconds) override;
	virtual bool Handle(const FString& Type, int64 Id, const TSharedRef<FJsonObject>& Message) override;
	virtual UWorld* FindWorld() const override;

private:
	/** An input request: its events run in order, and a wait among them holds up those after it. */
	struct FSequence
	{
		int64 Id = 0;
		TArray<TSharedPtr<FJsonValue>> Events;
		int32 Index = 0;
		int32 Frames = 0;
		double Started = 0;
		double WaitUntil = 0;
		double Deadline = 0;
	};

	/** A key or button that a sequence holds down, and when to let go of it; 0 leaves that to a later event. */
	struct FHeld
	{
		int64 Sequence = 0;
		FKey Key;
		double ReleaseAt = 0;
	};

	/**
	 * A request that answers once so many frames ended, also of a paused game, or so many seconds of game time passed; a
	 * step pauses the game then.
	 */
	struct FWait
	{
		int64 Id = 0;
		bool bStep = false;
		int32 Frames = 0;
		double Seconds = 0;
		double Deadline = 0;
		/** The frame that was ending when the request came; the ones after it count. */
		uint64 After = 0;
		double RanSeconds = 0;
	};

	/** A request for a picture of a frame that begins after it. */
	struct FShot
	{
		int64 Id = 0;
		uint64 After = 0;
		double Deadline = 0;
		FWasdEncoding Encoding;
	};

	/** The answer to a screenshot, which another thread prepared: its fields and image, or why there is none. */
	struct FShotAnswer
	{
		int64 Id = 0;
		TSharedPtr<FJsonObject> Fields;
		TArray64<uint8> Image;
		FString Error;
	};

	void AdvanceSequences(double Now);
	void EndSequence(const FSequence& Sequence, double Now, bool bTimedOut, bool bCancelled);
	void LetGo(int64 Sequence, bool bAll);
	void AdvanceWaits(double Now);
	void EndWait(const FWait& Wait, bool bTimedOut, bool bCancelled);
	void EndSteps();
	void TakeShots(double Now);
	void SendShot(const FShotAnswer& Shot);
	void SendStatus(double Now);
	void Cancel(int64 Request, double Now);
	/** Hold the game to the lower of its own limit of frames per second and the most that the app allows. */
	void LimitFps();
	/**
	 * Hold a game that no one looks at to the app's pace: wait at the start of a frame until its share of the time has
	 * passed. Unreal's own limit must not say so, since what lowers that for a while, such as a sequence that plays at a
	 * frame rate of its own, puts back the limit that it found, however long the pace is over by then.
	 */
	void HoldFrame();
	bool SetPaused(bool bPaused, FString& Error);
	bool IsPaused() const;
	TSharedRef<FJsonObject> PauseState() const;

	FWasdFrameStream Stream{Connection};
	/** After the stream, which it tells of each frame until it is destroyed. */
	TUniquePtr<FWasdGameView> View;
	int32 StartFrames = 0;
	int32 CompleteFrames = 0;
	FWasdInput Input;
#if PLATFORM_MAC
	TSharedPtr<FWasdApplication> Application;
#endif
	TArray<FSequence> Sequences;
	TArray<FHeld> Held;
	TArray<FWait> Waits;
	TArray<FShot> Shots;
	/** How many screenshots are being prepared. */
	TSharedRef<std::atomic<int32>> Encoding = MakeShared<std::atomic<int32>>(0);
	/** Guards ShotAnswers, which the threads that prepare screenshots fill and the main loop sends. */
	FCriticalSection ShotLock;
	TArray<FShotAnswer> ShotAnswers;
	/** Limits of frames per second, 0 for none: the game's own, and the most that the app allows. */
	float GameMaxFps = 0;
	float AppMaxFps = 0;
	/** The limit that the harness set last, and the value that Unreal kept of it; another value is the game's own. */
	float WantedMaxFps = 0;
	float AppliedMaxFps = 0;
	/** The app's pace, in frames per second, 0 for none, and when the next frame may start. */
	double Pace = 0;
	double FrameDue = 0;
	FDelegateHandle StartHandle;
	FString LastStatus;
	double LastStatusAt = 0;
	uint64 LastStatusFrame = 0;
	double Fps = 0;
	bool bFocused = false;
};
