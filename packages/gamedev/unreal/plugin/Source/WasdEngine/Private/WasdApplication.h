#pragma once

#include "CoreMinimal.h"

#if PLATFORM_MAC

#include "GenericPlatform/GenericApplication.h"
#include "GenericPlatform/ICursor.h"

/**
 * A pointer of the game's own, which Slate takes for the computer's. It keeps the game's position, shape, and lock, has
 * nothing on the screen to show, hide, or confine, and asks the computer's pointer only for its size and to make cursor
 * images, which changes nothing on the screen.
 */
class FWasdCursor final : public ICursor
{
public:
	explicit FWasdCursor(const TSharedRef<ICursor>& InPlatform) : Platform(InPlatform) {}

	virtual void* CreateCursorFromFile(const FString& InPathToCursorWithoutExtension, FVector2D HotSpot) override { return Platform->CreateCursorFromFile(InPathToCursorWithoutExtension, HotSpot); }
	virtual bool IsCreateCursorFromRGBABufferSupported() const override { return Platform->IsCreateCursorFromRGBABufferSupported(); }
	virtual void* CreateCursorFromRGBABuffer(const FColor* Pixels, int32 Width, int32 Height, FVector2D InHotSpot) override { return Platform->CreateCursorFromRGBABuffer(Pixels, Width, Height, InHotSpot); }
	virtual void GetSize(int32& Width, int32& Height) const override { Platform->GetSize(Width, Height); }
	virtual FVector2D GetPosition() const override { return Position; }
	virtual void SetPosition(const int32 X, const int32 Y) override;
	virtual void SetType(const EMouseCursor::Type InNewCursor) override { Type = InNewCursor; }
	virtual EMouseCursor::Type GetType() const override { return Type; }
	virtual void Show(bool bShow) override {}
	virtual void Lock(const RECT* const InBounds) override;
	virtual void SetTypeShape(EMouseCursor::Type InCursorType, void* CursorHandle) override {}

private:
	const TSharedRef<ICursor> Platform;
	/** Where no part of the game is, until the game first moves the pointer, as with Slate's own pointer. */
	FVector2D Position = FVector2D(TNumericLimits<int32>::Lowest(), TNumericLimits<int32>::Lowest());
	EMouseCursor::Type Type = EMouseCursor::Default;
	/** The pixels that a lock keeps the pointer in, the last row and column included; empty without a lock. */
	FIntRect Bounds;
};

/**
 * The platform application that Slate uses while WASD Engine shows a game on a Mac. Unreal's Mac application moves and
 * confines the computer's cursor while the game has the computer's pointer, which Epic's CommonInput hands it whenever
 * the player turns from a gamepad to the mouse. Its high-precision mouse mode, which a game turns on when it captures
 * the mouse with the cursor hidden, disconnects the mouse from the cursor, and when the mode ends while the computer's
 * cursor is hidden, puts that cursor back where Unreal last saw it, also while another application is in front. This
 * application gives the game a pointer and a high-precision mode of its own, and passes every other call to the
 * computer's application.
 */
class FWasdApplication final : public GenericApplication
{
public:
	explicit FWasdApplication(const TSharedRef<GenericApplication>& InPlatform);

	/** The computer's application. */
	const TSharedRef<GenericApplication> Platform;

	virtual void SetMessageHandler(const TSharedRef<FGenericApplicationMessageHandler>& InMessageHandler) override;
#if WITH_ACCESSIBILITY
	virtual void SetAccessibleMessageHandler(const TSharedRef<FGenericAccessibleMessageHandler>& InAccessibleMessageHandler) override { Platform->SetAccessibleMessageHandler(InAccessibleMessageHandler); }
#endif
	virtual void PollGameDeviceState(const float TimeDelta) override { Platform->PollGameDeviceState(TimeDelta); }
	virtual void PumpMessages(const float TimeDelta) override { Platform->PumpMessages(TimeDelta); }
	virtual void ProcessDeferredEvents(const float TimeDelta) override { Platform->ProcessDeferredEvents(TimeDelta); }
	virtual void Tick(const float TimeDelta) override { Platform->Tick(TimeDelta); }
	virtual TSharedRef<FGenericWindow> MakeWindow() override { return Platform->MakeWindow(); }
	virtual void InitializeWindow(const TSharedRef<FGenericWindow>& Window, const TSharedRef<FGenericWindowDefinition>& InDefinition, const TSharedPtr<FGenericWindow>& InParent, const bool bShowImmediately) override { Platform->InitializeWindow(Window, InDefinition, InParent, bShowImmediately); }
	virtual void SetCapture(const TSharedPtr<FGenericWindow>& InWindow) override { Platform->SetCapture(InWindow); }
	virtual void* GetCapture() const override { return Platform->GetCapture(); }
	virtual FModifierKeysState GetModifierKeys() const override { return Platform->GetModifierKeys(); }
	virtual bool IsCursorDirectlyOverSlateWindow() const override { return Platform->IsCursorDirectlyOverSlateWindow(); }
	virtual TSharedPtr<FGenericWindow> GetWindowUnderCursor() override { return Platform->GetWindowUnderCursor(); }
	virtual bool IsMinimized() const override { return Platform->IsMinimized(); }
	virtual void SetHighPrecisionMouseMode(const bool Enable, const TSharedPtr<FGenericWindow>& InWindow) override { bHighPrecisionMouseMode = Enable; }
	virtual bool IsUsingHighPrecisionMouseMode() const override { return bHighPrecisionMouseMode; }
	virtual bool IsUsingTrackpad() const override { return Platform->IsUsingTrackpad(); }
	virtual bool IsMouseAttached() const override { return Platform->IsMouseAttached(); }
	virtual bool IsGamepadAttached() const override { return Platform->IsGamepadAttached(); }
	virtual void RegisterConsoleCommandListener(const FOnConsoleCommandListener& InListener) override { Platform->RegisterConsoleCommandListener(InListener); }
	virtual void AddPendingConsoleCommand(const FString& InCommand) override { Platform->AddPendingConsoleCommand(InCommand); }
	virtual FPlatformRect GetWorkArea(const FPlatformRect& CurrentWindow) const override { return Platform->GetWorkArea(CurrentWindow); }
	virtual bool TryCalculatePopupWindowPosition(const FPlatformRect& InAnchor, const FVector2D& InSize, const FVector2D& ProposedPlacement, const EPopUpOrientation::Type Orientation, FVector2D* const CalculatedPopUpPosition) const override { return Platform->TryCalculatePopupWindowPosition(InAnchor, InSize, ProposedPlacement, Orientation, CalculatedPopUpPosition); }
	virtual void GetInitialDisplayMetrics(FDisplayMetrics& OutDisplayMetrics) const override { Platform->GetInitialDisplayMetrics(OutDisplayMetrics); }
	virtual EWindowTitleAlignment::Type GetWindowTitleAlignment() const override { return Platform->GetWindowTitleAlignment(); }
	virtual EWindowTransparency GetWindowTransparencySupport() const override { return Platform->GetWindowTransparencySupport(); }
	virtual void DestroyApplication() override { Platform->DestroyApplication(); }
	virtual IInputInterface* GetInputInterface() override { return Platform->GetInputInterface(); }
	virtual void AddExternalInputDevice(TSharedPtr<IInputDevice> InputDevice) override { Platform->AddExternalInputDevice(InputDevice); }
	virtual ITextInputMethodSystem* GetTextInputMethodSystem() override { return Platform->GetTextInputMethodSystem(); }
	virtual void SendAnalytics(IAnalyticsProvider* Provider) override { Platform->SendAnalytics(Provider); }
	virtual bool SupportsSystemHelp() const override { return Platform->SupportsSystemHelp(); }
	virtual bool RequiresPerWindowTooltips() const override { return Platform->RequiresPerWindowTooltips(); }
	virtual void ShowSystemHelp() override { Platform->ShowSystemHelp(); }
	virtual bool ApplicationLicenseValid(FPlatformUserId PlatformUser = PLATFORMUSERID_NONE) override { return Platform->ApplicationLicenseValid(PlatformUser); }
	virtual bool IsAllowedToRender() const override { return Platform->IsAllowedToRender(); }
	virtual void FinishedInputThisFrame() override { Platform->FinishedInputThisFrame(); }

private:
	bool bHighPrecisionMouseMode = false;
};

#endif
