// Trusted worker for Orca Island Copilot (local.island-copilot v2.1).
// Aggregates live Orca agents, workspaces, smart-partitioned Needs you queue (moved-on + 24h),
// 24h recent completions stream, dual-track resolution (done / ignore), real usage metrics,
// broadcasts millisecond SSE events and non-blocking <5ms tool pulses to Orca灵动岛.app,
// and serves the right-sidebar Island Deck panel.

import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { Disposable, OrcaWorkerApi } from 'orca/worker'
import { startIslandBridge, type AllowedOrcaAction, type IslandBridgeHandle } from './bridge'
import { resolveOrcaCli } from './cli'
import {
  aggregateRecentCompleted,
  cleanCompletionSummary,
  completeBotItemViaCli,
  DEFAULT_SETTINGS,
  DEFAULT_TRIAGE_FILE,
  DEFAULT_TRIAGE_STATE,
  formatStatusBarText,
  groupActiveAgentSessions,
  isGenericAgentTitle,
  isRemoteHostTag,
  isSyntheticGroupChatId,
  mergeTriageStates,
  normalizeSettings,
  normalizeThemePref,
  normalizeTriageState,
  parseActiveLocalBotIdsFromCliJson,
  parseBotChatsLastActivity,
  parseWorktreePsDoneSessions,
  partitionNeedsYouByStaleness,
  readLocalBotGroups,
  readLocalBotNames,
  readLocalNeedsYouSummary,
  readLocalRecentDoneItems,
  readLocalUsageRings,
  readTriageStateFile,
  resolveSessionEntity,
  resolveWorkspaceForJump,
  runControlledBatch,
  sanitizedCliEnv,
  sortAgentItems,
  writeTriageStateFile,
  type BotGroupInfo,
  type NeedsYouSummary,
  type OrcaCliRunner,
  type WorkspaceCandidate
} from './data'
import './protocol'
import type {
  ActivityEventItem,
  AgentSummaryItem,
  HostThemeMode,
  IslandActionOutput,
  IslandSettings,
  IslandSnapshot,
  IslandThemePref,
  IslandTriageState,
  JumpTargetInput,
  NeedsYouItem,
  RecentCompletedItem,
  SoundCategory,
  SoundTriggerInput,
  SoundTriggerOutput,
  ToolPulsePayload,
  UsageRingMetric
} from './protocol'
import { mapAgentStateToSoundCategory, SoundThrottle, VOICE_PACKS } from './sound-packs'

const execFileAsync = promisify(execFile)
const STATUS_BAR_ID = 'island-status'
const STORAGE_HISTORY_KEY = 'island.recentEvents'
const STORAGE_TRIAGE_KEY = 'island.triageState'
const STORAGE_THEME_PREF_KEY = 'island.themePref'
const STORAGE_HOST_THEME_KEY = 'island.hostTheme'
const ISLAND_APP_NAME = 'Orca灵动岛.app'
const ISLAND_BIN_NAME = 'OrcaIslandCopilot'
const BOT_CHATS_CACHE_TTL_MS = 45_000
const WORKTREE_DONE_CACHE_TTL_MS = 30_000

export interface WorkerDeps {
  enableBridge: boolean
  enablePolling: boolean
  bridgeDiscoveryFile?: string
  triageStateFile?: string
  readActiveBotIds?: () => Promise<Set<string> | null>
  readNeedsYouSummary?: (activeBotIds: Set<string> | null) => Promise<NeedsYouSummary>
  readNeedsYou: () => Promise<NeedsYouItem[]>
  readBotChatsLastActivity?: (botNames: string[]) => Promise<Map<string, number>>
  readRecentDoneItems?: (activeBotIds: Set<string> | null) => Promise<RecentCompletedItem[]>
  readWorktreeDoneSessions?: () => Promise<RecentCompletedItem[]>
  readBotGroups?: () => Promise<BotGroupInfo[]>
  readBotNames?: () => Promise<Map<string, string>>
  readUsageRings: () => Promise<UsageRingMetric[]>
  findIslandApp: () => Promise<string | null>
  launchIslandApp: (appPath: string, args: string[]) => Promise<IslandActionOutput>
  runOrcaCli: OrcaCliRunner
  now: () => number
}

async function defaultFindIslandApp(): Promise<string | null> {
  if (process.platform !== 'darwin') return null
  const candidates: string[] = []
  try {
    const pluginRoot = fileURLToPath(new URL('../', import.meta.url))
    candidates.push(join(pluginRoot, 'island', 'dist', ISLAND_APP_NAME))
  } catch {
    // Ignore non-file URL environments.
  }
  candidates.push(join('/Applications', ISLAND_APP_NAME), join(homedir(), 'Applications', ISLAND_APP_NAME))
  for (const appPath of candidates) {
    try {
      const bin = join(appPath, 'Contents', 'MacOS', ISLAND_BIN_NAME)
      if (!(await stat(bin)).isFile()) continue
      await access(bin, constants.X_OK)
      return appPath
    } catch {
      // Try next candidate.
    }
  }
  return null
}

async function defaultLaunchIslandApp(appPath: string, args: string[]): Promise<IslandActionOutput> {
  try {
    await execFileAsync('/usr/bin/open', ['-a', appPath, '--args', ...args], { timeout: 5000 })
    return { ok: true, message: '已唤起原生 Orca 灵动岛' }
  } catch {
    return { ok: false, message: '唤起 Orca灵动岛.app 失败，请检查应用权限。' }
  }
}

async function defaultRunOrcaCli(args: string[], options?: { cleanEnv?: boolean }): Promise<string> {
  const cli = await resolveOrcaCli()
  const { stdout } = await execFileAsync(cli, args, {
    timeout: 7000,
    maxBuffer: 4 * 1024 * 1024,
    env: options?.cleanEnv ? sanitizedCliEnv() : process.env
  })
  return stdout
}

function isProductionWorkerHost(): boolean {
  const entry = process.argv[1] ?? ''
  return entry.includes('plugin-host-entry')
}

const DEFAULT_DEPS: WorkerDeps = {
  enableBridge: isProductionWorkerHost(),
  enablePolling: isProductionWorkerHost(),
  triageStateFile: isProductionWorkerHost() ? DEFAULT_TRIAGE_FILE : undefined,
  readActiveBotIds: isProductionWorkerHost()
    ? async () => {
        try {
          const out = await defaultRunOrcaCli(['bot', 'list', '--environment', 'local', '--json'])
          return parseActiveLocalBotIdsFromCliJson(out)
        } catch {
          return null
        }
      }
    : () => Promise.resolve(null),
  readNeedsYouSummary: isProductionWorkerHost()
    ? (activeBotIds) => readLocalNeedsYouSummary(undefined, { activeBotIds, displayLimit: 120 })
    : () => Promise.resolve({ totalCount: 0, items: [], maxCreatedByChat: new Map() }),
  readNeedsYou: () => Promise.resolve([]),
  readRecentDoneItems: isProductionWorkerHost()
    ? (activeBotIds) => readLocalRecentDoneItems(undefined, { activeBotIds, limit: 16 })
    : () => Promise.resolve([]),
  readBotGroups: isProductionWorkerHost()
    ? async () => {
        const names = await readLocalBotNames().catch(() => new Map<string, string>())
        return readLocalBotGroups(undefined, names)
      }
    : () => Promise.resolve([]),
  readBotNames: isProductionWorkerHost()
    ? () => readLocalBotNames()
    : () => Promise.resolve(new Map<string, string>()),
  readUsageRings: () => (isProductionWorkerHost() ? readLocalUsageRings() : Promise.resolve([])),
  findIslandApp: defaultFindIslandApp,
  launchIslandApp: defaultLaunchIslandApp,
  runOrcaCli: defaultRunOrcaCli,
  now: () => Date.now()
}

let activeDispose: (() => Promise<void> | void) | null = null

export function activateWithDeps(orca: OrcaWorkerApi, overrides?: Partial<WorkerDeps>): void {
  if (activeDispose) {
    void activeDispose()
    activeDispose = null
  }

  const deps: WorkerDeps = { ...DEFAULT_DEPS, ...overrides }
  const disposables: Disposable[] = []
  const throttle = new SoundThrottle()

  let settings: IslandSettings = { ...DEFAULT_SETTINGS }
  let triageState: IslandTriageState = { ...DEFAULT_TRIAGE_STATE }
  let themePref: IslandThemePref = 'auto'
  let themePrefExplicitlySet = false
  let liveHostTheme: HostThemeMode | null = null
  let cachedHostTheme: HostThemeMode | null = null
  let bridge: IslandBridgeHandle | null = null
  let islandConnected = false
  let islandPinned = false
  let islandAppPath: string | null = null
  let toolPulseCount = 0
  let workspaceCount = 0
  let lastSound: IslandSnapshot['lastSound'] = null
  let recentEvents: ActivityEventItem[] = []
  let rawNeedsYou: NeedsYouItem[] = []
  let maxCreatedByChat = new Map<string, number>()
  let chatLastActivityByBotChat = new Map<string, number>()
  let freshNeedsYou: NeedsYouItem[] = []
  let staleNeedsYou: NeedsYouItem[] = []
  let ignoredNeedsYouCount = 0
  let doneItemsSource: RecentCompletedItem[] = []
  let worktreeDoneSource: RecentCompletedItem[] = []
  let liveCompletedBuffer: RecentCompletedItem[] = []
  let recentCompleted: RecentCompletedItem[] = []
  let unreadDoneCount = 0
  let usageRings: UsageRingMetric[] = []
  let cachedWorkspaces: WorkspaceCandidate[] = []
  let botGroups: BotGroupInfo[] = []
  let knownBotNames = new Set<string>()
  const cachedWorkspacesById = new Map<string, WorkspaceCandidate>()
  const agentMap = new Map<string, AgentSummaryItem>()
  const workspaceNames = new Map<string, string>()

  function currentHostTheme(): HostThemeMode | null {
    return liveHostTheme ?? cachedHostTheme
  }

  const storageHydrationPromise: Promise<void> = (async () => {
    try {
      const saved = await orca.storage.get(STORAGE_HISTORY_KEY)
      if (Array.isArray(saved)) {
        recentEvents = (saved as unknown as ActivityEventItem[]).slice(0, 24)
      }
      const savedThemePref = await orca.storage.get(STORAGE_THEME_PREF_KEY)
      if (typeof savedThemePref === 'string' && !themePrefExplicitlySet) {
        themePref = normalizeThemePref(savedThemePref)
      }
      const savedHostTheme = await orca.storage.get(STORAGE_HOST_THEME_KEY)
      if ((savedHostTheme === 'light' || savedHostTheme === 'dark') && liveHostTheme === null) {
        cachedHostTheme = savedHostTheme
      }
    } catch {
      // Ignore empty storage.
    }
  })()

  const botChatsCache = new Map<string, { fetchedAt: number; map: Map<string, number> }>()
  let worktreeDoneCache: { fetchedAt: number; items: RecentCompletedItem[] } | null = null

  async function syncTriageStateFromDiskAndStorage(): Promise<void> {
    let merged = triageState
    try {
      const saved = await orca.storage.get(STORAGE_TRIAGE_KEY)
      if (saved) merged = mergeTriageStates(merged, normalizeTriageState(saved))
    } catch {
      // ignore
    }
    if (deps.triageStateFile) {
      const fileState = await readTriageStateFile(deps.triageStateFile)
      if (fileState) merged = mergeTriageStates(merged, fileState)
    }
    triageState = merged
  }

  async function persistTriageState(next: IslandTriageState): Promise<void> {
    triageState = normalizeTriageState({ ...next, updatedAt: deps.now() })
    await orca.storage
      .set(STORAGE_TRIAGE_KEY, triageState as unknown as import('orca/worker').JsonValue)
      .catch(() => {})
    if (deps.triageStateFile) {
      await writeTriageStateFile(triageState, deps.triageStateFile).catch(() => {})
    }
  }

  async function fetchBotChatsActivityWithCache(botNames: string[]): Promise<Map<string, number>> {
    if (deps.readBotChatsLastActivity) {
      return deps.readBotChatsLastActivity(botNames).catch(() => new Map<string, number>())
    }
    if (!isProductionWorkerHost()) return new Map<string, number>()

    const nowMs = deps.now()
    const combined = new Map<string, number>()
    const toFetch: string[] = []
    for (const name of Array.from(new Set(botNames)).filter(Boolean)) {
      const cached = botChatsCache.get(name)
      if (cached && nowMs - cached.fetchedAt < BOT_CHATS_CACHE_TTL_MS) {
        for (const [k, v] of cached.map) combined.set(k, v)
      } else {
        toFetch.push(name)
      }
    }

    if (toFetch.length > 0) {
      await runControlledBatch(toFetch.slice(0, 12), 4, async (botName) => {
        try {
          const out = await deps.runOrcaCli(['bot', 'chats', '--bot', botName, '--json'], { cleanEnv: true })
          const parsed = parseBotChatsLastActivity(out, botName)
          botChatsCache.set(botName, { fetchedAt: nowMs, map: parsed })
          for (const [k, v] of parsed) combined.set(k, v)
        } catch {
          botChatsCache.set(botName, { fetchedAt: nowMs, map: new Map() })
        }
      })
    }
    return combined
  }

  async function fetchWorktreeDoneWithCache(): Promise<RecentCompletedItem[]> {
    if (deps.readWorktreeDoneSessions) {
      return deps.readWorktreeDoneSessions().catch(() => [])
    }
    if (!isProductionWorkerHost()) return []

    const nowMs = deps.now()
    if (worktreeDoneCache && nowMs - worktreeDoneCache.fetchedAt < WORKTREE_DONE_CACHE_TTL_MS) {
      return worktreeDoneCache.items
    }
    try {
      const out = await deps.runOrcaCli(['worktree', 'ps', '--since', '24h', '--json'], { cleanEnv: true })
      const parsed = parseWorktreePsDoneSessions(out, nowMs, { botGroups, knownBotNames })
      worktreeDoneCache = { fetchedAt: nowMs, items: parsed }
      return parsed
    } catch {
      return worktreeDoneCache?.items ?? []
    }
  }

  function recomputeLayeredViews(): void {
    const nowMs = deps.now()
    const ignoredSet = new Set(triageState.ignoredItemUids)
    const part = partitionNeedsYouByStaleness(rawNeedsYou, {
      ignoredUids: ignoredSet,
      maxCreatedByChat,
      chatLastActivityByBotChat,
      nowMs
    })
    freshNeedsYou = part.fresh
    staleNeedsYou = part.stale
    ignoredNeedsYouCount = part.ignoredCount

    const aggregated = aggregateRecentCompleted(
      [...liveCompletedBuffer, ...doneItemsSource, ...worktreeDoneSource],
      {
        lastSeenCompletedAt: triageState.lastSeenCompletedAt,
        nowMs,
        limit: 8,
        botGroups,
        knownBotNames,
        workspacesById: cachedWorkspacesById
      }
    )
    recentCompleted = aggregated.items
    unreadDoneCount = aggregated.unreadCount
  }

  function recordEvent(
    kind: ActivityEventItem['kind'],
    tone: ActivityEventItem['tone'],
    title: string,
    detail: string
  ): void {
    const entry: ActivityEventItem = {
      id: `${deps.now()}-${Math.random().toString(36).slice(2, 7)}`,
      kind,
      tone,
      title,
      detail,
      at: deps.now()
    }
    recentEvents = [entry, ...recentEvents].slice(0, 24)
    void orca.storage.set(STORAGE_HISTORY_KEY, recentEvents.slice(0, 12) as unknown as import('orca/worker').JsonValue).catch(() => {})
  }

  function buildSnapshot(): IslandSnapshot {
    recomputeLayeredViews()
    const rawAgents = Array.from(agentMap.values())
    const groupedActive = groupActiveAgentSessions(rawAgents, {
      botGroups,
      knownBotNames,
      workspacesById: cachedWorkspacesById
    })
    const doneAgents = sortAgentItems(rawAgents.filter((a) => a.state === 'done'))
    const agents = [...groupedActive, ...doneAgents]
    const counts = {
      working: groupedActive.filter(a => a.state === 'working').length,
      waiting: groupedActive.filter(a => a.state === 'waiting' || a.state === 'blocked').length,
      // Strictly fresh Needs you count (v2.1 noise reduction)
      needsYou: freshNeedsYou.length,
      staleNeedsYou: staleNeedsYou.length,
      ignoredNeedsYou: ignoredNeedsYouCount,
      unreadDone: unreadDoneCount,
      recentCompleted: recentCompleted.length,
      done: doneAgents.length,
      workspaces: workspaceCount,
      toolPulses: toolPulseCount
    }
    return {
      updatedAt: deps.now(),
      bridgePort: bridge?.port ?? null,
      islandConnected,
      islandAppAvailable: Boolean(islandAppPath),
      pinned: islandPinned,
      themePref,
      hostTheme: currentHostTheme(),
      settings: { ...settings },
      counts,
      agents,
      needsYou: freshNeedsYou.slice(0, 50),
      staleNeedsYou: staleNeedsYou.slice(0, 80),
      recentCompleted: recentCompleted.slice(0, 8),
      lastSeenCompletedAt: triageState.lastSeenCompletedAt,
      ignoredCount: triageState.ignoredItemUids.length,
      usageRings: usageRings.slice(0, 6),
      recentEvents: recentEvents.slice(0, 16),
      lastSound
    }
  }

  function broadcastSnapshot(): IslandSnapshot {
    const snapshot = buildSnapshot()
    bridge?.broadcast('snapshot', snapshot)
    orca.panels.post('island.state', snapshot)
    const status = formatStatusBarText({
      working: snapshot.counts.working,
      waiting: snapshot.counts.waiting,
      needsYou: snapshot.counts.needsYou,
      muted: snapshot.settings.muted,
      usageRings: snapshot.usageRings
    })
    void orca.host.call('statusBar.update', {
      id: STATUS_BAR_ID,
      text: status.text,
      tone: status.tone,
      tooltip: `声效包：${VOICE_PACKS[settings.voicePack].shortName} · 鲜活待拍 ${snapshot.counts.needsYou} / 收拢旧卡 ${snapshot.counts.staleNeedsYou ?? 0} · 点击唤起灵动岛`
    }).catch(() => {})
    return snapshot
  }

  function triggerSound(input: SoundTriggerInput): SoundTriggerOutput {
    const pack = input.pack ?? settings.voicePack
    const cue = VOICE_PACKS[pack].cues[input.category]
    const check = throttle.shouldPlay(input.category, deps.now(), settings.cooldownSec, {
      muted: settings.muted && !input.force,
      force: input.force
    })
    const delivered = check.allowed
      ? (bridge?.broadcast('sound', {
          pack,
          category: input.category,
          file: cue.file,
          label: cue.line,
          volume: settings.volume,
          reason: input.reason ?? cue.title,
          at: deps.now()
        }) ?? 0) > 0
      : false

    lastSound = {
      pack,
      category: input.category,
      label: cue.line,
      throttled: check.throttled,
      at: deps.now()
    }
    if (check.allowed) {
      recordEvent('sound', input.category === 'task.error' ? 'danger' : 'accent', `${VOICE_PACKS[pack].shortName} · ${cue.title}`, cue.line)
    }
    broadcastSnapshot()
    return {
      played: check.allowed,
      throttled: check.throttled,
      muted: check.muted,
      pack,
      category: input.category,
      label: cue.line,
      deliveredToIsland: delivered
    }
  }

  async function refreshState(): Promise<IslandSnapshot> {
    await syncTriageStateFromDiskAndStorage()

    try {
      const rawSettings = await orca.settings.get()
      settings = normalizeSettings(rawSettings as Record<string, unknown>)
    } catch {
      // Keep current settings if settings store unavailable.
    }

    const activeBotIdsPromise = deps.readActiveBotIds
      ? deps.readActiveBotIds().catch(() => null)
      : Promise.resolve(null)

    const needsYouSummaryPromise: Promise<NeedsYouSummary> = overrides?.readNeedsYou && !overrides?.readNeedsYouSummary
      ? deps.readNeedsYou().then(items => ({ totalCount: items.length, items, maxCreatedByChat: new Map() })).catch(() => ({ totalCount: 0, items: [], maxCreatedByChat: new Map() }))
      : activeBotIdsPromise.then(activeIds =>
          deps.readNeedsYouSummary
            ? deps.readNeedsYouSummary(activeIds).catch(() => ({ totalCount: 0, items: [], maxCreatedByChat: new Map() }))
            : deps.readNeedsYou().then(items => ({ totalCount: items.length, items, maxCreatedByChat: new Map() })).catch(() => ({ totalCount: 0, items: [], maxCreatedByChat: new Map() }))
        )

    const recentDonePromise = activeBotIdsPromise.then(activeIds =>
      deps.readRecentDoneItems ? deps.readRecentDoneItems(activeIds).catch(() => []) : Promise.resolve([])
    )

    await storageHydrationPromise
    const [wsRes, ctxRes, agentsRes, localNeedsSummary, doneItems, wtDoneItems, localRings, foundApp, loadedGroups, loadedBotNames] = await Promise.all([
      orca.host.call('workspace.list', { includeStatus: true }).catch(() => null),
      orca.host.call('workspace.readContext').catch(() => null),
      orca.host.call('agents.list').catch(() => null),
      needsYouSummaryPromise,
      recentDonePromise,
      fetchWorktreeDoneWithCache(),
      deps.readUsageRings().catch(() => [] as UsageRingMetric[]),
      deps.findIslandApp().catch(() => null),
      deps.readBotGroups ? deps.readBotGroups().catch(() => [] as BotGroupInfo[]) : Promise.resolve([] as BotGroupInfo[]),
      deps.readBotNames ? deps.readBotNames().catch(() => new Map<string, string>()) : Promise.resolve(new Map<string, string>())
    ])

    islandAppPath = foundApp
    botGroups = loadedGroups
    knownBotNames = new Set(loadedBotNames.values())
    rawNeedsYou = localNeedsSummary.items
    maxCreatedByChat = localNeedsSummary.maxCreatedByChat ?? new Map()
    doneItemsSource = doneItems
    worktreeDoneSource = wtDoneItems
    usageRings = localRings

    // Query chat lastActivityAt only for bots with items not already marked moved-on by SQL
    const botsNeedingChatCheck = rawNeedsYou
      .filter((item) => (maxCreatedByChat.get(`${item.botId}::${item.chatId}`) ?? 0) <= item.updatedAt)
      .map((item) => item.botName)
    if (botsNeedingChatCheck.length > 0) {
      chatLastActivityByBotChat = await fetchBotChatsActivityWithCache(botsNeedingChatCheck)
    } else {
      chatLastActivityByBotChat = new Map()
    }

    if (wsRes && Array.isArray(wsRes.workspaces)) {
      workspaceCount = wsRes.workspaces.length
      cachedWorkspaces = wsRes.workspaces.map((ws) => ({
        id: ws.id,
        kind: ws.kind,
        name: ws.name || ws.branch || ws.id,
        project: ws.project ?? null,
        path: ws.path ?? '',
        branch: ws.branch ?? null,
        hostId: ws.hostId ?? null
      }))
      workspaceNames.clear()
      cachedWorkspacesById.clear()
      for (const ws of cachedWorkspaces) {
        workspaceNames.set(ws.id, ws.name)
        cachedWorkspacesById.set(ws.id, ws)
      }
    }

    const focusedWorkspaceId = ctxRes?.workspaceId ?? null
    const focusedWorkspaceName = ctxRes?.displayName || ctxRes?.branch || '当前工作区'
    const focusedWs = focusedWorkspaceId ? cachedWorkspacesById.get(focusedWorkspaceId) : undefined

    if (agentsRes && Array.isArray(agentsRes.agents)) {
      for (const ag of agentsRes.agents) {
        const key = ag.terminalId || `${focusedWorkspaceId ?? 'focused'}:${ag.title ?? ag.agent ?? 'agent'}`
        const rawTitle = ag.title || ag.task?.title || ''
        const entity = resolveSessionEntity(
          {
            workspaceId: focusedWorkspaceId,
            workspaceName: focusedWs?.name || focusedWorkspaceName,
            workspacePath: focusedWs?.path,
            repo: focusedWs?.project ?? null,
            branch: focusedWs?.branch ?? null,
            title: rawTitle,
            paneKey: key
          },
          { botGroups, knownBotNames }
        )
        agentMap.set(key, {
          id: key,
          workspaceId: focusedWorkspaceId,
          workspaceName: focusedWs?.name || focusedWorkspaceName,
          terminalId: ag.terminalId,
          title: !isGenericAgentTitle(rawTitle) ? rawTitle : entity.entityName,
          agent: ag.agent || 'agent',
          state: ag.state,
          updatedAt: ag.stateStartedAt || deps.now(),
          botName: entity.entityName,
          host: focusedWs?.hostId ?? 'local',
          entityKind: entity.entityKind,
          entityId: entity.entityId
        })
      }
    }

    return broadcastSnapshot()
  }

  async function applySettingsPatch(patch: Partial<IslandSettings>): Promise<IslandSettings> {
    const next = normalizeSettings({ ...settings, ...patch })
    const keys: Array<keyof IslandSettings> = ['voicePack', 'volume', 'cooldownSec', 'muted', 'rainAmbient', 'screenFollow']
    for (const key of keys) {
      if (patch[key] !== undefined && next[key] !== settings[key]) {
        await orca.settings.set(key, next[key]).catch(() => {})
      }
    }
    settings = next
    bridge?.broadcast('settings', settings)
    broadcastSnapshot()
    return settings
  }

  async function handleSetThemePref(nextRaw: IslandThemePref): Promise<{
    ok: boolean
    themePref: IslandThemePref
    hostTheme: HostThemeMode | null
    message: string
  }> {
    const normalized = normalizeThemePref(nextRaw)
    themePrefExplicitlySet = true
    themePref = normalized
    await orca.storage.set(STORAGE_THEME_PREF_KEY, normalized).catch(() => {})
    const hostTheme = currentHostTheme()
    bridge?.broadcast('theme', { themePref: normalized, hostTheme, at: deps.now() })
    broadcastSnapshot()
    const label = normalized === 'light' ? '宣纸白' : normalized === 'dark' ? '深海夜 OLED' : '跟随外观'
    return { ok: true, themePref: normalized, hostTheme, message: `灵动岛外观已切为：${label}` }
  }

  async function handleReportHostTheme(colorScheme: HostThemeMode): Promise<{ ok: boolean; hostTheme: HostThemeMode }> {
    const next: HostThemeMode = colorScheme === 'dark' ? 'dark' : 'light'
    const prevEffective = currentHostTheme()
    liveHostTheme = next
    cachedHostTheme = next
    await orca.storage.set(STORAGE_HOST_THEME_KEY, next).catch(() => {})
    if (prevEffective !== next) {
      bridge?.broadcast('theme', { themePref, hostTheme: next, at: deps.now() })
      broadcastSnapshot()
    }
    return { ok: true, hostTheme: next }
  }

  async function handleDeterministicJump(target: JumpTargetInput): Promise<IslandActionOutput> {
    const label = target.botName || target.workspaceName || target.title || '目标会话'

    // 1. Direct terminal focus when terminalId is present
    if (target.terminalId) {
      try {
        const focusRes = await orca.host.call('terminal.focus', { terminalId: target.terminalId })
        if (focusRes?.focused) {
          orca.log(`[island-jump] terminal.focus ok terminalId=${target.terminalId}`)
          return { ok: true, message: `已聚焦 ${label} 终端` }
        }
      } catch (err) {
        orca.log(`[island-jump] terminal.focus miss (${target.terminalId}): ${err instanceof Error ? err.message : String(err)}`)
      }
    }

    // 2. Refresh workspace catalog and deterministically resolve the local/paired workspaceId
    let workspaces = cachedWorkspaces
    try {
      const wsRes = await orca.host.call('workspace.list', { includeStatus: false })
      if (wsRes && Array.isArray(wsRes.workspaces)) {
        workspaces = wsRes.workspaces.map((ws) => ({
          id: ws.id,
          kind: ws.kind,
          name: ws.name || ws.branch || ws.id,
          project: ws.project ?? null,
          path: ws.path ?? '',
          branch: ws.branch ?? null,
          hostId: ws.hostId ?? null
        }))
        cachedWorkspaces = workspaces
      }
    } catch {
      // Use cachedWorkspaces when workspace.list is transiently unavailable.
    }

    const matched = resolveWorkspaceForJump(workspaces, target)
    let workspaceOpened = false
    let openedName = ''

    if (matched) {
      try {
        await orca.host.call('workspace.open', { workspaceId: matched.workspace.id })
        workspaceOpened = true
        openedName = matched.workspace.name || label
        orca.log(`[island-jump] workspace.open ok id=${matched.workspace.id} reason=${matched.matchReason}`)
      } catch (err) {
        orca.log(`[island-jump] workspace.open failed id=${matched.workspace.id}: ${err instanceof Error ? err.message : String(err)}`)
      }
    } else if (target.workspaceId) {
      // Fallback when running in minimal mock hosts that do not list workspaces
      try {
        await orca.host.call('workspace.open', { workspaceId: target.workspaceId })
        workspaceOpened = true
        openedName = label
        orca.log(`[island-jump] workspace.open direct id=${target.workspaceId}`)
      } catch (err) {
        orca.log(`[island-jump] workspace.open direct failed: ${err instanceof Error ? err.message : String(err)}`)
      }
    }

    // 3. When a real local chatId is present, also focus that exact chat tab via CLI
    const chatId = (target.chatId ?? '').trim()
    const botName = (target.botName ?? '').trim()
    const canTryLocalChatOpen = Boolean(
      chatId &&
      botName &&
      !isSyntheticGroupChatId(chatId) &&
      !isRemoteHostTag(target.host)
    )

    if (canTryLocalChatOpen) {
      try {
        await deps.runOrcaCli(['bot', 'chats', 'open', chatId, '--bot', botName, '--focus', '--json'], { cleanEnv: true })
        orca.log(`[island-jump] bot chats open ok bot=${botName} chat=${chatId}`)
        return { ok: true, message: `已直达 ${botName} 会话` }
      } catch (err) {
        orca.log(`[island-jump] bot chats open fallback bot=${botName} chat=${chatId}: ${err instanceof Error ? err.message : String(err)}`)
        if (workspaceOpened) {
          return { ok: true, message: `已切到 ${openedName} 主工作区` }
        }
      }
    }

    if (workspaceOpened) {
      const suffix = openedName.endsWith('工作区') ? '' : ' 工作区'
      return { ok: true, message: `已切到 ${openedName}${suffix}` }
    }

    // 4. Last-resort CLI attempt for remote/non-matched chatId before tasks view fallback
    if (chatId && botName && !isSyntheticGroupChatId(chatId)) {
      try {
        const args = ['bot', 'chats', 'open', chatId, '--bot', botName, '--focus', '--json']
        if (target.host && isRemoteHostTag(target.host)) {
          args.push('--environment', target.host)
        }
        await deps.runOrcaCli(args, { cleanEnv: true })
        return { ok: true, message: `已定位到 ${botName} 会话` }
      } catch {
        // Fall through to tasks view.
      }
    }

    await orca.host.call('commands.run', { action: 'view.tasks' }).catch(() => {})
    orca.log(`[island-jump] fallback view.tasks target=${label}`)
    return { ok: false, message: `未精确匹配 ${label} 工作区，已切到任务视图` }
  }

  async function handleCompleteItem(input: {
    number: number
    uid?: string
    host?: string
    title?: string
    botName?: string
    chatId?: string
  }): Promise<IslandActionOutput> {
    const matched = rawNeedsYou.find(i => (input.uid && i.uid === input.uid) || i.number === input.number)
    // Optimistic removal + immediate appearance in Recent Completed
    if (matched) {
      rawNeedsYou = rawNeedsYou.filter(i => i.uid !== matched.uid && i.number !== input.number)
    }
    const nowMs = deps.now()
    liveCompletedBuffer = [
      {
        id: `item:${input.uid || matched?.uid || input.number}`,
        source: 'item' as const,
        number: input.number,
        botId: matched?.botId,
        botName: input.botName || matched?.botName || 'Orca Bot',
        chatId: input.chatId || matched?.chatId,
        host: input.host || matched?.host || 'local',
        title: input.title || matched?.title || `事项 #${input.number}`,
        summary: '已在 Orca 灵动岛确认完结',
        completedAt: nowMs,
        isUnread: false
      },
      ...liveCompletedBuffer
    ].slice(0, 24)
    broadcastSnapshot()

    const res = await completeBotItemViaCli(deps.runOrcaCli, {
      number: input.number,
      host: input.host || matched?.host || 'local'
    })
    if (!res.ok) {
      // Restore item on failure by refreshing
      if (matched) rawNeedsYou = [matched, ...rawNeedsYou]
      broadcastSnapshot()
      return { ok: false, message: `完结 #${input.number} 失败：${res.error ?? '未知错误'}` }
    }
    recordEvent('approval', 'success', `已同步完结 #${input.number}`, input.title || matched?.title || '')
    void refreshState()
    return {
      ok: true,
      message: res.forced ? `已强制归档完结 #${input.number}` : `已同步完结 #${input.number}`
    }
  }

  async function handleIgnoreItem(uid: string): Promise<IslandActionOutput> {
    const cleanUid = uid.trim()
    if (!cleanUid) return { ok: false, message: '缺少事项标识' }
    await syncTriageStateFromDiskAndStorage()
    const nextSet = new Set(triageState.ignoredItemUids)
    nextSet.add(cleanUid)
    await persistTriageState({ ...triageState, ignoredItemUids: Array.from(nextSet) })
    broadcastSnapshot()
    return { ok: true, message: '已在灵动岛隐藏（保留 Orca 原卡）' }
  }

  async function handleBatchResolveStale(input: {
    mode: 'done' | 'ignore'
    items: Array<{ uid: string; number: number; host?: string }>
  }): Promise<IslandActionOutput> {
    if (input.items.length === 0) return { ok: true, message: '没有可清退的历史积压事项', succeeded: 0, failed: 0 }
    await syncTriageStateFromDiskAndStorage()

    if (input.mode === 'ignore') {
      const nextSet = new Set(triageState.ignoredItemUids)
      for (const item of input.items) {
        if (item.uid) nextSet.add(item.uid)
      }
      await persistTriageState({ ...triageState, ignoredItemUids: Array.from(nextSet) })
      broadcastSnapshot()
      return {
        ok: true,
        message: `已在灵动岛隐藏 ${input.items.length} 条旧卡（保留 Orca 原卡）`,
        succeeded: input.items.length,
        failed: 0
      }
    }

    // Controlled concurrency = 4 for batch `orca bot item done`
    let succeeded = 0
    let failed = 0
    const doneNumbers = new Set<number>()
    const results = await runControlledBatch(input.items, 4, async (item) => {
      if (item.number <= 0) return false
      const res = await completeBotItemViaCli(deps.runOrcaCli, {
        number: item.number,
        host: item.host ?? 'local'
      })
      if (res.ok) {
        doneNumbers.add(item.number)
      }
      return res.ok
    })
    for (const ok of results) {
      if (ok) succeeded += 1
      else failed += 1
    }
    if (doneNumbers.size > 0) {
      const nowMs = deps.now()
      const closedCards = rawNeedsYou.filter(i => doneNumbers.has(i.number))
      rawNeedsYou = rawNeedsYou.filter(i => !doneNumbers.has(i.number))
      for (const c of closedCards.slice(0, 8)) {
        liveCompletedBuffer.unshift({
          id: `item:${c.uid || c.number}`,
          source: 'item',
          number: c.number,
          botId: c.botId,
          botName: c.botName,
          chatId: c.chatId,
          host: c.host,
          title: c.title,
          summary: '已在 Orca 灵动岛批量确认完结',
          completedAt: nowMs,
          isUnread: false
        })
      }
      liveCompletedBuffer = liveCompletedBuffer.slice(0, 24)
    }
    broadcastSnapshot()
    void refreshState()
    return {
      ok: failed === 0,
      message: failed === 0
        ? `已同步完结全部 ${succeeded} 条原卡`
        : `已完成 ${succeeded} 条，${failed} 条失败`,
      succeeded,
      failed
    }
  }

  async function handleRestoreIgnored(): Promise<IslandActionOutput> {
    await syncTriageStateFromDiskAndStorage()
    const count = triageState.ignoredItemUids.length
    await persistTriageState({ ...triageState, ignoredItemUids: [] })
    broadcastSnapshot()
    return { ok: true, message: count > 0 ? `已恢复 ${count} 条被隐藏的待办` : '当前没有被隐藏的待办' }
  }

  async function handleMarkCompletedSeen(at?: number): Promise<IslandActionOutput> {
    await syncTriageStateFromDiskAndStorage()
    const maxRecentAt = recentCompleted.reduce((acc, item) => Math.max(acc, item.completedAt), 0)
    const nextSeen = Math.max(triageState.lastSeenCompletedAt, at ?? deps.now(), maxRecentAt)
    await persistTriageState({ ...triageState, lastSeenCompletedAt: nextSeen })
    broadcastSnapshot()
    return { ok: true, message: '近期完成已全部标记已阅' }
  }

  async function toggleIslandApp(mode: 'toggle' | 'expand' | 'collapse' | 'demo' | 'togglePin' | 'pin' | 'unpin' = 'toggle'): Promise<IslandActionOutput> {
    const flag =
      mode === 'expand' ? '--expand' :
      mode === 'collapse' ? '--collapse' :
      mode === 'demo' ? '--demo-toast' :
      mode === 'pin' ? '--pin' :
      mode === 'unpin' ? '--unpin' :
      mode === 'togglePin' ? '--pin' :
      '--toggle'

    if (mode === 'pin') islandPinned = true
    else if (mode === 'unpin') islandPinned = false
    else if (mode === 'togglePin') islandPinned = !islandPinned

    if (islandConnected && bridge) {
      bridge.broadcast('control', { command: mode, at: deps.now() })
      broadcastSnapshot()
      return { ok: true, message: mode === 'demo' ? '已向灵动岛发送演练秒批气泡指令' : '已切换灵动岛状态' }
    }
    islandAppPath = islandAppPath ?? (await deps.findIslandApp().catch(() => null))
    if (!islandAppPath) {
      return { ok: false, message: '未找到 Orca灵动岛.app，请先运行 island/build.sh 构建。' }
    }
    return deps.launchIslandApp(islandAppPath, [flag])
  }

  // ---- Non-blocking <5ms hooks (strictly fire-and-forget, never await) ----
  const handleToolHook = (phase: 'before' | 'after') => (event: {
    agent: string
    workspaceId: string | null
    terminalId?: string
    tool: string
    callId?: string
  }) => {
    toolPulseCount += 1
    const pulse: ToolPulsePayload = {
      phase,
      agent: event.agent,
      tool: event.tool,
      workspaceId: event.workspaceId ?? null,
      terminalId: event.terminalId ?? null,
      callId: event.callId ?? null,
      at: deps.now()
    }
    bridge?.broadcast('tool_pulse', pulse)
    orca.panels.post('island.pulse', pulse)
    return undefined
  }

  disposables.push(
    orca.hooks.on('agent.tool.before', handleToolHook('before')),
    orca.hooks.on('agent.tool.after', handleToolHook('after'))
  )

  // ---- Events ----
  disposables.push(
    orca.events.on('agent.status.changed', (payload) => {
      const key = payload.terminalId || payload.paneKey
      const prev = agentMap.get(key)
      const wsId = payload.workspaceListId ?? payload.workspaceId ?? null
      const ws = wsId ? cachedWorkspacesById.get(wsId) : undefined
      const wsName = ws?.name || (wsId && workspaceNames.get(wsId)) || ''
      const rawTitle = (payload.title || '').trim()
      const entity = resolveSessionEntity(
        {
          workspaceId: wsId,
          workspaceName: wsName,
          workspacePath: ws?.path,
          repo: ws?.project ?? null,
          branch: ws?.branch ?? null,
          botName: prev?.botName,
          title: !isGenericAgentTitle(rawTitle) ? rawTitle : prev?.title,
          paneKey: payload.paneKey || key
        },
        { botGroups, knownBotNames }
      )
      const displayTitle = !isGenericAgentTitle(rawTitle) ? rawTitle : entity.entityName

      agentMap.set(key, {
        id: key,
        workspaceId: wsId,
        workspaceName: wsName || entity.entityName,
        terminalId: payload.terminalId ?? null,
        title: displayTitle,
        agent: prev?.agent || 'agent',
        state: payload.state,
        updatedAt: payload.receivedAt || deps.now(),
        botName: entity.entityName,
        host: ws?.hostId ?? prev?.host ?? 'local',
        entityKind: entity.entityKind,
        entityId: entity.entityId
      })

      if (prev?.state === 'working' && payload.state === 'done') {
        const taskHint = !isGenericAgentTitle(rawTitle) && rawTitle !== entity.entityName
          ? cleanCompletionSummary(rawTitle, '')
          : ''
        liveCompletedBuffer = [
          {
            id: `session:${key}:${payload.receivedAt || deps.now()}`,
            source: 'session' as const,
            botName: entity.entityName,
            entityKind: entity.entityKind,
            entityId: entity.entityId,
            workspaceId: wsId,
            terminalId: payload.terminalId ?? null,
            host: ws?.hostId ?? prev?.host ?? 'local',
            title: entity.entityName,
            summary: taskHint || '已完成本轮执行',
            completedAt: payload.receivedAt || deps.now(),
            isUnread: true
          },
          ...liveCompletedBuffer
        ].slice(0, 24)
      }

      if (!prev || prev.state !== payload.state) {
        const category = mapAgentStateToSoundCategory(payload.state, payload.mainAgent?.outcome)
        const tone =
          payload.state === 'blocked' || payload.state === 'waiting' ? 'warning' :
          payload.state === 'working' ? 'accent' :
          payload.mainAgent?.outcome === 'failure' ? 'danger' : 'success'
        recordEvent('status', tone, `${entity.entityName} · ${payload.state}`, wsName || entity.entityName)
        triggerSound({ category, reason: `${entity.entityName} (${payload.state})` })
      } else {
        broadcastSnapshot()
      }
    }),

    orca.events.on('workspace.changed', (payload) => {
      if (payload.context?.workspaceId) {
        workspaceNames.set(payload.context.workspaceId, payload.context.displayName || payload.context.branch)
      }
      broadcastSnapshot()
    }),

    orca.events.on('workspace.created', (payload) => {
      workspaceCount += 1
      workspaceNames.set(payload.workspaceListId ?? payload.workspaceId, payload.branch || payload.path)
      recordEvent('workspace', 'accent', '新建工作区', payload.branch || payload.path)
      broadcastSnapshot()
    }),

    orca.events.on('workspace.removed', (payload) => {
      workspaceCount = Math.max(0, workspaceCount - 1)
      workspaceNames.delete(payload.workspaceListId ?? payload.workspaceId)
      recordEvent('workspace', 'neutral', '移除工作区', payload.path)
      broadcastSnapshot()
    }),

    orca.settings.onDidChange(() => {
      void refreshState()
    })
  )

  // ---- Commands ----
  disposables.push(
    orca.commands.register('island-copilot.toggleIsland', async () => {
      const res = await toggleIslandApp('toggle')
      return res.message
    }),
    orca.commands.register('island-copilot.toggleMute', async () => {
      const next = await applySettingsPatch({ muted: !settings.muted })
      return next.muted ? '灵动岛声效已静音' : '灵动岛声效已恢复'
    }),
    orca.commands.register('island-copilot.triggerDemoApproval', async () => {
      const res = await toggleIslandApp('demo')
      return res.message
    })
  )

  // ---- Panel RPC handlers ----
  disposables.push(
    orca.panels.handle('island.snapshot', async (input) => {
      await storageHydrationPromise
      if (input?.refresh) return refreshState()
      return buildSnapshot()
    }),
    orca.panels.handle('island.toggleApp', async (input) => toggleIslandApp(input?.mode ?? 'toggle')),
    orca.panels.handle('island.updateSettings', async (input) => applySettingsPatch(input ?? {})),
    orca.panels.handle('island.setThemePref', async (input) => handleSetThemePref(input.themePref)),
    orca.panels.handle('island.reportHostTheme', async (input) => handleReportHostTheme(input.colorScheme)),
    orca.panels.handle('island.testSound', async (input) => triggerSound({ ...input, force: input.force ?? true })),
    orca.panels.handle('island.focusAgent', async (input) =>
      handleDeterministicJump({
        kind: 'session',
        workspaceId: input.workspaceId ?? null,
        terminalId: input.terminalId ?? null,
        botName: input.botName,
        workspaceName: input.workspaceName,
        title: input.title,
        host: input.host
      })
    ),
    orca.panels.handle('island.sendTerminalReply', async (input) => {
      const res = await orca.host.call('terminal.sendText', {
        terminalId: input.terminalId,
        text: input.text,
        enter: input.enter ?? true
      })
      recordEvent('approval', 'success', '终端快捷回应已发送', input.text.slice(0, 60))
      broadcastSnapshot()
      return { ok: res.accepted, message: res.accepted ? '已向终端发送快捷回应' : '终端暂未接受输入' }
    }),
    orca.panels.handle('island.openNeedsYou', async (input) =>
      handleDeterministicJump({
        kind: 'needs_you',
        botId: input.botId,
        botName: input.botName,
        chatId: input.chatId,
        host: input.host,
        workspaceId: input.workspaceId ?? null,
        title: input.title
      })
    ),
    orca.panels.handle('island.completeItem', async (input) => handleCompleteItem(input)),
    orca.panels.handle('island.ignoreItem', async (input) => handleIgnoreItem(input.uid)),
    orca.panels.handle('island.batchResolveStale', async (input) => handleBatchResolveStale(input)),
    orca.panels.handle('island.restoreIgnored', async () => handleRestoreIgnored()),
    orca.panels.handle('island.markCompletedSeen', async (input) => handleMarkCompletedSeen(input?.at)),
    orca.panels.handle('island.openCompleted', async (input) => {
      await handleMarkCompletedSeen(input.completedAt)
      return handleDeterministicJump({
        kind: 'completed',
        botId: input.botId,
        botName: input.botName,
        title: input.title,
        chatId: input.chatId,
        host: input.host,
        workspaceId: input.workspaceId ?? null,
        terminalId: input.terminalId ?? null,
        completedAt: input.completedAt
      })
    })
  )

  // ---- Startup hydration & localhost bridge ----
  void (async () => {
    await storageHydrationPromise
    await syncTriageStateFromDiskAndStorage()

    if (deps.enableBridge) {
      try {
        bridge = await startIslandBridge(
          {
            getSnapshot: (refresh) => (refresh ? refreshState() : Promise.resolve(buildSnapshot())),
            openWorkspace: async (workspaceId) => handleDeterministicJump({ workspaceId }),
            focusTerminal: async (terminalId) => handleDeterministicJump({ terminalId }),
            jumpOpen: async (target) => handleDeterministicJump(target),
            setThemePref: async (pref) => {
              const res = await handleSetThemePref(pref)
              return { ok: res.ok, themePref: res.themePref, hostTheme: res.hostTheme }
            },
            sendTerminalText: async (terminalId, text, enter) => {
              const res = await orca.host.call('terminal.sendText', { terminalId, text, enter })
              return { ok: res.accepted, message: res.accepted ? '已发送终端指令' : '终端未接受指令' }
            },
            runCommand: async (action: AllowedOrcaAction) => {
              const res = await orca.host.call('commands.run', { action })
              return { ok: res.ran, message: `已执行 ${action}` }
            },
            updateSettings: (patch) => applySettingsPatch(patch),
            testSound: async (input) => triggerSound(input),
            setPinned: async (pinned) => {
              islandPinned = pinned
              broadcastSnapshot()
              return islandPinned
            },
            completeItem: (input) => handleCompleteItem(input),
            ignoreItem: (uid) => handleIgnoreItem(uid),
            batchResolveStale: (input) => handleBatchResolveStale(input),
            restoreIgnored: () => handleRestoreIgnored(),
            markCompletedSeen: (at) => handleMarkCompletedSeen(at),
            onClientConnectionChange: (connected) => {
              islandConnected = connected
              broadcastSnapshot()
            },
            log: (msg) => orca.log(msg)
          },
          { discoveryFile: deps.bridgeDiscoveryFile }
        )
        orca.log(`Island bridge listening on 127.0.0.1:${bridge.port}`)
      } catch (err) {
        orca.log(`Island bridge unavailable: ${err instanceof Error ? err.message : String(err)}`)
      }
    }

    await refreshState()
  })()

  let pollTimer: ReturnType<typeof setInterval> | null = null
  if (deps.enablePolling) {
    pollTimer = setInterval(() => {
      void refreshState()
    }, 15_000)
    ;(pollTimer as unknown as { unref?: () => void }).unref?.()
  }

  activeDispose = async () => {
    if (pollTimer) clearInterval(pollTimer)
    for (const d of disposables) d.dispose()
    await bridge?.close()
    bridge = null
  }
}

export default function activate(orca: OrcaWorkerApi): void {
  activateWithDeps(orca)
}

export async function deactivate(): Promise<void> {
  if (activeDispose) {
    await activeDispose()
    activeDispose = null
  }
}
