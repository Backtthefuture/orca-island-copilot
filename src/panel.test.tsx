import { afterEach, assert, describe, mockHost, mount, test, type TestPanel } from 'orca/testing'
import * as panelModule from './panel'
import type { HostThemeMode, IslandSnapshot, IslandThemePref } from './protocol'

let panel: TestPanel | undefined

afterEach(() => {
  panel?.unmount()
  panel = undefined
})

const now = 1_798_200_000_000

const activeSnapshot: IslandSnapshot = {
  updatedAt: now,
  bridgePort: 54321,
  islandConnected: true,
  islandAppAvailable: true,
  pinned: false,
  settings: {
    voicePack: 'sanguo',
    volume: 65,
    cooldownSec: 12,
    muted: false,
    rainAmbient: false,
    screenFollow: 'orca'
  },
  counts: {
    working: 1,
    waiting: 0,
    needsYou: 1,
    staleNeedsYou: 2,
    ignoredNeedsYou: 0,
    unreadDone: 1,
    recentCompleted: 1,
    done: 4,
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
      question: '全量回归测试与双皮肤截图已就绪，可以推送 v1.0.0 标签并提交市场吗？',
      options: ['批准发布', '先补充说明'],
      updatedAt: now - 120000,
      host: 'local'
    }
  ],
  staleNeedsYou: [
    {
      uid: 'item-214',
      number: 214,
      botId: 'bot-b',
      botName: 'Design Copilot',
      chatId: 'chat-214',
      title: '顶栏动效初稿审阅',
      question: '是否启动？',
      options: [],
      updatedAt: now - 48 * 3600_000,
      host: 'local',
      staleReason: '同会话已翻篇'
    },
    {
      uid: 'item-216',
      number: 216,
      botId: 'bot-a',
      botName: 'Release Bot',
      chatId: 'chat-216',
      title: '旧版本打包核对',
      question: '是否归档？',
      options: [],
      updatedAt: now - 32 * 3600_000,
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
      title: '重塑灵动岛 v2',
      summary: '真顶栏 CG Y=0 验收通过',
      completedAt: now - 600_000,
      isUnread: true
    }
  ],
  lastSeenCompletedAt: now - 3600_000,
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
    }
  ],
  recentEvents: [],
  lastSound: null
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
  counts: { working: 0, waiting: 0, needsYou: 0, staleNeedsYou: 0, unreadDone: 0, recentCompleted: 0, done: 2, workspaces: 3, toolPulses: 0 },
  agents: [],
  needsYou: [],
  staleNeedsYou: [],
  recentCompleted: [],
  recentEvents: []
}

describe('island-deck v2.1 golden order triage, 24h wins & dual-track panel', () => {
  test('renders golden order, triggers dual-track complete/ignore/markSeen & inline stale batch confirm with zero warnings', async () => {
    const captured: {
      settings?: Record<string, unknown>
      sound?: Record<string, unknown>
      completedNum?: number
      ignoredUid?: string
      seenCalled?: boolean
      batchMode?: string
      themePref?: IslandThemePref
      reportedHostTheme?: HostThemeMode
      jumpedBot?: string
    } = {}

    const host = mockHost({
      requests: {
        'island.snapshot': activeSnapshot,
        'island.updateSettings': (input: unknown) => {
          captured.settings = input as Record<string, unknown>
          return { ...activeSnapshot.settings, ...(captured.settings ?? {}) }
        },
        'island.setThemePref': (input) => {
          captured.themePref = input.themePref
          return { ok: true, themePref: input.themePref, hostTheme: 'light' as HostThemeMode, message: '外观已切换' }
        },
        'island.reportHostTheme': (input) => {
          captured.reportedHostTheme = input.colorScheme
          return { ok: true, hostTheme: input.colorScheme }
        },
        'island.openNeedsYou': (input) => {
          captured.jumpedBot = input.botName
          return { ok: true, message: '已直达' }
        },
        'island.testSound': (input: unknown) => {
          captured.sound = input as Record<string, unknown>
          return {
            played: true,
            throttled: false,
            muted: false,
            pack: 'warcraft',
            category: 'task.complete',
            label: "Job's done!",
            deliveredToIsland: true
          }
        },
        'island.completeItem': (input: unknown) => {
          captured.completedNum = (input as { number: number }).number
          return { ok: true, message: '已同步完结' }
        },
        'island.ignoreItem': (input: unknown) => {
          captured.ignoredUid = (input as { uid: string }).uid
          return { ok: true, message: '已隐藏' }
        },
        'island.markCompletedSeen': () => {
          captured.seenCalled = true
          return { ok: true, message: '已全部已阅' }
        },
        'island.batchResolveStale': (input: unknown) => {
          captured.batchMode = (input as { mode: string }).mode
          return { ok: true, message: '已隐藏全部' }
        },
        'island.toggleApp': () => ({ ok: true, message: '已切换灵动岛状态' })
      }
    })

    panel = await mount(panelModule, { host })
    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.warnings, [])
    assert.deepEqual(panel.refusals, [])

    assert.ok(panel.find({ text: /运行中 \(1\)/ }))
    assert.ok(panel.find({ text: /Design Squad/ }))
    assert.ok(panel.find({ text: '群组' }))
    assert.ok(panel.find({ text: /鲜活待决 \(1\)/ }))
    assert.ok(panel.find({ text: /近期完成（24h 战果 · 1）/ }))
    assert.ok(panel.find({ text: /已自动收拢 2 条已翻篇 \/ 超 24h 历史待办/ }))

    await panel.press({ text: '完结' })
    assert.equal(captured.completedNum, 219)

    await panel.press({ text: '隐藏' })
    assert.equal(captured.ignoredUid, 'item-219')

    await panel.press({ text: '全部已阅' })
    assert.equal(captured.seenCalled, true)

    await panel.press({ text: '一键清退' })
    assert.ok(panel.find({ text: /同步完结全部 2 条原卡/ }))
    await panel.press({ text: '仅在灵动岛隐藏' })
    assert.equal(captured.batchMode, 'ignore')

    await panel.press({ text: '魔兽苦工' })
    assert.equal(captured.settings?.voicePack, 'warcraft')

    await panel.press({ text: '完工' })
    assert.equal(captured.sound?.category, 'task.complete')

    await panel.press({ text: '直达' })
    assert.equal(captured.jumpedBot, 'Release Bot')

    await panel.press({ text: '深海夜' })
    assert.equal(captured.themePref, 'dark')
    assert.ok(captured.reportedHostTheme === 'light' || captured.reportedHostTheme === 'dark')
  })

  test('renders zen clear empty state cleanly in dark theme', async () => {
    const host = mockHost({
      requests: {
        'island.snapshot': quietSnapshot,
        'island.reportHostTheme': () => ({ ok: true, hostTheme: 'dark' })
      }
    })
    panel = await mount(panelModule, { host, theme: 'dark' })
    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.warnings, [])
    assert.ok(panel.find({ text: /此刻澄明 · 无待决事项/ }))
  })
})
