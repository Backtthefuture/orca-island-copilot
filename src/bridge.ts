// Localhost-only authenticated HTTP/SSE bridge between the trusted worker and Orca灵动岛.app.
// Discovery metadata is atomically written to ~/Library/Application Support/OrcaIsland/bridge.json (0600).

import { randomBytes, timingSafeEqual } from 'node:crypto'
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { resolveHostOrcaPid, resolveOrcaAppPath } from './cli'
import type {
  HostThemeMode,
  IslandActionOutput,
  IslandSettings,
  IslandSnapshot,
  IslandThemePref,
  JumpTargetInput,
  SoundTriggerInput,
  SoundTriggerOutput
} from './protocol'

export const BRIDGE_VERSION = 1
export const DEFAULT_BRIDGE_DIR = join(homedir(), 'Library', 'Application Support', 'OrcaIsland')
export const DEFAULT_BRIDGE_FILE = join(DEFAULT_BRIDGE_DIR, 'bridge.json')
const MAX_BODY_BYTES = 64 * 1024
const SSE_PING_INTERVAL_MS = 20_000

export const ALLOWED_COMMANDS = [
  'sidebar.left.toggle',
  'sidebar.right.toggle',
  'view.tasks',
  'sidebar.search.toggle',
  'workspace.openBoard'
] as const

export type AllowedOrcaAction = typeof ALLOWED_COMMANDS[number]

export interface BridgeDiscoveryInfo {
  version: number
  port: number
  token: string
  pid: number
  hostOrcaPid: number | null
  orcaAppPath: string | null
  updatedAt: number
}

export interface IslandBridgeHandlers {
  getSnapshot: (refresh?: boolean) => Promise<IslandSnapshot>
  openWorkspace: (workspaceId: string) => Promise<IslandActionOutput>
  focusTerminal: (terminalId: string) => Promise<IslandActionOutput>
  sendTerminalText: (terminalId: string, text: string, enter: boolean) => Promise<IslandActionOutput>
  runCommand: (action: AllowedOrcaAction) => Promise<IslandActionOutput>
  updateSettings: (patch: Partial<IslandSettings>) => Promise<IslandSettings>
  testSound: (input: SoundTriggerInput) => Promise<SoundTriggerOutput>
  setPinned?: (pinned: boolean) => Promise<boolean>
  jumpOpen?: (target: JumpTargetInput) => Promise<IslandActionOutput>
  setThemePref?: (themePref: IslandThemePref) => Promise<{ ok: boolean; themePref: IslandThemePref; hostTheme: HostThemeMode | null }>
  completeItem?: (input: { number: number; uid?: string; host?: string; title?: string; botName?: string; chatId?: string }) => Promise<IslandActionOutput>
  ignoreItem?: (uid: string) => Promise<IslandActionOutput>
  batchResolveStale?: (input: { mode: 'done' | 'ignore'; items: Array<{ uid: string; number: number; host?: string }> }) => Promise<IslandActionOutput>
  restoreIgnored?: () => Promise<IslandActionOutput>
  markCompletedSeen?: (at?: number) => Promise<IslandActionOutput>
  onClientConnectionChange?: (connected: boolean) => void
  log?: (message: string) => void
}

export interface IslandBridgeOptions {
  discoveryFile?: string
  hostOrcaPid?: number | null
  orcaAppPath?: string | null
}

export interface IslandBridgeHandle {
  readonly port: number
  readonly token: string
  readonly discoveryFile: string
  readonly hostOrcaPid: number | null
  readonly connectedClients: number
  broadcast: (event: string, data: unknown) => number
  close: () => Promise<void>
}

function isLoopback(addr: string | undefined): boolean {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1'
}

function tokensEqual(expected: string, provided: string): boolean {
  const a = Buffer.from(expected, 'utf8')
  const b = Buffer.from(provided, 'utf8')
  if (a.byteLength !== b.byteLength) return false
  return timingSafeEqual(a, b)
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(payload, 'utf8')
  })
  res.end(payload)
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.byteLength
    if (total > MAX_BODY_BYTES) {
      throw Object.assign(new Error('Body too large'), { statusCode: 413 })
    }
    chunks.push(buf)
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (!raw) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw Object.assign(new Error('Invalid JSON'), { statusCode: 400 })
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw Object.assign(new Error('JSON object required'), { statusCode: 400 })
  }
  return parsed as Record<string, unknown>
}

async function writeDiscoveryAtomically(filePath: string, info: BridgeDiscoveryInfo): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 })
  const tmpFile = `${filePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  await writeFile(tmpFile, `${JSON.stringify(info, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  try {
    await chmod(tmpFile, 0o600)
  } catch {
    // Ignore chmod failures on non-POSIX filesystems.
  }
  await rename(tmpFile, filePath)
}

async function removeDiscoveryIfOwned(filePath: string, token: string): Promise<void> {
  try {
    const raw = await readFile(filePath, 'utf8')
    const parsed = JSON.parse(raw) as Partial<BridgeDiscoveryInfo>
    if (typeof parsed.token === 'string' && tokensEqual(token, parsed.token)) {
      await unlink(filePath)
    }
  } catch {
    // Already removed or replaced by a newer worker.
  }
}

export async function startIslandBridge(
  handlers: IslandBridgeHandlers,
  options?: IslandBridgeOptions
): Promise<IslandBridgeHandle> {
  const discoveryFile = options?.discoveryFile ?? DEFAULT_BRIDGE_FILE
  const orcaAppPath = options?.orcaAppPath !== undefined ? options.orcaAppPath : resolveOrcaAppPath()
  const hostOrcaPid =
    options?.hostOrcaPid !== undefined
      ? options.hostOrcaPid
      : process.platform === 'darwin'
        ? await resolveHostOrcaPid(orcaAppPath)
        : null
  const token = randomBytes(32).toString('hex')
  const sseClients = new Set<ServerResponse>()
  let closed = false

  function detachClient(res: ServerResponse): void {
    if (!sseClients.delete(res)) return
    if (sseClients.size === 0) handlers.onClientConnectionChange?.(false)
  }

  function writeSse(res: ServerResponse, frame: string): boolean {
    if (!res.destroyed && !res.writableEnded) {
      try {
        res.write(frame)
        return true
      } catch {
        res.destroy()
      }
    }
    detachClient(res)
    return false
  }

  const server: Server = createServer(async (req, res) => {
    try {
      if (!isLoopback(req.socket.remoteAddress)) {
        sendJson(res, 403, { ok: false, error: 'loopback_only' })
        return
      }
      if (req.headers.origin !== undefined) {
        sendJson(res, 403, { ok: false, error: 'origin_not_allowed' })
        return
      }
      const auth = typeof req.headers.authorization === 'string' ? req.headers.authorization : ''
      const provided = auth.startsWith('Bearer ') ? auth.slice('Bearer '.length).trim() : ''
      if (!provided || !tokensEqual(token, provided)) {
        sendJson(res, 401, { ok: false, error: 'unauthorized' })
        return
      }

      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      const method = (req.method ?? 'GET').toUpperCase()

      if (method === 'GET' && url.pathname === '/health') {
        sendJson(res, 200, { ok: true, version: BRIDGE_VERSION, pid: process.pid, hostOrcaPid })
        return
      }

      if (method === 'GET' && url.pathname === '/snapshot') {
        const refresh = url.searchParams.get('refresh') === '1'
        const snapshot = await handlers.getSnapshot(refresh)
        sendJson(res, 200, { ok: true, snapshot })
        return
      }

      if (method === 'GET' && url.pathname === '/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-store',
          Connection: 'keep-alive'
        })
        const wasEmpty = sseClients.size === 0
        sseClients.add(res)
        if (wasEmpty) handlers.onClientConnectionChange?.(true)
        req.on('close', () => detachClient(res))
        res.on('error', () => detachClient(res))

        const snap = await handlers.getSnapshot(false)
        writeSse(res, `event: snapshot\ndata: ${JSON.stringify(snap)}\n\n`)
        return
      }

      if (method === 'POST' && url.pathname === '/action') {
        const body = await readJsonBody(req)
        const actionMethod = typeof body.method === 'string' ? body.method : ''
        const params = (body.params && typeof body.params === 'object' && !Array.isArray(body.params))
          ? (body.params as Record<string, unknown>)
          : {}

        if (actionMethod === 'workspace.open') {
          const workspaceId = typeof params.workspaceId === 'string' ? params.workspaceId.trim() : ''
          if (!workspaceId) {
            sendJson(res, 400, { ok: false, error: 'workspaceId_required' })
            return
          }
          sendJson(res, 200, await handlers.openWorkspace(workspaceId))
          return
        }

        if (actionMethod === 'terminal.focus') {
          const terminalId = typeof params.terminalId === 'string' ? params.terminalId.trim() : ''
          if (!terminalId) {
            sendJson(res, 400, { ok: false, error: 'terminalId_required' })
            return
          }
          sendJson(res, 200, await handlers.focusTerminal(terminalId))
          return
        }

        if (actionMethod === 'terminal.sendText') {
          const terminalId = typeof params.terminalId === 'string' ? params.terminalId.trim() : ''
          const text = typeof params.text === 'string' ? params.text : ''
          const enter = params.enter !== false
          if (!terminalId || !text) {
            sendJson(res, 400, { ok: false, error: 'terminalId_and_text_required' })
            return
          }
          sendJson(res, 200, await handlers.sendTerminalText(terminalId, text, enter))
          return
        }

        if (actionMethod === 'commands.run') {
          const command = ALLOWED_COMMANDS.find(c => c === params.action)
          if (!command) {
            sendJson(res, 403, { ok: false, error: 'command_not_allowed' })
            return
          }
          sendJson(res, 200, await handlers.runCommand(command))
          return
        }

        if (actionMethod === 'settings.update') {
          const settings = await handlers.updateSettings(params as Partial<IslandSettings>)
          sendJson(res, 200, { ok: true, settings })
          return
        }

        if (actionMethod === 'island.pinState') {
          const pinned = Boolean(params.pinned)
          const next = handlers.setPinned ? await handlers.setPinned(pinned) : pinned
          sendJson(res, 200, { ok: true, pinned: next })
          return
        }

        if (actionMethod === 'jump.open') {
          if (!handlers.jumpOpen) {
            sendJson(res, 501, { ok: false, error: 'not_supported' })
            return
          }
          const kind =
            params.kind === 'session' || params.kind === 'needs_you' || params.kind === 'completed' || params.kind === 'stale'
              ? params.kind
              : undefined
          const target: JumpTargetInput = {
            kind,
            workspaceId: typeof params.workspaceId === 'string' ? params.workspaceId : null,
            terminalId: typeof params.terminalId === 'string' ? params.terminalId : null,
            botId: typeof params.botId === 'string' ? params.botId : undefined,
            botName: typeof params.botName === 'string' ? params.botName : undefined,
            workspaceName: typeof params.workspaceName === 'string' ? params.workspaceName : undefined,
            title: typeof params.title === 'string' ? params.title : undefined,
            chatId: typeof params.chatId === 'string' ? params.chatId : undefined,
            host: typeof params.host === 'string' ? params.host : undefined,
            completedAt: typeof params.completedAt === 'number' && Number.isFinite(params.completedAt) ? params.completedAt : undefined
          }
          sendJson(res, 200, await handlers.jumpOpen(target))
          return
        }

        if (actionMethod === 'theme.setPref') {
          const rawPref = typeof params.themePref === 'string' ? params.themePref.trim().toLowerCase() : ''
          const pref: IslandThemePref = rawPref === 'dark' ? 'dark' : rawPref === 'light' ? 'light' : 'auto'
          if (!handlers.setThemePref) {
            sendJson(res, 501, { ok: false, error: 'not_supported' })
            return
          }
          sendJson(res, 200, await handlers.setThemePref(pref))
          return
        }

        if (actionMethod === 'sound.test') {
          const category = params.category as SoundTriggerInput['category']
          if (!['task.working', 'input.required', 'task.complete', 'task.error'].includes(category)) {
            sendJson(res, 400, { ok: false, error: 'invalid_category' })
            return
          }
          const result = await handlers.testSound({
            category,
            pack: typeof params.pack === 'string' ? (params.pack as SoundTriggerInput['pack']) : undefined,
            force: params.force !== false
          })
          sendJson(res, 200, { ok: true, result })
          return
        }

        if (actionMethod === 'triage.completeItem') {
          const num = typeof params.number === 'number' ? Math.floor(params.number) : 0
          if (num <= 0) {
            sendJson(res, 400, { ok: false, error: 'item_number_required' })
            return
          }
          if (!handlers.completeItem) {
            sendJson(res, 501, { ok: false, error: 'not_supported' })
            return
          }
          sendJson(res, 200, await handlers.completeItem({
            number: num,
            uid: typeof params.uid === 'string' ? params.uid : undefined,
            host: typeof params.host === 'string' ? params.host : undefined,
            title: typeof params.title === 'string' ? params.title : undefined,
            botName: typeof params.botName === 'string' ? params.botName : undefined,
            chatId: typeof params.chatId === 'string' ? params.chatId : undefined
          }))
          return
        }

        if (actionMethod === 'triage.ignoreItem') {
          const uid = typeof params.uid === 'string' ? params.uid.trim() : ''
          if (!uid) {
            sendJson(res, 400, { ok: false, error: 'uid_required' })
            return
          }
          if (!handlers.ignoreItem) {
            sendJson(res, 501, { ok: false, error: 'not_supported' })
            return
          }
          sendJson(res, 200, await handlers.ignoreItem(uid))
          return
        }

        if (actionMethod === 'triage.batchResolveStale') {
          const mode = params.mode === 'done' || params.mode === 'ignore' ? params.mode : null
          const rawItems = Array.isArray(params.items) ? params.items : []
          if (!mode || rawItems.length === 0) {
            sendJson(res, 400, { ok: false, error: 'mode_and_items_required' })
            return
          }
          if (!handlers.batchResolveStale) {
            sendJson(res, 501, { ok: false, error: 'not_supported' })
            return
          }
          const items = rawItems
            .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
            .map(x => ({
              uid: typeof x.uid === 'string' ? x.uid : '',
              number: typeof x.number === 'number' ? Math.floor(x.number) : 0,
              host: typeof x.host === 'string' ? x.host : undefined
            }))
            .filter(x => x.uid || x.number > 0)
          sendJson(res, 200, await handlers.batchResolveStale({ mode, items }))
          return
        }

        if (actionMethod === 'triage.restoreIgnored') {
          if (!handlers.restoreIgnored) {
            sendJson(res, 501, { ok: false, error: 'not_supported' })
            return
          }
          sendJson(res, 200, await handlers.restoreIgnored())
          return
        }

        if (actionMethod === 'triage.markCompletedSeen') {
          if (!handlers.markCompletedSeen) {
            sendJson(res, 501, { ok: false, error: 'not_supported' })
            return
          }
          const at = typeof params.at === 'number' && Number.isFinite(params.at) ? params.at : undefined
          sendJson(res, 200, await handlers.markCompletedSeen(at))
          return
        }

        sendJson(res, 403, { ok: false, error: 'method_not_allowed' })
        return
      }

      sendJson(res, 404, { ok: false, error: 'not_found' })
    } catch (error) {
      const status = typeof (error as { statusCode?: number })?.statusCode === 'number'
        ? (error as { statusCode: number }).statusCode
        : 500
      sendJson(res, status, { ok: false, error: error instanceof Error ? error.message : 'internal_error' })
    }
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  server.unref?.()

  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0

  await writeDiscoveryAtomically(discoveryFile, {
    version: BRIDGE_VERSION,
    port,
    token,
    pid: process.pid,
    hostOrcaPid,
    orcaAppPath,
    updatedAt: Date.now()
  })

  const pingTimer = setInterval(() => {
    for (const client of [...sseClients]) {
      writeSse(client, `: ping ${Date.now()}\n\n`)
    }
  }, SSE_PING_INTERVAL_MS)
  ;(pingTimer as unknown as { unref?: () => void }).unref?.()

  return {
    port,
    token,
    discoveryFile,
    hostOrcaPid,
    get connectedClients() {
      return sseClients.size
    },
    broadcast(event: string, data: unknown): number {
      if (closed || sseClients.size === 0) return 0
      const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
      let delivered = 0
      for (const client of [...sseClients]) {
        if (writeSse(client, frame)) delivered += 1
      }
      return delivered
    },
    async close(): Promise<void> {
      if (closed) return
      closed = true
      clearInterval(pingTimer)
      for (const client of [...sseClients]) {
        try {
          client.end()
        } catch {
          // ignore
        }
      }
      sseClients.clear()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await removeDiscoveryIfOwned(discoveryFile, token)
    }
  }
}
