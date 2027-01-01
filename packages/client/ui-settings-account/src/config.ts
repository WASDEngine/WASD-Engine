/** Shared account settings schema used by the Host plugin and Client tests. */
import type { Volatile } from '@deepseek-ai/cordis'
import { type ContactConfig, ContactConfigFields } from './contact-config.ts'
import z from '@deepseek-ai/schemastery'
import { OnboardingSettingsFields, type OnboardingStep, type OnboardingPurpose, type OnboardingProcess, type OnboardingWorkflow } from './onboarding-settings.ts'

/** Public contact options and live device-local onboarding progress. */
export interface Config extends ContactConfig {
  /** Onboarding progress format version. */
  version: Volatile<1>
  /** Last accepted onboarding page. */
  step: Volatile<OnboardingStep>
  /** Selected work scenario. */
  purpose?: Volatile<OnboardingPurpose | null | undefined>
  /** Selected transcript detail. */
  process?: Volatile<OnboardingProcess | null | undefined>
  /** WASD Engine: how the user works with WASD Engine, on its own or through another agent. */
  workflow?: Volatile<OnboardingWorkflow | null | undefined>
  /** WASD Engine: the choice whether to contribute to the Asset Library, until the account service has it. */
  assetLibrary?: Volatile<boolean | null | undefined>
  /** Completion reason, absent until completion. */
  completion?: Volatile<'completed' | 'skipped' | 'api-key' | null | undefined>
  /** Selected usage detail. */
  usage: Volatile<'compact' | 'detailed'>
  /** Selected developer-tool visibility. */
  developerTools: Volatile<boolean>
}

/** Configuration projected through the account plugin's shared form. */
export const Config = z.object({
  contactFormUrl: ContactConfigFields.contactFormUrl,
  contactSource: ContactConfigFields.contactSource,
  apiKeyEntry: ContactConfigFields.apiKeyEntry,
  signInRequired: ContactConfigFields.signInRequired,
  usageLink: ContactConfigFields.usageLink,
  version: OnboardingSettingsFields.version.volatile(),
  step: OnboardingSettingsFields.step.volatile(),
  purpose: OnboardingSettingsFields.purpose.volatile(),
  process: OnboardingSettingsFields.process.volatile(),
  workflow: OnboardingSettingsFields.workflow.volatile(),
  assetLibrary: OnboardingSettingsFields.assetLibrary.volatile(),
  completion: OnboardingSettingsFields.completion.volatile(),
  usage: OnboardingSettingsFields.usage.volatile(),
  developerTools: OnboardingSettingsFields.developerTools.volatile(),
})
