// Host-bundled Orca CLI discovery and parent-process PID resolution.
// Compatible with AppTranslocation and multiple Orca instances; no upper-bound version lock.

import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, posix } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export interface CliContext {
  platform: string
  command?: string
  resourcesPath?: string
  workerEntry?: string
  execPath?: string
  path?: string
}

function* onPath(command: string, pathEnv: string | undefined) {
  for (const dir of (pathEnv ?? '/usr/bin:/bin').split(':')) {
    if (posix.isAbsolute(dir)) yield posix.join(dir, command)
  }
}

export function currentOrcaResources(
  ctx: CliContext = {
    platform: process.platform,
    resourcesPath: (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath,
    workerEntry: process.argv[1],
    execPath: process.execPath
  }
): string | null {
  if (ctx.platform !== 'darwin') return null
  const entry = ctx.workerEntry?.match(
    /^(\/.+\.app\/Contents\/Resources)\/app\.asar(?:\.unpacked)?\/out\/main\/plugin-host-entry\.js$/
  )
  if (entry) return entry[1]
  const executable = ctx.execPath?.match(
    /^(\/.+?\.app\/Contents)\/(?:(?:Frameworks|Helpers)\/[^/]+\.app\/Contents\/)?MacOS\/[^/]+$/
  )
  if (executable) return posix.join(executable[1], 'Resources')
  return ctx.resourcesPath?.match(/^(\/.+\.app\/Contents\/Resources)\/?$/)?.[1] ?? null
}

export function resolveOrcaAppPath(ctx?: Partial<CliContext>): string | null {
  const platform = ctx?.platform ?? process.platform
  if (platform !== 'darwin') return null
  const resources = currentOrcaResources({
    platform,
    resourcesPath: ctx?.resourcesPath ?? (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath,
    workerEntry: ctx?.workerEntry ?? process.argv[1],
    execPath: ctx?.execPath ?? process.execPath
  })
  return resources ? dirname(dirname(resources)) : null
}

function* macCandidates(ctx: CliContext, command: string) {
  if (posix.isAbsolute(command)) yield command
  else if (command && !command.includes('/')) yield* onPath(command, ctx.path)

  const resources = currentOrcaResources(ctx)
  if (resources) yield posix.join(resources, 'bin', 'orca')
  yield* onPath('orca', ctx.path)
}

export async function resolveOrcaCli(
  ctx: CliContext = {
    platform: process.platform,
    command: process.env.ORCA_CLI_COMMAND,
    resourcesPath: (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath,
    workerEntry: process.argv[1],
    execPath: process.execPath,
    path: process.env.PATH
  }
): Promise<string> {
  const command = ctx.command?.trim() ?? ''
  if (ctx.platform !== 'darwin') return command || 'orca'

  const seen = new Set<string>()
  for (const file of macCandidates(ctx, command)) {
    if (seen.has(file)) continue
    seen.add(file)
    try {
      if (!(await stat(file)).isFile()) continue
      await access(file, constants.X_OK)
      return file
    } catch {
      // Try next candidate.
    }
  }
  throw Object.assign(new Error('Orca CLI unavailable'), { code: 'ENOENT' })
}

type ParentRow = { ppid: number; executable: string }
type ReadParent = (pid: number) => Promise<ParentRow | null>

async function readParent(pid: number): Promise<ParentRow | null> {
  const { stdout } = await execFileAsync('/bin/ps', ['-ww', '-o', 'ppid=,comm=', '-p', String(pid)], {
    env: { HOME: homedir(), PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' },
    timeout: 750,
    maxBuffer: 8192
  })
  const match = stdout.trim().match(/^(\d+)\s+(\/.+)$/)
  return match ? { ppid: Number(match[1]), executable: match[2] } : null
}

export async function resolveHostOrcaPid(
  appPath: string | null,
  first = process.ppid,
  read: ReadParent = readParent
): Promise<number | null> {
  if (!appPath?.startsWith('/') || !appPath.endsWith('.app')) return null
  const main = join(appPath, 'Contents/MacOS/Orca')
  const seen = new Set<number>([process.pid])
  let pid = first
  try {
    while (Number.isSafeInteger(pid) && pid > 1 && !seen.has(pid) && seen.size <= 12) {
      seen.add(pid)
      const row = await read(pid)
      if (!row) break
      if (row.executable === main) return pid
      if (row.executable.endsWith('.app/Contents/MacOS/Orca')) break
      pid = row.ppid
    }
  } catch {
    // Parent exited or ps unavailable.
  }
  return null
}

export function isSupportedOrcaVersion(version: string): boolean {
  const match = version.trim().match(/^(\d+)\.(\d+)\.(\d+)/)
  if (!match) return false
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3])
  if (major > 1) return true
  if (major < 1) return false
  if (minor > 4) return true
  if (minor < 4) return false
  return patch >= 300
}
