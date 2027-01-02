/**
 * Helpers for the plugins that offer game tools through this server: the offer of tools that the user can turn off, the
 * account's access to the gateway, the arguments that a call gives in another form than the tool declares, the files a
 * call names and writes, the hold a call takes on a file before it pays for it, the relative paths of a call, what a call
 * for a set or a single file asks for, the parts of a tool result, the tools a connected agent calls with a game
 * project's folder, what the plugins that download from an asset library share, the checked downloads of game engines and
 * tools, the runner of a set of paid generations, and the numbered sheets of pictures with the files that keep a game
 * project's sheets folder out of the game and out of git. The kit imports only Node built-ins and types, so a plugin that
 * imports it bundles it without this plugin's server, which `tests/kit.spec.ts` checks.
 * @module @deepseek-ai/dsh-game-mcp/kit
 */
export {
  accountAccess, ATTACHED_IMAGE_SCHEMA, checkedInteger, clamp, folderRows, gatewayOrigin, isNetworkPath, kilobytes, modelSeesImages,
  namedFileSize, pathFolder, pathName, pathWithin, readBounded, replaceableFile, stateChanges, statOf, textBlocks, windowPath, writeWhole,
  type GatewayAccess,
} from './plugin-kit.ts'
export { offerTools, type ToolOffer } from './offer.ts'
export { asDeclared, OUTPUT_PATH_NAMES, takesOtherForms, type ArgumentNames, type OtherNames } from './given-arguments.ts'
export { callFolder, PROJECT_PARAMETER, projectMcpTool, type CallFolders, type ResultImage } from './project-tools.ts'
export {
  absolutePaths, projectFolder, projectPaths, sessionFiles, startsItself, unresolvedPathsText, type AbsolutePathArguments,
  type PathArguments,
} from './path-arguments.ts'
export {
  setCallFile, setCallFileName, setCallNames, setCallPaths, setCallRequest, withoutEmpty, type SetCallArguments, type SetCallRequest,
} from './set-call.ts'
export { releaseAll, reserveNewFile, reservePath, type Reservation } from './reserve.ts'
export {
  AssetLibraryClient, AssetLibraryHttp, AssetLibraryRequestError, connectedLibraryTools, downloadFolders, LIBRARY_ARGUMENT_NAMES, saveBody,
  savedCounts, sessionPreviews, shownPreview, writeAssetFiles, WRITTEN_FILES_SCHEMA,
  type AssetFileStatus, type AssetFileWrite, type AssetLibraryClientOptions, type AssetLibraryHttpOptions, type ConnectedDownload,
  type PreviewImage, type PreviewMediaType, type PreviewStore, type PreviewSurface, type ShownPreview, type WrittenAssetFile,
} from './asset-library.ts'
export {
  downloadFile, downloadKept, downloadManifest, isDownloadUrl, isOlderVersion, isUnused, keepMarkedUsed, markUsed,
  MOVE_LOCK_WAIT_MS, nodeDownloadHost, removeAbandonedParts, removeOldDownloads, removeUnneeded, renameHeld, WRONG_FILE_ADVICE,
  type CheckedRequest, type DownloadHost, type SizedRequest,
} from './download.ts'
export {
  createLimiter, fetchFailureText, gatewayStatusFailure, requestNeverSent, retryAfterSeconds, runSet,
  type GatewayPauses, type NotStartedReason, type RunSetOptions, type SetFailure, type SetLimiter, type SetOutcome, type SetRun,
} from './run-set.ts'
export {
  cellOrigin, cellPlacements, checkerboard, drawLabel, drawSheet, fitInto, markSheetsFolder, SHEET_GAP, sheetGrid, SHEETS_GITIGNORE,
  type CellOptions, type DrawnSheet, type DrawSheetOptions, type Fit, type NotDrawnCell, type Placement, type RawPicture,
  type SheetCell, type SheetColor, type SheetGrid, type SheetGridOptions, type SheetImage, type SheetLimits, type SheetSharp,
  type SmallCopies,
} from './sheet.ts'
