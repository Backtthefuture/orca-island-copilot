import { defineCheck } from 'orca/testing'
import type { IslandSnapshot } from './protocol'

const now = Date.now()

const activeSnapshot: IslandSnapshot = {
  updatedAt: now,
  bridgePort: 54321,
  islandConnected: true,
  islandAppAvailable: true,
  settings: {
    voicePack: 'sanguo',
    volume: 65,
    cooldownSec: 12,
    muted: false,
    rainAmbient: false,
    screenFollow: 'orca'
  },
  counts: {
    working: 2,
    waiting: 1,
    needsYou: 2,
    staleNeedsYou: 3,
    ignoredNeedsYou: 0,
    unreadDone: 2,
    recentCompleted: 2,
    done: 5,
    workspaces: 6,
    toolPulses: 42
  },
  agents: [
    {
      id: 'term-1',
      workspaceId: 'ws-1',
      workspaceName: 'Design Squad',
      terminalId: 'term-1',
      title: 'Design Squad',
      botName: 'Design Squad',
      entityKind: 'group',
      entityId: 'grp-design',
      sessionCount: 2,
      detail: '2 个会话 · Frontend Architect、QA Bot · claude / antigravity',
      agent: 'claude / antigravity',
      state: 'working',
      updatedAt: now - 8000
    },
    {
      id: 'term-2',
      workspaceId: 'ws-2',
      workspaceName: 'web-portal',
      terminalId: 'term-2',
      title: 'web-portal · main',
      botName: 'web-portal · main',
      entityKind: 'project',
      entityId: 'ws-2',
      sessionCount: 1,
      detail: 'claude',
      agent: 'claude',
      state: 'waiting',
      updatedAt: now - 45000
    }
  ],
  needsYou: [
    {
      uid: 'item-219',
      number: 219,
      botId: 'bot-a',
      botName: 'Release Bot',
      chatId: 'chat-219',
      title: 'v1.0.0 正式版发布确认',
      question: '全量单元测试与双皮肤验收图已通过，是否打 v1.0.0 标签并推送至插件市场？',
      options: ['批准发布', '先补充说明'],
      updatedAt: now - 120000,
      host: 'local'
    },
    {
      uid: 'item-225',
      number: 225,
      botId: 'bot-b',
      botName: 'Frontend Architect',
      chatId: 'chat-225',
      title: '暗黑与浅色双皮肤视觉终审',
      question: '宣纸白底色层次与底栏皮肤切换胶囊是否确认锁版？',
      options: ['确认锁版', '稍后复核'],
      updatedAt: now - 300000,
      host: 'local'
    }
  ],
  staleNeedsYou: [
    {
      uid: 'item-214',
      number: 214,
      botId: 'bot-c',
      botName: 'Design Copilot',
      chatId: 'chat-214',
      title: '顶栏动效初稿审阅',
      question: '是否启动二期重构方案？',
      options: [],
      updatedAt: now - 48 * 3600 * 1000,
      host: 'local',
      staleReason: '同会话已翻篇'
    },
    {
      uid: 'item-216',
      number: 216,
      botId: 'bot-a',
      botName: 'Release Bot',
      chatId: 'chat-216',
      title: '旧版本打包清单核对',
      question: '是否归档关闭？',
      options: [],
      updatedAt: now - 32 * 3600 * 1000,
      host: 'local',
      staleReason: '超 24h'
    }
  ],
  recentCompleted: [
    {
      id: 'item:226',
      source: 'item',
      number: 226,
      botName: 'Design Copilot',
      entityKind: 'bot',
      chatId: 'chat-226',
      host: 'local',
      title: '重塑灵动岛真顶栏融合',
      summary: '已完成 CG Y=0 真顶栏与声效副驾全量验收',
      completedAt: now - 15 * 60 * 1000,
      isUnread: true
    },
    {
      id: 'session:done-1',
      source: 'session',
      botName: 'Brief Writer',
      entityKind: 'bot',
      workspaceId: 'ws-read',
      host: 'local',
      title: 'Brief Writer',
      summary: '今日日报汇总与重点提炼已完成，已同步至工作区。',
      completedAt: now - 75 * 60 * 1000,
      isUnread: true
    }
  ],
  lastSeenCompletedAt: now - 3 * 3600 * 1000,
  ignoredCount: 0,
  usageRings: [
    {
      id: 'codex|weekly',
      provider: 'Codex',
      label: 'Codex 周额度',
      percent: 100,
      windowLabel: '周额度',
      resetAt: now + 86400000,
      source: 'orca-usage-readings.json'
    },
    {
      id: 'antigravity|gemini-5h',
      provider: 'Antigravity',
      label: 'Antigravity 5h 窗口',
      percent: 2,
      windowLabel: '5h 窗口',
      resetAt: now + 7200000,
      source: 'orca-usage-readings.json'
    },
    {
      id: 'cursor|Cursor Models',
      provider: 'Cursor',
      label: 'Cursor 月额度',
      percent: 3,
      windowLabel: '月额度',
      resetAt: now + 604800000,
      source: 'orca-usage-readings.json'
    }
  ],
  recentEvents: [
    {
      id: 'ev-1',
      kind: 'sound',
      tone: 'accent',
      title: '三国军师 · 等你拍板',
      detail: '启禀主公，此事还请定夺！',
      at: now - 15000
    }
  ],
  lastSound: {
    pack: 'sanguo',
    category: 'input.required',
    label: '启禀主公，此事还请定夺！',
    throttled: false,
    at: now - 15000
  }
}

const quietSnapshot: IslandSnapshot = {
  ...activeSnapshot,
  islandConnected: false,
  settings: {
    voicePack: 'zen',
    volume: 45,
    cooldownSec: 20,
    muted: true,
    rainAmbient: true,
    screenFollow: 'orca'
  },
  counts: {
    working: 0,
    waiting: 0,
    needsYou: 0,
    staleNeedsYou: 0,
    ignoredNeedsYou: 0,
    unreadDone: 0,
    recentCompleted: 0,
    done: 2,
    workspaces: 3,
    toolPulses: 0
  },
  agents: [],
  needsYou: [],
  staleNeedsYou: [],
  recentCompleted: [],
  recentEvents: []
}

const alertSnapshot: IslandSnapshot = {
  ...activeSnapshot,
  settings: {
    ...activeSnapshot.settings,
    voicePack: 'warcraft',
    volume: 75
  },
  counts: {
    ...activeSnapshot.counts,
    working: 1,
    waiting: 2,
    needsYou: 4
  }
}

export default defineCheck({
  active: {
    requests: {
      'island.snapshot': activeSnapshot,
      'island.reportHostTheme': { ok: true, hostTheme: 'light' },
      'island.setThemePref': { ok: true, themePref: 'dark', hostTheme: 'light', message: '已切换' }
    }
  },
  quiet: {
    requests: {
      'island.snapshot': quietSnapshot,
      'island.reportHostTheme': { ok: true, hostTheme: 'dark' },
      'island.setThemePref': { ok: true, themePref: 'auto', hostTheme: 'dark', message: '已切换' }
    }
  },
  alert: {
    requests: {
      'island.snapshot': alertSnapshot,
      'island.reportHostTheme': { ok: true, hostTheme: 'light' },
      'island.setThemePref': { ok: true, themePref: 'light', hostTheme: 'light', message: '已切换' }
    }
  }
})
