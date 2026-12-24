#include "CoreGlobals.h"
#include "HAL/PlatformMisc.h"
#include "Misc/CommandLine.h"
#include "Misc/FileHelper.h"
#include "Misc/Parse.h"
#include "Misc/Paths.h"
#include "Modules/ModuleManager.h"
#if WASD_HAS_METAHUMAN_SDK
#include "Cloud/MetaHumanServiceRequest.h"
#endif

/** Only the empty project started by Settings may ask Epic to open its account portal. */
class FWasdMetaHumanSignInModule final : public IModuleInterface
{
public:
	virtual void StartupModule() override
	{
		const TCHAR* Args = FCommandLine::Get();
		if (!GIsEditor || IsRunningCommandlet() || !FParse::Param(Args, TEXT("WasdMetaHumanSignIn"))
			|| !FParse::Param(Args, TEXT("AgentMode")) || !FParse::Param(Args, TEXT("unattended"))
			|| FParse::Param(Args, TEXT("NoMetaHumanAccountPortalLoginFallback"))
			|| FParse::Param(Args, TEXT("WasdPort")) || FCString::Stristr(Args, TEXT("WasdPort="))
			|| FParse::Param(Args, TEXT("WasdToken")) || FCString::Stristr(Args, TEXT("WasdToken=")))
		{
			return;
		}
#if WASD_HAS_METAHUMAN_SDK
		// The SDK module initializes the authentication environment during its own startup.
		if (FModuleManager::Get().IsModuleLoaded(TEXT("MetaHumanSDKEditor")))
		{
			using namespace UE::MetaHuman::ServiceAuthentication;
			LoginToAuthEnvironment(FOnLoginCompleteDelegate::CreateLambda([](FString)
			{
				// EOS manages the session. The host only needs confirmation from this invocation.
				const FString Result = FPaths::ProjectSavedDir() / TEXT("WasdMetaHuman.result");
				FFileHelper::SaveStringToFile(TEXT("connected"), *Result, FFileHelper::EEncodingOptions::ForceUTF8WithoutBOM);
				FPlatformMisc::RequestExit(false, TEXT("WasdMetaHumanSignIn"));
			}), FOnLoginFailedDelegate::CreateLambda([]()
			{
				FPlatformMisc::RequestExit(false, TEXT("WasdMetaHumanSignIn"));
			}));
			return;
		}
#endif
		FPlatformMisc::RequestExit(false, TEXT("WasdMetaHumanSignIn"));
	}
};

IMPLEMENT_MODULE(FWasdMetaHumanSignInModule, WasdMetaHumanSignIn)
