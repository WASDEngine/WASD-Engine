#pragma once

#include "Containers/Array.h"
#include "CoreMinimal.h"
#include "Templates/UniquePtr.h"

class SWindow;

/** A picture of the game window: opaque sRGB pixels of 4 bytes, blue first, row by row from the top. */
struct FWasdPicture
{
	int32 Width = 0;
	int32 Height = 0;
	/** The number of the frame, as GFrameCounter counts. */
	uint64 Frame = 0;
	TArray64<uint8> Pixels;
};

/**
 * The finished frames of the game window, with its interface: each goes into a layer that WASD Engine's window shows
 * beside its own content, and into memory that screenshots read. It works without a window on the screen.
 */
class FWasdGameView
{
public:
	virtual ~FWasdGameView() = default;

	/** @return the view of a window, or null where this platform has none. */
	static TUniquePtr<FWasdGameView> Create(const TSharedRef<SWindow>& Window);

	/** The id of the Core Animation context that holds the layer. */
	virtual uint32 LayerContext() const = 0;

	/** Whether frames go into the layer; without it they only go into memory, and the game never waits for the screen. */
	virtual void SetPresenting(bool bPresent) = 0;

	/** The number of the newest frame in memory, 0 before the first. */
	virtual uint64 LatestFrame() const = 0;

	/** Copy the newest frame; any thread may call this. @return whether there is one. */
	virtual bool Read(FWasdPicture& Picture) = 0;
};
