/**
 * What feedback loses before it is sent: the user's home folder, account name, email addresses, and secrets, while the
 * paths, tool names, and identifiers a report needs stay readable.
 */
import { describe, expect, it } from 'vitest'
import { scrubFeedback, shortHome, type UserTraces } from '../src/scrub.ts'

const MAC = { homes: ['/Users/ada'], userName: 'ada' }
const WINDOWS = { homes: ['C:\\Users\\ada'], userName: 'ada' }
/** Accounts whose names Windows, web addresses, JSON, and agents' folders each write in another way. */
const SPACED = { homes: ['C:\\Users\\Ada Lovelace', 'C:\\Users\\ADALOV~1'], userName: 'Ada Lovelace' }
const DOTTED = { homes: ['/Users/ada.lovelace'], userName: 'ada.lovelace' }
const ACCENTED = { homes: ['C:\\Users\\José Silva'], userName: 'José Silva' }

/** Expect each text to become what stands beside it. */
function expectScrubbed(traces: UserTraces, cases: ReadonlyArray<readonly [text: string, scrubbed: string]>): void {
  for (const [text, scrubbed] of cases) expect(scrubFeedback(text, traces, true), text).toBe(scrubbed)
}

describe('scrubFeedback', () => {
  it('writes the home folder as ~, in either slash and, where paths ignore case, in any case', () => {
    expect(scrubFeedback('Saved /Users/ada/Games/knight/a.png and /users/ADA/x', MAC, true)).toBe('Saved ~/Games/knight/a.png and ~/x')
    expect(scrubFeedback('/users/ADA/x stays on a file system that keeps case', MAC, false)).toBe('/users/<user>/x stays on a file system that keeps case')
    expect(scrubFeedback('C:\\Users\\ada\\game, C:/users/ada/x, and "C:\\\\Users\\\\ada\\\\json"', WINDOWS, true))
      .toBe('~\\game, ~/x, and "~\\\\json"')
    // Another user's folder that only starts with the same letters is not this home folder.
    expect(scrubFeedback('/Users/adamson/x', MAC, true)).toBe('/Users/<user>/x')
  })

  it('finds the home folder as Windows shortens it, as web addresses and JSON write it, and with dashes', () => {
    expectScrubbed(SPACED, [
      ['Ran C:\\Users\\ADALOV~1\\AppData\\Local\\Temp\\make.py', 'Ran ~\\AppData\\Local\\Temp\\make.py'],
      ['file:///C:/Users/Ada%20Lovelace/Games/cave/index.html', 'file:///~/Games/cave/index.html'],
      ['?a=C%3A%5CUsers%5CAda%20Lovelace%5CGames&b=c%3a%2fusers%2fAda+Lovelace%2fGames', '?a=~%5CGames&b=~%2fGames'],
      ['C:\\Temp\\claude\\C--Users-Ada-Lovelace-Games-cave\\6a0c\\make.py', 'C:\\Temp\\claude\\~-Games-cave\\6a0c\\make.py'],
      ['C--Users-ADALOV-1-AppData-Local-Temp-cave\\nC--Users-Ada-Lovelace', '~-AppData-Local-Temp-cave\\n~'],
      // A sentence, a query, and a percent-encoded text go on after the folder.
      ['Not in C:\\Users\\Ada Lovelace. ?cwd=C:/Users/Ada Lovelace&x=1 C%3A%5CUsers%5CAda%20Lovelace%20x', 'Not in ~. ?cwd=~&x=1 ~%20x'],
      // A shell escapes the space.
      ['cd C:/Users/Ada\\ Lovelace/Games && ls /c/Users/Ada\\\\ Lovelace/x', 'cd ~/Games && ls /c/Users/<user>/x'],
    ])
    expect(scrubFeedback('C:\\Users\\Ada Lovelace-2 by Ada Lovelace', SPACED, true)).toBe('C:\\Users\\<user> by <user>')
    expectScrubbed(DOTTED, [
      ['File "/private/tmp/claude-501/-Users-ada-lovelace-Games-cave/6a0c/make.py"', 'File "/private/tmp/claude-501/~-Games-cave/6a0c/make.py"'],
      ['~/.cursor/projects/Users-ada-lovelace-Games-cave/mcps', '~/.cursor/projects/Users-<user>-Games-cave/mcps'],
    ])
    expectScrubbed(ACCENTED, [
      ['{"cwd":"C:\\\\Users\\\\Jos\\u00e9 Silva\\\\Games"}', '{"cwd":"~\\\\Games"}'],
      ['file:///C:/Users/Jos%C3%A9%20Silva/Games and C--Users-Jos--Silva-Games', 'file:///~/Games and ~-Games'],
      ['author Jos%c3%a9%20Silva', 'author <user>'],
      // Python writes the bytes of a name beyond ASCII with two hexadecimal digits each, Git with three octal ones.
      ['b\'C:/Users/Jos\\xc3\\xa9 Silva/x.png\' by Jos\\xC3\\xA9 Silva', 'b\'~/x.png\' by <user>'],
      ['"C:/Users/Jos\\303\\251 Silva/x.png" by Jos\\\\303\\\\251 Silva', '"~/x.png" by <user>'],
    ])
    // With dashes, a name without ASCII letters names nobody.
    expectScrubbed({ homes: ['C:\\Users\\王小明'], userName: '王小明' }, [
      ['C:\\\\Users\\\\\\u738b\\u5c0f\\u660e\\\\Games file:///C:/Users/%E7%8E%8B%E5%B0%8F%E6%98%8E/Games', '~\\\\Games file:///~/Games'],
      ['C--Users-----Games --- 王小明', 'C--Users-----Games --- <user>'],
    ])
  })

  it('replaces the name of any account whose home folder a path names, and keeps the rest of the path', () => {
    expectScrubbed(MAC, [
      ['C:\\Users\\BOBSMI~1\\AppData\\Local\\Temp\\make.py', 'C:\\Users\\<user>\\AppData\\Local\\Temp\\make.py'],
      ['"C:\\\\Users\\\\Bob Smith\\\\Games" in "C:\\Users\\Bob Smith"', '"C:\\\\Users\\\\<user>\\\\Games" in "C:\\Users\\<user>"'],
      ['cp /Users/bob /home/eve/x && cat \'/home/王小明/log.txt\'', 'cp /Users/<user> /home/<user>/x && cat \'/home/<user>/log.txt\''],
      ['{"error":"/Users/bob does not exist"} /home/bob is not in C:/Games', '{"error":"/Users/<user> does not exist"} /home/<user> is not in C:/Games'],
      ['file:///Users/bob/x file:///c%3A/Users/Bob%20Smith/x ?path=%2Fhome%2Fbob%2FGames', 'file:///Users/<user>/x file:///c%3A/Users/<user>/x ?path=%2Fhome%2F<user>%2FGames'],
      ['PATH=/usr/bin:/Users/bob/bin:/home/eve/bin', 'PATH=/usr/bin:/Users/<user>/bin:/home/<user>/bin'],
      ['{"text":"Failed:\\nC:\\\\Users\\\\O\'Brien\\\\x\\n/home/bob/x"}', '{"text":"Failed:\\nC:\\\\Users\\\\<user>\\\\x\\n/home/<user>/x"}'],
      ['/mnt/c/Users/Bob Smith/x /c/Users/bob/x /System/Volumes/Data/Users/bob/x', '/mnt/c/Users/<user>/x /c/Users/<user>/x /System/Volumes/Data/Users/<user>/x'],
      ['\\\\wsl.localhost\\Ubuntu\\home\\bob\\x and \\\\PC\\Users\\bob\\x', '\\\\wsl.localhost\\Ubuntu\\home\\<user>\\x and \\\\PC\\Users\\<user>\\x'],
      // An agent's folder does not show where the account's name ends.
      ['/tmp/claude-1000/-home-bob-smith-cave/6a0c/make.py', '/tmp/claude-1000/-home-<user>/6a0c/make.py'],
      ['C:\\Temp\\claude\\C--Users-Bob-Smith-cave\\6a0c\\make.py', 'C:\\Temp\\claude\\C--Users-<user>\\6a0c\\make.py'],
    ])
  })

  it('takes the words after an account\'s name for the text\'s where the name cannot have them', () => {
    expectScrubbed(MAC, [
      ['Copied /home/bob to build/out.zip', 'Copied /home/<user> to build/out.zip'],
      ['Links /Users/eve or scenes/main.tscn, PATH=/usr/bin:/Users/eve and then/x', 'Links /Users/<user> or scenes/main.tscn, PATH=/usr/bin:/Users/<user> and then/x'],
      ['cp: /Users/Shared and res/icon.png differ from file:///Users/eve or x/y', 'cp: /Users/Shared and res/icon.png differ from file:///Users/<user> or x/y'],
      ['{"error":"/Users/bob is missing"} "/home/eve there"', '{"error":"/Users/<user> is missing"} "/home/<user> there"'],
      // On Windows, such words may be the name's.
      ['\\Users\\Bob Smith\\x /cygdrive/c/Users/Bob Smith/x /Volumes/BOOTCAMP/Users/Bob Smith/x', '\\Users\\<user>\\x /cygdrive/c/Users/<user>/x /Volumes/BOOTCAMP/Users/<user>/x'],
      // The words after a space that a shell's backslash escapes are the name's; after a separator, the text goes on.
      ['cd /mnt/c/Users/Bob\\ Smith && ls /c/Users/Eve\\\\ Ann\\\\ Jones/x: no', 'cd /mnt/c/Users/<user> && ls /c/Users/<user>/x: no'],
      ['C:\\Users\\Bob\\ is missing, C:\\Users\\Bob\\x64\\game.exe is not', 'C:\\Users\\<user>\\ is missing, C:\\Users\\<user>\\x64\\game.exe is not'],
      ['b\'/home/jos\\xc3\\xa9/x\' "/home/jos\\303\\251/x"', 'b\'/home/<user>/x\' "/home/<user>/x"'],
    ])
  })

  it('finds an account in a path that climbs out of the engine\'s folder, as Unreal Engine writes paths', () => {
    expectScrubbed({ homes: ['C:\\Users\\lovelace'], userName: 'ada' }, [
      ['LogPaths: ../../../../../Users/lovelace/Games/Race.uproject', 'LogPaths: ../../../../../Users/<user>/Games/Race.uproject'],
      ['"..\\..\\..\\..\\Users\\Bob Smith\\x" ../../../home/eve/x', '"..\\..\\..\\..\\Users\\<user>\\x" ../../../home/<user>/x'],
      ['../home/x, ../../Users/x, and src/../../../home/x', '../home/x, ../../Users/x, and src/../../../home/x'],
    ])
  })

  it('replaces the whole name of an account\'s folder that starts with the user\'s name, in paths the home folder\'s patterns miss', () => {
    // A profile folder's name may add a domain, a number, or a word to the account's name, and the home folder's patterns miss
    // its path as Unreal Engine, Git Bash, and WSL write it, on another computer, and on another drive.
    expectScrubbed({ homes: ['C:\\Users\\ada.ACMECORP'], userName: 'ada' }, [
      ['LogInit: ../../../Users/ada.ACMECORP/Documents/Unreal Projects/Game/Game.uproject', 'LogInit: ../../../Users/<user>/Documents/Unreal Projects/Game/Game.uproject'],
      ['/c/Users/ada.ACMECORP/x /mnt/c/Users/ada.ACMECORP/x \\\\PC\\Users\\ada.ACMECORP\\x D:\\Users\\ada.ACMECORP\\x', '/c/Users/<user>/x /mnt/c/Users/<user>/x \\\\PC\\Users\\<user>\\x D:\\Users\\<user>\\x'],
      ['../../../Users/ada-work/x and /tmp/claude-1000/-home-ada-ACMECORP-cave/6a0c/make.py', '../../../Users/<user>/x and /tmp/claude-1000/-home-<user>/6a0c/make.py'],
    ])
    // A name with spaces goes as a whole, also in a path from macOS or Linux, where another account's name ends at a space.
    expectScrubbed(SPACED, [
      ['../../../Users/Ada Lovelace.ACMECORP/x /mnt/c/Users/Ada Lovelace-2/x', '../../../Users/<user>/x /mnt/c/Users/<user>/x'],
      ['/Users/Ada Lovelace.ACMECORP/x and \\\\PC\\Users\\Ada Lovelace.ACMECORP.000\\x', '/Users/<user>/x and \\\\PC\\Users\\<user>\\x'],
    ])
  })

  it('tells an escaped line break before the account name from a folder\'s first letter after a backslash', () => {
    expectScrubbed(MAC, [
      ['C:\\Games\\nada\\x.gd, D:\\nada, and "E:\\\\Games\\\\tada\\\\x.gd"', 'C:\\Games\\nada\\x.gd, D:\\nada, and "E:\\\\Games\\\\tada\\\\x.gd"'],
      ['{"text":"Failed:\\nada at C:\\\\Games\\\\x.gd\\nada\\tada"}', '{"text":"Failed:\\n<user> at C:\\\\Games\\\\x.gd\\n<user>\\t<user>"}'],
      ['{"text":"\\u0027ada\\u0027 and \\u00e9ada"}', '{"text":"\\u0027<user>\\u0027 and \\u00e9ada"}'],
    ])
  })

  it('keeps versions, pictures\' scales, annotations, shared folders, and the folders of a project or a web address', () => {
    const texts = [
      'left-pad@1.3.0 and @scope/tool@0.2.3-alpha.4 in .pnpm/react-dom@18.2.0_react@18.2.0/node_modules',
      'https://registry.npmjs.org/left-pad@1.3.0-beta.final and res://ui/icon@2x.png and http://localhost:5173/@vite/client',
      '@export var speed: float = 1.5\n@onready var body = $Body',
      'res://home/door.tscn:12 - Parse Error, res://Users/list.tscn, user://home/save.dat, uid://home/x',
      '/Game/Home/BP_Door.BP_Door, /Game/Users/WBP_List.WBP_List_C, /Game/home/BP_Bed',
      'D:\\Games\\Cave\\Content\\Users\\WBP_List.uasset, src/home/index.ts, ../home/x, ~/Games/cave/scenes/home/door.gd',
      'https://example.com/home/page, https://api.example.com/users/42, GET /users/42',
      '/Users/Shared/Epic Games/UE_5.9/Engine, C:\\Users\\Public\\Documents, /tmp/claude-501/-Users-Shared-cave/x',
      '/Users/*/Games, /home/$USER/x, C:\\Users\\%USERNAME%\\x, /Users/<user>/x',
      'res://ui/x-home-button.png, my-home-page, get_node("/root/Home/Door")',
    ]
    for (const text of texts) expect(scrubFeedback(text, SPACED, true), text).toBe(text)
  })

  it('replaces the account name as a word, and keeps generic account names, which would garble ordinary words', () => {
    expect(scrubFeedback('Ada said hi; ada\'s game; Adam and adaptive stay', MAC, true)).toBe('<user> said hi; <user>\'s game; Adam and adaptive stay')
    expect(scrubFeedback('the user asked for a dev build', { homes: ['/home/user'], userName: 'user' }, false)).toBe('the user asked for a dev build')
    expect(scrubFeedback('ab', { homes: [''], userName: 'a' }, false)).toBe('ab')
  })

  it('replaces email addresses, keys and tokens by their form, named secrets, and random-looking strings', () => {
    const cases: Array<[string, string]> = [
      ['Mail ada.lovelace+wasd@example.co.uk.', 'Mail <email>.'],
      [`Key sk-proj-${'Ab3'.repeat(10)} and sk-ant-api03-${'xY9'.repeat(10)}`, 'Key <redacted> and <redacted>'],
      [`ghp_${'a1B2'.repeat(9)} AKIAABCDEFGHIJKLMNOP AIza${'Q7r_'.repeat(9)}`, '<redacted> <redacted> <redacted>'],
      ['Authorization: Bearer abcdefghijklmnop0123456789', 'Authorization: Bearer <redacted>'],
      ['api_key=supersecretvalue123 and "password": "hunter22" and token: abc', 'api_key=<redacted> and "password": "<redacted>" and token: abc'],
      ['jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U', 'jwt <redacted>'],
      ['-----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY----- done', '<redacted> done'],
      ['hash 9156d23092b0abd6ee013c6dc4faa5a0 and NKnB3B0lksmgN96K9Hmlz36KSoNjosMU', 'hash <redacted> and <redacted>'],
    ]
    for (const [text, scrubbed] of cases) expect(scrubFeedback(text, MAC, true), text).toBe(scrubbed)
  })

  it('replaces email addresses in any script and percent-encoded, and the user and password of a web address', () => {
    expectScrubbed(MAC, [
      ['王小明@example.com, josé@example.com, bob@bücher.example, and अजय@डाटा.भारत', '<email>, <email>, <email>, and <email>'],
      ['/users?email=bob.smith%40example.com&b=%20jos%C3%A9%40example.com', '/users?email=<email>&b=%20<email>'],
      ['{"author":"\\u738b\\u5c0f\\u660e@example.com"} b\'jos\\xc3\\xa9@example.com\'', '{"author":"<email>"} b\'<email>\''],
      ['http://bob:pw@10.0.0.1 http://bob:pw@10.0.0.1:8080/x?y=1', 'http://<redacted>@10.0.0.1 http://<redacted>@10.0.0.1:8080/x?y=1'],
      ['postgres://bob:p@ss@db.example.com/x "https:\\/\\/bob:pw@example.com"', 'postgres://<redacted>@db.example.com/x "https:\\/\\/<redacted>@example.com"'],
      ['?db=postgres%3A%2F%2Fbob%3Ap%40ss%40localhost%2Fdb&x=a%40b', '?db=postgres%3A%2F%2F<redacted>%40localhost%2Fdb&x=a%40b'],
      ['http%3a//bob%3Apw%4010.0.0.1%3A8080%2Fx res%3A%2F%2Fhero%402x.png', 'http%3a//<redacted>%4010.0.0.1%3A8080%2Fx res%3A%2F%2Fhero%402x.png'],
    ])
  })

  it('replaces the user of a web address whose password is a key or a token, also percent-encoded', () => {
    const tokens = [
      `ghp_${'a1B2'.repeat(9)}`, `github_pat_11ABCDEFG0${'a1B2c3'.repeat(10)}`, `sk-proj-${'Ab3'.repeat(10)}`, `glpat-${'xY9z'.repeat(6)}`,
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U', 'AKIAABCDEFGHIJKLMNOP',
    ]
    for (const token of tokens) {
      expectScrubbed(MAC, [
        [`fatal: unable to access 'https://bob:${token}@github.com/acme/game.git/'`, 'fatal: unable to access \'https://<redacted>@github.com/acme/game.git/\''],
        [`?a=https%3A%2F%2Fbob%3A${token}%40github.com&b=https%3A%2F%2Fbob:${token}%40github.com`, '?a=https%3A%2F%2F<redacted>%40github.com&b=https%3A%2F%2F<redacted>%40github.com'],
      ])
    }
  })

  it('replaces a named secret whose quotes are escaped, up to its closing quote, in any script', () => {
    expectScrubbed(MAC, [
      ['{\\"password\\":\\"hunter2hunter2\\"} {\\\\\\"token\\\\\\": \\\\\\"hunter2hunter2\\\\\\"}', '{\\"password\\":\\"<redacted>\\"} {\\\\\\"token\\\\\\": \\\\\\"<redacted>\\\\\\"}'],
      ['"password": "correct, horse; \\"battery\\" staple" and more', '"password": "<redacted>" and more'],
      ['password=пароль-мой, secret=\'two words', 'password=<redacted>, secret=\'<redacted>'],
      ['?next=%2Fcb%3Ftoken%3Dabcdef123 {%22password%22%3A%22hunter2hunter2%22}', '?next=%2Fcb%3Ftoken%3D<redacted> {%22password%22%3A<redacted>'],
    ])
  })

  it('keeps what follows a quoted text whose last word is a secret\'s name', () => {
    const texts = [
      'Invalid option "token=": expected a value in res://net/login.gd line 12',
      'res://net/login.gd:12: print("Password: ", text) failed, see res://menu/login.tscn',
      '"?token=" + token is not a String, and url.split(\'token=\')[1] gave null in res://net/login.gd',
      '{\\"error\\":\\"no \\\\\\"token=\\\\\\" in the query\\",\\"file\\":\\"res://net/login.gd\\"}',
      'The field is called "password:". Open res://menu/login.tscn',
    ]
    for (const text of texts) expect(scrubFeedback(text, MAC, true), text).toBe(text)
    // A value that starts like the text after a closed quote: the line's first quote, one that ends before any space, and
    // one after a name in quotes start a value.
    expectScrubbed(MAC, [
      ['CSC_KEY_PASSWORD=" # two words "\npassword: \'+ab cd ef\'', 'CSC_KEY_PASSWORD="<redacted>"\npassword: \'<redacted>\''],
      ['{"user": "eve", password: ")hunter2", token=".hunter\\"2", "secret": " hunter2 "}', '{"user": "eve", password: "<redacted>", token="<redacted>", "secret": "<redacted>"}'],
    ])
  })

  it('replaces the value of a secret\'s name that ends a longer name, in any case', () => {
    const cases: Array<[string, string]> = [
      ['DB_PASSWORD=hunter2hunter2', 'DB_PASSWORD=<redacted>'],
      ['keystore/release_password="MyKeystorePass2024"', 'keystore/release_password="<redacted>"'],
      ['GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD=MyKeystorePass2024', 'GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD=<redacted>'],
      ['JWT_SECRET=mysupersecretjwtkey MY_API_KEY=abcdefghijklmnop X_AUTH_TOKEN=abcdefghijklmnopq', 'JWT_SECRET=<redacted> MY_API_KEY=<redacted> X_AUTH_TOKEN=<redacted>'],
      ['aws_secret_access_key = notARealSecret/forThisTest', 'aws_secret_access_key = <redacted>'],
      ['"db_password": "hunter2hunter2", dbPassword=hunter2hunter2, userPassword: hunter2hunter2', '"db_password": "<redacted>", dbPassword=<redacted>, userPassword: <redacted>'],
      ['passwordless sign-in broke the password_reset_link', 'passwordless sign-in broke the password_reset_link'],
    ]
    for (const [text, scrubbed] of cases) expect(scrubFeedback(text, MAC, true), text).toBe(scrubbed)
  })

  it('replaces hexadecimal runs that other characters adjoin, and the value of a name=value run that looks random', () => {
    const cases: Array<[string, string]> = [
      ['wallet 0xfe578c930c1be4fefd31f17bd57ef35adf2bfd74b9da3a731d14977939129392 and 0x0f8690f473d9550e368d3a7bb67d191907760573', 'wallet 0x<redacted> and 0x<redacted>'],
      ['key sk_9095d5479ed27432338a2a9fce82ccf8', 'key sk_<redacted>'],
      ['NAME=2c65b78371b86332f551ac912429b491 KEY=c279a205636be534e5305461a37c203a43911ede251f439ae76b149b06078165', 'NAME=<redacted> KEY=<redacted>'],
      ['https://example.com/keys/bfa5daaf63237eb21783d9775a1d21fb', 'https://example.com/keys/<redacted>'],
      ['res://.godot/imported/icon.svg-218a8f2b3dc1c3b8d8a4f9e5c7b6a1d2.ctex', 'res://.godot/imported/icon.svg-<redacted>.ctex'],
      ['SIGNING_MATERIAL_FOR_THE_RELEASE_BUILD=NKnB3B0lksmgN96K9Hmlz36KSoNjosMU', 'SIGNING_MATERIAL_FOR_THE_RELEASE_BUILD=<redacted>'],
      // A value that changes kind on few characters is an identifier.
      ['export_preset_platform_name=WindowsDesktop64', 'export_preset_platform_name=WindowsDesktop64'],
    ]
    for (const [text, scrubbed] of cases) expect(scrubFeedback(text, MAC, true), text).toBe(scrubbed)
  })

  it('keeps tool names, identifiers, and ordinary words about secrets', () => {
    const text = 'godot_run on godot_4.7.2_stable_linux.x86_64 broke PlayerAnimationTreeController2D_v2 and '
      + 'CharacterBody3DMovementController; the token expiration is wrong and the password field is empty.'
    expect(scrubFeedback(text, MAC, true)).toBe(text)
  })

  it('takes time in proportion to the text\'s length, whatever characters it repeats', () => {
    const traces = { homes: [...SPACED.homes, ...DOTTED.homes], userName: 'ada.lovelace' }
    const units = [
      ...'aA0f \n/\\-_.%@=+:"\'~;,é王'.split(''), 'a@', '@a.', 'a@b.', 'a.', 'a-', '%40', 'a%40', '%2F', '%20', '\\u738b', '\\"', '🎮',
      '-eyJ', '-eyJabcdefgh.', 'sk-a-', 'bearer ', '-----BEGIN ', '-----BEGIN PRIVATE KEY-----', 'password', 'password=\\', 'password="a', 'token=\'a b',
      '://', '://a@', '/Users/', '/Users/a b/', '/home/a b', '-Users-', '/-home-', 'C:\\Users\\', 'C--Users-', '%2FUsers', 'file:///', '/mnt/c', 'Ada ', 'ada.', 'ada-',
      'token=")', 'token="+a', 'token=" a', '"token":"', '%3A%2F%2F', '%3A%2F%2Fa%40', '../', '../../../Users/', '/Users/a\\ ', '/home/\\xc3\\xa9', '\\303\\251', '\\xc3\\xa9@',
      'C:\\a\\n', '\\n', '\\nada', '\\u0027ada', '/Users/<user>', '/Users/<user> ', '/-Users-<user>', '<user>.', '/c/Users/ada.lovelace.x', '/-home-ada-lovelace-x',
    ]
    for (const unit of units) {
      const text = unit.repeat(Math.ceil(60_000 / unit.length))
      const started = performance.now()
      scrubFeedback(text, traces, true)
      expect(performance.now() - started, JSON.stringify(unit)).toBeLessThan(1000)
    }
  }, 30_000)
})

describe('shortHome', () => {
  it('reads the home folder\'s short form from the temporary folder\'s path', () => {
    const home = 'C:\\Users\\Ada Lovelace'
    expect(shortHome(home, 'C:\\Users\\ADALOV~1\\AppData\\Local\\Temp')).toBe('C:\\Users\\ADALOV~1')
    expect(shortHome('c:\\users\\ada.lovelace', 'C:\\Users\\ADA~1.LOV\\AppData\\Local\\Temp')).toBe('C:\\Users\\ADA~1.LOV')
  })

  it('is empty where the temporary folder does not lie in a shortened home folder', () => {
    expect(shortHome('C:\\Users\\ada', 'C:\\Users\\ada\\AppData\\Local\\Temp')).toBe('')
    expect(shortHome('C:\\Users\\Ada Lovelace', 'D:\\TEMP~1\\a\\b')).toBe('')
    expect(shortHome('C:\\Users\\Ada Lovelace', 'C:\\TEMP~1')).toBe('')
    expect(shortHome('/Users/ada', '/var/folders/x/T')).toBe('')
  })
})
