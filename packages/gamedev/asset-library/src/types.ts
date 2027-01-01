/**
 * What the Asset Library's Remote sends and takes: the library's assets as searches list and pages show them, the
 * questions that a window asks, and the failures that it tells apart. Every text of an asset is one that the library's
 * own model or code wrote, never its maker's.
 * @module @deepseek-ai/dsh-asset-library/types
 */

/** What an asset is. */
export type LibraryKind = 'model' | 'animation' | 'image' | 'sound_effect' | 'music'

/**
 * How good an asset is: `featured` ones were picked by a person, `good` ones passed the library's checks, and `rough`
 * ones have a fault.
 */
export type LibraryShelf = 'featured' | 'good' | 'rough'

/** How capable an AI model is. */
export type LibraryKnownLevel = 'high' | 'middle' | 'basic'

/** How capable the AI model that made an asset is; `unknown` when nobody said so of the model. */
export type LibraryLevel = LibraryKnownLevel | 'unknown'

/** A fault that the library's checks found in an asset. */
export interface LibraryFault {
  /** The fault's name, such as `holes`. */
  readonly fault: string
  /** What it means, in a few words. */
  readonly says: string
}

/** The credit that has to stand beside an asset wherever it shows or plays, and in the game that uses it. */
export interface LibraryCredit {
  /** Who is credited, such as `ACE Music`. */
  readonly name: string
  /** The page that the credit links. */
  readonly url: string
  /** Id of the AI model that made the asset, by which a game's credits know it. */
  readonly model: string
}

/** What code measured of an asset's file; a value that does not apply to the asset is absent. */
export interface LibraryMeasures {
  /** Triangles that a 3D model draws. */
  readonly triangles?: number
  /** Parts that a 3D model draws them in, each of which a game can move by itself. */
  readonly parts?: number
  /** A 3D model's size along x, y (up), and z, in meters. */
  readonly size?: readonly number[]
  /** An image's width in pixels. */
  readonly width?: number
  /** An image's height in pixels. */
  readonly height?: number
  /** Audio channels of a sound or a piece of music. */
  readonly channels?: number
  /** How loud a sound or a piece of music is as a whole, in LUFS. */
  readonly loudness?: number
  /** Bones of a 3D model that has a skeleton. */
  readonly bones?: number
  /** Seconds that each clip of an animation takes. */
  readonly clips?: readonly number[]
  /** Seconds that a sound, a piece of music, or an animation takes. */
  readonly seconds?: number
  /** Whether an image is cut out, with nothing behind it. */
  readonly transparent?: boolean
  /** Whether a sound or an animation repeats without a seam. */
  readonly looping?: boolean
  /** Whether a texture repeats without a seam. */
  readonly tiling?: boolean
}

/** One asset as a search lists it. Its links work for an hour. */
export interface LibraryAsset {
  readonly id: string
  readonly kind: LibraryKind
  readonly title: string
  /** One sentence on what it is and what it looks or sounds like. */
  readonly summary: string
  readonly category: string
  /** How it is made, such as `low-poly`. */
  readonly styles: readonly string[]
  /** The worlds it fits, such as `fantasy`. */
  readonly themes: readonly string[]
  /** Its main colors by their names in the catalog, the one that it has most of first; none for what is heard. */
  readonly colors: readonly string[]
  readonly shelf: LibraryShelf
  readonly faults: readonly LibraryFault[]
  readonly level: LibraryLevel
  readonly measures: LibraryMeasures
  /** How often it was downloaded. */
  readonly downloads: number
  /** Link to its small picture; that of a sound or of music says how loud it is from its beginning to its end. */
  readonly picture?: string
  /** Link to the small animated picture of an animation. */
  readonly loop?: string
  readonly credit?: LibraryCredit
}

/** One asset as its own page shows it. */
export interface LibraryAssetPage extends LibraryAsset {
  /** What it is good for in a game. */
  readonly uses: readonly string[]
  /** Other words that find it. */
  readonly words: readonly string[]
  /** Link to the large picture of a 3D model or an animation, which shows it from several sides. */
  readonly largePicture?: string
  readonly file: LibraryFile
  /** Others that were made for the same game, the nearest to it first. */
  readonly set: readonly LibraryAsset[]
}

/** An asset's finished file. */
export interface LibraryFile {
  /** Link to the file, which works for an hour. */
  readonly url: string
  /** Its type by its name's extension, such as `glb`, `png`, `wav`, or `mp3`. */
  readonly type: string
  readonly bytes: number
}

/** What a search asks for. */
export interface LibraryQuery {
  /** The words as they were typed; empty to look around. */
  readonly text: string
  /** Only these kinds; empty for all. */
  readonly kinds: readonly LibraryKind[]
  /** Only this category of the catalog. */
  readonly category?: string
  /** Only assets in this style, such as `low-poly`, in whatever way each one writes it. */
  readonly style?: string
  /** Only assets that fit this world, such as `fantasy`. */
  readonly theme?: string
  /** Only assets with this main color of the catalog. */
  readonly color?: string
  /** Only assets that an AI model of this level made. */
  readonly level?: LibraryKnownLevel
  /** The lowest shelf that shows. */
  readonly shelf: LibraryShelf
  /** Words that searched along with the typed ones, as an earlier answer of the same search gave them. */
  readonly words?: readonly string[]
  /** Whether the site adds words to the typed ones that a fitting asset's description would hold, which takes a second or two. */
  readonly addWords?: boolean
  /** The search that this one continues, as its answer named it. */
  readonly searchId?: string
  /** Most assets of the answer, from 1 to 48. */
  readonly limit: number
  /** Assets to skip, for the pages after the first. */
  readonly offset: number
}

/** What a search found. */
export interface LibraryResults {
  readonly assets: readonly LibraryAsset[]
  /** How many assets it has in all. */
  readonly total: number
  /** The words that searched along with the typed ones. */
  readonly words: readonly string[]
  /** The search, for its second half and for a download of one of its results; absent for a look around. */
  readonly searchId?: string
}

/** One choice of the catalog: its id and its name in English. */
export interface LibraryChoice {
  readonly id: string
  readonly name: string
}

/** Categories that belong together. */
export interface LibraryCategoryGroup {
  /** The group's name in English, such as `Nature`. */
  readonly name: string
  /** The kinds that have assets in these categories. */
  readonly kinds: readonly LibraryKind[]
  /** The categories' names in English, by which a search asks for one. */
  readonly categories: readonly string[]
}

/** The styles or the themes that most assets of each kind have, by the alphabet, and those of all kinds under `all`. */
export type LibraryLabels = Readonly<Record<string, readonly string[]>>

/** What a client needs to offer the library's filters and its reports. */
export interface LibraryCatalog {
  readonly kinds: readonly LibraryKind[]
  readonly categories: readonly LibraryCategoryGroup[]
  readonly styles: LibraryLabels
  readonly themes: LibraryLabels
  /** The names of the colors by which a search finds assets, in display order. */
  readonly colors: readonly string[]
  /** The levels of AI models that the library has assets of, the best first. */
  readonly levels: readonly LibraryKnownLevel[]
  /** Why an asset can be reported. */
  readonly reasons: readonly LibraryChoice[]
}

/** Whether the signed-in account may use the library, and with what filters. */
export interface LibraryView {
  /** The catalog; null while no account is signed in, or while the library is not open to the account. */
  readonly catalog: LibraryCatalog | null
}

/** An asset that was added to a game project. */
export interface LibraryAddition {
  /** The file's path relative to the folder that the window named, `/`-separated. */
  readonly path: string
  /** Whether the same file was in place already. */
  readonly inPlace: boolean
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** No account is signed in, or its sign-in has expired. */
    'asset-library/signed-out': {}
    /** The library is not open to the account. */
    'asset-library/closed': {}
    /** The account reached the day's searches or downloads. */
    'asset-library/limit': {}
    /** The asset is not in the library any more. */
    'asset-library/gone': {}
    /** The site or its file storage could not be reached, or answered in an unexpected way. */
    'asset-library/unreachable': {}
    /** The asset's file could not be written into the project. */
    'asset-library/not-saved': {}
  }
}
