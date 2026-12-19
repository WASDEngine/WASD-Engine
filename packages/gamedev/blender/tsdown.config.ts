import { join } from 'node:path'
import { defineConfig } from 'tsdown'

/**
 * Where the bundles take the installation class of the tools' set-up from: its compiled module, since the Host pass
 * builds the packages at the same time, so the bundle that the package exports may not be there yet.
 */
const alias = {
  '@deepseek-ai/dsh-game-tool-setup/installation': join(import.meta.dirname, '../game-tool-setup/lib/types/installation.js'),
}

export default defineConfig(['index', 'worker'].map(name => ({ entry: [`lib/types/${name}.js`], outDir: 'lib', format: ['esm'], platform: 'node', target: 'es2024', fixedExtension: false, dts: false, clean: false, alias })))
