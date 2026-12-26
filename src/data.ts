// Pure parsing, smart staleness layering, recent completions aggregation,
// triage persistence, and dual-track resolution helpers for Orca Island Copilot v2.1.

import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { access, chmod, mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import {
  shortUsageProviderLabel,
  type AgentSummaryItem,
  type EntityKind,
  type HostThemeMode,
  type IslandSettings,
  type IslandThemePref,
  type IslandTriageState,
  type JumpTargetInput,
  type NeedsYouItem,
  type RecentCompletedItem,
  type ScreenFollowMode,
  type StaleReason,
  type UsageRingMetric
} from './protocol'
export { shortUsageProviderLabel }
import { normalizeVoicePack } from './sound-packs'

const execFileAsync = promisify(execFile)

export const STALE_AFTER_MS = 24 * 60 * 60 * 1000
export const CHAT_MOVED_ON_GRACE_MS = 90_000
export const RECENT_COMPLETED_WINDOW_MS = 24 * 60 * 60 * 1000
export const DEFAULT_TRIAGE_FILE = join(homedir(), 'Library', 'Application Support', 'OrcaIsland', 'triage-state.json')

export const DEFAULT_SETTINGS: IslandSettings = {
  voicePack: 'sanguo',
  volume: 65,
  cooldownSec: 12,
  muted: false,
  rainAmbient: false,
  screenFollow: 'orca'
}

export const DEFAULT_TRIAGE_STATE: IslandTriageState = {
  version: 1,
  ignoredItemUids: [],
  lastSeenCompletedAt: 0,
  updatedAt: 0
}

export function normalizeScreenFollow(value: unknown): ScreenFollowMode {
  if (value === 'orca' || value === 'mouse' || value === 'primary') return value
  return 'orca'
}

export function normalizeSettings(raw: Record<string, unknown> | undefined | null): IslandSettings {
  const src = raw ?? {}
  const volNum = typeof src.volume === 'number' && Number.isFinite(src.volume) ? Math.round(src.volume) : DEFAULT_SETTINGS.volume
  const cdNum = typeof src.cooldownSec === 'number' && Number.isFinite(src.cooldownSec) ? Math.round(src.cooldownSec) : DEFAULT_SETTINGS.cooldownSec
  return {
    voicePack: normalizeVoicePack(src.voicePack),
    volume: Math.max(0, Math.min(100, volNum)),
    cooldownSec: Math.max(0, Math.min(120, cdNum)),
    muted: typeof src.muted === 'boolean' ? src.muted : DEFAULT_SETTINGS.muted,
    rainAmbient: typeof src.rainAmbient === 'boolean' ? src.rainAmbient : DEFAULT_SETTINGS.rainAmbient,
    screenFollow: normalizeScreenFollow(src.screenFollow)
  }
}

export function normalizeTriageState(raw: unknown): IslandTriageState {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_TRIAGE_STATE }
  const obj = raw as Record<string, unknown>
  const ignored = Array.isArray(obj.ignoredItemUids)
    ? Array.from(
        new Set(
          obj.ignoredItemUids
            .filter((x): x is string => typeof x === 'string')
            .map(s => s.trim())
            .filter(Boolean)
        )
      )
    : []
  const lastSeen =
    typeof obj.lastSeenCompletedAt === 'number' && Number.isFinite(obj.lastSeenCompletedAt)
      ? Math.max(0, Math.floor(obj.lastSeenCompletedAt))
      : 0
  const updatedAt =
    typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt)
      ? Math.max(0, Math.floor(obj.updatedAt))
      : 0
  return {
    version: 1,
    ignoredItemUids: ignored,
    lastSeenCompletedAt: lastSeen,
    updatedAt
  }
}

export function mergeTriageStates(a: IslandTriageState, b: IslandTriageState): IslandTriageState {
  const newest = a.updatedAt >= b.updatedAt ? a : b
  return {
    version: 1,
    ignoredItemUids: [...newest.ignoredItemUids],
    lastSeenCompletedAt: Math.max(a.lastSeenCompletedAt, b.lastSeenCompletedAt),
    updatedAt: Math.max(a.updatedAt, b.updatedAt)
  }
}

export async function readTriageStateFile(filePath = DEFAULT_TRIAGE_FILE): Promise<IslandTriageState | null> {
  try {
    const raw = await readFile(filePath, 'utf8')
    return normalizeTriageState(JSON.parse(raw))
  } catch {
    return null
  }
}

export async function writeTriageStateFile(state: IslandTriageState, filePath = DEFAULT_TRIAGE_FILE): Promise<void> {
  const normalized = normalizeTriageState(state)
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 })
  const tmpFile = `${filePath}.${process.pid}.${randomBytes(5).toString('hex')}.tmp`
  await writeFile(tmpFile, `${JSON.stringify(normalized, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  try {
    await chmod(tmpFile, 0o600)
  } catch {
    // Ignore chmod failures on non-POSIX filesystems.
  }
  await rename(tmpFile, filePath)
}

export function parseDecisionPrompt(commentText: string | null | undefined, fallbackTitle: string): {
  question: string
  options: string[]
} {
  const text = (commentText ?? '').trim()
  if (!text) return { question: fallbackTitle, options: [] }

  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  const options: string[] = []
  let question = ''

  for (const line of lines) {
    const bullet = line.match(/^[-*•]\s+(.+)$/)
    if (bullet) {
      const cleaned = bullet[1].replace(/\*\*/g, '').trim()
      if (cleaned && !cleaned.includes('http://') && !cleaned.includes('https://') && cleaned.length <= 60 && options.length < 4) {
        options.push(cleaned)
      }
      continue
    }
    if (/[？?]$/.test(line) && line.length <= 160) {
      question = line
    }
  }

  if (!question) {
    question = lines[0].slice(0, 120)
  }
  return { question, options }
}

const SYSTEM_NOISE_PATTERNS: readonly RegExp[] = [
  /^\[Orca:/i,
  /^────\s*From:/i,
  /^---\s*From:/i,
  /^<USER_REQUEST>/i,
  /^You are working inside Orca/i,
  /^ORCA_SESSION_ID:/i,
  /^Your coordinator's Orca session ID/i,
  /^===\s*(TASK|CLI COMMANDS|SUB-DISPATCH)\s*===/i,
  /^dispatch:ctx_/i
]

export function isSystemNoiseText(raw: string | null | undefined): boolean {
  const text = (raw ?? '').trim()
  if (!text) return true
  return SYSTEM_NOISE_PATTERNS.some((re) => re.test(text))
}

export function cleanCompletionSummary(raw: string | null | undefined, fallback = ''): string {
  const source = (raw ?? '').trim()
  if (!source) return fallback.trim().slice(0, 96)

  // Drop leading noise lines (e.g. mail envelopes / Orca system wrappers)
  const lines = source
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l.length > 0 && !isSystemNoiseText(l) && !/^Subject:\s*$/i.test(l))

  const joined = lines.join(' ')
  if (!joined) return fallback.trim().slice(0, 96)

  const cleaned = joined
    .replace(/\[([^\]]+)\]\((?:file|https?|item|conversation):\/\/[^)]+\)/gi, '$1')
    .replace(/\[([^\]]+)\]\(item:\d+\)/gi, '$1')
    .replace(/\[Orca:[^\]]*\]/gi, '')
    .replace(/────\s*From:[^\n]*/gi, '')
    .replace(/<USER_REQUEST>[\s\S]*?<\/USER_REQUEST>/gi, '')
    .replace(/<USER_REQUEST>[\s\S]*/gi, '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/^#+\s*/gm, '')
    .replace(/\s+/g, ' ')
    .trim()

  if (!cleaned || isSystemNoiseText(cleaned)) {
    return fallback.trim().slice(0, 96)
  }
  return cleaned.length > 96 ? `${cleaned.slice(0, 95)}…` : cleaned
}

export function highestQuotaWarning(usageRings?: readonly UsageRingMetric[]): UsageRingMetric | null {
  if (!usageRings || usageRings.length === 0) return null
  let best: UsageRingMetric | null = null
  for (const ring of usageRings) {
    if (ring.percent < 80) continue
    if (!best || ring.percent > best.percent) {
      best = ring
    }
  }
  return best
}

export function formatStatusBarText(counts: {
  working: number
  waiting: number
  needsYou: number
  muted?: boolean
  usageRings?: readonly UsageRingMetric[]
}): { text: string; tone: 'neutral' | 'accent' | 'warning' | 'danger' | 'success' } {
  const working = Math.max(0, Math.floor(counts.working))
  const needsYou = Math.max(0, Math.floor(counts.needsYou))
  const warnRing = highestQuotaWarning(counts.usageRings)
  const warnSuffix = warnRing ? ` · ${shortUsageProviderLabel(warnRing)} ${warnRing.percent}%` : ''
  const mutePrefix = counts.muted ? '静音 · ' : ''

  const parts: string[] = []
  if (working > 0) parts.push(`${working} 运行`)
  if (needsYou > 0) parts.push(`${needsYou} 待拍`)

  if (parts.length > 0) {
    const tone: 'accent' | 'warning' | 'danger' =
      warnRing && warnRing.percent >= 95
        ? 'danger'
        : needsYou > 0 || warnRing
          ? 'warning'
          : 'accent'
    return {
      text: `${mutePrefix}${parts.join(' · ')}${warnSuffix}`,
      tone
    }
  }

  if (warnRing) {
    return {
      text: `灵动岛 · ${counts.muted ? '静音' : '澄明'}${warnSuffix}`,
      tone: warnRing.percent >= 95 ? 'danger' : 'warning'
    }
  }

  return {
    text: counts.muted ? '灵动岛 · 静音' : '灵动岛 · 澄明',
    tone: 'neutral'
  }
}

export function parseUsageReadingsJson(rawJson: string): UsageRingMetric[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    return []
  }
  const series = (parsed as { series?: Record<string, { windowMinutes?: number; points?: unknown[][] }> })?.series
  if (!series || typeof series !== 'object') return []

  const bestByBucket = new Map<string, UsageRingMetric & { sampledAt: number }>()

  for (const [key, entry] of Object.entries(series)) {
    const parts = key.split('|')
    if (parts.length < 4) continue
    const [, provider, account, bucket] = parts
    const points = Array.isArray(entry?.points) ? entry.points : []
    if (points.length === 0) continue
    const last = points[points.length - 1]
    if (!Array.isArray(last) || typeof last[0] !== 'number' || typeof last[1] !== 'number') continue
    const sampledAt = last[0]
    const percent = Math.max(0, Math.min(100, Math.round(last[1])))
    const resetAt = typeof last[2] === 'number' ? last[2] * 1000 : null
    const winMin = typeof entry.windowMinutes === 'number' ? entry.windowMinutes : 0
    const windowLabel =
      winMin === 300 ? '5h 窗口' :
      winMin === 10080 ? '周额度' :
      winMin >= 40000 ? '月额度' :
      bucket

    const providerLabel =
      provider === 'codex' ? 'Codex' :
      provider === 'antigravity' ? 'Antigravity' :
      provider === 'cursor' ? 'Cursor' :
      provider === 'claude' ? 'Claude' :
      provider === 'grok' ? 'Grok' :
      provider === 'zcode' ? 'ZCode' :
      provider

    const dedupeKey = `${provider}|${bucket}`
    const existing = bestByBucket.get(dedupeKey)
    if (!existing || sampledAt > existing.sampledAt || (sampledAt === existing.sampledAt && account !== 'default')) {
      bestByBucket.set(dedupeKey, {
        id: dedupeKey,
        provider: providerLabel,
        label: `${providerLabel} ${windowLabel}`,
        percent,
        windowLabel,
        resetAt,
        source: 'orca-usage-readings.json',
        sampledAt
      })
    }
  }

  const priority = ['codex|weekly', 'antigravity|gemini-5h', 'antigravity|gemini-weekly', 'cursor|Cursor Models', 'grok|weekly', 'zcode|session']
  return Array.from(bestByBucket.values())
    .sort((a, b) => {
      const pa = priority.indexOf(a.id)
      const pb = priority.indexOf(b.id)
      if (pa !== -1 || pb !== -1) {
        if (pa === -1) return 1
        if (pb === -1) return -1
        return pa - pb
      }
      return b.sampledAt - a.sampledAt
    })
    .slice(0, 6)
    .map(({ sampledAt: _sampledAt, ...metric }) => metric)
}

export function currentOrcaProfileDir(): string {
  return process.env.ORCA_USER_DATA_PATH || join(homedir(), 'Library', 'Application Support', 'orca')
}

export interface BotGroupInfo {
  id: string
  name: string
  folder: string
  folderWorkspaceId: string
  memberSessionIds: string[]
  memberBotIds: string[]
  memberNames: string[]
}

const GENERIC_AGENT_TITLE_SET = new Set([
  '',
  'agent',
  'agent 会话',
  'agent session',
  'antigravity',
  'claude',
  'claude code',
  'codex',
  'cursor',
  'gemini',
  'orca',
  'orca 工作区',
  'orca workspace',
  'bots',
  'bot',
  '当前工作区',
  '工作区任务',
  '运行中任务',
  '已完成',
  '已完成会话',
  '已完成任务',
  'local',
  'default',
  'session',
  'terminal',
  'unknown'
])

export function isGenericAgentTitle(raw: string | null | undefined): boolean {
  const clean = (raw ?? '').trim().toLowerCase()
  if (!clean) return true
  if (GENERIC_AGENT_TITLE_SET.has(clean)) return true
  if (/^(antigravity|claude|codex|cursor|gemini|agent)(\s+(session|会话|code))?$/i.test(clean)) {
    return true
  }
  return false
}

function inlinePathBasename(p: string | null | undefined): string {
  const clean = (p ?? '').replace(/\/+$/, '')
  const idx = clean.lastIndexOf('/')
  return idx >= 0 ? clean.slice(idx + 1) : clean
}

export function parseBotGroupsSqliteJson(rawJson: string, botNames?: ReadonlyMap<string, string>): BotGroupInfo[] {
  const trimmed = rawJson.trim()
  if (!trimmed) return []
  let rows: unknown
  try {
    rows = JSON.parse(trimmed)
  } catch {
    return []
  }
  if (!Array.isArray(rows)) return []

  const groups: BotGroupInfo[] = []
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const rec = row as Record<string, unknown>
    let parsed: Record<string, unknown> = rec
    if (typeof rec.record === 'string' && rec.record.trim()) {
      try {
        const inner = JSON.parse(rec.record)
        if (inner && typeof inner === 'object') parsed = inner as Record<string, unknown>
      } catch {
        continue
      }
    }
    const id = String(parsed.id ?? rec.id ?? '').trim()
    const name = String(parsed.name ?? parsed.title ?? '').trim()
    if (!id || !name) continue

    const folder = String(parsed.folder ?? '').trim()
    const folderWorkspaceId = String(parsed.folderWorkspaceId ?? '').trim()
    const memberSessionIds = new Set<string>()
    const memberBotIds = new Set<string>()
    const memberNames = new Set<string>()

    const members = Array.isArray(parsed.members) ? parsed.members : []
    for (const m of members) {
      if (!m || typeof m !== 'object') continue
      const mo = m as Record<string, unknown>
      if (typeof mo.sessionId === 'string' && mo.sessionId.trim()) memberSessionIds.add(mo.sessionId.trim())
      if (typeof mo.botId === 'string' && mo.botId.trim()) {
        const bid = mo.botId.trim()
        memberBotIds.add(bid)
        const bn = botNames?.get(bid)
        if (bn) memberNames.add(bn)
      }
      if (typeof mo.name === 'string' && mo.name.trim()) memberNames.add(mo.name.trim())
    }

    const remoteMembers = Array.isArray(parsed.remoteMembers) ? parsed.remoteMembers : []
    for (const rm of remoteMembers) {
      if (!rm || typeof rm !== 'object') continue
      const ro = rm as Record<string, unknown>
      if (typeof ro.chatSessionId === 'string' && ro.chatSessionId.trim()) memberSessionIds.add(ro.chatSessionId.trim())
      if (typeof ro.sessionId === 'string' && ro.sessionId.trim()) memberSessionIds.add(ro.sessionId.trim())
      if (typeof ro.botId === 'string' && ro.botId.trim()) memberBotIds.add(ro.botId.trim())
      if (typeof ro.name === 'string' && ro.name.trim()) memberNames.add(ro.name.trim())
    }

    groups.push({
      id,
      name,
      folder,
      folderWorkspaceId,
      memberSessionIds: Array.from(memberSessionIds),
      memberBotIds: Array.from(memberBotIds),
      memberNames: Array.from(memberNames)
    })
  }
  return groups
}

export async function readLocalBotGroups(
  profileDir = currentOrcaProfileDir(),
  botNames?: ReadonlyMap<string, string>
): Promise<BotGroupInfo[]> {
  const candidates = [
    join(profileDir, 'orchestration.db'),
    join(homedir(), '.orca', 'orchestration.db')
  ]
  for (const dbPath of candidates) {
    try {
      await access(dbPath)
    } catch {
      continue
    }
    try {
      const { stdout } = await execFileAsync(
        'sqlite3',
        ['-readonly', '-json', dbPath, 'SELECT id, record FROM bot_groups;'],
        { timeout: 2500, maxBuffer: 2 * 1024 * 1024 }
      )
      return parseBotGroupsSqliteJson(stdout, botNames)
    } catch {
      // Try next candidate or return empty if table does not exist.
    }
  }
  return []
}

export function matchBotGroup(
  groups: readonly BotGroupInfo[],
  input: {
    workspaceId?: string | null
    workspacePath?: string | null
    workspaceName?: string | null
    chatId?: string | null
    paneKey?: string | null
  }
): BotGroupInfo | null {
  if (!groups || groups.length === 0) return null
  const bareWid = stripFolderPrefix((input.workspaceId ?? '').trim())
  const wsPath = (input.workspacePath ?? '').replace(/\/+$/, '')
  const wsName = (input.workspaceName ?? '').trim()
  const chatId = (input.chatId ?? '').trim()
  const paneKey = (input.paneKey ?? '').trim()

  // 1. Exact folderWorkspaceId match
  if (bareWid) {
    for (const g of groups) {
      if (g.folderWorkspaceId && stripFolderPrefix(g.folderWorkspaceId) === bareWid) {
        return g
      }
    }
  }

  // 2. Group member sessionId / chatSessionId match
  if (chatId || paneKey) {
    for (const g of groups) {
      for (const sid of g.memberSessionIds) {
        if ((chatId && chatId === sid) || (paneKey && paneKey.includes(sid))) {
          return g
        }
      }
    }
  }

  // 3. Group folder path or exact group name match
  for (const g of groups) {
    if (g.folder && wsPath && (wsPath.endsWith(`/${g.folder}`) || inlinePathBasename(wsPath) === g.folder)) {
      return g
    }
    if (wsName && (wsName === g.name || (g.folder && wsName === g.folder))) {
      return g
    }
  }

  return null
}

export interface SessionEntityResolution {
  entityKind: EntityKind
  entityId: string
  entityName: string
}

export function resolveSessionEntity(
  input: {
    workspaceId?: string | null
    workspaceName?: string | null
    workspacePath?: string | null
    repo?: string | null
    branch?: string | null
    botName?: string | null
    title?: string | null
    chatId?: string | null
    paneKey?: string | null
  },
  context?: {
    botGroups?: readonly BotGroupInfo[]
    knownBotNames?: ReadonlySet<string>
  }
): SessionEntityResolution {
  const groups = context?.botGroups ?? []
  const knownBotNames = context?.knownBotNames

  // Priority 1: Bot Group
  const matchedGroup = matchBotGroup(groups, {
    workspaceId: input.workspaceId,
    workspacePath: input.workspacePath,
    workspaceName: input.workspaceName,
    chatId: input.chatId,
    paneKey: input.paneKey
  })
  if (matchedGroup) {
    return {
      entityKind: 'group',
      entityId: matchedGroup.id,
      entityName: matchedGroup.name
    }
  }

  const cleanBotName = (input.botName ?? '').trim()
  const cleanWsName = (input.workspaceName ?? '').trim()
  const cleanRepo = (input.repo ?? '').trim()
  const cleanBranch = (input.branch ?? '').trim()
  const cleanPath = (input.workspacePath ?? '').trim()
  const cleanTitle = (input.title ?? '').trim()
  const pathBase = inlinePathBasename(cleanPath)

  const isBotSignal = Boolean(
    (!isGenericAgentTitle(cleanBotName)) ||
    cleanRepo.toLowerCase() === 'bots' ||
    cleanPath.includes('/.orca/bots/') ||
    (knownBotNames && ((!isGenericAgentTitle(cleanWsName) && knownBotNames.has(cleanWsName)) || (!isGenericAgentTitle(cleanTitle) && knownBotNames.has(cleanTitle))))
  )

  // Priority 2: Single Bot
  if (isBotSignal) {
    const picked = [cleanBotName, cleanWsName, cleanTitle, pathBase].find((c) => !isGenericAgentTitle(c))
    if (picked) {
      return {
        entityKind: 'bot',
        entityId: picked.toLowerCase(),
        entityName: picked
      }
    }
  }

  // Priority 3: Non-Bot Git Project / Workspace
  const repoLabel =
    !isGenericAgentTitle(cleanRepo) && cleanRepo.toLowerCase() !== 'bots'
      ? (!isGenericAgentTitle(cleanBranch) && cleanBranch !== cleanRepo ? `${cleanRepo} · ${cleanBranch}` : cleanRepo)
      : ''
  const wsLabel =
    !isGenericAgentTitle(cleanWsName)
      ? (!isGenericAgentTitle(cleanBranch) && cleanBranch !== cleanWsName && !cleanWsName.includes(cleanBranch)
          ? `${cleanWsName} · ${cleanBranch}`
          : cleanWsName)
      : ''
  const pickedProject = [repoLabel, wsLabel, pathBase, cleanTitle].find((c) => !isGenericAgentTitle(c)) || '工作区任务'

  return {
    entityKind: 'project',
    entityId: stripFolderPrefix((input.workspaceId ?? '').trim()) || pickedProject.toLowerCase(),
    entityName: pickedProject
  }
}

function normalizeHostGroupKey(host: string | null | undefined): string {
  return isLocalHostTag(host) ? 'local' : (host ?? '').trim().toLowerCase()
}

function isConcreteEngineName(engine: string | null | undefined): boolean {
  const lower = (engine ?? '').trim().toLowerCase()
  return Boolean(lower) && lower !== 'agent' && lower !== 'unknown'
}

export function groupActiveAgentSessions(
  items: readonly AgentSummaryItem[],
  context?: {
    botGroups?: readonly BotGroupInfo[]
    knownBotNames?: ReadonlySet<string>
    workspacesById?: ReadonlyMap<string, WorkspaceCandidate>
  }
): AgentSummaryItem[] {
  const stateRank: Record<AgentSummaryItem['state'], number> = {
    blocked: 0,
    waiting: 1,
    working: 2,
    done: 3
  }

  // First enrich each item with workspace metadata & resolved 3-tier entity
  type Enriched = {
    item: AgentSummaryItem
    entity: SessionEntityResolution
    host: string
    originalTitle: string
    memberHint: string
  }

  const activeOnly = items.filter((a) => a.state === 'working' || a.state === 'waiting' || a.state === 'blocked')
  const enriched: Enriched[] = activeOnly.map((item) => {
    const ws = item.workspaceId ? context?.workspacesById?.get(item.workspaceId) : undefined
    const effectiveHost = !isLocalHostTag(item.host) ? (item.host ?? 'local') : (ws?.hostId ?? item.host ?? 'local')
    const entity = resolveSessionEntity(
      {
        workspaceId: item.workspaceId,
        workspaceName: ws?.name || item.workspaceName,
        workspacePath: ws?.path,
        repo: ws?.project ?? null,
        branch: ws?.branch ?? null,
        botName: item.botName,
        title: item.title,
        paneKey: item.id
      },
      context
    )
    const memberHint =
      entity.entityKind === 'group' && !isGenericAgentTitle(item.botName) && item.botName !== entity.entityName
        ? (item.botName ?? '').trim()
        : ''
    return {
      item,
      entity,
      host: effectiveHost,
      originalTitle: (item.title ?? '').trim(),
      memberHint
    }
  })

  // Group by (host, entityKind, entityId); if same (entityKind, entityId) exists with a remote host and another with 'local' (from hostless event), unify under the specific host.
  const specificHostByEntity = new Map<string, string>()
  for (const e of enriched) {
    const ek = `${e.entity.entityKind}::${e.entity.entityId}`
    if (!isLocalHostTag(e.host)) {
      specificHostByEntity.set(ek, e.host)
    }
  }

  const buckets = new Map<string, Enriched[]>()
  for (const e of enriched) {
    const ek = `${e.entity.entityKind}::${e.entity.entityId}`
    const unifiedHost =
      isLocalHostTag(e.host) && !isConcreteEngineName(e.item.agent) && specificHostByEntity.has(ek)
        ? specificHostByEntity.get(ek)!
        : e.host
    const groupKey = `${normalizeHostGroupKey(unifiedHost)}::${ek}`
    const list = buckets.get(groupKey)
    if (list) list.push({ ...e, host: unifiedHost })
    else buckets.set(groupKey, [{ ...e, host: unifiedHost }])
  }

  const grouped: AgentSummaryItem[] = []
  for (const entries of buckets.values()) {
    // Pick best primary record: has terminalId > has workspaceId > concrete engine > worst state > newest
    const sorted = [...entries].sort((a, b) => {
      const aTerm = a.item.terminalId ? 0 : 1
      const bTerm = b.item.terminalId ? 0 : 1
      if (aTerm !== bTerm) return aTerm - bTerm
      const aWs = a.item.workspaceId ? 0 : 1
      const bWs = b.item.workspaceId ? 0 : 1
      if (aWs !== bWs) return aWs - bWs
      const aEng = isConcreteEngineName(a.item.agent) ? 0 : 1
      const bEng = isConcreteEngineName(b.item.agent) ? 0 : 1
      if (aEng !== bEng) return aEng - bEng
      if (stateRank[a.item.state] !== stateRank[b.item.state]) {
        return stateRank[a.item.state] - stateRank[b.item.state]
      }
      return b.item.updatedAt - a.item.updatedAt
    })

    const primary = sorted[0]
    const worstState = entries.reduce<AgentSummaryItem['state']>(
      (best, e) => (stateRank[e.item.state] < stateRank[best] ? e.item.state : best),
      primary.item.state
    )
    const latestAt = entries.reduce((acc, e) => Math.max(acc, e.item.updatedAt), primary.item.updatedAt)

    const concreteEntries = entries.filter((e) => isConcreteEngineName(e.item.agent))
    const effectiveEntries = concreteEntries.length > 0 ? concreteEntries : entries
    const distinctIds = new Set(effectiveEntries.map((e) => e.item.terminalId || e.item.id))
    const sessionCount = Math.max(1, distinctIds.size)

    const engines = Array.from(
      new Set(
        effectiveEntries
          .map((e) => e.item.agent.trim())
          .filter((ag) => isConcreteEngineName(ag))
      )
    )
    const engineSummary = engines.length > 0 ? engines.join(' / ') : primary.item.agent || 'agent'

    const memberHints = Array.from(new Set(entries.map((e) => e.memberHint).filter(Boolean)))
    const meaningfulSubTitles = Array.from(
      new Set(
        entries
          .map((e) => e.originalTitle)
          .filter((t) => !isGenericAgentTitle(t) && t !== primary.entity.entityName)
      )
    )

    let detail = ''
    if (primary.entity.entityKind === 'group') {
      const parts: string[] = []
      if (sessionCount > 1) parts.push(`${sessionCount} 个会话`)
      if (memberHints.length > 0) parts.push(memberHints.slice(0, 3).join('、'))
      else if (meaningfulSubTitles.length > 0) parts.push(meaningfulSubTitles[0])
      if (engines.length > 0) parts.push(engineSummary)
      detail = parts.join(' · ') || engineSummary
    } else if (sessionCount > 1) {
      detail = `${sessionCount} 个会话 · ${engineSummary}`
    } else if (meaningfulSubTitles.length > 0) {
      detail = `${meaningfulSubTitles[0]} · ${engineSummary}`
    } else {
      detail = engineSummary
    }

    const bestWorkspaceId = entries.find((e) => e.item.workspaceId)?.item.workspaceId ?? null
    const bestTerminalId = entries.find((e) => e.item.terminalId)?.item.terminalId ?? null

    grouped.push({
      id: primary.item.id,
      workspaceId: bestWorkspaceId,
      workspaceName: primary.item.workspaceName || primary.entity.entityName,
      terminalId: bestTerminalId,
      title: primary.entity.entityName,
      agent: engineSummary,
      state: worstState,
      updatedAt: latestAt,
      botName: primary.entity.entityName,
      host: primary.host,
      entityKind: primary.entity.entityKind,
      entityId: primary.entity.entityId,
      sessionCount,
      detail
    })
  }

  return sortAgentItems(grouped)
}

export async function readLocalBotNames(botsDir = join(homedir(), '.orca', 'bots')): Promise<Map<string, string>> {
  const map = new Map<string, string>()
  let entries: string[]
  try {
    entries = await readdir(botsDir)
  } catch {
    return map
  }
  await Promise.all(
    entries.map(async (slug) => {
      try {
        const raw = await readFile(join(botsDir, slug, 'bot.json'), 'utf8')
        const parsed = JSON.parse(raw) as { id?: unknown; name?: unknown }
        if (typeof parsed.id === 'string' && typeof parsed.name === 'string' && parsed.id.trim() && parsed.name.trim()) {
          map.set(parsed.id.trim(), parsed.name.trim())
        }
      } catch {
        // Ignore malformed or non-bot folders.
      }
    })
  )
  return map
}

export interface RawNeedsYouRow {
  uid: string
  number: number
  owner_bot_id: string
  chat_id: string
  title: string
  description: string | null
  latest_comment: string | null
  status: string
  last_activity_at: number
  created_at?: number
  closed_at: number | null
  snoozed_until: number | null
}

export interface NeedsYouSummary {
  totalCount: number
  items: NeedsYouItem[]
  maxCreatedByChat?: Map<string, number>
}

export interface NeedsYouPartition {
  fresh: NeedsYouItem[]
  stale: NeedsYouItem[]
  ignoredCount: number
}

/**
 * Authoritative Needs you filtering rule (shared identically with Swift `DataCollector.swift`):
 * 1. status === 'needs_you'
 * 2. closed_at == null
 * 3. snoozed_until == null || snoozed_until <= nowMs
 * 4. Deduplicate by non-empty uid (preserving latest-first order)
 * 5. When activeBotIds (non-deleted, non-paused local bots) is available, require owner_bot_id ∈ activeBotIds.
 */
export function filterAuthoritativeNeedsYouRows(
  rows: readonly RawNeedsYouRow[],
  options?: { activeBotIds?: ReadonlySet<string> | null; nowMs?: number }
): RawNeedsYouRow[] {
  const nowMs = options?.nowMs ?? Date.now()
  const activeBotIds = options?.activeBotIds ?? null
  const seenUids = new Set<string>()
  const out: RawNeedsYouRow[] = []

  for (const row of rows) {
    if (row.status !== 'needs_you') continue
    if (row.closed_at !== null && row.closed_at !== undefined) continue
    if (typeof row.snoozed_until === 'number' && row.snoozed_until > nowMs) continue
    if (activeBotIds !== null && !activeBotIds.has(row.owner_bot_id)) continue
    if (row.uid) {
      if (seenUids.has(row.uid)) continue
      seenUids.add(row.uid)
    }
    out.push(row)
  }

  return out
}

/**
 * Dual-rule smart layering (v2.1):
 * - Ignored: uid in ignoredUids -> silently hidden
 * - Moved-on (`同会话已翻篇`): chat.lastActivityAt > item.updatedAt + 90_000 OR newer item created in same (botId, chatId)
 * - Aged (`超 24h`): nowMs - item.updatedAt > 24h
 * - Otherwise: freshNeedsYou
 */
export function partitionNeedsYouByStaleness(
  items: readonly NeedsYouItem[],
  options?: {
    ignoredUids?: ReadonlySet<string>
    maxCreatedByChat?: ReadonlyMap<string, number>
    chatLastActivityByBotChat?: ReadonlyMap<string, number>
    nowMs?: number
    staleAfterMs?: number
    movedOnGraceMs?: number
  }
): NeedsYouPartition {
  const nowMs = options?.nowMs ?? Date.now()
  const staleAfterMs = options?.staleAfterMs ?? STALE_AFTER_MS
  const graceMs = options?.movedOnGraceMs ?? CHAT_MOVED_ON_GRACE_MS
  const ignored = options?.ignoredUids
  const maxCreatedByChat = options?.maxCreatedByChat
  const chatActivity = options?.chatLastActivityByBotChat

  const fresh: NeedsYouItem[] = []
  const stale: NeedsYouItem[] = []
  let ignoredCount = 0

  for (const item of items) {
    if (ignored && item.uid && ignored.has(item.uid)) {
      ignoredCount += 1
      continue
    }

    const botChatKey = `${item.botId}::${item.chatId}`
    const botNameChatKey = `${item.botName}::${item.chatId}`
    const newerCreatedAt = maxCreatedByChat?.get(botChatKey) ?? 0
    const latestChatAt = chatActivity?.get(botNameChatKey) ?? chatActivity?.get(botChatKey) ?? 0

    let reason: StaleReason | undefined
    if (newerCreatedAt > item.updatedAt || latestChatAt > item.updatedAt + graceMs) {
      reason = '同会话已翻篇'
    } else if (nowMs - item.updatedAt > staleAfterMs) {
      reason = '超 24h'
    }

    if (reason) {
      stale.push({ ...item, staleReason: reason })
    } else {
      const { staleReason: _omit, ...clean } = item
      fresh.push(clean)
    }
  }

  return { fresh, stale, ignoredCount }
}

export function parseActiveLocalBotIdsFromCliJson(rawJson: string): Set<string> | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    return null
  }
  const obj = parsed as { ok?: unknown; result?: { bots?: unknown } }
  if (!obj || obj.ok === false || !Array.isArray(obj.result?.bots)) {
    return null
  }
  const active = new Set<string>()
  for (const entry of obj.result.bots) {
    if (!entry || typeof entry !== 'object') continue
    const bot = entry as Record<string, unknown>
    if (bot.server !== undefined || bot.client !== undefined) continue
    if (bot.paused === true) continue
    if (typeof bot.id === 'string' && bot.id.trim()) {
      active.add(bot.id.trim())
    }
  }
  return active
}

export function parseBotChatsLastActivity(rawJson: string, botName: string): Map<string, number> {
  const out = new Map<string, number>()
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    return out
  }
  const obj = parsed as { ok?: unknown; result?: { chats?: unknown } }
  if (!obj || obj.ok === false || !Array.isArray(obj.result?.chats)) return out
  for (const entry of obj.result.chats) {
    if (!entry || typeof entry !== 'object') continue
    const chat = entry as Record<string, unknown>
    const id = typeof chat.id === 'string' ? chat.id.trim() : ''
    const lastAct = typeof chat.lastActivityAt === 'number' && Number.isFinite(chat.lastActivityAt) ? chat.lastActivityAt : 0
    if (id && lastAct > 0) {
      out.set(`${botName}::${id}`, lastAct)
    }
  }
  return out
}

export async function readLocalMaxCreatedByChat(profileDir = currentOrcaProfileDir()): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  const dbPath = join(profileDir, 'bot-items.sqlite')
  try {
    await access(dbPath)
  } catch {
    return out
  }
  const sql = `SELECT owner_bot_id, chat_id, MAX(created_at) AS max_created_at FROM items GROUP BY owner_bot_id, chat_id;`
  try {
    const { stdout } = await execFileAsync('sqlite3', ['-readonly', '-json', dbPath, sql], {
      timeout: 2500,
      maxBuffer: 2 * 1024 * 1024
    })
    const trimmed = stdout.trim()
    if (!trimmed) return out
    const rows = JSON.parse(trimmed) as Array<Record<string, unknown>>
    if (!Array.isArray(rows)) return out
    for (const r of rows) {
      const botId = String(r.owner_bot_id ?? '')
      const chatId = String(r.chat_id ?? '')
      const maxCreated = typeof r.max_created_at === 'number' ? r.max_created_at : 0
      if (botId && chatId && maxCreated > 0) {
        out.set(`${botId}::${chatId}`, maxCreated)
      }
    }
  } catch {
    // Ignore read errors.
  }
  return out
}

export async function readLocalNeedsYouSummary(
  profileDir = currentOrcaProfileDir(),
  options?: { activeBotIds?: ReadonlySet<string> | null; nowMs?: number; displayLimit?: number }
): Promise<NeedsYouSummary> {
  const dbPath = join(profileDir, 'bot-items.sqlite')
  try {
    await access(dbPath)
  } catch {
    return { totalCount: 0, items: [], maxCreatedByChat: new Map() }
  }

  const nowMs = options?.nowMs ?? Date.now()
  const nowInt = Math.floor(nowMs)
  const displayLimit = Math.max(1, Math.min(200, options?.displayLimit ?? 100))
  const [botNames, maxCreatedByChat] = await Promise.all([
    readLocalBotNames(),
    readLocalMaxCreatedByChat(profileDir)
  ])
  const sql = `
    SELECT
      i.uid,
      i.number,
      i.owner_bot_id,
      i.chat_id,
      i.title,
      i.description,
      i.status,
      i.created_at,
      i.last_activity_at,
      i.closed_at,
      i.snoozed_until,
      (
        SELECT json_extract(ie.data, '$.text')
        FROM item_events ie
        WHERE ie.item_uid = i.uid AND ie.kind = 'commented'
        ORDER BY ie.id DESC
        LIMIT 1
      ) AS latest_comment
    FROM items i
    WHERE i.status = 'needs_you'
      AND i.closed_at IS NULL
      AND (i.snoozed_until IS NULL OR i.snoozed_until <= ${nowInt})
    ORDER BY i.last_activity_at DESC;
  `

  try {
    const { stdout } = await execFileAsync('sqlite3', ['-readonly', '-json', dbPath, sql], {
      timeout: 2500,
      maxBuffer: 4 * 1024 * 1024
    })
    const trimmed = stdout.trim()
    if (!trimmed) return { totalCount: 0, items: [], maxCreatedByChat }
    const rawRows = JSON.parse(trimmed) as Array<Record<string, unknown>>
    if (!Array.isArray(rawRows)) return { totalCount: 0, items: [], maxCreatedByChat }

    const normalized: RawNeedsYouRow[] = rawRows.map((row) => ({
      uid: String(row.uid ?? ''),
      number: typeof row.number === 'number' ? row.number : 0,
      owner_bot_id: String(row.owner_bot_id ?? ''),
      chat_id: String(row.chat_id ?? ''),
      title: String(row.title ?? '').trim(),
      description: typeof row.description === 'string' ? row.description : null,
      latest_comment: typeof row.latest_comment === 'string' ? row.latest_comment : null,
      status: typeof row.status === 'string' ? row.status : 'needs_you',
      created_at: typeof row.created_at === 'number' ? row.created_at : undefined,
      last_activity_at: typeof row.last_activity_at === 'number' ? row.last_activity_at : nowMs,
      closed_at: typeof row.closed_at === 'number' ? row.closed_at : null,
      snoozed_until: typeof row.snoozed_until === 'number' ? row.snoozed_until : null
    }))

    const authoritative = filterAuthoritativeNeedsYouRows(normalized, {
      activeBotIds: options?.activeBotIds ?? null,
      nowMs
    })

    const items: NeedsYouItem[] = authoritative.slice(0, displayLimit).map((row) => {
      const title = row.title || `事项 #${row.number}`
      const latestComment = row.latest_comment ?? row.description ?? ''
      const { question, options: parsedOptions } = parseDecisionPrompt(latestComment, title)
      return {
        uid: row.uid,
        number: row.number,
        botId: row.owner_bot_id,
        botName: botNames.get(row.owner_bot_id) ?? (row.owner_bot_id ? `Bot ${row.owner_bot_id.slice(0, 6)}` : 'Orca Bot'),
        chatId: row.chat_id,
        title,
        question,
        options: parsedOptions,
        updatedAt: row.last_activity_at,
        createdAt: row.created_at,
        host: 'local'
      }
    })

    return { totalCount: authoritative.length, items, maxCreatedByChat }
  } catch {
    return { totalCount: 0, items: [], maxCreatedByChat }
  }
}

export async function readLocalRecentDoneItems(
  profileDir = currentOrcaProfileDir(),
  options?: { activeBotIds?: ReadonlySet<string> | null; nowMs?: number; limit?: number }
): Promise<RecentCompletedItem[]> {
  const dbPath = join(profileDir, 'bot-items.sqlite')
  try {
    await access(dbPath)
  } catch {
    return []
  }

  const nowMs = options?.nowMs ?? Date.now()
  const cutoff = Math.floor(nowMs - RECENT_COMPLETED_WINDOW_MS)
  const limit = Math.max(1, Math.min(30, options?.limit ?? 16))
  const activeBotIds = options?.activeBotIds ?? null
  const botNames = await readLocalBotNames()

  const sql = `
    SELECT
      i.uid,
      i.number,
      i.owner_bot_id,
      i.chat_id,
      i.title,
      i.close_note,
      COALESCE(i.closed_at, i.last_activity_at) AS completed_at,
      (
        SELECT json_extract(ie.data, '$.text')
        FROM item_events ie
        WHERE ie.item_uid = i.uid AND ie.kind = 'commented'
        ORDER BY ie.id DESC
        LIMIT 1
      ) AS latest_comment
    FROM items i
    WHERE i.status = 'done'
      AND COALESCE(i.closed_at, i.last_activity_at) >= ${cutoff}
    ORDER BY COALESCE(i.closed_at, i.last_activity_at) DESC
    LIMIT ${limit * 2};
  `

  try {
    const { stdout } = await execFileAsync('sqlite3', ['-readonly', '-json', dbPath, sql], {
      timeout: 2500,
      maxBuffer: 2 * 1024 * 1024
    })
    const trimmed = stdout.trim()
    if (!trimmed) return []
    const rows = JSON.parse(trimmed) as Array<Record<string, unknown>>
    if (!Array.isArray(rows)) return []

    const out: RecentCompletedItem[] = []
    for (const row of rows) {
      const botId = String(row.owner_bot_id ?? '')
      if (activeBotIds !== null && !activeBotIds.has(botId)) continue
      const uid = String(row.uid ?? '')
      const num = typeof row.number === 'number' ? row.number : 0
      const title = cleanCompletionSummary(String(row.title ?? ''), `事项 #${num}`)
      const closeNote = typeof row.close_note === 'string' ? row.close_note : ''
      const latestComment = typeof row.latest_comment === 'string' ? row.latest_comment : ''
      const summary = cleanCompletionSummary(closeNote || latestComment, title)
      const completedAt = typeof row.completed_at === 'number' ? row.completed_at : nowMs
      out.push({
        id: `item:${uid || num}`,
        source: 'item',
        number: num || undefined,
        botId,
        botName: botNames.get(botId) ?? (botId ? `Bot ${botId.slice(0, 6)}` : 'Orca Bot'),
        chatId: String(row.chat_id ?? ''),
        host: 'local',
        title,
        summary,
        completedAt,
        isUnread: false
      })
      if (out.length >= limit) break
    }
    return out
  } catch {
    return []
  }
}

export function parseWorktreePsDoneSessions(
  rawJson: string,
  nowMs = Date.now(),
  context?: { botGroups?: readonly BotGroupInfo[]; knownBotNames?: ReadonlySet<string> }
): RecentCompletedItem[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    return []
  }
  const obj = parsed as { ok?: unknown; result?: { worktrees?: unknown } }
  if (!obj || obj.ok === false || !Array.isArray(obj.result?.worktrees)) return []

  const cutoff = nowMs - RECENT_COMPLETED_WINDOW_MS
  const out: RecentCompletedItem[] = []

  for (const wtRaw of obj.result.worktrees) {
    if (!wtRaw || typeof wtRaw !== 'object') continue
    const wt = wtRaw as Record<string, unknown>
    const rawBot = typeof wt.bot === 'string' ? wt.bot.trim() : ''
    const displayName = typeof wt.displayName === 'string' ? wt.displayName.trim() : ''
    const repo = typeof wt.repo === 'string' ? wt.repo.trim() : ''
    const wsPath = typeof wt.path === 'string' ? wt.path.trim() : ''
    const branch = typeof wt.branch === 'string' ? wt.branch.trim() : ''
    const workspaceId = typeof wt.worktreeId === 'string' ? wt.worktreeId : null
    const wtLastActivity = typeof wt.lastActivityAt === 'number' ? wt.lastActivityAt : 0
    const agents = Array.isArray(wt.agents) ? wt.agents : []

    for (const agRaw of agents) {
      if (!agRaw || typeof agRaw !== 'object') continue
      const ag = agRaw as Record<string, unknown>
      if (ag.state !== 'done') continue

      const mainAgent = (ag.mainAgent && typeof ag.mainAgent === 'object') ? (ag.mainAgent as Record<string, unknown>) : null
      const completedAt =
        (typeof mainAgent?.stateStartedAt === 'number' && mainAgent.stateStartedAt > 0 ? mainAgent.stateStartedAt : 0) ||
        wtLastActivity
      if (!completedAt || completedAt < cutoff) continue

      const paneKey = typeof ag.paneKey === 'string' && ag.paneKey.trim() ? ag.paneKey.trim() : `${workspaceId ?? 'wt'}:${completedAt}`
      const chatId = typeof ag.orcaSessionId === 'string' && ag.orcaSessionId.trim() ? ag.orcaSessionId.trim() : undefined

      const rawTitle =
        (typeof ag.taskTitle === 'string' && ag.taskTitle.trim()) ||
        (typeof ag.conversationName === 'string' && ag.conversationName.trim()) ||
        (typeof ag.displayName === 'string' && ag.displayName.trim()) ||
        ''
      const rawSummary = typeof ag.lastAssistantMessage === 'string' ? ag.lastAssistantMessage : ''

      // Filter pure system boilerplate
      if (isSystemNoiseText(rawTitle) && isSystemNoiseText(rawSummary)) continue

      const entity = resolveSessionEntity(
        {
          workspaceId,
          workspaceName: displayName,
          workspacePath: wsPath,
          repo,
          branch,
          botName: rawBot,
          title: rawTitle,
          chatId,
          paneKey
        },
        context
      )

      const cleanedTaskTitle = cleanCompletionSummary(rawTitle, '')
      const cleanedSummary = cleanCompletionSummary(rawSummary, '')
      const fallbackSummary =
        !isGenericAgentTitle(cleanedTaskTitle) && cleanedTaskTitle !== entity.entityName
          ? cleanedTaskTitle
          : (typeof ag.agentType === 'string' && !isGenericAgentTitle(ag.agentType) ? ag.agentType : '已完成本轮执行')
      const summary = cleanedSummary || fallbackSummary
      if (!summary || isSystemNoiseText(summary)) continue

      out.push({
        id: `session:${paneKey}`,
        source: 'session',
        botName: entity.entityName,
        entityKind: entity.entityKind,
        entityId: entity.entityId,
        chatId,
        workspaceId,
        terminalId: null,
        host: typeof wt.hostId === 'string' && wt.hostId ? wt.hostId : 'local',
        title: entity.entityName,
        summary,
        completedAt,
        isUnread: false
      })
    }
  }

  return out
}

function isPlaceholderCompletedEntry(entry: RecentCompletedItem): boolean {
  const titleGeneric = isGenericAgentTitle(entry.title)
  const summaryClean = (entry.summary ?? '').trim()
  const summaryGeneric =
    isGenericAgentTitle(summaryClean) ||
    summaryClean === '已完成本轮执行' ||
    summaryClean === `${entry.botName} · Agent 会话` ||
    summaryClean.endsWith('· Agent 会话')
  return entry.source === 'session' && (titleGeneric || summaryGeneric)
}

export function aggregateRecentCompleted(
  candidates: readonly RecentCompletedItem[],
  options?: {
    lastSeenCompletedAt?: number
    nowMs?: number
    limit?: number
    botGroups?: readonly BotGroupInfo[]
    knownBotNames?: ReadonlySet<string>
    workspacesById?: ReadonlyMap<string, WorkspaceCandidate>
  }
): { items: RecentCompletedItem[]; unreadCount: number } {
  const nowMs = options?.nowMs ?? Date.now()
  const cutoff = nowMs - RECENT_COMPLETED_WINDOW_MS
  const lastSeen = options?.lastSeenCompletedAt ?? 0
  const limit = Math.max(1, Math.min(20, options?.limit ?? 8))

  // Normalize entity identity & sanitize generic primary titles first
  const normalized: RecentCompletedItem[] = []
  for (const raw of candidates) {
    if (raw.completedAt < cutoff || raw.completedAt > nowMs + 120_000) continue
    const ws = raw.workspaceId ? options?.workspacesById?.get(raw.workspaceId) : undefined
    const entity = resolveSessionEntity(
      {
        workspaceId: raw.workspaceId,
        workspaceName: ws?.name || (isGenericAgentTitle(raw.botName) ? '' : raw.botName),
        workspacePath: ws?.path,
        repo: ws?.project ?? null,
        branch: ws?.branch ?? null,
        botName: isGenericAgentTitle(raw.botName) ? '' : raw.botName,
        title: isGenericAgentTitle(raw.title) ? '' : raw.title,
        chatId: raw.chatId,
        paneKey: raw.id
      },
      { botGroups: options?.botGroups, knownBotNames: options?.knownBotNames }
    )

    const cleanTitle = cleanCompletionSummary(raw.title, '')
    let cleanSummary = cleanCompletionSummary(raw.summary, '')
    if (cleanSummary.endsWith('· Agent 会话')) {
      cleanSummary = ''
    }

    // For Bot/Group primary title rule:
    // - botName holds the authoritative Bot / Bot Group / Project name
    // - title holds a non-generic deliverable title (or entityName when session has none)
    // - summary holds the concrete output summary (never "Agent 会话")
    let finalTitle = entity.entityName
    let finalSummary = cleanSummary
    if (raw.source === 'item') {
      const itemLabel = raw.number ? `#${raw.number} ${!isGenericAgentTitle(cleanTitle) ? cleanTitle : ''}`.trim() : cleanTitle
      finalTitle = !isGenericAgentTitle(cleanTitle) ? cleanTitle : entity.entityName
      if (!finalSummary || isGenericAgentTitle(finalSummary)) {
        finalSummary = itemLabel || '已确认完结'
      } else if (itemLabel && !finalSummary.includes(cleanTitle) && cleanTitle !== entity.entityName) {
        finalSummary = `${itemLabel} · ${finalSummary}`
      }
    } else {
      const taskHint = !isGenericAgentTitle(cleanTitle) && cleanTitle !== entity.entityName ? cleanTitle : ''
      finalTitle = entity.entityName
      if (!finalSummary || isGenericAgentTitle(finalSummary) || finalSummary === entity.entityName) {
        finalSummary = taskHint || '已完成本轮执行'
      } else if (taskHint && !finalSummary.includes(taskHint)) {
        finalSummary = `${taskHint} · ${finalSummary}`
      }
    }

    normalized.push({
      ...raw,
      botName: entity.entityName,
      entityKind: raw.entityKind ?? entity.entityKind,
      entityId: raw.entityId ?? entity.entityId,
      title: finalTitle,
      summary: finalSummary.length > 96 ? `${finalSummary.slice(0, 95)}…` : finalSummary
    })
  }

  // Track which entities have a richer (non-placeholder) completion entry so placeholder `Agent 会话` rows are suppressed
  const richEntities = new Set<string>()
  for (const e of normalized) {
    if (!isPlaceholderCompletedEntry(e)) {
      richEntities.add(`${e.entityKind ?? 'bot'}::${(e.entityId ?? e.botName).toLowerCase()}`)
    }
  }

  // Sort items first on tie so authoritative Bot items beat generic session summaries
  const sorted = [...normalized]
    .filter((e) => {
      const ek = `${e.entityKind ?? 'bot'}::${(e.entityId ?? e.botName).toLowerCase()}`
      if (isPlaceholderCompletedEntry(e) && richEntities.has(ek)) return false
      return true
    })
    .sort((a, b) => {
      if (b.completedAt !== a.completedAt) return b.completedAt - a.completedAt
      if (a.source !== b.source) return a.source === 'item' ? -1 : 1
      return a.id.localeCompare(b.id)
    })

  const seenIds = new Set<string>()
  const seenFingerprints = new Set<string>()
  const seenPlaceholderEntities = new Set<string>()
  const deduped: RecentCompletedItem[] = []

  for (const entry of sorted) {
    if (seenIds.has(entry.id)) continue
    const entityKey = `${entry.entityKind ?? 'bot'}::${(entry.entityId ?? entry.botName).toLowerCase()}`
    if (isPlaceholderCompletedEntry(entry)) {
      if (seenPlaceholderEntities.has(entityKey)) continue
      seenPlaceholderEntities.add(entityKey)
    }
    const normSummary = entry.summary.toLowerCase().replace(/\s+/g, '').slice(0, 36)
    const fp = `${entityKey}::${normSummary}`
    if (seenFingerprints.has(fp)) continue
    seenIds.add(entry.id)
    seenFingerprints.add(fp)
    deduped.push({
      ...entry,
      isUnread: entry.completedAt > lastSeen
    })
    if (deduped.length >= limit) break
  }

  const unreadCount = deduped.filter((c) => c.isUnread).length
  return { items: deduped, unreadCount }
}

export function sanitizedCliEnv(
  baseEnv: Record<string, string | undefined> = process.env
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...baseEnv }
  delete env.ORCA_AGENT_SESSION_ID
  delete env.ORCA_TASK_ID
  delete env.ORCA_DISPATCH_ID
  delete env.ORCA_BOT_ID
  return env
}

export type OrcaCliRunner = (args: string[], options?: { cleanEnv?: boolean }) => Promise<string>

export async function completeBotItemViaCli(
  runCli: OrcaCliRunner,
  input: { number: number; host?: string; note?: string; forceReason?: string }
): Promise<{ ok: boolean; forced: boolean; error?: string }> {
  const envName = input.host && input.host.trim() ? input.host.trim() : 'local'
  const note = input.note ?? '已在 Orca 灵动岛确认完结'
  const baseArgs = ['bot', 'item', 'done', String(input.number), '--environment', envName, '--note', note, '--json']
  try {
    await runCli(baseArgs, { cleanEnv: true })
    return { ok: true, forced: false }
  } catch {
    // Retry once with --force --reason only on explicit user resolution click when open link/dispatch blocks normal close.
    const forceReason = input.forceReason ?? '已在 Orca 灵动岛手动确认完结归档'
    const forceArgs = [
      'bot',
      'item',
      'done',
      String(input.number),
      '--environment',
      envName,
      '--force',
      '--reason',
      forceReason,
      '--json'
    ]
    try {
      await runCli(forceArgs, { cleanEnv: true })
      return { ok: true, forced: true }
    } catch (err) {
      return { ok: false, forced: true, error: err instanceof Error ? err.message : String(err) }
    }
  }
}

export async function runControlledBatch<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const limit = Math.max(1, Math.min(16, Math.floor(concurrency)))
  const results = new Array<R>(items.length)
  let nextIdx = 0

  async function runLoop(): Promise<void> {
    while (true) {
      const idx = nextIdx
      nextIdx += 1
      if (idx >= items.length) return
      results[idx] = await worker(items[idx], idx)
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => runLoop()))
  return results
}

export async function readLocalNeedsYouItems(profileDir = currentOrcaProfileDir(), limit = 50): Promise<NeedsYouItem[]> {
  const summary = await readLocalNeedsYouSummary(profileDir, { displayLimit: limit })
  return summary.items
}

export async function readLocalUsageRings(profileDir = currentOrcaProfileDir()): Promise<UsageRingMetric[]> {
  try {
    const raw = await readFile(join(profileDir, 'orca-usage-readings.json'), 'utf8')
    return parseUsageReadingsJson(raw)
  } catch {
    return []
  }
}

export function sortAgentItems(items: readonly AgentSummaryItem[]): AgentSummaryItem[] {
  const rank: Record<AgentSummaryItem['state'], number> = {
    blocked: 0,
    waiting: 1,
    working: 2,
    done: 3
  }
  return [...items].sort((a, b) => rank[a.state] - rank[b.state] || b.updatedAt - a.updatedAt)
}

export function normalizeThemePref(value: unknown): IslandThemePref {
  if (typeof value !== 'string') return 'auto'
  const lower = value.trim().toLowerCase()
  if (lower === 'dark' || lower === 'deep-sea' || lower === 'oled') return 'dark'
  if (lower === 'light' || lower === 'xuan' || lower === 'paper') return 'light'
  return 'auto'
}

export function resolveEffectiveThemeMode(
  themePref: IslandThemePref,
  hostTheme: HostThemeMode | null | undefined,
  systemIsDark = false
): HostThemeMode {
  const pref = normalizeThemePref(themePref)
  if (pref === 'dark') return 'dark'
  if (pref === 'light') return 'light'
  if (hostTheme === 'dark' || hostTheme === 'light') return hostTheme
  return systemIsDark ? 'dark' : 'light'
}

export interface WorkspaceCandidate {
  id: string
  kind?: 'worktree' | 'folder'
  name: string
  project?: string | null
  path: string
  branch?: string | null
  hostId: string | null
}

function isLocalHostTag(host: string | null | undefined): boolean {
  if (!host) return true
  const h = host.trim().toLowerCase()
  return !h || h === 'local' || h === '本机'
}

function hostMatchesWorkspace(targetHost: string | null | undefined, wsHostId: string | null | undefined): boolean {
  const targetLocal = isLocalHostTag(targetHost)
  const wsLocal = isLocalHostTag(wsHostId)
  if (targetLocal && wsLocal) return true
  if (targetLocal || wsLocal) return false
  const th = (targetHost ?? '').trim().toLowerCase()
  const wh = (wsHostId ?? '').trim().toLowerCase()
  return th === wh || wh.includes(th) || th.includes(wh)
}

function stripFolderPrefix(id: string): string {
  return id.startsWith('folder:') ? id.slice('folder:'.length) : id
}

function normalizeMatchToken(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase()
}

const GENERIC_WORKSPACE_LABELS = new Set(['', 'orca', 'orca 工作区', 'bots', 'agent', 'agent 会话', '当前工作区'])

export function resolveWorkspaceForJump(
  workspaces: readonly WorkspaceCandidate[],
  target: JumpTargetInput
): { workspace: WorkspaceCandidate; matchReason: string } | null {
  if (workspaces.length === 0) return null

  // Tier 1: Exact workspaceId match (tolerating folder: prefix differences, preferring host affinity)
  const rawWid = (target.workspaceId ?? '').trim()
  if (rawWid) {
    const bareWid = stripFolderPrefix(rawWid)
    const idMatches = workspaces.filter(
      (ws) => ws.id === rawWid || ws.id === `folder:${bareWid}` || stripFolderPrefix(ws.id) === bareWid
    )
    if (idMatches.length > 0) {
      const preferred = idMatches.find((ws) => hostMatchesWorkspace(target.host, ws.hostId)) ?? idMatches[0]
      return { workspace: preferred, matchReason: 'workspaceId' }
    }
  }

  // Build ordered identity tokens from botName -> workspaceName -> title
  const tokens: string[] = []
  for (const raw of [target.botName, target.workspaceName, target.title]) {
    const t = normalizeMatchToken(raw)
    if (t && !GENERIC_WORKSPACE_LABELS.has(t) && !tokens.includes(t)) {
      tokens.push(t)
    }
  }
  if (tokens.length === 0) return null

  const pathBasename = (p: string): string => {
    const clean = (p || '').replace(/\/+$/, '')
    const idx = clean.lastIndexOf('/')
    return idx >= 0 ? clean.slice(idx + 1) : clean
  }

  const matchExactNameOrPath = (ws: WorkspaceCandidate, tok: string): boolean => {
    const wsName = normalizeMatchToken(ws.name)
    const wsBase = normalizeMatchToken(pathBasename(ws.path || ''))
    const wsBranch = normalizeMatchToken(ws.branch)
    return wsName === tok || wsBase === tok || (Boolean(wsBranch) && wsBranch === tok)
  }

  // Tier 2: Host-matched exact bot/workspace name or path basename
  for (const tok of tokens) {
    const hit = workspaces.find((ws) => hostMatchesWorkspace(target.host, ws.hostId) && matchExactNameOrPath(ws, tok))
    if (hit) return { workspace: hit, matchReason: `host+exact:${tok}` }
  }

  // Tier 3: Cross-host exact match (handles paired nodes tagging themselves as local)
  for (const tok of tokens) {
    const hit = workspaces.find((ws) => matchExactNameOrPath(ws, tok))
    if (hit) return { workspace: hit, matchReason: `exact:${tok}` }
  }

  // Tier 4: Path segment / substring match (e.g. ~/.orca/bots/<slug> or compound title)
  for (const tok of tokens) {
    if (tok.length < 2) continue
    const hit = workspaces.find((ws) => {
      const wsName = normalizeMatchToken(ws.name)
      const wsPath = normalizeMatchToken(ws.path)
      return wsName.includes(tok) || tok.includes(wsName) && wsName.length >= 2 || wsPath.endsWith(`/${tok}`)
    })
    if (hit) return { workspace: hit, matchReason: `fuzzy:${tok}` }
  }

  return null
}

export function isSyntheticGroupChatId(chatId: string | null | undefined): boolean {
  const clean = (chatId ?? '').trim().toLowerCase()
  return clean.startsWith('bot-group-member-') || clean.startsWith('group:')
}

export function isRemoteHostTag(host: string | null | undefined): boolean {
  return !isLocalHostTag(host)
}

export async function readOrcaActiveThemeFromDisk(
  profileDir = currentOrcaProfileDir()
): Promise<HostThemeMode | null> {
  try {
    const ldbDir = join(profileDir, 'Local Storage', 'leveldb')
    const entries = await readdir(ldbDir)
    const candidates: Array<{ path: string; mtimeMs: number; isLog: boolean }> = []
    for (const name of entries) {
      if (!name.endsWith('.log') && !name.endsWith('.ldb')) continue
      const full = join(ldbDir, name)
      try {
        const st = await stat(full) as { isFile(): boolean; size?: number; mtimeMs?: number }
        const size = typeof st.size === 'number' ? st.size : 1
        const mtimeMs = typeof st.mtimeMs === 'number' ? st.mtimeMs : 0
        if (st.isFile() && size > 0 && size <= 8 * 1024 * 1024) {
          candidates.push({ path: full, mtimeMs, isLog: name.endsWith('.log') })
        }
      } catch {
        // ignore transient leveldb compaction files
      }
    }
    // Check newest WAL (.log) first, then newest .ldb tables
    candidates.sort((a, b) => (a.isLog !== b.isLog ? (a.isLog ? -1 : 1) : b.mtimeMs - a.mtimeMs))

    for (const file of candidates.slice(0, 6)) {
      let text: string
      try {
        text = await readFile(file.path, 'utf8')
      } catch {
        continue
      }
      // Look for the LAST occurrence in WAL/table of pluginAppTheme or aura-themes base
      const matches = Array.from(text.matchAll(/"base"\s*:\s*"(light|dark)"/g))
      if (matches.length > 0) {
        const last = matches[matches.length - 1]
        if (last[1] === 'light' || last[1] === 'dark') return last[1]
      }
      const lastXuan = text.lastIndexOf('aura-themes/xuan')
      const lastDeep = text.lastIndexOf('aura-themes/deep-sea')
      if (lastXuan >= 0 || lastDeep >= 0) {
        return lastDeep > lastXuan ? 'dark' : 'light'
      }
    }
    return null
  } catch {
    return null
  }
}
