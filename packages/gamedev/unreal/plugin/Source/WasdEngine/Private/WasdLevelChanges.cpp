#include "WasdLevelChanges.h"

#include "Components/ActorComponent.h"
#include "Editor.h"
#include "Engine/World.h"
#include "EngineUtils.h"
#include "GameFramework/Actor.h"
#include "Serialization/ArchiveObjectCrc32.h"
#include "UObject/ObjectSaveContext.h"
#include "UObject/Package.h"
#include "UObject/UObjectHash.h"
#include "UObject/UnrealType.h"

namespace
{
	/** A checksum of what a saved actor and its components hold, without other objects below them, such as a landscape's textures. */
	class FActorChecksum final : public FArchiveObjectCrc32
	{
	public:
		/**
		 * Leave out what no save keeps, which also changes with other actors: a component lists the components attached to
		 * it, such as those of an actor that code attaches to its actor.
		 */
		virtual bool ShouldSkipProperty(const FProperty* Property) const override
		{
			return Property->HasAnyPropertyFlags(CPF_Transient);
		}

	protected:
		virtual bool CustomSerialize(UObject* Object) override
		{
			return !Object->IsA<AActor>() && !Object->IsA<UActorComponent>();
		}
	};

	uint32 ChecksumOf(AActor& Actor)
	{
		return FActorChecksum().Crc32(&Actor);
	}
}

FWasdLevelChanges::FWasdLevelChanges(UWorld* World)
{
	Remember(World);
	OpenedHandle = FEditorDelegates::OnMapOpened.AddLambda([this](const FString&, bool) { Remember(GEditor->GetEditorWorldContext().World()); });
	SavedHandle = UPackage::PackageSavedWithContextEvent.AddLambda([this](const FString&, UPackage* Package, FObjectPostSaveContext) { Saved(*Package); });
}

FWasdLevelChanges::~FWasdLevelChanges()
{
	FEditorDelegates::OnMapOpened.Remove(OpenedHandle);
	UPackage::PackageSavedWithContextEvent.Remove(SavedHandle);
	for (const TPair<TWeakObjectPtr<AActor>, uint32>& Entry : Checksums)
	{
		if (AActor* Actor = Entry.Key.Get(); Actor != nullptr && !Actor->GetPackage()->IsDirty() && ChecksumOf(*Actor) != Entry.Value)
		{
			Actor->MarkPackageDirty();
		}
	}
}

void FWasdLevelChanges::Remember(UWorld* World)
{
	Checksums.Reset();
	if (World == nullptr)
	{
		return;
	}
	for (TActorIterator<AActor> Actor(World); Actor; ++Actor)
	{
		if (!Actor->HasAnyFlags(RF_Transient) && !Actor->GetPackage()->IsDirty())
		{
			Checksums.Add(*Actor, ChecksumOf(**Actor));
		}
	}
}

void FWasdLevelChanges::Saved(const UPackage& Package)
{
	// A save that leaves its package clean wrote the package's actors as they are now: they changed only if they change again.
	if (Package.IsDirty())
	{
		return;
	}
	TArray<AActor*> Actors;
	ForEachObjectWithPackage(&Package, [&Actors](UObject* Object)
	{
		if (AActor* Actor = Cast<AActor>(Object))
		{
			Actors.Add(Actor);
		}
		return true;
	});
	for (AActor* Actor : Actors)
	{
		if (uint32* Checksum = Checksums.Find(Actor))
		{
			*Checksum = ChecksumOf(*Actor);
		}
	}
}
