#include "WasdApplication.h"

#if PLATFORM_MAC

#include "Apple/AppleTagRect.h"

void FWasdCursor::SetPosition(const int32 X, const int32 Y)
{
	Position = FVector2D(X, Y);
	if (Bounds.Area() > 0)
	{
		Position.X = FMath::Clamp<double>(Position.X, Bounds.Min.X, Bounds.Max.X);
		Position.Y = FMath::Clamp<double>(Position.Y, Bounds.Min.Y, Bounds.Max.Y);
	}
}

void FWasdCursor::Lock(const RECT* const InBounds)
{
	Bounds = InBounds == nullptr ? FIntRect() : FIntRect(InBounds->left, InBounds->top, InBounds->right - 1, InBounds->bottom - 1);
	SetPosition(Position.X, Position.Y);
}

FWasdApplication::FWasdApplication(const TSharedRef<GenericApplication>& InPlatform)
	: GenericApplication(MakeShared<FWasdCursor>(InPlatform->Cursor.ToSharedRef())), Platform(InPlatform)
{
	// Slate hands no handler to an application that it receives with OverridePlatformApplication; code that asks Slate's
	// application for its handler still reaches Slate.
	GenericApplication::SetMessageHandler(Platform->GetMessageHandler());
}

void FWasdApplication::SetMessageHandler(const TSharedRef<FGenericApplicationMessageHandler>& InMessageHandler)
{
	GenericApplication::SetMessageHandler(InMessageHandler);
	Platform->SetMessageHandler(InMessageHandler);
}

#endif
