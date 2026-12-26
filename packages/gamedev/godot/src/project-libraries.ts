/**
 * Best-effort diagnostics after a project release. Ask Windows which programs load or hold project DLLs.
 * Only matching paths, names and PIDs leave the system tool. The folder is data, never PowerShell source.
 * @module @deepseek-ai/dsh-godot/src/project-libraries
 */
import { execFile } from 'node:child_process'
import { tmpdir } from 'node:os'
import { win32 } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import type { ProjectLibrary } from './types.ts'
import { dllCandidates, RESTART_MANAGER } from './restart-manager.ts'

const MAX_LIBRARIES = 20
const Library = z.object({ file: z.string().min(1), process: z.string().min(1), pid: z.number().int().positive() })
// The module scan works even when policy disables Add-Type. Keep its records if the optional query times out.
const COMMAND = [
  '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
  '$root = $env:WASD_PROJECT_FOLDER',
  '$count = 0',
  'foreach ($p in (Get-Process -ErrorAction Stop)) {',
  '  try { $modules = $p.Modules } catch { continue }',
  '  foreach ($module in $modules) {',
  '    $file = $module.FileName',
  "    if ($file -and $file.EndsWith('.dll', [StringComparison]::OrdinalIgnoreCase) -and $file.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) {",
  '      [PSCustomObject]@{ file=$file; process=$p.ProcessName; pid=$p.Id } | ConvertTo-Json -Compress',
  '      $count += 1',
  `      if ($count -ge ${String(MAX_LIBRARIES)}) { exit 0 }`,
  '    }',
  '  }',
  '}',
  'if ($env:WASD_DLL_FILES) {',
  '  try {',
  "    Add-Type -ErrorAction Stop -TypeDefinition @'",
  RESTART_MANAGER,
  "'@",
  "    $paths = $env:WASD_DLL_FILES.Split('|')",
  '    foreach ($owner in [WasdLibraryOwners]::Find($paths)) {',
  '      [PSCustomObject]@{ file=$owner.File; process=$owner.Name; pid=$owner.Id } | ConvertTo-Json -Compress',
  '    }',
  '  } catch { if ($count -eq 0) { exit 1 } }',
  '}',
].join('\n')

/**
 * Validate each record and keep only paths inside the chosen folder.
 * @param folder - Windows path to the project.
 * @param output - UTF-8 JSON lines from the system tool.
 * @returns matching project-relative DLL paths and their owners.
 */
export function readLibraries(folder: string, output: string): ProjectLibrary[] {
  const libraries: ProjectLibrary[] = []
  const seen = new Set<string>()
  for (const line of output.split(/\r?\n/u)) {
    if (line.trim() === '') continue
    const row = Library.parse(JSON.parse(line))
    if (!win32.isAbsolute(row.file)) continue
    const file = win32.relative(folder, row.file)
    if (win32.isAbsolute(file) || file.startsWith('..\\') || !file.toLowerCase().endsWith('.dll')) continue
    const key = JSON.stringify([file.toLowerCase(), row.pid])
    if (seen.has(key)) continue
    seen.add(key)
    libraries.push({ ...row, file })
    if (libraries.length >= MAX_LIBRARIES) break
  }
  return libraries
}

/**
 * Check file owners and loaded libraries without writing to the project or stopping any foreign process.
 * @param folder - registered project root.
 * @param signal - cancellation.
 * @returns matching owners or null when the check fails.
 */
export async function projectLibraries(folder: string, signal: AbortSignal): Promise<ProjectLibrary[] | null> {
  if (process.platform !== 'win32') return []
  const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
  const powershell = win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const temp = tmpdir()
  try {
    // The pipe cannot occur in a Windows file name. Keep paths out of the command line and Windows script source.
    const candidates = await dllCandidates(folder, signal)
    const { stdout } = await promisify(execFile)(powershell, ['-NoProfile', '-NonInteractive', '-Command', COMMAND], {
      signal, windowsHide: true, timeout: 10_000, maxBuffer: 256 * 1024, encoding: 'utf8',
      cwd: win32.join(systemRoot, 'System32'),
      env: {
        SystemRoot: systemRoot, TEMP: temp, TMP: temp,
        WASD_PROJECT_FOLDER: win32.join(folder, '\\'), WASD_DLL_FILES: candidates.join('|'),
      },
    })
    return readLibraries(folder, stdout)
  } catch (error) {
    signal.throwIfAborted()
    // A timed-out query may still have produced useful, complete records from the module scan.
    if (error instanceof Error && 'stdout' in error && typeof error.stdout === 'string') {
      const complete = error.stdout.slice(0, error.stdout.lastIndexOf('\n') + 1)
      try {
        const known = readLibraries(folder, complete)
        if (known.length > 0) return known
      } catch {
        // A truncated or malformed response cannot support a reliable diagnosis.
        return null
      }
    }
    // The processes may already have exited and some systems disable PowerShell. A failed check never implies success.
    return null
  }
}
