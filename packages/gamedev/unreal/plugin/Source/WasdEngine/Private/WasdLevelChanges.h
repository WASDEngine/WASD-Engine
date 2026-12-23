#pragma once

#include "CoreMinimal.h"
#include "Misc/Optional.h"
#include "UObject/ObjectKey.h"

class AActor;
class FObjectPostSaveContext;
class UBlueprint;
class ULevel;
class ULevelStreaming;
class UPackage;
class UWorld;
enum class ELevelStreamingState : uint8;
enum class EMapChangeType : uint8;

/**
 * Finds the actors of the open level that code changes while this object lives, and marks them as changed. Functions
 * such as SetActorLocation and SetMaterial, which Python calls directly, do not tell the editor, which would then not
 * save the actor. An actor that was saved, loaded, or put in the place of another one meanwhile counts as changed only
 * if it changed after that. What Unreal itself changes in an actor while it loads, unloads, shows, or hides it does not
 * count, such as the child actor that a component makes again. A change that no save can keep is a warning in the log.
 */
class FWasdLevelChanges
{
public:
	/** Remember the level's actors; a level that opens later takes its place. */
	explicit FWasdLevelChanges(UWorld* World);

	/** Mark the actors that are no longer as remembered. */
	~FWasdLevelChanges();

	UE_NONCOPYABLE(FWasdLevelChanges);

private:
	struct FRemembered
	{
		/** A checksum of what a save keeps of the actor; unset while the actor holds a change that no save wrote. */
		TOptional<uint32> Checksum;
		/** The objects that the actor used from the start and that no save keeps, and those that a warning named. */
		TArray<FObjectKey> Unkept;
		/** The name of an actor that a large world unloaded with such a change, which is lost once Unreal frees the actor. */
		FString Unloaded;
	};

	void Remember(UWorld* World);

	/** Remember those of the actors that are not known yet, with their child actors. */
	void RememberLoaded(const TArray<AActor*>& Actors);

	/** Forget those of the actors that code has not changed, before Unreal itself changes them. RememberLoaded follows. */
	void ForgetUnchanged(const TArray<AActor*>& Actors);

	/** Hear of the actors that a level loads and unloads by itself, as a large world does with its regions. */
	void Watch(ULevel& Level);
	void Unwatch(ULevel& Level);

	/**
	 * The actors that hold a change that no save wrote. Warn of the objects that the actors use since the code ran and
	 * that no save keeps.
	 */
	TArray<AActor*> FindChanged(const TArray<AActor*>& Actors);

	/**
	 * Mark the changed ones of the actors, and warn of those that Unreal does not save.
	 * @param bLeaving whether the actors go now, and with them every change that no save wrote.
	 */
	void Check(const TArray<AActor*>& Actors, bool bLeaving);

	/** Check all remembered actors, and warn of the unloaded ones that Unreal freed with a change. */
	void CheckAll(bool bLeaving);

	void OnMapOpened(const FString& File, bool bAsTemplate);
	void OnMapChanged(UWorld* World, EMapChangeType Change);
	void OnLevelState(UWorld* World, const ULevelStreaming* Streaming, ULevel* Level, ELevelStreamingState Before, ELevelStreamingState Now);
	void OnLevelRemoved(ULevel* Level, UWorld* World);
	void OnActorsUnloading(const TArray<AActor*>& Actors);
	void OnActorAdded(AActor* Actor);
	void OnSaved(const FString& File, UPackage* Package, FObjectPostSaveContext Context);
	void OnCompiling(UBlueprint* Blueprint);
	void OnReplaced(const TMap<UObject*, UObject*>& Replacements);

	TMap<TObjectKey<AActor>, FRemembered> Remembered;
};
