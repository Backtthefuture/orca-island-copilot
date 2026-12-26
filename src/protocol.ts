// Shared protocol & typed panel ↔ worker contracts for local.island-copilot (v2.1).

export type VoicePackId = 'sanguo' | 'warcraft' | 'zen'
export type SoundCategory = 'task.working' | 'input.required' | 'task.complete' | 'task.error'
export type ScreenFollowMode = 'orca' | 'mouse' | 'primary'
export type IslandThemePref = 'auto' | 'light' | 'dark'
export type HostThemeMode = 'light' | 'dark'
export type StaleReason = '同会话已翻篇' | '超 24h'
export type EntityKind = 'group' | 'bot' | 'project'

export interface IslandSettings {
  voicePack: VoicePackId
  volume: number
  cooldownSec: number
  muted: boolean
  rainAmbient: boolean
  screenFollow: ScreenFollowMode
}

export interface IslandTriageState {
  version: 1
  ignoredItemUids: string[]
  lastSeenCompletedAt: number
  updatedAt: number
}

export interface AgentSummaryItem {
  id: string
  workspaceId: string | null
  workspaceName: string
  terminalId: string | null
  title: string
  agent: string
  state: 'working' | 'blocked' | 'waiting' | 'done'
  updatedAt: number
  botName?: string
  host?: string
  entityKind?: EntityKind
  entityId?: string
  sessionCount?: number
  detail?: string
}

export interface JumpTargetInput {
  kind?: 'session' | 'needs_you' | 'completed' | 'stale'
  workspaceId?: string | null
  terminalId?: string | null
  botId?: string
  botName?: string
  workspaceName?: string
  title?: string
  chatId?: string
  host?: string
  completedAt?: number
}

export interface NeedsYouItem {
  uid: string
  number: number
  botId: string
  botName: string
  chatId: string
  title: string
  question: string
  options: string[]
  updatedAt: number
  createdAt?: number
  host: string
  staleReason?: StaleReason
}

export interface RecentCompletedItem {
  id: string
  source: 'item' | 'session'
  number?: number
  botId?: string
  botName: string
  entityKind?: EntityKind
  entityId?: string
  chatId?: string
  workspaceId?: string | null
  terminalId?: string | null
  host: string
  title: string
  summary: string
  completedAt: number
  isUnread: boolean
}

export interface UsageRingMetric {
  id: string
  provider: string
  label: string
  percent: number
  windowLabel: string
  resetAt: number | null
  source: string
}

export function shortUsageProviderLabel(ring: UsageRingMetric): string {
  const lowerId = ring.id.toLowerCase()
  if (lowerId === 'antigravity|gemini-5h') return 'Gemini 5h'
  if (lowerId === 'antigravity|gemini-weekly') return 'Gemini 周'
  if (ring.provider === 'Antigravity') {
    return ring.windowLabel.includes('5h') ? 'Gemini 5h' : 'Gemini'
  }
  return ring.provider
}

export interface ActivityEventItem {
  id: string
  kind: 'status' | 'tool' | 'workspace' | 'sound' | 'approval'
  tone: 'neutral' | 'accent' | 'success' | 'warning' | 'danger'
  title: string
  detail: string
  at: number
}

export interface IslandSnapshot {
  updatedAt: number
  bridgePort: number | null
  islandConnected: boolean
  islandAppAvailable: boolean
  pinned?: boolean
  themePref?: IslandThemePref
  hostTheme?: HostThemeMode | null
  settings: IslandSettings
  counts: {
    working: number
    waiting: number
    needsYou: number
    staleNeedsYou?: number
    ignoredNeedsYou?: number
    unreadDone?: number
    recentCompleted?: number
    done: number
    workspaces: number
    toolPulses: number
  }
  agents: AgentSummaryItem[]
  needsYou: NeedsYouItem[]
  staleNeedsYou?: NeedsYouItem[]
  recentCompleted?: RecentCompletedItem[]
  lastSeenCompletedAt?: number
  ignoredCount?: number
  usageRings: UsageRingMetric[]
  recentEvents: ActivityEventItem[]
  lastSound: {
    pack: VoicePackId
    category: SoundCategory
    label: string
    throttled: boolean
    at: number
  } | null
}

export interface ToolPulsePayload {
  phase: 'before' | 'after'
  agent: string
  tool: string
  workspaceId: string | null
  terminalId: string | null
  callId: string | null
  at: number
}

export interface SoundTriggerInput {
  category: SoundCategory
  pack?: VoicePackId
  force?: boolean
  reason?: string
}

export interface SoundTriggerOutput {
  played: boolean
  throttled: boolean
  muted: boolean
  pack: VoicePackId
  category: SoundCategory
  label: string
  deliveredToIsland: boolean
}

export interface IslandActionOutput {
  ok: boolean
  message: string
  succeeded?: number
  failed?: number
}

declare module 'orca' {
  interface PluginRequests {
    'island.snapshot': { input: { refresh?: boolean } | undefined; output: IslandSnapshot }
    'island.toggleApp': { input: { mode?: 'toggle' | 'expand' | 'collapse' | 'demo' | 'togglePin' | 'pin' | 'unpin' } | undefined; output: IslandActionOutput }
    'island.updateSettings': { input: Partial<IslandSettings>; output: IslandSettings }
    'island.setThemePref': { input: { themePref: IslandThemePref }; output: { ok: boolean; themePref: IslandThemePref; hostTheme: HostThemeMode | null; message: string } }
    'island.reportHostTheme': { input: { colorScheme: HostThemeMode }; output: { ok: boolean; hostTheme: HostThemeMode } }
    'island.testSound': { input: SoundTriggerInput; output: SoundTriggerOutput }
    'island.focusAgent': {
      input: { workspaceId?: string | null; terminalId?: string | null; botName?: string; workspaceName?: string; title?: string; host?: string }
      output: IslandActionOutput
    }
    'island.sendTerminalReply': { input: { terminalId: string; text: string; enter?: boolean }; output: IslandActionOutput }
    'island.openNeedsYou': {
      input: { botId?: string; botName: string; chatId: string; host?: string; workspaceId?: string | null; title?: string }
      output: IslandActionOutput
    }
    'island.completeItem': {
      input: { number: number; uid?: string; host?: string; title?: string; botName?: string; chatId?: string }
      output: IslandActionOutput
    }
    'island.ignoreItem': { input: { uid: string }; output: IslandActionOutput }
    'island.batchResolveStale': {
      input: { mode: 'done' | 'ignore'; items: Array<{ uid: string; number: number; host?: string }> }
      output: IslandActionOutput
    }
    'island.restoreIgnored': { input: undefined; output: IslandActionOutput }
    'island.markCompletedSeen': { input: { at?: number } | undefined; output: IslandActionOutput }
    'island.openCompleted': {
      input: {
        source: 'item' | 'session'
        botId?: string
        botName?: string
        title?: string
        chatId?: string
        host?: string
        workspaceId?: string | null
        terminalId?: string | null
        completedAt?: number
      }
      output: IslandActionOutput
    }
  }

  interface PluginPanelEvents {
    'island.state': IslandSnapshot
    'island.pulse': ToolPulsePayload
  }
}
