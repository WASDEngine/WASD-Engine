import type { UserConfig } from 'tsdown'
import { clientBundle } from '../../client/tsdown.client.ts'

/**
 * `./installation`, the class that a plugin without a Client inlines, is a bundle of its own rather than a compiled
 * module, because publishing the compiled modules would publish the views, which import style sheets that the package
 * does not publish.
 */
const installation: UserConfig = {
  entry: ['lib/types/installation.js'],
  outDir: 'lib',
  format: ['esm'],
  platform: 'neutral',
  target: 'es2024',
  fixedExtension: false,
  dts: false,
  clean: false,
}

export default clientBundle(import.meta.dirname, ['lib/types/index.js'], { hostPhase: true, companions: [installation] })
