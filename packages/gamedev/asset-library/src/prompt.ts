/**
 * What agents read about the Asset Library besides its tools' descriptions: the Session's system prompt section, which
 * exists only while the signed-in account may use the library, and the description and guide of the MCP provider.
 * @module @deepseek-ai/dsh-asset-library/src/prompt
 */

/** Name of the Session's system prompt section. */
export const PROMPT_SECTION = 'asset-library'

/** What the library is. */
const WHAT = 'game assets that other people made with WASD Engine: 3D models, animated 3D models, images, sound effects, and music. '
  + 'Any game may use them under WASD Engine\'s Terms, commercial ones too.'

/** When to look, what to take, and what to do when nothing fits. */
const WHEN = 'Before you download an asset from elsewhere, generate it, or build it, look for it here: one library_search for each asset '
  + 'you need, with other words for it. Look at the pictures, and take an asset only when it does the job and suits the game\'s art style. '
  + 'The search lists the closest assets even when none fits; then make the asset as you would without the library.'

/** What the page of an asset is for. */
const CLOSELY = 'library_asset shows one asset closely and names others that were made for the same game, for when several have to match.'

/** The credit that an asset may need. */
const CREDIT = 'An asset that names a credit, such as ACE Music, needs that credit wherever the game credits its music.'

/** The Session's system prompt section. */
export const SESSION_PROMPT = `# Asset Library
The library_* tools find ${WHAT} ${WHEN} ${CLOSELY} library_download saves one into the project. ${CREDIT}`

/** The provider's line in the MCP server's instructions. */
export const MCP_DESCRIPTION = 'Free assets of every kind, made by WASD Engine\'s users. Look here first.'

/** How connected agents use the library. */
export const MCP_INSTRUCTIONS = `The Asset Library holds ${WHAT} ${WHEN} ${CLOSELY} `
  + 'library_download saves one into the folder you pass as directory, an absolute path such as <game project>/assets/library. '
  + CREDIT
