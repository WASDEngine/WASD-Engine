#include "WasdGameView.h"

#if PLATFORM_MAC

#include "Framework/Application/SlateApplication.h"
#include "IMetalDynamicRHI.h"
#include "Misc/ScopeLock.h"
#include "RHICommandList.h"
#include "RHIResources.h"
#include "Rendering/SlateRenderer.h"
#include "RenderingThread.h"
#include "Slate/SlateViewportProvider.h"
#include "Widgets/SWindow.h"

#import <Metal/Metal.h>
#import <QuartzCore/QuartzCore.h>
#include <atomic>

// QuartzCore's way to show one process's layer in another's window, as Chromium and WASD Engine's Godot runtime use it.
extern "C" uint32_t CGSMainConnectionID(void);
@interface CAContext : NSObject
+ (CAContext*)contextWithCGSConnection:(uint32_t)connection options:(NSDictionary*)options;
@property(readonly) uint32_t contextId;
@property(strong) CALayer* layer;
@end

DEFINE_LOG_CATEGORY_STATIC(LogWasdGameView, Log, All);

namespace
{
	/** Turn one row of the window's pixels into opaque BGRA. */
	void ConvertRow(const uint32* Source, uint8* Target, const int32 Width, const MTLPixelFormat Format)
	{
		for (int32 Column = 0; Column < Width; ++Column, Target += 4)
		{
			const uint32 Pixel = Source[Column];
			uint32 First, Second, Third;
			if (Format == MTLPixelFormatRGB10A2Unorm || Format == MTLPixelFormatBGR10A2Unorm)
			{
				First = (Pixel & 1023) >> 2;
				Second = (Pixel >> 10 & 1023) >> 2;
				Third = (Pixel >> 20 & 1023) >> 2;
			}
			else
			{
				First = Pixel & 255;
				Second = Pixel >> 8 & 255;
				Third = Pixel >> 16 & 255;
			}
			const bool bBlueFirst = Format == MTLPixelFormatBGR10A2Unorm || Format == MTLPixelFormatBGRA8Unorm || Format == MTLPixelFormatBGRA8Unorm_sRGB;
			Target[0] = static_cast<uint8>(bBlueFirst ? First : Third);
			Target[1] = static_cast<uint8>(Second);
			Target[2] = static_cast<uint8>(bBlueFirst ? Third : First);
			Target[3] = 255;
		}
	}

	class FMacGameView final : public FWasdGameView
	{
	public:
		explicit FMacGameView(const SWindow& InWindow) : Window(&InWindow)
		{
			id<MTLDevice> Device = (__bridge id<MTLDevice>)GetIMetalDynamicRHI()->RHIGetDevice();
			dispatch_sync(dispatch_get_main_queue(), ^{
				Layer = [[CAMetalLayer alloc] init];
				Layer.device = Device;
				Layer.framebufferOnly = NO; // frames are copied into the drawables
				Layer.opaque = YES;
				// The app puts the context's origin at the top left of the Game tab, so the layer hangs down from it, as LibGodot's does.
				Layer.anchorPoint = CGPointMake(0, 1);
				Layer.position = CGPointZero;
				Context = [[CAContext contextWithCGSConnection:CGSMainConnectionID() options:@{ @"kCAContextCIFilterBehavior" : @"ignore" }] retain];
				Context.layer = Layer;
				[CATransaction flush];
			});
			Handle = FSlateApplication::Get().GetRenderer()->OnBackBufferReadyToPresent().AddRaw(this, &FMacGameView::OnFrame);
		}

		virtual ~FMacGameView() override
		{
			if (FSlateApplication::IsInitialized() && FSlateApplication::Get().GetRenderer() != nullptr)
			{
				FSlateApplication::Get().GetRenderer()->OnBackBufferReadyToPresent().Remove(Handle);
			}
			// Frames on their way still use this view.
			FlushRenderingCommands();
			while (FramesOnGpu > 0)
			{
				FPlatformProcess::Sleep(0.001f);
			}
			for (FSlot& Slot : Slots)
			{
				[Slot.Buffer release];
			}
			Context.layer = nil;
			[Context release];
			[Layer release];
		}

		virtual uint32 LayerContext() const override { return Context.contextId; }
		virtual void SetPresenting(const bool bPresent) override { bPresenting = bPresent; }
		virtual uint64 LatestFrame() const override { return Newest; }

		virtual bool Read(FWasdPicture& Picture) override
		{
			FSlot* Slot;
			{
				FScopeLock Scope(&Lock);
				if (Latest == INDEX_NONE)
				{
					return false;
				}
				Slot = &Slots[Latest];
				++Slot->Readers;
			}
			Picture.Width = Slot->Width;
			Picture.Height = Slot->Height;
			Picture.Frame = Slot->Frame;
			Picture.Pixels.SetNumUninitialized(static_cast<int64>(Slot->Width) * Slot->Height * 4);
			const uint32* Source = static_cast<const uint32*>(Slot->Buffer.contents);
			for (int32 Row = 0; Row < Slot->Height; ++Row)
			{
				ConvertRow(Source + static_cast<int64>(Row) * Slot->Width, Picture.Pixels.GetData() + static_cast<int64>(Row) * Slot->Width * 4, Slot->Width, Slot->Format);
			}
			FScopeLock Scope(&Lock);
			--Slot->Readers;
			return true;
		}

	private:
		/** One copy of a frame in memory that the processor reads. */
		struct FSlot
		{
			id<MTLBuffer> Buffer = nil;
			int32 Width = 0;
			int32 Height = 0;
			MTLPixelFormat Format = MTLPixelFormatInvalid;
			uint64 Frame = 0;
			int32 Readers = 0;
			bool bWriting = false;
		};

		/** Called on the rendering thread once Slate drew a window, before the window would show it. */
		void OnFrame(SWindow& Drawn, ISlateViewportProvider& Provider)
		{
			FTextureRHIRef Texture = Provider.GetBackBufferResource();
			if (&Drawn != Window || !Texture.IsValid())
			{
				return;
			}
			++FramesOnGpu;
			FRHICommandListImmediate::Get().EnqueueLambda([this, Texture, Frame = GFrameCounterRenderThread](FRHICommandListImmediate&)
			{
				id<MTLTexture> Source = (__bridge id<MTLTexture>)Texture->GetNativeResource();
				if (Source == nil || Source.pixelFormat == MTLPixelFormatRGBA16Float)
				{
					--FramesOnGpu;
					return;
				}
				[Source retain];
				GetIMetalDynamicRHI()->RHIRunOnQueue([this, Source, Frame](MTL::CommandQueue* Queue)
				{
					@autoreleasepool
					{
						Copy((__bridge id<MTLCommandQueue>)Queue, Source, Frame);
					}
					[Source release];
				}, false);
			});
		}

		void Copy(id<MTLCommandQueue> Queue, id<MTLTexture> Source, const uint64 Frame)
		{
			const CGSize Size = CGSizeMake(Source.width, Source.height);
			if (!CGSizeEqualToSize(Layer.drawableSize, Size) || Layer.pixelFormat != Source.pixelFormat)
			{
				[CATransaction begin];
				[CATransaction setDisableActions:YES];
				Layer.pixelFormat = Source.pixelFormat;
				Layer.drawableSize = Size;
				Layer.bounds = CGRectMake(0, 0, Size.width, Size.height);
				[CATransaction commit];
				[CATransaction flush];
			}
			id<CAMetalDrawable> Drawable = bPresenting ? [Layer nextDrawable] : nil;
			FSlot* Slot = ClaimSlot(Queue.device, Source, Frame);
			if (Drawable == nil && Slot == nullptr)
			{
				--FramesOnGpu;
				return;
			}
			id<MTLCommandBuffer> Buffer = [Queue commandBuffer];
			id<MTLBlitCommandEncoder> Blit = [Buffer blitCommandEncoder];
			if (Drawable != nil)
			{
				[Blit copyFromTexture:Source toTexture:Drawable.texture];
			}
			if (Slot != nullptr)
			{
				[Blit copyFromTexture:Source sourceSlice:0 sourceLevel:0 sourceOrigin:MTLOriginMake(0, 0, 0) sourceSize:MTLSizeMake(Source.width, Source.height, 1)
					toBuffer:Slot->Buffer destinationOffset:0 destinationBytesPerRow:Source.width * 4 destinationBytesPerImage:Source.width * Source.height * 4];
			}
			[Blit endEncoding];
			[Buffer addCompletedHandler:^(id<MTLCommandBuffer>) {
				if (Slot != nullptr)
				{
					FinishSlot(*Slot);
				}
				--FramesOnGpu;
			}];
			if (Drawable != nil)
			{
				[Buffer presentDrawable:Drawable];
			}
			[Buffer commit];
		}

		/** Pick a slot that nobody reads or writes and that does not hold the newest frame. */
		FSlot* ClaimSlot(id<MTLDevice> Device, id<MTLTexture> Source, const uint64 Frame)
		{
			FScopeLock Scope(&Lock);
			for (int32 Index = 0; Index < UE_ARRAY_COUNT(Slots); ++Index)
			{
				FSlot& Slot = Slots[Index];
				if (Index == Latest || Slot.bWriting || Slot.Readers > 0)
				{
					continue;
				}
				const int32 Width = static_cast<int32>(Source.width);
				const int32 Height = static_cast<int32>(Source.height);
				if (Slot.Buffer == nil || Slot.Width != Width || Slot.Height != Height)
				{
					[Slot.Buffer release];
					Slot.Buffer = [Device newBufferWithLength:static_cast<NSUInteger>(Width) * Height * 4 options:MTLResourceStorageModeShared];
					Slot.Width = Width;
					Slot.Height = Height;
				}
				if (Slot.Buffer == nil)
				{
					return nullptr;
				}
				Slot.Format = Source.pixelFormat;
				Slot.Frame = Frame;
				Slot.bWriting = true;
				return &Slot;
			}
			return nullptr;
		}

		void FinishSlot(FSlot& Slot)
		{
			FScopeLock Scope(&Lock);
			Slot.bWriting = false;
			if (Slot.Frame >= Newest)
			{
				Latest = static_cast<int32>(&Slot - Slots);
				Newest = Slot.Frame;
			}
		}

		const SWindow* Window;
		FDelegateHandle Handle;
		CAMetalLayer* Layer = nil;
		CAContext* Context = nil;
		FCriticalSection Lock;
		FSlot Slots[4];
		int32 Latest = INDEX_NONE;
		std::atomic<uint64> Newest{0};
		std::atomic<int32> FramesOnGpu{0};
		std::atomic<bool> bPresenting{true};
	};
}

TUniquePtr<FWasdGameView> FWasdGameView::Create(const TSharedRef<SWindow>& Window)
{
	if (!IsRHIMetal() || FSlateApplication::Get().GetRenderer() == nullptr)
	{
		UE_LOG(LogWasdGameView, Error, TEXT("The game does not render with Metal, so WASD Engine cannot show it."));
		return nullptr;
	}
	return MakeUnique<FMacGameView>(*Window);
}

#else

TUniquePtr<FWasdGameView> FWasdGameView::Create(const TSharedRef<SWindow>&)
{
	return nullptr;
}

#endif
