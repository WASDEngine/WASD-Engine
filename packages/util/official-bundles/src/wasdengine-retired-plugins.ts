/**
 * The plugin packages that an earlier WASD Engine release shipped and the installation no longer carries (fork-owned;
 * `wasdengine/FORK.md` lists the fork changes). A mode that a person made, their changes to a shipped mode, and the
 * patches of their bundles, profile, and home folder go on naming them after an update. App-boot applies both lists
 * to a row whose package is not installed, so a copy that someone installed themselves keeps running.
 * `tests/wasdengine-retired-plugins.spec.ts` compares them with the plugins of every release.
 */

/**
 * Plugins that carry on in another package, by their earlier package name. The successor reads the configuration of
 * a row that names the earlier package, so app-boot mounts it for that row.
 */
export const RENAMED_PLUGINS: ReadonlyMap<string, string> = new Map([
  // ([upgrade guide](../../../../docs/upgrade-guide/v0.2.3-alpha.2/office-tools-renamed-document/guide.md)).
  ['@deepseek-ai/dsh-tool-office', '@deepseek-ai/dsh-tool-document'],
  // ([upgrade guide](../../../../docs/upgrade-guide/v0.2.3-alpha.2/tool-registry-roots/guide.md)).
  ['@deepseek-ai/dsh-tool-executor-native', '@deepseek-ai/dsh-tool-registry-native'],
  ['@deepseek-ai/dsh-tool-executor-ptc', '@deepseek-ai/dsh-tool-registry-ptc'],
  // ([upgrade guide](../../../../docs/upgrade-guide/v0.2.2-rc.2/cua-macos-provider/guide.md)).
  ['@deepseek-ai/dsh-experimental-cua-macos', '@deepseek-ai/dsh-cua-macos'],
  // ([upgrade guide](../../../../docs/upgrade-guide/v0.2.3-alpha.4/exec-host-rename/guide.md)). The SSH providers refuse
  // the earlier installer settings of a row with an error that names their new place
  // ([upgrade guide](../../../../docs/upgrade-guide/v0.2.3-alpha.4/exec-host-ssh-bootstrap-settings/guide.md)).
  ['@deepseek-ai/dsh-environment', '@deepseek-ai/dsh-exec-host'],
  ['@deepseek-ai/dsh-environment-local', '@deepseek-ai/dsh-exec-host-local'],
  ['@deepseek-ai/dsh-environment-ssh', '@deepseek-ai/dsh-exec-host-ssh'],
  ['@deepseek-ai/dsh-environment-ssh-config', '@deepseek-ai/dsh-exec-host-ssh-config'],
  // ([upgrade guide](../../../../docs/upgrade-guide/v0.3.0-rc.3/exec-host-policy-rename/guide.md)).
  ['@deepseek-ai/dsh-tool-environment', '@deepseek-ai/dsh-exec-host-policy'],
])

/**
 * Plugins that no package replaces, or whose replacement cannot read the row's configuration. App-boot switches a row
 * that names one off and reports it, so that the rest of a mode or profile loads without it.
 */
export const RETIRED_PLUGINS: ReadonlySet<string> = new Set([
  // ([upgrade guide](../../../../docs/upgrade-guide/v0.3.0-rc.3/workflow-ralph-removal/guide.md)).
  '@deepseek-ai/dsh-workflow-ptc',
  '@deepseek-ai/dsh-tool-workflow',
  '@deepseek-ai/dsh-client-ui-workflow-run',
  '@deepseek-ai/dsh-tool-ralph',
  // WASD Engine's own GIMP and SuperCollider tools.
  '@deepseek-ai/dsh-gimp',
  '@deepseek-ai/dsh-supercollider',
  // ([upgrade guide](../../../../docs/upgrade-guide/v0.2.2-rc.3/working-directory-tool-removed/guide.md)).
  '@deepseek-ai/dsh-tool-working-directory',
  // ([upgrade guide](../../../../docs/upgrade-guide/v0.2.2-rc.3/settings-section-plugins-page/guide.md)).
  '@deepseek-ai/dsh-client-ui-settings-plugins',
  '@deepseek-ai/dsh-client-ui-settings-plugin-inventory',
  // `@deepseek-ai/dsh-ptc-runtime-node` replaces it, runs TypeScript instead of Python, and has other settings
  // ([upgrade guide](../../../../docs/upgrade-guide/v0.2.2-rc.2/python-ptc-removal/guide.md)).
  '@deepseek-ai/dsh-experimental-ptc-runtime-python',
  // `@deepseek-ai/dsh-client-ui-exec-host` replaces it and needs a setting that no earlier row has
  // ([upgrade guide](../../../../docs/upgrade-guide/v0.3.0-rc.3/exec-host-workspaces/guide.md)).
  '@deepseek-ai/dsh-client-ui-environment',
])
