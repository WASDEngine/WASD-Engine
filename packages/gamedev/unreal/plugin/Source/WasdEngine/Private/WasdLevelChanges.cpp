#include "WasdLevelChanges.h"

#include "Components/ActorComponent.h"
#include "Editor.h"
#include "Engine/Blueprint.h"
#include "Engine/Level.h"
#include "Engine/LevelStreaming.h"
#include "Engine/World.h"
#include "EngineUtils.h"
#include "GameFramework/Actor.h"
#include "LevelEditor.h"
#include "Modules/ModuleManager.h"
#include "Serialization/ArchiveObjectCrc32.h"
#include "Streaming/LevelStreamingDelegates.h"
#include "UDynamicMesh.h"
#include "UObject/ObjectSaveContext.h"
#include "UObject/Package.h"
#include "UObject/UObjectHash.h"
#include "UObject/UObjectIterator.h"
#include "UObject/UnrealType.h"
#include "UnrealEdMisc.h"

DEFINE_LOG_CATEGORY_STATIC(LogWasdEngine, Log, All);

namespace
{
	/** Whether an actor belongs to a level instance that is not open for editing, of whose actors no save keeps a change. */
	bool IsInstanced(const AActor& Actor)
	{
		return Actor.IsInLevelInstance() && !Actor.IsInAnyEditLevelInstance();
	}

	/** Whether an actor is not the level's but one that Unreal keeps for itself, such as those of its navigation system. */
	bool IsUnreals(const AActor& Actor)
	{
		return Actor.HasAnyFlags(RF_Transient) && !IsInstanced(Actor);
	}

	/** Whether an actor is one of the open level, which code may change. */
	bool IsWatched(const AActor* Actor)
	{
		const UWorld* const World = GEditor->GetEditorWorldContext().World();
		return World != nullptr && IsValid(Actor) && Actor->GetWorld() == World && !IsUnreals(*Actor);
	}

	/** The actor that an object is or belongs to, if any. */
	AActor* ActorOf(UObject* Object)
	{
		AActor* const Actor = Cast<AActor>(Object);
		return Actor != nullptr || Object == nullptr ? Actor : Object->GetTypedOuter<AActor>();
	}

	/** Reads what a save keeps of an actor: its properties, its components, and the other objects that it holds. */
	class FActorReader final : public FArchiveObjectCrc32
	{
	public:
		explicit FActorReader(AActor& InActor) : Actor(InActor)
		{
			Checksum = Crc32(&InActor);
		}

		uint32 Checksum = 0;
		/** The objects that the actor uses and that no save keeps. */
		TArray<UObject*> Unkept;

		/**
		 * Leave out what no save keeps, which also changes with other actors: a component lists the components attached to
		 * it, such as those of an actor that code attaches to its actor.
		 */
		virtual bool ShouldSkipProperty(const FProperty* Property) const override
		{
			return Property->HasAnyPropertyFlags(CPF_Transient);
		}

		using FArchiveObjectCrc32::operator<<;

		virtual FArchive& operator<<(FObjectPtr& Pointer) override
		{
			// An object that is not in memory has a file, and stays there.
			UObject* const Object = Pointer.IsResolved() ? Pointer.Get() : nullptr;
			if (Object == nullptr || IsInstanced(Actor))
			{
				return FArchiveObjectCrc32::operator<<(Pointer);
			}
			const bool bOfLevel = IsHeldByLevel(*Object);
			if (IsTransient(*Object) || (bOfLevel && Object->GetPackage() != Actor.GetPackage()))
			{
				Unkept.AddUnique(Object);
				// As a save writes it.
				FObjectPtr Nothing;
				return FArchiveObjectCrc32::operator<<(Nothing);
			}
			// The level's file keeps the object for the actors in it, and only this tells when code changes it.
			if (bOfLevel)
			{
				ObjectsToSerialize.Enqueue(Object);
			}
			return FArchiveObjectCrc32::operator<<(Pointer);
		}

	protected:
		virtual bool CustomSerialize(UObject* Object) override
		{
			if (Object->IsA<AActor>() || Object->IsA<UActorComponent>() || Object->IsA<UDynamicMesh>())
			{
				return false;
			}
			// Such as a dynamic material. What else an object holds, such as the pixels of a landscape's textures, takes long to read.
			Object->SerializeScriptProperties(*this);
			return true;
		}

	private:
		/** Whether no save keeps an object. Unreal marks the classes that C++ code brings as well, which a save names. */
		static bool IsTransient(const UObject& Object)
		{
			for (const UObject* Holder = &Object; Holder != nullptr; Holder = Holder->GetOuter())
			{
				if (Holder->HasAnyFlags(RF_Transient) && !Holder->IsNative())
				{
					return true;
				}
			}
			return false;
		}

		/**
		 * Whether a level itself holds an object, and none of its actors does, such as a dynamic material that code made for
		 * the world. A save keeps it only for the actors in the level's own file.
		 */
		static bool IsHeldByLevel(const UObject& Object)
		{
			const UObject* const Outermost = Object.GetOutermostObject();
			return Outermost != nullptr && Outermost->IsA<UWorld>() && !Object.IsPackageExternal() && !Object.IsA<UWorld>() && !Object.IsA<ULevel>()
				&& !Object.IsA<AActor>() && Object.GetTypedOuter<AActor>() == nullptr;
		}

		const AActor& Actor;
	};

	/** Log a warning that names the first of the actors that it is about, since code can change thousands. */
	void Warn(const TCHAR* Message, const TArray<FString>& Actors)
	{
		constexpr int32 MaxNames = 10;
		if (Actors.IsEmpty())
		{
			return;
		}
		FString Names = FString::Join(MakeArrayView(Actors).Left(MaxNames), TEXT(", "));
		if (Actors.Num() > MaxNames)
		{
			Names.Appendf(TEXT(", and %d more"), Actors.Num() - MaxNames);
		}
		UE_LOG(LogWasdEngine, Warning, TEXT("%s: %s"), Message, *Names);
	}

	void WarnOfLost(const TArray<FString>& Actors)
	{
		Warn(TEXT("What changed of these actors is lost, because they were unloaded before they were saved. A call saves its changes at its end, so open another level, or unload a part of this one, in a call of its own"), Actors);
	}
}

FWasdLevelChanges::FWasdLevelChanges(UWorld* World)
{
	Remember(World);
	FEditorDelegates::OnMapOpened.AddRaw(this, &FWasdLevelChanges::OnMapOpened);
	FModuleManager::LoadModuleChecked<FLevelEditorModule>(TEXT("LevelEditor")).OnMapChanged().AddRaw(this, &FWasdLevelChanges::OnMapChanged);
	FLevelStreamingDelegates::OnLevelStreamingStateChanged.AddRaw(this, &FWasdLevelChanges::OnLevelState);
	FWorldDelegates::PreLevelRemovedFromWorld.AddRaw(this, &FWasdLevelChanges::OnLevelRemoved);
	UPackage::PackageSavedWithContextEvent.AddRaw(this, &FWasdLevelChanges::OnSaved);
	FCoreUObjectDelegates::OnObjectsReinstanced.AddRaw(this, &FWasdLevelChanges::OnReplaced);
	GEditor->OnLevelActorAdded().AddRaw(this, &FWasdLevelChanges::OnActorAdded);
	GEditor->OnBlueprintPreCompile().AddRaw(this, &FWasdLevelChanges::OnCompiling);
}

FWasdLevelChanges::~FWasdLevelChanges()
{
	FEditorDelegates::OnMapOpened.RemoveAll(this);
	if (FLevelEditorModule* LevelEditor = FModuleManager::GetModulePtr<FLevelEditorModule>(TEXT("LevelEditor")))
	{
		LevelEditor->OnMapChanged().RemoveAll(this);
	}
	FLevelStreamingDelegates::OnLevelStreamingStateChanged.RemoveAll(this);
	FWorldDelegates::PreLevelRemovedFromWorld.RemoveAll(this);
	UPackage::PackageSavedWithContextEvent.RemoveAll(this);
	FCoreUObjectDelegates::OnObjectsReinstanced.RemoveAll(this);
	// The editor quit while a tool still ran: Unreal has let go of its objects, and nothing saves them any more.
	if (GEditor == nullptr)
	{
		return;
	}
	GEditor->OnLevelActorAdded().RemoveAll(this);
	GEditor->OnBlueprintPreCompile().RemoveAll(this);
	for (TObjectIterator<ULevel> Level; Level; ++Level)
	{
		Unwatch(**Level);
	}
	CheckAll(false);
}

void FWasdLevelChanges::Remember(UWorld* World)
{
	Remembered.Reset();
	if (World == nullptr)
	{
		return;
	}
	for (ULevel* Level : World->GetLevels())
	{
		if (Level != nullptr)
		{
			Watch(*Level);
		}
	}
	// Also the actors of hidden levels, which code gets with the others.
	TArray<AActor*> Actors;
	for (TActorIterator<AActor> Actor(World, AActor::StaticClass(), EActorIteratorFlags::SkipPendingKill); Actor; ++Actor)
	{
		Actors.Add(*Actor);
	}
	RememberLoaded(Actors);
}

void FWasdLevelChanges::RememberLoaded(const TArray<AActor*>& Actors)
{
	for (AActor* Actor : Actors)
	{
		if (IsWatched(Actor) && !Remembered.Contains(Actor))
		{
			const FActorReader Now(*Actor);
			FRemembered& Entry = Remembered.Add(Actor);
			Entry.Checksum = Now.Checksum;
			Entry.Unkept.Append(Now.Unkept);
			// Unreal does not tell of a child actor that a component makes while the actor is loaded.
			TArray<AActor*> Children;
			Actor->GetAllChildActors(Children, false);
			RememberLoaded(Children);
		}
	}
}

void FWasdLevelChanges::ForgetUnchanged(const TArray<AActor*>& Actors)
{
	FindChanged(Actors);
	for (AActor* Actor : Actors)
	{
		const FRemembered* const Entry = Remembered.Find(Actor);
		if (Entry != nullptr && Entry->Checksum.IsSet())
		{
			Remembered.Remove(Actor);
		}
	}
}

void FWasdLevelChanges::Watch(ULevel& Level)
{
	// A level that was hidden and shows again is watched already.
	Unwatch(Level);
	Level.OnLoadedActorAddedToLevelPreEvent.AddRaw(this, &FWasdLevelChanges::ForgetUnchanged);
	Level.OnLoadedActorAddedToLevelPostEvent.AddRaw(this, &FWasdLevelChanges::RememberLoaded);
	Level.OnLoadedActorRemovedFromLevelPreEvent.AddRaw(this, &FWasdLevelChanges::OnActorsUnloading);
	Level.OnLoadedActorRemovedFromLevelPostEvent.AddRaw(this, &FWasdLevelChanges::RememberLoaded);
}

void FWasdLevelChanges::Unwatch(ULevel& Level)
{
	Level.OnLoadedActorAddedToLevelPreEvent.RemoveAll(this);
	Level.OnLoadedActorAddedToLevelPostEvent.RemoveAll(this);
	Level.OnLoadedActorRemovedFromLevelPreEvent.RemoveAll(this);
	Level.OnLoadedActorRemovedFromLevelPostEvent.RemoveAll(this);
}

TArray<AActor*> FWasdLevelChanges::FindChanged(const TArray<AActor*>& Actors)
{
	TArray<AActor*> Changed;
	TArray<FString> Unkept;
	for (AActor* Actor : Actors)
	{
		FRemembered* const Before = Remembered.Find(Actor);
		// Unreal marks an actor of its own as such only after it has added it.
		if (Before == nullptr || !IsValid(Actor) || IsUnreals(*Actor))
		{
			continue;
		}
		const FActorReader Now(*Actor);
		for (UObject* Object : Now.Unkept)
		{
			if (!Before->Unkept.Contains(Object))
			{
				Before->Unkept.Add(Object);
				Unkept.Add(FString::Printf(TEXT("%s uses %s"), *Actor->GetActorNameOrLabel(), *Object->GetName()));
			}
		}
		if (Before->Checksum != Now.Checksum)
		{
			Before->Checksum.Reset();
			Changed.Add(Actor);
		}
	}
	Warn(TEXT("The game does not get what these actors use here, because no save keeps an object that is neither an asset nor part of an actor. Use an asset, or for a dynamic material the component's create_dynamic_material_instance, which makes it part of the actor"), Unkept);
	return Changed;
}

void FWasdLevelChanges::Check(const TArray<AActor*>& Actors, const bool bLeaving)
{
	TArray<FString> Unsaved;
	TArray<FString> Lost;
	for (AActor* Actor : FindChanged(Actors))
	{
		if (bLeaving && !IsInstanced(*Actor))
		{
			Lost.Add(Actor->GetActorNameOrLabel());
			continue;
		}
		if (!Actor->GetPackage()->IsDirty())
		{
			Actor->MarkPackageDirty();
		}
		if (!Actor->GetPackage()->IsDirty())
		{
			Unsaved.Add(Actor->GetActorNameOrLabel());
		}
	}
	Warn(TEXT("Unreal does not save what changed of these actors, as of those in a level instance that is not open for editing"), Unsaved);
	WarnOfLost(Lost);
}

void FWasdLevelChanges::CheckAll(const bool bLeaving)
{
	TArray<AActor*> Actors;
	TArray<FString> Lost;
	for (const TPair<TObjectKey<AActor>, FRemembered>& Entry : Remembered)
	{
		if (AActor* Actor = Entry.Key.ResolveObjectPtr())
		{
			Actors.Add(Actor);
		}
		else if (!Entry.Value.Unloaded.IsEmpty() && !Entry.Value.Checksum.IsSet())
		{
			Lost.Add(Entry.Value.Unloaded);
		}
	}
	WarnOfLost(Lost);
	Check(Actors, bLeaving);
}

void FWasdLevelChanges::OnMapOpened(const FString&, bool)
{
	Remember(GEditor->GetEditorWorldContext().World());
}

void FWasdLevelChanges::OnMapChanged(UWorld*, const EMapChangeType Change)
{
	if (Change == EMapChangeType::TearDownWorld)
	{
		CheckAll(true);
		Remembered.Reset();
	}
}

void FWasdLevelChanges::OnLevelState(UWorld* World, const ULevelStreaming*, ULevel* Level, const ELevelStreamingState Before, const ELevelStreamingState Now)
{
	if (Level == nullptr || World != GEditor->GetEditorWorldContext().World())
	{
		return;
	}
	if (Now == ELevelStreamingState::MakingVisible || Now == ELevelStreamingState::MakingInvisible)
	{
		ForgetUnchanged(ObjectPtrDecay(Level->Actors));
	}
	// A level instance still changes its actors until it is visible.
	else if (Now == ELevelStreamingState::LoadedVisible || Before == ELevelStreamingState::MakingInvisible)
	{
		Watch(*Level);
		RememberLoaded(ObjectPtrDecay(Level->Actors));
	}
}

void FWasdLevelChanges::OnLevelRemoved(ULevel* Level, UWorld*)
{
	// A level that is only hidden keeps its actors.
	if (Level != nullptr && Level->bIsBeingRemoved)
	{
		Check(ObjectPtrDecay(Level->Actors), true);
	}
}

void FWasdLevelChanges::OnActorsUnloading(const TArray<AActor*>& Actors)
{
	ForgetUnchanged(Actors);
	// Unreal keeps an unloaded actor until it frees memory, which seldom happens within a call. Marking the actor at the
	// end loads it again and saves it; Unreal refuses a mark while it unloads the actor.
	for (AActor* Actor : Actors)
	{
		if (FRemembered* Entry = Remembered.Find(Actor))
		{
			Entry->Unloaded = Actor->GetActorNameOrLabel();
		}
	}
}

void FWasdLevelChanges::OnActorAdded(AActor* Actor)
{
	// A child actor is no change of its own: the component that made it makes it again when the level loads.
	if (IsWatched(Actor) && !Actor->IsChildActor())
	{
		Remembered.Add(Actor).Unkept.Append(FActorReader(*Actor).Unkept);
	}
}

void FWasdLevelChanges::OnSaved(const FString&, UPackage* Package, FObjectPostSaveContext)
{
	// A save that leaves its package clean wrote the package's actors as they are now: they changed only if they change again.
	if (Package->IsDirty())
	{
		return;
	}
	TArray<AActor*> Actors;
	ForEachObjectWithPackage(Package, [&Actors](UObject* Object)
	{
		if (AActor* Actor = Cast<AActor>(Object))
		{
			Actors.Add(Actor);
		}
		return true;
	});
	for (AActor* Actor : Actors)
	{
		if (FRemembered* Entry = Remembered.Find(Actor))
		{
			Entry->Checksum = FActorReader(*Actor).Checksum;
		}
	}
	// Also the actors that Unreal puts into a new level, of which nothing told before.
	RememberLoaded(Actors);
}

void FWasdLevelChanges::OnCompiling(UBlueprint* Blueprint)
{
	// New actors take the place of those of the Blueprint and its children, with the changes of the old ones but without a
	// word to the editor: it takes the files that were unchanged before for unchanged after.
	TArray<UObject*> Objects;
	if (Blueprint->GeneratedClass != nullptr)
	{
		GetObjectsOfClass(Blueprint->GeneratedClass, Objects);
	}
	TSet<AActor*> Actors;
	for (UObject* Object : Objects)
	{
		Actors.Add(ActorOf(Object));
	}
	Check(Actors.Array(), false);
}

void FWasdLevelChanges::OnReplaced(const TMap<UObject*, UObject*>& Replacements)
{
	// Also the actors of which only a component was replaced.
	TSet<AActor*> Actors;
	for (const TPair<UObject*, UObject*>& Replacement : Replacements)
	{
		AActor* const Actor = ActorOf(Replacement.Value);
		if (!IsWatched(Actor))
		{
			continue;
		}
		Actors.Add(Actor);
		if (const AActor* Old = Cast<AActor>(Replacement.Key))
		{
			// Of an old one that this does not know, such as a child actor that its component made again, the new one is not
			// a change either.
			FRemembered Entry;
			Remembered.Remove(Actor);
			if (Remembered.RemoveAndCopyValue(Old, Entry))
			{
				Remembered.Add(Actor, MoveTemp(Entry));
			}
		}
	}
	for (AActor* Actor : Actors)
	{
		if (FRemembered* Entry = Remembered.Find(Actor))
		{
			const FActorReader Now(*Actor);
			if (Entry->Checksum.IsSet())
			{
				Entry->Checksum = Now.Checksum;
			}
			Entry->Unkept.Append(Now.Unkept);
		}
	}
}
