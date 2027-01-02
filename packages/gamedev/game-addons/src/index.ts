/**
 * Game add-ons: a curated catalog of Godot add-ons and Blender add-ons, WASD Engine's own and third-party ones, each
 * pinned to an archive and a SHA-256 or shipped in the catalog, and verified with WASD Engine's Godot and Blender,
 * offered through `game_addons`. The companion `game_create_human` tool prefers prepared local MetaHumans in Unreal
 * and uses MakeHuman for fallback and Godot, and `game_create_character` makes rigged characters of any other look from
 * drawings. The `game-addons` system prompt section lists every add-on that
 * agents may use under its category with a few words on its use, and the agent installs one when it decides that the
 * game needs it, without asking the user. Installing one unpacks it into the game project (Godot) or the shared Blender
 * add-on store, records it in the project's `.wasdengine/addons.json`, and makes its usage guide a skill of the
 * Sessions in that project; projects without it never list the guide. The tool also lists what a Godot add-on's scripts
 * declare, read from the source when it is asked for, and one call installs several add-ons or shows their guides or
 * lists, within the `batchChars` limit. The `gameAddons` Remote serves the Session
 * header's Add-ons dialog and the add-ons' pages on each part of a game, which name each add-on with its icon; the
 * dialog's switches write the `allowed` setting: an add-on that the user turned off there leaves
 * the prompt section, the searches, and the guides, and agents can no longer install it or enable it in Blender. Agents
 * connected through WASD Engine's MCP server get the same tool, whose search gives them the catalog's index, and the
 * guides that go with the add-ons, such as the order in which a 3D game's look is built, through its guide action. The
 * add-ons that most games with people need, MakeHuman and the animation libraries, belong to the set-up of WASD Engine's
 * tools (`toolSetup`), which downloads them before a game needs them.
 * @module @deepseek-ai/dsh-game-addons
 */
import { rm } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { Service, type Context, type Volatile } from '@deepseek-ai/cordis'
// Type-only: the Loader's `loader/volatile-update` event and `fiber.entry`, and `ctx.settings`.
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type {} from '@deepseek-ai/dsh-settings'
import z from '@deepseek-ai/schemastery'
// Type-only: `ctx.gameEngines` and its `game-engines/changed` event, which the set-up follows where a Host composes it.
import type {} from '@deepseek-ai/dsh-game-engines'
import type {} from '@deepseek-ai/dsh-game-mcp'
import type {} from '@deepseek-ai/dsh-skill'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type { Installation } from '@deepseek-ai/dsh-game-tool-setup'
import { ToolArgsError, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-working-directory'
import { registerVisualDefaults } from './visual-defaults.ts'
import { characterTool, sessionCharacters } from './character.ts'
import { loadCatalog, loadGuides } from './catalog.ts'
import { nodeDownloadHost } from './download.ts'
import { GameAddonError } from './errors.ts'
import { GameAddonManager, type ImportReport } from './manager.ts'
import { HUMAN_TOOL, humanTool } from './human.ts'
import { gameAddonMcpProvider } from './mcp.ts'
import { readProjectText } from './paths.ts'
import { addonProject, checkNewProjectFolder, NoGameProjectError } from './project.ts'
import { PROMPT_SECTION, sessionPrompt } from './prompt.ts'
import { addonSetup, setupAddons } from './setup.ts'
import { gameAddonSkillProvider } from './skills.ts'
import { gameAddonToolDefinition, SESSION_WORDING, TOOL_NAME, type GameAddonToolHost, type InstallProject } from './tools.ts'
import type { GameAddon, GameAddonAction, GameAddonReview, GameAddonHost, GameAddonsCatalogView, GameAddonsProjectView, GameAddonToolSetup } from './types.ts'

export type * from './types.ts'
export { GameAddonCatalogError, loadCatalog, parseGuide, searchCatalog } from './catalog.ts'
export { GameAddonError, type GameAddonErrorCode } from './errors.ts'
export { GameAddonManager, STORE_INDEX, STORE_MARKER } from './manager.ts'
export { GameAddonRecordError, readRecord, RECORD_FILE, STATE_DIR } from './record.ts'
export { NOTICES_FILE } from './notices.ts'
export { ProjectFile } from './project-file.ts'
export { ADDON_SKILL_RANK, SKILL_PROVIDER_NAME } from './skills.ts'
export { TOOL_NAME } from './tools.ts'

/** Plugin configuration. */
export interface Config {
  /** Absolute catalog folder: one folder per add-on with `addon.json` and `SKILL.md`. */
  catalogDir: string
  /** Absolute folder of the plugin's data: the archive cache under `archives/` and Blender asset packs under `blender-assets/`. */
  dataRoot: string
  /** Absolute folder of the Blender add-on store, which the Blender plugin's `addonStore` names too. */
  blenderStore: string
  /**
   * Absolute paths of the `SKILL.md` files of guides that go with the add-ons without being one's, such as the order in
   * which a 3D game's look is built with them: action guide shows each by the name in its frontmatter, and a search
   * without words and the plugin's guide for agents connected through the MCP server list each with its description.
   */
  guides: string[]
  /**
   * Longest wait in milliseconds of a run or an export for another one that is installing WASD Look into the same new
   * project and importing it. Keep it above the Godot plugin's `importTimeoutMs` and `memoryWaitMs` together, with time
   * for a free process slot.
   */
  prepareWaitMs: number
  /**
   * Most Unicode code points of a `game_addons` result that stays whole: a guide brings the `references/` files it
   * links, a search with filters alone describes its matches in full, and an add-on's list of what its scripts declare
   * shows every declaration, only within it. Keep it at the `thresholdChars` of the profile's tool-result pruner, which
   * trims a longer result once a Session's context fills. At least 1,024, so that a declaration list has room for
   * declarations beside its heading and closing lines, and a result of several add-ons for the sentence that names the
   * ones that did not fit.
   */
  resultChars: number
  /**
   * Most Unicode code points of a `game_addons` result that joins the guides or the lists of several add-ons, each
   * within `resultChars`; the add-ons that did not fit are named for the next call. At least `resultChars`. Keep it
   * below what the connected agents' harnesses save to a file instead of showing, such as Claude Code's 50,000
   * characters.
   */
  batchChars: number
  /**
   * Whether agents may use each catalog add-on, by id; an add-on without an entry is on. The Add-ons dialog's switches
   * write it while the app runs, and a change applies to the next model step and tool call.
   */
  allowed: Volatile<Readonly<Record<string, boolean>>>
}

/** The configuration as a profile writes it, before the Loader turns `allowed` into a reference. */
type ConfigInput = Partial<Omit<Config, 'allowed'>> & Pick<Config, 'catalogDir' | 'dataRoot' | 'blenderStore'> & {
  allowed?: Readonly<Record<string, boolean>>
}

/** The config field that the switches write. */
const ALLOWED_FIELD = 'allowed'

/** The tools of the set-up that consist of add-ons. */
const SETUP_TOOLS: readonly GameAddonToolSetup[] = ['makehuman', 'animations']

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** The curated game add-ons and their installation in game projects. */
    gameAddons: GameAddons
  }
}

/**
 * Owner of the add-on catalog, the `game_addons`, `game_create_human`, and `game_create_character` tools, the `game-addons`
 * system prompt section, the add-on guides' skill provider, the user's add-on switches, and the `gameAddons` Remote.
 */
export default class GameAddons extends TypertRemoteService {
  static inject = ['tools', 'systemPrompt', 'workingDirectory', 'skills', 'typert']
  static Config: z<ConfigInput, Config> = z.object({
    catalogDir: z.string().required(),
    dataRoot: z.string().required(),
    blenderStore: z.string().required(),
    guides: z.array(z.string().min(1)).default([]),
    prepareWaitMs: z.natural().min(1).default(2_400_000),
    resultChars: z.natural().min(1024).default(8192),
    batchChars: z.natural().min(1).default(40_000),
    allowed: z.dict(z.boolean()).default({}).volatile(),
  })

  private manager!: GameAddonManager
  /** Profile entry id whose `allowed` the switches write; undefined when the plugin runs without the Loader. */
  private readonly entryId: string | undefined
  /** Ends waits for the store's locks, and the store's refresh, when the plugin stops. */
  private readonly lifetime = new AbortController()
  /** Settles when the work begun so far in the store and the archive cache has settled; it never rejects. */
  private refreshing: Promise<void> = Promise.resolve()
  /** The installations that the set-up of WASD Engine's tools shows; empty without one. */
  private readonly setups = new Map<GameAddonToolSetup, Installation>()

  /**
   * @param ctx - plugin context; the tool, provider, and Remote live as long as it.
   * @param config - validated configuration.
   * @throws Error when a folder is not absolute, and when `batchChars` is below `resultChars`.
   */
  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'gameAddons', { namespace: 'gameAddons' })
    for (const key of ['catalogDir', 'dataRoot', 'blenderStore'] as const) {
      if (!isAbsolute(config[key])) throw new Error(`Game add-ons plugin: ${key} must be an absolute path, got ${JSON.stringify(config[key])}.`)
    }
    if (config.batchChars < config.resultChars) {
      throw new Error(`Game add-ons plugin: batchChars (${String(config.batchChars)}) must be at least resultChars (${String(config.resultChars)}), since a result that joins several add-ons holds one whole result each.`)
    }
    this.entryId = ctx.fiber.entry?.options.id
    // Disposal waits for the store's refresh, so that no download or copy writes into the store once it settled.
    ctx.effect(() => async () => {
      this.lifetime.abort(new Error('The game add-ons plugin stopped.'))
      await this.refreshing
    }, 'game-addons: lifetime')
  }

  /** Load the catalog, so an invalid one stops the plugin, then register the tool, the prompt section, and the guides. */
  protected async [Service.init](): Promise<void> {
    const ctx = this.ctx
    const catalog = await loadCatalog(this.config.catalogDir)
    const guides = await loadGuides(this.config.guides, catalog)
    let invalidate: (() => void) | undefined
    this.manager = new GameAddonManager({
      catalog,
      downloads: { cacheDir: join(this.config.dataRoot, 'archives'), host: nodeDownloadHost },
      blenderStore: this.config.blenderStore,
      assetsDir: join(this.config.dataRoot, 'blender-assets'),
      importProject: (projectDir, signal) => this.importProject(projectDir, signal),
      now: () => new Date(),
      changed: () => { invalidate?.() },
      allowed: id => this.config.allowed.get()[id] !== false,
      needed: (addon, signal) => { this.beginSetup(addon, signal) },
    })
    registerVisualDefaults(ctx, this.manager, this.config.prepareWaitMs)
    this.warnUnknownSwitches()
    // Every start writes the index and the setup script copies anew, which also replaces an index that an earlier
    // version wrote with catalog paths that Blender workers cannot read.
    await this.manager.writeStoreIndex(this.lifetime.signal)
    this.refreshing = this.manager.removeAbandonedDownloads().catch((error: unknown) => {
      this.ctx.logger.warn(`game-addons: what earlier runs left of downloads in the archive cache could not be deleted: ${error instanceof Error ? error.message : String(error)}`)
    })
    this.refreshStore()
    this.setUpAddons()
    const host: GameAddonToolHost = {
      manager: this.manager,
      guides,
      resultChars: this.config.resultChars,
      batchChars: this.config.batchChars,
      ...this.projects(async (requested, exec) => await this.base(requested, exec)),
    }
    ctx.tools.register(gameAddonToolDefinition(host, SESSION_WORDING))
    ctx.tools.register(humanTool(ctx, host, false))
    // A character is made from drawings, so its tool comes and goes with the images that the user can turn off.
    ctx.inject(['gameImages', 'tools'], (inner) => { inner.tools.register(characterTool(ctx, host, sessionCharacters(ctx))) })
    // The Godot games section's slot. The text changes only with the shipped catalog and the user's switches, so it
    // stays in the cached prefix between switch changes.
    ctx.systemPrompt.section({ name: PROMPT_SECTION, order: ctx.systemPrompt.getSectionOrder('TOOL_COMPUTER_USE'), text: () => sessionPrompt(this.manager.allowedEntries()), interpolate: false })
    ctx.skills.registerProvider((control) => {
      invalidate = control.invalidate
      return gameAddonSkillProvider(
        this.manager, (cwd, signal) => this.projectIn(cwd, signal ?? AbortSignal.timeout(30_000)), control,
      ).provider
    })
    // A switch change reaches the guides, the Blender workers' index, and the set-up, which leaves out an add-on that is
    // off, and an add-on turned back on gets the catalog's version in the store; the prompt section reads the switches
    // itself.
    ctx.on('loader/volatile-update', (paths) => {
      if (!paths.some(path => path[0] === ALLOWED_FIELD)) return
      this.warnUnknownSwitches()
      invalidate?.()
      for (const installation of this.setups.values()) installation.refresh()
      this.manager.writeStoreIndex(this.lifetime.signal).catch((error: unknown) => {
        if (this.lifetime.signal.aborted) return
        ctx.logger.warn(`game-addons: the Blender add-on index could not follow the switches: ${error instanceof Error ? error.message : String(error)}`)
      })
      this.refreshStore()
    })
    // Agents connected through WASD Engine's MCP server get the same tools.
    ctx.inject(['gameMcp'], (inner) => {
      const mcpHost: GameAddonToolHost = {
        manager: this.manager,
        guides,
        resultChars: this.config.resultChars,
        batchChars: this.config.batchChars,
        ...this.projects((requested) => {
          if (requested !== undefined && isAbsolute(requested)) return Promise.resolve(requested)
          return Promise.reject(new ToolArgsError(['pass project as the absolute folder that holds project.godot or a .uproject file.']))
        }),
      }
      inner.effect(() => inner.gameMcp.provide(gameAddonMcpProvider(mcpHost, inner)), 'game-addons: game MCP tools')
    })
  }

  /**
   * Offer the add-ons that belong to the set-up of WASD Engine's tools to it. The add-ons of Godot count only while
   * agents get Godot's tools, so a choice of Unreal Engine alone downloads none of them; the set-up looks again when the
   * choice changes.
   */
  private setUpAddons(): void {
    const choiceChanged = (): void => {
      for (const installation of this.setups.values()) installation.refresh()
    }
    this.ctx.on('game-engines/changed', choiceChanged)
    // The choice comes and goes with its plugin, without which agents get the Godot tools.
    this.ctx.on('internal/service', (name) => { if (name === 'gameEngines') choiceChanged() })
    const hostUsed = (host: GameAddonHost): boolean => host !== 'godot' || (this.ctx.get('gameEngines')?.offers('godot') ?? true)
    this.ctx.inject(['toolSetup'], (inner) => {
      for (const id of SETUP_TOOLS) {
        const naming = setupAddons(this.manager, id).map(addon => addon.id)
        inner.effect(() => {
          const installation = inner.toolSetup.installation(addonSetup(this.manager, id, hostUsed))
          this.setups.set(id, installation)
          const calls = [{ prefix: TOOL_NAME, naming }, ...id === 'makehuman' ? [{ prefix: HUMAN_TOOL }] : []]
          const withdraw = inner.toolSetup.provide({ id, installation, calls })
          return async () => {
            withdraw()
            this.setups.delete(id)
            await installation.dispose()
          }
        }, `game-addons: tool set-up of ${id}`)
      }
    })
  }

  /** Let the set-up install the archives that an installation needs, which then shares their download, and show it. */
  private beginSetup(addon: GameAddon, signal: AbortSignal): void {
    if (addon.toolSetup === undefined) return
    this.setups.get(addon.toolSetup)?.install(signal).catch((error: unknown) => {
      // The installation that needs the archives reports why they did not arrive, and its own end.
      void error
    })
  }

  /**
   * Bring the Blender store's folders that an earlier catalog filled up to this catalog in the background, so that a
   * download neither delays nor fails the start; a folder that could not follow keeps its earlier version, for the
   * next start or installation, and the log names it.
   */
  private refreshStore(): void {
    const refresh = this.manager.refreshStore(this.lifetime.signal).then((failures) => {
      for (const { addon, error } of failures) {
        this.ctx.logger.warn(`game-addons: the Blender add-on store keeps an earlier version of ${addon.title}, which could not be `
          + `updated to ${addon.version}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }, (error: unknown) => {
      if (this.lifetime.signal.aborted) return
      this.ctx.logger.warn(`game-addons: the Blender add-on store could not follow the catalog: ${error instanceof Error ? error.message : String(error)}`)
    })
    this.refreshing = Promise.all([this.refreshing, refresh]).then(() => undefined)
  }

  /**
   * The catalog add-ons that agents may use, in catalog order, for plugins that name them to the model, such as the
   * graphics review; read it for each use, since the user's switches change it. The service is reachable only once its
   * catalog loaded.
   * @returns the entries that the user has not turned off.
   */
  allowedEntries(): readonly GameAddon[] {
    return this.manager.allowedEntries()
  }

  /**
   * The catalog with whether agents may use each add-on and, when the folder holds a game project, each add-on's
   * presence there, for the Add-ons dialog.
   * @param directory - absolute folder: the project folder or a folder up to three levels above it.
   * @param signal - cancellation.
   * @returns the project folder when there is one, every catalog add-on, and their icons.
   * @throws Error when the folder is not an absolute path.
   */
  @Remote
  async project(directory: string, signal: AbortSignal): Promise<GameAddonsProjectView> {
    if (!isAbsolute(directory)) throw new Error('directory must be an absolute path.')
    const projectDir = await this.projectIn(directory, signal)
    return {
      ...projectDir === undefined ? {} : { projectDir },
      addons: await this.manager.views(projectDir),
      icons: this.manager.catalog.icons,
    }
  }

  /** A review targets exactly the folder shown by the project view, never a newly discovered child. */
  private async reviewProject(directory: string, id: string, action: string, signal: AbortSignal): Promise<string> {
    if (!isAbsolute(directory) || (action !== 'install' && action !== 'remove') || this.manager.entry(id).host !== 'godot') {
      throw new RemoteError('game-addons/invalid-review', 'Choose a Godot add-on and a project to review.', {})
    }
    return await addonProject(directory, directory, signal)
  }

  /**
   * Preview the current folder against a proposed replacement or removal for the project owner.
   * @param directory - absolute project directory shown by the Add-ons dialog.
   * @param id - catalog id.
   * @param action - the operation to review.
   * @param signal - cancellation.
   * @returns changed files and an identifier valid only for this comparison.
   */
  @Remote
  async review(directory: string, id: string, action: GameAddonAction, signal: AbortSignal): Promise<GameAddonReview> {
    const folder = await this.reviewProject(directory, id, action, signal)
    return await this.manager.review(folder, id, action, signal)
  }

  /**
   * Apply the owner's decision after checking the proposed and current copies again under the project lock.
   * @param directory - absolute project directory shown by the Add-ons dialog.
   * @param id - catalog id.
   * @param action - operation the owner selected.
   * @param fingerprint - the comparison the owner reviewed.
   * @param signal - cancellation before committing the change.
   * @returns the backup location and any import issues.
   */
  @Remote
  async applyReview(directory: string, id: string, action: GameAddonAction, fingerprint: string, signal: AbortSignal): Promise<string[]> {
    const folder = await this.reviewProject(directory, id, action, signal)
    if (!/^[a-f0-9]{64}$/u.test(fingerprint)) {
      throw new RemoteError('game-addons/invalid-review', 'Review the files again before applying this change.', {})
    }
    if (action === 'remove') {
      const result = await this.manager.remove(folder, id, signal, fingerprint)
      const notes = result.backup === undefined ? [] : [result.backup]
      if (result.references.length > 0) notes.push(`Still referenced by ${result.references.join(', ')}.`)
      if (result.kept !== undefined) notes.push(`Kept your project settings for ${result.kept.join(', ')}.`)
      return notes
    }
    const result = await this.manager.install(folder, id, { replace: true, reviewed: { id, fingerprint } }, signal)
    return [...result.notes, ...result.importIssues]
  }

  /**
   * The catalog with whether agents may use each add-on, without a project, for the add-ons' pages on each part of a
   * game, which name the add-ons that do each part's work.
   * @returns every catalog add-on and their icons.
   */
  @Remote
  async catalog(): Promise<GameAddonsCatalogView> {
    return { addons: await this.manager.views(undefined), icons: this.manager.catalog.icons }
  }

  /**
   * Turn an add-on on or off for agents, the Session's and connected ones, as the Add-ons dialog's switch asks. The
   * choice is saved in the `allowed` setting of the plugin's profile entry and applies without a restart, to every
   * project.
   * @param id - catalog id.
   * @param allowed - whether agents may use the add-on.
   * @returns once the setting is saved and applied.
   * @throws {RemoteError} `game-addons/unknown-addon` for an id the catalog does not have, and
   *   `game-addons/settings-unavailable` when the Host runs no Settings service or the plugin has no profile entry.
   */
  @Remote
  async setAllowed(id: string, allowed: boolean): Promise<void> {
    if (this.manager.catalog.get(id) === undefined) {
      throw new RemoteError('game-addons/unknown-addon', `No catalog add-on has the id ${JSON.stringify(id)}.`, { id })
    }
    const settings = this.ctx.get('settings')
    if (settings === undefined || this.entryId === undefined) {
      throw new RemoteError('game-addons/settings-unavailable', 'Add-on switches need the Settings service and a profile entry.', {})
    }
    await settings.mutate(this.entryId, [{ op: 'set', path: [ALLOWED_FIELD, id], value: allowed }])
  }

  /** The nearest game project of a folder, or undefined when there is none or that folder holds several. */
  private async projectIn(directory: string, signal: AbortSignal): Promise<string | undefined> {
    try {
      return await addonProject(directory, undefined, signal)
    } catch (error) {
      // The switches apply to every project, so a folder without one shows them without presence.
      if (error instanceof GameAddonError && error.code === 'GAME_ADDON_PROJECT_NOT_FOUND') return undefined
      throw error
    }
  }

  /** Report switches that name no catalog add-on, such as one of an add-on that a later catalog dropped. */
  private warnUnknownSwitches(): void {
    const unknown = Object.keys(this.config.allowed.get()).filter(id => this.manager.catalog.get(id) === undefined)
    if (unknown.length === 0) return
    this.ctx.logger.warn(`game-addons: ${ALLOWED_FIELD} names ${unknown.join(', ')}, which the catalog does not have; those switches change nothing.`)
  }

  /** Import a project with the Godot plugin's runtime, when the plugin is loaded. */
  private async importProject(projectDir: string, signal: AbortSignal): Promise<ImportReport | undefined> {
    const godot = this.ctx.get('godot')
    if (godot === undefined) return undefined
    const report = await godot.importProject(projectDir, signal)
    return report === undefined ? undefined : { issues: report.issues.map(issue => issue.file === undefined ? issue.message : `${issue.file}${issue.line === undefined ? '' : `:${issue.line}`}: ${issue.message}`) }
  }

  /**
   * How one surface's calls find their game project, and start a Godot project for a game that has none yet.
   * @param base - the folder that a call's relative paths start from.
   * @returns the two operations of the tool's host.
   */
  private projects(
    base: (requested: string | undefined, exec: ToolRunContext) => Promise<string>,
  ): Pick<GameAddonToolHost, 'project' | 'installProject'> {
    const project = async (requested: string | undefined, exec: ToolRunContext): Promise<string> =>
      await addonProject(await base(requested, exec), requested, exec.signal)
    return {
      project,
      installProject: async (requested, ids, exec) => {
        try {
          return { dir: await project(requested, exec) }
        } catch (error) {
          if (!(error instanceof NoGameProjectError) || !this.meansGodot(ids)) throw error
          return await this.startProject(error, exec.signal)
        }
      },
    }
  }

  /**
   * Whether the add-ons of an installation tell that a game without a project is a Godot game: one of them is a Godot
   * add-on, or agents do not get Unreal's tools.
   */
  private meansGodot(ids: readonly string[]): boolean {
    const engines = this.ctx.get('gameEngines')
    // The choice comes and goes with its plugin, without which agents get the Godot tools.
    if (engines === undefined) return true
    return engines.offers('godot') && (!engines.offers('unreal') || ids.some(id => this.manager.catalog.get(id)?.host === 'godot'))
  }

  /** Start a Godot project in the folder where a call found none, unless the Host has no Godot plugin. */
  private async startProject(missing: NoGameProjectError, signal: AbortSignal): Promise<InstallProject> {
    const godot = this.ctx.get('godot')
    if (godot === undefined) throw missing
    const dir = missing.folder
    await checkNewProjectFolder(dir, signal)
    const started = await godot.createProject(dir)
    // Another call started the project meanwhile.
    if (started === undefined) return { dir }
    return {
      dir,
      started: {
        settings: started.settings,
        withdraw: async () => {
          if (await readProjectText(dir, 'project.godot') === started.text) await rm(join(dir, 'project.godot'))
        },
      },
    }
  }

  /** The folder a call's relative paths start from: none for an absolute path, else the Session's working directory. */
  private async base(requested: string | undefined, exec: ToolRunContext): Promise<string> {
    if (requested !== undefined && isAbsolute(requested)) return resolve(requested)
    if (exec.agent === undefined) throw new ToolArgsError(['pass project as an absolute path.'])
    return await this.ctx.workingDirectory.ensure(exec.agent, exec.signal)
  }
}
