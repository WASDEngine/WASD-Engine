/**
 * What feedback and failure messages lose before they leave this computer: the user's home folder, which becomes `~`; the
 * user's account name, and the name of any account whose home folder a path names, which become `<user>`; email addresses,
 * which become `<email>`; and keys, tokens, passwords, and other strings that look like secrets, which become
 * `<redacted>`. Names are found in each spelling a message may have: as they are, percent-encoded as in a web address,
 * escaped as in JSON or a shell, as bytes in Python's and Git's notation, shortened by Windows, and with dashes, as agents
 * name their folders after a path. Every pattern takes time in proportion to the text's length, whatever the text repeats.
 * @module @deepseek-ai/dsh-agent-feedback/src/scrub
 */

/** What identifies the user on this computer. */
export interface UserTraces {
  /** The home folder, such as `/Users/ada` or `C:\Users\ada`, and its {@link shortHome}; empty for none. */
  readonly homes: readonly string[]
  /** The account name, such as `ada`; empty for none. */
  readonly userName: string
}

/**
 * Account names that name nobody, which stay in feedback since replacing them would garble ordinary words, and the names
 * of the folders beside the accounts' that all accounts share.
 */
const GENERIC_NAMES: ReadonlySet<string> = new Set([
  'admin', 'administrator', 'default', 'dev', 'developer', 'guest', 'owner', 'public', 'root', 'shared', 'test', 'ubuntu', 'user',
])

/** A separator of a path, also percent-encoded. */
const SEPARATOR = String.raw`(?:[\\/]|%2[Ff]|%5[Cc])`

/** What ends a path segment, after which a home folder's path is complete: also a percent escape and a sentence's end. */
const PATH_END = String.raw`(?=$|[\\/\s"'` + '`' + String.raw`()[\]{},;:<>|&?#!=*%]|\.(?![\p{L}\p{N}_]))`

/**
 * A place after an escaped line break or tab. In a path on a drive, `\n`, `\r`, and `\t` are a separator and the first
 * letter of a name, as long as the path's first separator has as many backslashes.
 */
const AFTER_BREAK = [
  String.raw`(?<=\\[nrt])`,
  String.raw`(?<!(?<![\p{L}\p{N}_])[A-Za-z]:(?:\k<separator>(?!\\)[^\s"'<>|*?:]{0,260})?(?<!\\)(?<separator>\\+)[nrt])`,
].join('')

/** Where a word starts, also after a percent escape, an escaped ASCII character, and an escaped line break or tab. */
const WORD_START = String.raw`(?:(?<![\p{L}\p{N}_])|(?<=%[0-9A-Fa-f]{2}|\\u00[0-7][0-9A-Fa-f])|${AFTER_BREAK})`

/** A character beyond ASCII as the escaped bytes of its UTF-8 form: `\xc3\xa9`, as Python writes it, or `\303\251`, as Git does. */
const ESCAPED_BYTES = [
  String.raw`\\{1,4}x[c-fC-F][0-9A-Fa-f](?:\\{1,4}x[89ABab][0-9A-Fa-f]){1,3}`,
  String.raw`\\{1,4}3[0-7]{2}(?:\\{1,4}2[0-7]{2}){1,3}`,
].join('|')

/** Keys and tokens whose form names them, most specific first. */
const SECRET_FORMS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gu,
  /\beyJ(?:[A-Za-z0-9_]|-(?!eyJ)){8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/gu,
  /\b(?:sk|pk|rk)-(?:[A-Za-z0-9]+-)*[A-Za-z0-9_-]{16,}/gu,
  /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{10,}/gu,
  /\bgh[opsur]_[A-Za-z0-9]{20,}/gu,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/gu,
  /\bglpat-[A-Za-z0-9_-]{20,}/gu,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/gu,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/gu,
  /\bAIza[0-9A-Za-z_-]{30,}/gu,
  /\bya29\.[0-9A-Za-z_-]{20,}/gu,
]

/** The credentials of an HTTP authorization scheme, such as `Bearer ...`. */
const SCHEME_SECRET = /\b(bearer|basic)(\s+)([\w.~+/=-]{12,})/giu

/** Names of secrets whose value follows them in `name=value` or `"name": "value"` form. */
const SECRET_NAMES = [
  'api[_-]?key', 'access[_-]?key', 'secret[_-]?key', 'client[_-]?secret', 'access[_-]?token', 'refresh[_-]?token', 'auth[_-]?token',
  'token', 'secret', 'password', 'passwd', 'pwd',
].join('|')

/**
 * The quote, as group 2, that starts the value after a secret's name and `:` or `=`. One that ends a text whose last word is
 * the name, as in `"token=": not set`, starts none.
 */
const VALUE_QUOTE = String.raw`(\\*(["']))(?:${[
  // The name has quotes of its own.
  String.raw`(?<=["']\s*(?:[:=]|%3[ad])\s*\2)`,
  // No quote of its kind stands before it on the line.
  String.raw`(?<!\3[^\n]{0,120}\2)`,
  // Neither a space nor a mark that follows a closed quote comes next.
  String.raw`(?![\s.,:;?!)\]}>+&|/])`,
  // Another one ends the value before any space.
  String.raw`(?=(?:(?!\2)(?:\\\S|[^\\\s])){6,}\2)`,
].join('|')})`

/**
 * A name of a secret, also as the end of a longer name, followed by `:` or `=` and its value, such as `api_key=...`,
 * `DB_PASSWORD=...`, or `"password": "..."`, also with escaped quotes or percent-encoded. A value in quotes ends at the
 * closing one or with its line.
 */
const NAMED_SECRET = new RegExp([
  String.raw`((?:${SECRET_NAMES})(?:\\*["']|%22)?\s*(?:[:=]|%3[ad])\s*)`,
  String.raw`(?:${VALUE_QUOTE}(?:(?!\2)(?:\\.|[^\\\n])){6,}|[^\s"',;]{5,}[^\s"',;\\])`,
].join(''), 'giu')

/** The user and password of a web address, before its host. `res://`, `user://`, and `uid://` start Godot's paths. */
const URL_USER = /(?<!\b(?:res|user|uid))(:(?:\\*\/){2})[^\s/?#"'<>\\]+@/gu

/** The user and password of a percent-encoded web address, as one in another address's query is. */
const ENCODED_URL_USER = /(?<!\b(?:res|user|uid))(%3[Aa](?:%2[Ff]|\/){2})(?:(?!%(?:2[Ff]|3[Ff]|23))[^\s/?#"'<>\\&])+%40/gu

/**
 * An email address, in any script and also percent-encoded or escaped. A version, as in `left-pad@1.3.0`, and a picture's
 * scale, as in `icon@2x.png`, are no host names.
 */
const EMAIL = new RegExp([
  String.raw`(?<!%[0-9A-Fa-f]?)(?:[\p{L}\p{M}\p{N}._+-]|%(?:2[Bb]|[89A-Fa-f][0-9A-Fa-f])|\\{1,4}u[0-9A-Fa-f]{4}|${ESCAPED_BYTES}){1,64}(?:@|%40)`,
  String.raw`(?!\d+(?:\.\d|x\.))(?:[\p{L}\p{M}\p{N}-]+\.)+(?:[A-Za-z]{2,}|(?:(?![A-Za-z])[\p{L}\p{M}]){2,})`,
].join(''), 'gu')

/** A run of 32 hexadecimal digits or more, also where other letters, `0x`, or `NAME=` adjoin it. */
const HEX_RUN = /(?<![0-9a-f])[0-9a-f]{32,}(?![0-9a-f])/giu

/** A run of letters, digits, and the characters of encoded keys, long enough to be one. */
const LONG_RUN = /[A-Za-z0-9+/=_-]{24,}/gu

/** A run that is a name, `=`, and a value of at least 16 characters, such as `SIGNING_KEY=...`. */
const NAMED_RUN = /^([^=]+=)([^=].{15,})$/u

/**
 * A character of an account's name, also percent-encoded or escaped, or the `<user>` that stands for the user's name in it;
 * one that ends a path is none.
 */
const ACCOUNT_CHARACTER = `(?:${[
  '<user>',
  String.raw`[^\s\\/"'` + '`' + String.raw`()[\]{}<>|,;:*?=&#$%]|'(?=\p{L})`,
  String.raw`%(?:2[07Bb]|40|7[Ee]|[89A-Fa-f][0-9A-Fa-f])|\\{1,4}u[0-9A-Fa-f]{4}`,
  ESCAPED_BYTES,
].join('|')})`

/** A word of an account's name. */
const ACCOUNT_WORD = `${ACCOUNT_CHARACTER}{1,64}`

/**
 * A `Users` or `home` folder, the first word of a folder's name in it, and the words after it that may belong to the name:
 * those after a space that a shell's backslashes escape, those before which the path goes on, and one that a quote ends.
 */
const ACCOUNT_FOLDER = new RegExp([
  String.raw`(${SEPARATOR}(?:Users|users|USERS|home)${SEPARATOR}+)(${ACCOUNT_WORD})`,
  String.raw`((?:\\{1,4} ${ACCOUNT_WORD}){1,3}|(?: ${ACCOUNT_WORD}){1,3}(?=${SEPARATOR})| ${ACCOUNT_WORD}(?=["']))?`,
].join(''), 'gu')

/** What stands before a path that starts with a separator: none of a path's own characters, or an escaped line break. */
const BEFORE_PATH = String.raw`(?:^|[^\p{L}\p{N}_.~:$%*@#)\]}>\\/-]|\\[nrt])`

/**
 * A path that ends with a `Users` or `home` folder at the root of a disk, which holds home folders: on a drive, after `:`
 * in a list, at a path's start, on a drive as Git Bash and WSL write it, on another computer, in a `file:` address, on a
 * volume of macOS, and after three `../` or more, as Unreal Engine writes a path from its own folder. Elsewhere, as in
 * `res://home/`, `/Game/Users/`, or a web address, such a folder is a project's.
 */
const HOMES_AT_ROOT = new RegExp(String.raw`(?:${[
  String.raw`${WORD_START}[A-Za-z]:[\\/]+(?:Users|users|USERS)`,
  String.raw`:[\\/](?:Users|home)`,
  String.raw`${BEFORE_PATH}(?:[\\/]+(?:(?:mnt|cygdrive)[\\/]+)?[A-Za-z]|[\\/]{2,}[^\\/\s]+(?:[\\/]+[^\\/\s]+)?)?[\\/]+(?:Users|home)`,
  String.raw`(?:\bfile:|[\\/]Volumes[\\/]+[^\\/]+)[\\/]+(?:Users|home)`,
  String.raw`(?:^|[^\p{L}\p{N}_.~\\/-])(?:\.\.[\\/]+){3,}(?:Users|home)`,
].join('|')})[\\/]+$`, 'u')

/** A path that {@link HOMES_AT_ROOT} finds on macOS or Linux, where no account's name has a space. */
const HOMES_WITHOUT_SPACES = new RegExp(String.raw`(?:${BEFORE_PATH}|(?<!(?<![\p{L}\p{N}_])[A-Za-z]):|\bfile:)/+(?:Users|home)/+$`, 'u')

/**
 * A folder an agent named after a path in a `Users` or `home` folder, such as `-Users-ada-Games`, also with the `<user>` that
 * stands for the user's name. Where the account's name ends in it does not show.
 */
const DASHED_ACCOUNT = new RegExp(
  String.raw`(?<=${SEPARATOR})((?:[A-Za-z]-{1,2}Users|-(?:Users|home))-+)((?:<user>|[A-Za-z0-9])+)(?:<user>|[A-Za-z0-9-])*`,
  'gu',
)

/** A folder's name as Windows shortens it for programs that read eight characters, such as `ADALOV~1` or `ADA~1.LOV`. */
const SHORT_NAME = /^[^~]{1,6}~\d{1,6}(?:\.[^.]{1,3})?$/u

/**
 * Whether a long run of letters and digits looks like a key or a token rather than a word or an identifier: digits and
 * letters that change kind on most characters, as random text does.
 * @param run - the run.
 * @returns true for a secret-like run.
 */
function secretLike(run: string): boolean {
  if (!/[0-9]/u.test(run) || !/[A-Za-z]/u.test(run)) return false
  const kind = (character: string): number => /[0-9]/u.test(character) ? 0 : /[a-z]/u.test(character) ? 1 : /[A-Z]/u.test(character) ? 2 : 3
  let changes = 0
  for (let index = 1; index < run.length; index++) {
    if (kind(run.charAt(index)) !== kind(run.charAt(index - 1))) changes++
  }
  return changes / (run.length - 1) >= 0.45
}

/**
 * A long run without its secret: the value of a `NAME=value` run when the value looks like a secret, so that the name
 * stays and does not dilute the test, else the whole run when it looks like one.
 * @param run - the run.
 * @returns the run, with `<redacted>` in place of what looks like a secret.
 */
function scrubRun(run: string): string {
  const named = NAMED_RUN.exec(run)
  if (named !== null && secretLike(named[2] as string)) return `${named[1] as string}<redacted>`
  return secretLike(run) ? '<redacted>' : run
}

/**
 * The home folder in the short form in which Windows may write the temporary folder's path.
 * @param home - the home folder, such as `C:\Users\Ada Lovelace`.
 * @param temporary - the temporary folder, such as `C:\Users\ADALOV~1\AppData\Local\Temp`.
 * @returns the short form, such as `C:\Users\ADALOV~1`; empty when the temporary folder's path has none.
 */
export function shortHome(home: string, temporary: string): string {
  const folders = home.split('\\')
  const short = temporary.split('\\').slice(0, folders.length)
  const sameFolder = short.length === folders.length
    && short.every((folder, index) => SHORT_NAME.test(folder) || folder.toLowerCase() === folders[index]?.toLowerCase())
  return sameFolder && short.some(folder => SHORT_NAME.test(folder)) ? short.join('\\') : ''
}

/**
 * The source of a pattern that finds a number's hexadecimal digits, all in lower or all in upper case.
 * @param code - the number.
 * @param digits - how many digits it has at least.
 * @returns the pattern's source.
 */
function hexadecimal(code: number, digits: number): string {
  const hex = code.toString(16).padStart(digits, '0')
  return `(?:${hex}|${hex.toUpperCase()})`
}

/**
 * The source of a pattern that finds a name as it is, percent-encoded, and escaped as in JSON, a shell, Python, or Git, also
 * with a dash in place of each character that is neither a letter nor a digit.
 * @param name - the name of an account or a folder.
 * @returns the pattern's source.
 */
function spelled(name: string): string {
  return name.replace(/[^A-Za-z0-9]/gu, (character) => {
    const bytes = [...Buffer.from(character)]
    const spellings = [
      character.replace(/[.*+?^${}()|[\]\\]/u, '\\$&'),
      bytes.map(byte => `%${hexadecimal(byte, 2)}`).join(''),
    ]
    if (character === ' ') spellings.push(String.raw`\+`, String.raw`\\{1,4} `)
    if (bytes.length === 1) spellings.push('-')
    else {
      spellings.push(
        character.split('').map(unit => String.raw`\\{1,4}u${hexadecimal(unit.charCodeAt(0), 4)}`).join(''),
        bytes.map(byte => String.raw`\\{1,4}x${hexadecimal(byte, 2)}`).join(''),
        bytes.map(byte => String.raw`\\{1,4}${byte.toString(8)}`).join(''),
      )
    }
    return `(?:${spellings.join('|')})`
  })
}

/**
 * The patterns that find a home folder: its path, in either slash, and its path as agents name a folder after it, with
 * dashes for all but ASCII letters and digits, unless those name no folder in another one.
 * @param home - the home folder.
 * @param ignoreCase - whether letters match in either case.
 * @returns the patterns; none for an empty path.
 */
function homePatterns(home: string, ignoreCase: boolean): RegExp[] {
  const folders = home.split(/[\\/]+/u).filter(folder => folder !== '')
  if (folders.length === 0) return []
  const flags = ignoreCase ? 'giu' : 'gu'
  const rooted = /^[\\/]/u.test(home)
  const path = new RegExp(`${rooted ? SEPARATOR : ''}${folders.map(spelled).join(`${SEPARATOR}+`)}${PATH_END}`, flags)
  const words = home.split(/[^A-Za-z0-9]+/u).filter(word => word !== '')
  if (words.length < 2 || !/[A-Za-z0-9]/u.test(folders.at(-1) as string)) return [path]
  return [path, new RegExp(`${WORD_START}${rooted ? '-' : ''}${words.join('-+')}(?![A-Za-z0-9])`, flags)]
}

/**
 * Take the names of accounts out of the paths of their home folders and out of the folders that agents name after one.
 * @param text - the text.
 * @returns the text with `<user>` in place of each name but a generic one.
 */
function scrubAccounts(text: string): string {
  return text
    .replace(ACCOUNT_FOLDER, (whole, folder: string, word: string, words: string | undefined, offset: number) => {
      // What stands before the folder tells where it lies; 64 characters hold any drive, mount point, or computer's name.
      const path = text.slice(Math.max(0, offset - 64), offset + folder.length)
        .replace(/%([2-7][0-9a-f])/giu, (_escape, code: string) => String.fromCharCode(Number.parseInt(code, 16)))
      if (!HOMES_AT_ROOT.test(path)) return whole
      const further = words ?? ''
      // After a backslash that separates folders, `\ ` ends the path.
      const named = further.startsWith('\\') ? path.endsWith('/') : !HOMES_WITHOUT_SPACES.test(path)
      const name = named ? word + further : word
      return GENERIC_NAMES.has(name.toLowerCase()) ? whole : folder + '<user>' + whole.slice(folder.length + name.length)
    })
    .replace(DASHED_ACCOUNT, (whole, folder: string, name: string) => GENERIC_NAMES.has(name.toLowerCase()) ? whole : `${folder}<user>`)
}

/**
 * Take the user's traces and secrets out of a text.
 * @param text - the text an agent wrote or a failed call gave.
 * @param traces - the user's home folder and account name.
 * @param ignoreCase - whether this computer's file system ignores the case of paths, as on macOS and Windows.
 * @returns the text with each trace replaced by its placeholder.
 */
export function scrubFeedback(text: string, traces: UserTraces, ignoreCase: boolean): string {
  // First, since a web address's user and password cannot reach its `@` across the `<redacted>` of a key or a token.
  let scrubbed = text.replace(URL_USER, '$1<redacted>@').replace(ENCODED_URL_USER, '$1<redacted>%40')
  for (const form of SECRET_FORMS) scrubbed = scrubbed.replace(form, '<redacted>')
  scrubbed = scrubbed.replace(SCHEME_SECRET, (_whole, scheme: string, space: string) => `${scheme}${space}<redacted>`)
  scrubbed = scrubbed.replace(NAMED_SECRET, '$1$2<redacted>')
  scrubbed = scrubbed.replace(EMAIL, '<email>')
  for (const pattern of traces.homes.flatMap(home => homePatterns(home, ignoreCase))) scrubbed = scrubbed.replace(pattern, '~')
  scrubbed = scrubbed.replace(HEX_RUN, '<redacted>')
  scrubbed = scrubbed.replace(LONG_RUN, scrubRun)
  const name = traces.userName.trim()
  if (name.length >= 2 && !GENERIC_NAMES.has(name.toLowerCase())) {
    scrubbed = scrubbed.replace(new RegExp(String.raw`${WORD_START}${spelled(name)}(?![\p{L}\p{N}_])`, 'giu'), '<user>')
  }
  // Last, since of a name with spaces it may find only the first word, and the user's own has gone as a whole above, into
  // the `<user>` that the account patterns take with the rest of its folder's name.
  return scrubAccounts(scrubbed)
}
