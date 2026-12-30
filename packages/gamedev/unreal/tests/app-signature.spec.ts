/** The ad hoc signature of a Mac game's app, which Windows makes without Apple's tools. */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, cp, readFile, truncate, writeFile } from 'node:fs/promises'
import { release } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { signApp, type AppToSign } from '../src/app-signature.ts'
import { entitlements, macProgram, type Sizes } from './mac-programs.ts'
import { going, scratch, writeFiles, type Files } from './scratch.ts'

/** What Unreal grants a game in each configuration (`Engine/Build/Mac/Resources` of its build). */
const SHIPPING = entitlements('com.apple.security.network.client')
const DEVELOPMENT = entitlements('com.apple.security.network.client', 'com.apple.security.network.server', 'com.apple.security.get-task-allow')

/** Files whose names and places a signature treats in ways of their own. */
const FILES: Files = {
  'PkgInfo': 'APPL????',
  'Resources/AppIcon.icns': 'icon',
  'Resources/UEMetadata/PrivacyInfo.xcprivacy': '',
  'UE/Race/Content/Paks/game.pak': 'pak',
  'UE/Race/.hidden': 'hidden',
  'UE/.DS_Store': 'finder',
  'UE/Größe & <1>.txt': 'text',
}

/** An app whose signature the specs know: a program of many pages with all entitlements. */
const RECORDED = { sizes: { code: 5 * 2 ** 20 }, granted: DEVELOPMENT }

/** The games whose signatures a Mac checks. */
const GAMES: ReadonlyArray<readonly [what: string, options: Parameters<typeof makeApp>[0]]> = [
  ['a small game', {}],
  ['another length of its identifier', { identifier: 'com.example.Racing-game' }],
  ['a program whose last page is longer', { sizes: { link: 5000 } }],
  ['a program of many pages with all entitlements', RECORDED],
  // macOS refuses each of these apps when its program is named in NFC.
  ['a name with an umlaut', { name: 'M\u00fcller' }],
  ['a Japanese name', { name: '\u30b2\u30fc\u30e0' }],
  ['a Korean name', { name: '\uac8c\uc784' }],
]

const onMac = process.platform === 'darwin'

/**
 * Whether this Mac's codesign writes the same bytes, as it does from macOS 27 on. Those of macOS 15 and 26 leave more room
 * after the signature, and that of macOS 15 hashes smaller pages; both accept this signature, and start programs with it.
 */
const sameBytes = onMac && Number.parseInt(release(), 10) >= 27

const codesign = (...args: readonly string[]): Promise<unknown> => promisify(execFile)('/usr/bin/codesign', args)

/**
 * Write the app of a game.
 * @param options - its name, its identifier, its program's sizes, its entitlements, and how many bytes its program ends with
 *   besides.
 * @returns the app as {@link signApp} takes it.
 */
async function makeApp({ name = 'Race', identifier = 'com.example.Race', sizes = {}, granted = SHIPPING, after = '' }: {
  readonly name?: string
  readonly identifier?: string
  readonly sizes?: Sizes
  readonly granted?: string
  readonly after?: string
} = {}): Promise<AppToSign> {
  const folder = await scratch()
  const program = name.normalize('NFD')
  const plist = `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleExecutable</key><string>${name}</string>`
    + `<key>CFBundleIdentifier</key><string>${identifier}</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>\n`
  await writeFiles(folder, { 'game.entitlements': granted })
  const app = join(folder, `${name}.app`)
  await writeFiles(join(app, 'Contents'), { ...FILES, 'Info.plist': plist, [`MacOS/${program}`]: Buffer.concat([macProgram(sizes), Buffer.from(after)]) })
  await chmod(join(app, 'Contents', 'MacOS', program), 0o755)
  return { app, program, identifier, entitlements: join(folder, 'game.entitlements') }
}

/** Read the two files of an app that a signature writes. */
async function signed(app: string, program = 'Race'): Promise<readonly [program: Buffer, files: string]> {
  return [await readFile(join(app, 'Contents', 'MacOS', program)), await readFile(join(app, 'Contents', '_CodeSignature', 'CodeResources'), 'utf8')]
}

describe('the signature of a Mac game\'s app', () => {
  it.skipIf(!onMac).each(GAMES)('is one that macOS accepts: %s', async (_what, options) => {
    const request = await makeApp(options)
    await signApp(request, going)
    await codesign('--verify', '--deep', '--strict', request.app)
  })

  it.skipIf(!sameBytes).each(GAMES)('is the one that codesign makes: %s', async (_what, options) => {
    const request = await makeApp(options)
    const apple = `${request.app}-by-apple.app`
    await cp(request.app, apple, { recursive: true })
    // codesign reads no property list whose lines end as on Windows.
    const plain = `${request.entitlements}.plist`
    await writeFile(plain, (await readFile(request.entitlements, 'utf8')).replaceAll('\r\n', '\n'))
    await codesign('--force', '--sign', '-', '--entitlements', plain, apple)
    await signApp(request, going)
    const [program, files] = await signed(request.app, request.program)
    const [theirProgram, theirFiles] = await signed(apple, request.program)
    expect(files).toBe(theirFiles)
    expect(program.equals(theirProgram)).toBe(true)
  })

  it('is the same on every system', async () => {
    const request = await makeApp(RECORDED)
    await signApp(request, going)
    // Those of codesign, with which the test above compares this app on a Mac with macOS 27.
    expect((await signed(request.app)).map(data => createHash('sha256').update(data).digest('hex').slice(0, 16))).toEqual(['7e54af621876bcb4', '0cea6977f06f3890'])
  })

  it('covers every file but the ones that macOS writes, and names it as a property list does', async () => {
    const request = await makeApp()
    await signApp(request, going)
    const [, files] = await signed(request.app)
    const names = [...files.slice(files.indexOf('<key>files2</key>'), files.indexOf('<key>rules</key>')).matchAll(/^\t{2}<key>(.+)<\/key>$/gmu)].map(([, name]) => name)
    expect(names).toEqual(['Resources/AppIcon.icns', 'Resources/UEMetadata/PrivacyInfo.xcprivacy', 'UE/Größe &amp; &lt;1&gt;.txt', 'UE/Race/.hidden', 'UE/Race/Content/Paks/game.pak'])
  })

  it('needs a program for Apple silicon with a place for it at the end', async () => {
    const refusal = { code: 'UNREAL_BUILD', message: 'The build\'s game program for Macs has no signature at its end that a new one could replace.' }
    await expect(signApp(await makeApp({ after: 'more' }), going)).rejects.toMatchObject(refusal)
    const other = await makeApp()
    await writeFile(join(other.app, 'Contents', 'MacOS', 'Race'), 'MZ, a program for Windows, whose first bytes say so')
    await expect(signApp(other, going)).rejects.toMatchObject(refusal)
    const cut = await makeApp()
    await truncate(join(cut.app, 'Contents', 'MacOS', 'Race'), 16_000)
    await expect(signApp(cut, going)).rejects.toMatchObject(refusal)
  })

  it.each([
    ['one that is not simply granted', SHIPPING.replace('<true/>', '<string>group</string>')],
    ['none', entitlements()],
  ])('refuses entitlements that it cannot write: %s', async (_what, granted) => {
    await expect(signApp(await makeApp({ granted }), going)).rejects.toMatchObject({
      code: 'UNREAL_BUILD', message: 'The build\'s entitlements for Mac games hold something else than names that are granted.',
    })
  })

  it('stops when it is cancelled', async () => {
    await expect(signApp(await makeApp(), AbortSignal.abort(new Error('never mind')))).rejects.toThrow('never mind')
  })
})
