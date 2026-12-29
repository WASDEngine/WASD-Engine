// Answers Unreal Engine's questions about Apple's Metal Developer Tools on Windows, as xcode-stand-in/xcrun does on a
// Mac. Unreal looks for metal, metal-ar, metallib, metal-pack, and metal-strip before it compiles a shader for Macs,
// also where nothing needs them: Apple's Metal Shader Converter, which comes with Unreal, makes each shader's library.
// This one program stands under every name, and only as metal-strip does it change a library (see neutral). It takes no
// C library, so that Xcode's compiler makes it on a Mac (build.sh).

typedef void *HANDLE;
typedef unsigned long DWORD;
typedef unsigned short WCHAR;
typedef unsigned long long SIZE;
typedef unsigned char BYTE;
__declspec(dllimport) HANDLE __stdcall GetStdHandle(DWORD);
__declspec(dllimport) int __stdcall WriteFile(HANDLE, const void *, DWORD, DWORD *, void *);
__declspec(dllimport) const WCHAR *__stdcall GetCommandLineW(void);
__declspec(dllimport) HANDLE __stdcall CreateFileW(const WCHAR *, DWORD, DWORD, void *, DWORD, DWORD, HANDLE);
__declspec(dllimport) DWORD __stdcall GetFileSize(HANDLE, DWORD *);
__declspec(dllimport) HANDLE __stdcall CreateFileMappingW(HANDLE, void *, DWORD, DWORD, DWORD, const WCHAR *);
__declspec(dllimport) void *__stdcall MapViewOfFile(HANDLE, DWORD, DWORD, DWORD, SIZE);
__declspec(dllimport) long __stdcall BCryptHash(HANDLE, BYTE *, DWORD, BYTE *, DWORD, BYTE *, DWORD);
__declspec(dllimport) __declspec(noreturn) void __stdcall ExitProcess(unsigned);

#define STDOUT ((DWORD)-11)
#define STDERR ((DWORD)-12)
#define NO_FILE ((HANDLE)-1)
#define READ_AND_WRITE 0xC0000000
#define SHARED 7
#define EXISTING 3
#define PAGES_TO_WRITE 4
#define VIEW_TO_WRITE 2
#define SHA256 ((HANDLE)0x41)

static int holds(const WCHAR *text, const char *word) {
  for (; *text; text++) {
    int same = 0;
    while (word[same] && text[same] == word[same]) same++;
    if (!word[same]) return 1;
  }
  return 0;
}

static void print(DWORD stream, const char *text) {
  DWORD size = 0, written;
  while (text[size]) size++;
  WriteFile(GetStdHandle(stream), text, size, &written, 0);
}

// Reports the call that failed, and ends the program.
static void fail(const char *why, const WCHAR *line, unsigned status) {
  print(STDERR, why);
  for (; *line; line++) print(STDERR, (char[]){(char)(*line < 128 ? *line : '?'), 0});
  print(STDERR, "\r\n");
  ExitProcess(status);
}

static SIZE number(const BYTE *at, int bytes) {
  SIZE value = 0;
  while (bytes--) value = value << 8 | at[bytes];
  return value;
}

static int same(const BYTE *at, const char *word) {
  while (*word && *at == (BYTE)*word) at++, word++;
  return !*word;
}

// Renames two of the three flags in which the converter stamps its version into each function of a shader's library.
//
// Metal links two functions only if the flags that both have agree. A Mac game makes the function that reads a mesh's
// vertices as it runs, with the converter for Macs that it brings, and links it to the vertex shader that the converter
// for Windows made. Those of Unreal Engine 5.9 have versions 3.1.1 and 3.0.6, so the game would end with its first
// mesh, although both describe the vertices alike. The names that this gives the flags of the minor version and the
// patch are in no function of the game's own. The flag of the major version stays, since functions of two of them may
// differ. mac_addon.py refuses converters of other versions.
//
// Returns 0 for a file that is no library.
static int neutral(BYTE *library, SIZE size) {
  if (size < 92 || !same(library, "MTLB")) return 0;
  // The library lists its functions, and holds the code of each, a module, in another part.
  SIZE list = number(library + 24, 8), modules = number(library + 72, 8);
  if (list > size - 4 || modules > size) return 0;
  SIZE at = list + 4;
  for (SIZE left = number(library + list, 4); left; left--) {
    BYTE *digest = 0;
    SIZE start = size, length = 0;
    // Tags of four letters, each with its size and its value, describe a function.
    for (at += 4;; at += 6 + number(library + at + 4, 2)) {
      if (at + 6 > size) return 0;
      const BYTE *tag = library + at;
      if (same(tag, "ENDT")) break;
      SIZE bytes = number(tag + 4, 2);
      if (at + 6 + bytes > size) return 0;
      if (same(tag, "HASH") && bytes == 32) digest = library + at + 6;
      if (same(tag, "MDSZ") && bytes == 8) length = number(tag + 6, 8);
      if (same(tag, "OFFT") && bytes == 24) start = modules + number(tag + 22, 8);
    }
    at += 4;
    if (!digest || start > size || length > size - start) return 0;
    BYTE *module = library + start;
    for (SIZE i = 0; i + 17 <= length; i++) {
      if (same(module + i, "irc.version_minor") || same(module + i, "irc.version_patch")) module[i] = 'w', module[i + 1] = 'i', module[i + 2] = 'n';
    }
    if (BCryptHash(SHA256, 0, 0, module, (DWORD)length, digest, 32)) return 0;
  }
  return 1;
}

// Changes the library that the call names last, in quotes, as Unreal has metal-strip do.
static int strip(const WCHAR *line) {
  static WCHAR path[32768];
  int end = 0, start, size = 0;
  while (line[end]) end++;
  while (end && line[end - 1] != '"') end--;
  if (!end) return 0;
  for (start = --end; start && line[start - 1] != '"'; start--) {}
  while (start < end) path[size++] = line[start++];
  HANDLE file = CreateFileW(path, READ_AND_WRITE, SHARED, 0, EXISTING, 0, 0);
  if (file == NO_FILE) return 0;
  HANDLE pages = CreateFileMappingW(file, 0, PAGES_TO_WRITE, 0, 0, 0);
  BYTE *library = pages ? MapViewOfFile(pages, VIEW_TO_WRITE, 0, 0, 0) : 0;
  return library && neutral(library, GetFileSize(file, 0));
}

void start(void) {
  const WCHAR *line = GetCommandLineW();
  if (holds(line, "metal-strip.exe")) {
    if (!strip(line)) fail("The library of a shader cannot be changed: ", line, 1);
    ExitProcess(0);
  }
  // Unreal caches shaders under names that the version's first number is a part of: raise it with each change of
  // neutral.
  if (holds(line, " -v ")) {
    print(STDOUT, "Apple metal version 32023.0 (metalfe-32023.0)\r\nTarget: air64-apple-darwin18.7.0\r\nThread model: posix\r\n");
    ExitProcess(0);
  }
  fail("Apple's Metal Developer Tools are not installed: ", line, 72);
}
