/**
 * Bounded discovery for Windows Restart Manager. A file can be open in another tool without appearing in its loaded
 * modules. Ask for file owners only, with no restart, shutdown, elevation or project writes.
 * @module @deepseek-ai/dsh-godot/src/restart-manager
 */
import { opendir } from 'node:fs/promises'
import { join } from 'node:path'

const MAX_FILES = 64
const MAX_DIRECTORIES = 96
const MAX_ENTRIES = 4096
const MAX_DEPTH = 8
const MAX_PATH_CHARS = 16_000

/**
 * Collect a small set of candidate DLLs. Visit typical engine binary folders before asset trees, skip links and
 * stop on either the traversal or the environment size limit. A directory that disappeared can be skipped.
 * @param root - canonical local project folder.
 * @param signal - user cancellation.
 * @returns absolute paths passed as data, never inserted into PowerShell source.
 */
export async function dllCandidates(root: string, signal: AbortSignal): Promise<string[]> {
  const files: string[] = []
  const queue = [{ directory: root, depth: 0 }]
  const deadline = Date.now() + 1500
  let entries = 0
  let visited = 0
  let size = 2
  while (queue.length > 0 && visited < MAX_DIRECTORIES && Date.now() < deadline) {
    signal.throwIfAborted()
    const current = queue.shift()
    if (current === undefined) break
    visited++
    try {
      for await (const entry of await opendir(current.directory)) {
        signal.throwIfAborted()
        if (++entries > MAX_ENTRIES || Date.now() >= deadline) return files
        if (entry.isSymbolicLink()) continue
        const name = entry.name.toLowerCase()
        if (entry.isDirectory()) {
          if (current.depth >= MAX_DEPTH || name === '.git' || name === 'node_modules' || name === '.wasdengine') continue
          const child = { directory: join(current.directory, entry.name), depth: current.depth + 1 }
          if (name === 'bin' || name === 'addons' || name === 'binaries' || name === 'plugins') queue.unshift(child)
          else queue.push(child)
        } else if (entry.isFile() && name.endsWith('.dll')) {
          const path = join(current.directory, entry.name)
          const chars = path.length + 1
          if (size + chars > MAX_PATH_CHARS) continue
          size += chars
          files.push(path)
          if (files.length >= MAX_FILES) return files
        }
      }
    } catch (error) {
      signal.throwIfAborted()
      if (!['ENOENT', 'EACCES', 'EPERM', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
    }
  }
  return files
}

/**
 * Static C# for Windows PowerShell 5.1. Register the candidates in one batch. Restart Manager reports owners for a
 * batch, so divide only occupied batches to identify the file without guessing. Each session ends before the next
 * starts. Cap session count independently of file count to bound work even for a project full of locked libraries.
 */
export const RESTART_MANAGER = String.raw`
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class WasdLibraryOwners {
    [StructLayout(LayoutKind.Sequential)]
    private struct UniqueProcess {
        public uint Id;
        public System.Runtime.InteropServices.ComTypes.FILETIME Started;
    }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct App {
        public UniqueProcess Process;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string Name;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string Service;
        public uint Kind, Status, Session;
        public int Restartable;
    }

    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    private static extern int RmStartSession(out uint session, uint flags, StringBuilder key);

    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    private static extern int RmRegisterResources(uint session, uint count,
        [MarshalAs(UnmanagedType.LPArray, ArraySubType = UnmanagedType.LPWStr)] string[] files,
        uint applications, IntPtr processes, uint services, IntPtr names);

    [DllImport("rstrtmgr.dll", ExactSpelling = true)]
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    private static extern int RmGetList(uint session, out uint needed, ref uint count, [Out] App[] apps, out uint reasons);

    [DllImport("rstrtmgr.dll", ExactSpelling = true)]
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    private static extern int RmEndSession(uint session);

    public sealed class Owner {
        public string File;
        public string Name;
        public uint Id;
    }

    public static List<Owner> Find(string[] paths) {
        var found = new List<Owner>();
        bool failed = false;
        var pending = new Stack<string[]>();
        if (paths.Length > 0) pending.Push(paths);
        for (int i = 0; i < 40 && pending.Count > 0 && found.Count < 20; ++i) {
            string[] files = pending.Pop();
            uint session;
            if (RmStartSession(out session, 0, new StringBuilder(33)) != 0) { failed = true; break; }
            try {
                if (RmRegisterResources(session, (uint)files.Length, files, 0, IntPtr.Zero, 0, IntPtr.Zero) != 0) {
                    failed = true;
                    continue;
                }
                uint needed, reasons, count = 32;
                var apps = new App[count];
                int status = RmGetList(session, out needed, ref count, apps, out reasons);
                if (status == 234 && needed <= 256) {
                    count = needed;
                    apps = new App[count];
                    status = RmGetList(session, out needed, ref count, apps, out reasons);
                }
                if (status != 0) { failed = true; continue; }
                if (count == 0) continue;
                if (files.Length > 1) {
                    int middle = files.Length / 2;
                    var left = new string[middle];
                    var right = new string[files.Length - middle];
                    Array.Copy(files, left, middle);
                    Array.Copy(files, middle, right, 0, right.Length);
                    pending.Push(right);
                    pending.Push(left);
                } else {
                    for (int j = 0; j < count && found.Count < 20; ++j) {
                        var app = apps[j];
                        if (app.Process.Id != 0 && !String.IsNullOrEmpty(app.Name))
                            found.Add(new Owner { File = files[0], Name = app.Name, Id = app.Process.Id });
                    }
                }
            } finally {
                RmEndSession(session);
            }
        }
        if (failed && found.Count == 0) throw new InvalidOperationException("Could not read open files.");
        return found;
    }
}
`
