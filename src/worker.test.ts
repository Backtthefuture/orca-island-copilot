import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { assert, describe, mockHost, mountWorker, test } from 'orca/testing'
import { startIslandBridge } from './bridge'
import { isSupportedOrcaVersion, resolveHostOrcaPid } from './cli'
import {
  aggregateRecentCompleted,
  cleanCompletionSummary,
  completeBotItemViaCli,
  filterAuthoritativeNeedsYouRows,
  formatStatusBarText,
  groupActiveAgentSessions,
  isGenericAgentTitle,
  isSyntheticGroupChatId,
  isSystemNoiseText,
  parseActiveLocalBotIdsFromCliJson,
  parseBotChatsLastActivity,
  parseBotGroupsSqliteJson,
  parseDecisionPrompt,
  parseUsageReadingsJson,
  parseWorktreePsDoneSessions,
  partitionNeedsYouByStaleness,
  readLocalNeedsYouSummary,
  readLocalRecentDoneItems,
  resolveEffectiveThemeMode,
  resolveSessionEntity,
  resolveWorkspaceForJump,
  runControlledBatch,
  sanitizedCliEnv,
  type RawNeedsYouRow,
  type WorkspaceCandidate
} from './data'
import * as dataModule from './data'
import * as workerModule from './main'
import type { NeedsYouItem, RecentCompletedItem } from './protocol'
import { normalizeVoicePack, SoundThrottle } from './sound-packs'

const execFileAsync = promisify(execFile)

describe('island-copilot v2.1 worker, smart staleness, 24h wins, dual-track resolution, hooks & bridge', () => {
  test('supports Orca >= 1.4.300 with no upper-bound version lock', () => {
    assert.equal(isSupportedOrcaVersion('1.4.299'), false)
    assert.equal(isSupportedOrcaVersion('1.4.300'), true)
    assert.equal(isSupportedOrcaVersion('1.4.318'), true)
    assert.equal(isSupportedOrcaVersion('1.4.321'), true)
    assert.equal(isSupportedOrcaVersion('1.5.0'), true)
    assert.equal(isSupportedOrcaVersion('2.0.0'), true)
  })

  test('resolves hostOrcaPid across parent process chain including AppTranslocation', async () => {
    const app = '/private/var/folders/x/T/AppTranslocation/ABC/d/Orca.app'
    const table = new Map<number, { ppid: number; executable: string }>([
      [500, { ppid: 400, executable: `${app}/Contents/Frameworks/Orca Helper.app/Contents/MacOS/Orca Helper` }],
      [400, { ppid: 1, executable: `${app}/Contents/MacOS/Orca` }]
    ])
    const pid = await resolveHostOrcaPid(app, 500, async (p) => table.get(p) ?? null)
    assert.equal(pid, 400)
  })

  test('parses real Needs you questions/options and real usage readings JSON', () => {
    const prompt = parseDecisionPrompt(
      '已完成渲染。\n\n这版宣传片可以定稿进入发布准备吗？\n  - 这版通过，准备发布\n  - 按意见出 v2 返修',
      '默认标题'
    )
    assert.equal(prompt.question, '这版宣传片可以定稿进入发布准备吗？')
    assert.deepEqual(prompt.options, ['这版通过，准备发布', '按意见出 v2 返修'])

    const rings = parseUsageReadingsJson(
      JSON.stringify({
        version: 1,
        series: {
          'local|codex|acc1|weekly': { windowMinutes: 10080, points: [[1797902332, 100, 1798329733]] },
          'local|antigravity|acc2|gemini-5h': { windowMinutes: 300, points: [[1798209751, 2, 1798220992]] }
        }
      })
    )
    assert.equal(rings.length, 2)
    assert.equal(rings[0].provider, 'Codex')
    assert.equal(rings[0].percent, 100)
    assert.equal(rings[1].provider, 'Antigravity')
    assert.equal(rings[1].percent, 2)
  })

  test('enforces CESP sound cooldown throttling and mute protection', () => {
    const throttle = new SoundThrottle()
    assert.deepEqual(throttle.shouldPlay('task.working', 10_000, 12), { allowed: true, throttled: false, muted: false })
    assert.deepEqual(throttle.shouldPlay('task.working', 15_000, 12), { allowed: false, throttled: true, muted: false })
    assert.deepEqual(throttle.shouldPlay('input.required', 15_000, 12), { allowed: true, throttled: false, muted: false })
    assert.deepEqual(throttle.shouldPlay('task.working', 22_500, 12), { allowed: true, throttled: false, muted: false })
    assert.deepEqual(throttle.shouldPlay('task.complete', 25_000, 12, { muted: true }), { allowed: false, throttled: false, muted: true })
    assert.deepEqual(throttle.shouldPlay('task.complete', 25_000, 12, { force: true }), { allowed: true, throttled: false, muted: false })
  })

  test('formats minimalist status bar text cleanly across states with >=80% quota alert only', () => {
    assert.equal(formatStatusBarText({ working: 0, waiting: 0, needsYou: 0 }).text, '灵动岛 · 澄明')
    assert.equal(formatStatusBarText({ working: 0, waiting: 0, needsYou: 0, muted: true }).text, '灵动岛 · 静音')
    assert.equal(formatStatusBarText({ working: 2, waiting: 1, needsYou: 2 }).text, '2 运行 · 2 待拍')
    assert.equal(formatStatusBarText({ working: 0, waiting: 0, needsYou: 3 }).text, '3 待拍')
    assert.equal(
      formatStatusBarText({
        working: 2,
        waiting: 0,
        needsYou: 2,
        usageRings: [
          { id: 'codex|weekly', provider: 'Codex', label: 'Codex 周额度', percent: 100, windowLabel: '周额度', resetAt: null, source: 'test' },
          { id: 'antigravity|gemini-5h', provider: 'Antigravity', label: 'Antigravity 5h 窗口', percent: 79, windowLabel: '5h 窗口', resetAt: null, source: 'test' }
        ]
      }).text,
      '2 运行 · 2 待拍 · Codex 100%'
    )
    assert.equal(normalizeVoicePack('strategist'), 'sanguo')
    assert.equal(normalizeVoicePack('peon'), 'warcraft')
    assert.equal(normalizeVoicePack('zen'), 'zen')
  })

  test('enforces authoritative Needs you filtering & smart moved-on + 24h dual-rule partitioning', () => {
    const cliJson = JSON.stringify({
      ok: true,
      result: {
        bots: [
          { id: 'bot-a', name: 'Release Bot', paused: false },
          { id: 'bot-b', name: 'Frontend Architect', paused: false },
          { id: 'bot-paused', name: 'Archive Bot', paused: true },
          { id: 'bot-remote', name: 'Remote Bot', paused: false, server: 'remote-1' }
        ]
      }
    })
    const activeIds = parseActiveLocalBotIdsFromCliJson(cliJson)
    assert.ok(activeIds)
    assert.equal(activeIds.has('bot-a'), true)
    assert.equal(activeIds.has('bot-paused'), false)
    assert.equal(activeIds.has('bot-remote'), false)

    const nowMs = 1_800_000_000_000
    const rawRows: RawNeedsYouRow[] = [
      { uid: 'u1', number: 1, owner_bot_id: 'bot-a', chat_id: 'c1', title: 'Fresh', description: null, latest_comment: 'OK?', status: 'needs_you', last_activity_at: nowMs - 3600_000, closed_at: null, snoozed_until: null },
      { uid: 'u1', number: 1, owner_bot_id: 'bot-a', chat_id: 'c1', title: 'Dup', description: null, latest_comment: null, status: 'needs_you', last_activity_at: nowMs - 3600_000, closed_at: null, snoozed_until: null },
      { uid: 'u-paused', number: 2, owner_bot_id: 'bot-paused', chat_id: 'c2', title: 'Paused', description: null, latest_comment: null, status: 'needs_you', last_activity_at: nowMs - 1000, closed_at: null, snoozed_until: null }
    ]
    const filtered = filterAuthoritativeNeedsYouRows(rawRows, { activeBotIds: activeIds, nowMs })
    assert.equal(filtered.length, 1)

    const items: NeedsYouItem[] = [
      { uid: 'fresh-1', number: 225, botId: 'bot-a', botName: 'Release Bot', chatId: 'c-fresh', title: '发布审批', question: '确认发布吗？', options: [], updatedAt: nowMs - 2 * 3600_000, host: 'local' },
      { uid: 'moved-chat', number: 220, botId: 'bot-a', botName: 'Release Bot', chatId: 'c-moved', title: '旧讨论', question: '要改吗？', options: [], updatedAt: nowMs - 3 * 3600_000, host: 'local' },
      { uid: 'moved-item', number: 214, botId: 'bot-b', botName: 'Frontend Architect', chatId: 'c-newer', title: '更早任务', question: '同意？', options: [], updatedAt: nowMs - 4 * 3600_000, host: 'local' },
      { uid: 'aged-24h', number: 210, botId: 'bot-b', botName: 'Frontend Architect', chatId: 'c-old', title: '超24小时旧卡', question: '过审？', options: [], updatedAt: nowMs - 26 * 3600_000, host: 'local' },
      { uid: 'ignored-1', number: 205, botId: 'bot-a', botName: 'Release Bot', chatId: 'c-ign', title: '已忽略', question: '忽略我', options: [], updatedAt: nowMs - 1000, host: 'local' }
    ]

    const chatActivity = parseBotChatsLastActivity(
      JSON.stringify({
        ok: true,
        result: {
          chats: [
            { id: 'c-fresh', lastActivityAt: nowMs - 2 * 3600_000 + 30_000 }, // within 90s grace -> still fresh!
            { id: 'c-moved', lastActivityAt: nowMs - 3 * 3600_000 + 180_000 } // > 90s newer -> moved on!
          ]
        }
      }),
      'Release Bot'
    )
    const maxCreatedByChat = new Map<string, number>([
      ['bot-b::c-newer', nowMs - 2 * 3600_000] // newer item created in same chat -> moved on!
    ])

    const part = partitionNeedsYouByStaleness(items, {
      ignoredUids: new Set(['ignored-1']),
      maxCreatedByChat,
      chatLastActivityByBotChat: chatActivity,
      nowMs
    })

    assert.equal(part.ignoredCount, 1)
    assert.deepEqual(part.fresh.map(i => i.uid), ['fresh-1'])
    assert.equal(part.stale.length, 3)
    assert.equal(part.stale.find(i => i.uid === 'moved-chat')?.staleReason, '同会话已翻篇')
    assert.equal(part.stale.find(i => i.uid === 'moved-item')?.staleReason, '同会话已翻篇')
    assert.equal(part.stale.find(i => i.uid === 'aged-24h')?.staleReason, '超 24h')
  })

  test('aggregates 24h recent completions, filters system noise prefixes, deduplicates & tracks unread', () => {
    assert.equal(isSystemNoiseText('[Orca:system] ping'), true)
    assert.equal(isSystemNoiseText('──── From: ORCA_SESSION_ID:123'), true)
    assert.equal(isSystemNoiseText('<USER_REQUEST>hello'), true)
    assert.equal(cleanCompletionSummary('[Orca:meta]\n**报告已完成**，详情见 [验证报告.md](file:///tmp/a.md)'), '报告已完成，详情见 验证报告.md')

    const nowMs = 1_800_000_000_000
    const psJson = JSON.stringify({
      ok: true,
      result: {
        worktrees: [
          {
            worktreeId: 'wt-1',
            bot: 'Brief Writer',
            hostId: 'local',
            lastActivityAt: nowMs - 600_000,
            agents: [
              {
                paneKey: 'pane-clean',
                orcaSessionId: 'chat-clean',
                state: 'done',
                taskTitle: '今日早报核对',
                lastAssistantMessage: '**早报完成**，今日重点摘要已整理完毕。',
                mainAgent: { stateStartedAt: nowMs - 500_000 }
              },
              {
                paneKey: 'pane-noise',
                state: 'done',
                taskTitle: '<USER_REQUEST>system prompt',
                lastAssistantMessage: '──── From: ORCA_SESSION_ID:xyz',
                mainAgent: { stateStartedAt: nowMs - 400_000 }
              },
              {
                paneKey: 'pane-old',
                state: 'done',
                taskTitle: '两天前会话',
                lastAssistantMessage: '已完成旧任务',
                mainAgent: { stateStartedAt: nowMs - 48 * 3600_000 }
              }
            ]
          }
        ]
      }
    })

    const sessions = parseWorktreePsDoneSessions(psJson, nowMs)
    assert.equal(sessions.length, 1)
    assert.equal(sessions[0].botName, 'Brief Writer')
    assert.equal(sessions[0].title, 'Brief Writer')
    assert.equal(sessions[0].summary, '早报完成，今日重点摘要已整理完毕。')

    const itemDone: RecentCompletedItem = {
      id: 'item:226',
      source: 'item',
      number: 226,
      botName: 'Design Copilot',
      chatId: 'chat-226',
      host: 'local',
      title: '重塑灵动岛 v2',
      summary: '真顶栏 CG Y=0 验收通过',
      completedAt: nowMs - 120_000,
      isUnread: false
    }

    const agg1 = aggregateRecentCompleted([itemDone, ...sessions], { lastSeenCompletedAt: nowMs - 300_000, nowMs })
    assert.equal(agg1.items.length, 2)
    assert.equal(agg1.items[0].id, 'item:226')
    assert.equal(agg1.items[0].isUnread, true)
    assert.equal(agg1.items[1].isUnread, false)
    assert.equal(agg1.unreadCount, 1)

    const agg2 = aggregateRecentCompleted([itemDone, ...sessions], { lastSeenCompletedAt: nowMs, nowMs })
    assert.equal(agg2.unreadCount, 0)
  })

  test('reads isolated temp SQLite for needs_you, max_created_at & 24h done items cleanly', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-island-sqlite-test-'))
    const dbPath = join(dir, 'bot-items.sqlite')
    const nowMs = Date.now()
    try {
      const schemaSql = `
        CREATE TABLE items (
          uid TEXT PRIMARY KEY,
          number INTEGER NOT NULL UNIQUE,
          owner_bot_id TEXT NOT NULL,
          chat_id TEXT NOT NULL,
          title TEXT NOT NULL,
          description TEXT,
          status TEXT NOT NULL,
          close_note TEXT,
          last_activity_at INTEGER NOT NULL,
          created_at INTEGER NOT NULL,
          closed_at INTEGER,
          snoozed_until INTEGER
        );
        CREATE TABLE item_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          item_uid TEXT NOT NULL,
          kind TEXT NOT NULL,
          data TEXT NOT NULL
        );
        INSERT INTO items VALUES ('u-fresh', 301, 'bot-1', 'chat-1', '新待办', NULL, 'needs_you', NULL, ${nowMs - 60000}, ${nowMs - 60000}, NULL, NULL);
        INSERT INTO items VALUES ('u-done', 302, 'bot-1', 'chat-2', '刚完工项', NULL, 'done', '已交付报告', ${nowMs - 30000}, ${nowMs - 120000}, ${nowMs - 30000}, NULL);
        INSERT INTO item_events(item_uid, kind, data) VALUES ('u-fresh', 'commented', '{"text":"确认上线？\\n- 上线\\n- 暂缓"}');
      `
      await execFileAsync('sqlite3', [dbPath, schemaSql], {})

      const summary = await readLocalNeedsYouSummary(dir, { activeBotIds: new Set(['bot-1']), nowMs })
      assert.equal(summary.totalCount, 1)
      assert.equal(summary.items[0].number, 301)
      assert.equal(summary.maxCreatedByChat?.get('bot-1::chat-1'), nowMs - 60000)

      const done = await readLocalRecentDoneItems(dir, { activeBotIds: new Set(['bot-1']), nowMs })
      assert.equal(done.length, 1)
      assert.equal(done[0].number, 302)
      assert.equal(done[0].summary, '已交付报告')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('executes clean-env bot item done with --force fallback and concurrency-4 batching via mock CLI only', async () => {
    const clean = sanitizedCliEnv({
      PATH: '/usr/bin',
      ORCA_AGENT_SESSION_ID: 'secret-session',
      ORCA_TASK_ID: 'task-1',
      ORCA_DISPATCH_ID: 'ctx-1',
      ORCA_BOT_ID: 'bot-1'
    })
    assert.equal(clean.ORCA_AGENT_SESSION_ID, undefined)
    assert.equal(clean.ORCA_TASK_ID, undefined)
    assert.equal(clean.ORCA_DISPATCH_ID, undefined)
    assert.equal(clean.ORCA_BOT_ID, undefined)
    assert.equal(clean.PATH, '/usr/bin')

    const calls: string[][] = []
    const res1 = await completeBotItemViaCli(
      async (args) => {
        calls.push(args)
        return '{"ok":true}'
      },
      { number: 501, host: 'local' }
    )
    assert.deepEqual(res1, { ok: true, forced: false })
    assert.equal(calls.length, 1)
    assert.ok(calls[0].includes('501') && calls[0].includes('--note'))

    // When primary close fails (e.g. open link blocker), retries once with --force --reason
    const forceCalls: string[][] = []
    const res2 = await completeBotItemViaCli(
      async (args) => {
        forceCalls.push(args)
        if (!args.includes('--force')) throw new Error('linked_dispatch_open')
        return '{"ok":true}'
      },
      { number: 502, host: 'local' }
    )
    assert.deepEqual(res2, { ok: true, forced: true })
    assert.equal(forceCalls.length, 2)
    assert.ok(forceCalls[1].includes('--force') && forceCalls[1].includes('--reason'))

    // Controlled concurrency = 4 never exceeds 4 in-flight tasks
    let inFlight = 0
    let maxInFlight = 0
    const batchOut = await runControlledBatch([1, 2, 3, 4, 5, 6, 7, 8, 9], 4, async (n) => {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise(r => setTimeout(r, 8))
      inFlight -= 1
      return n * 2
    })
    assert.ok(maxInFlight <= 4)
    assert.equal(batchOut.length, 9)
  })

  test('worker handles v2.1 dual-track completeItem / ignoreItem / batchResolveStale / markCompletedSeen safely via mocks', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-island-worker-v21-'))
    const triageFile = join(dir, 'triage-state.json')
    const nowMs = 1_800_000_000_000
    const cliCalls: string[][] = []

    const mockItems: NeedsYouItem[] = [
      { uid: 'u-fresh', number: 901, botId: 'b1', botName: 'Release Bot', chatId: 'c1', title: '鲜活卡', question: '确认？', options: [], updatedAt: nowMs - 120_000, host: 'local' },
      { uid: 'u-stale-1', number: 902, botId: 'b1', botName: 'Release Bot', chatId: 'c2', title: '旧卡1', question: '旧问1？', options: [], updatedAt: nowMs - 30 * 3600_000, host: 'local' },
      { uid: 'u-stale-2', number: 903, botId: 'b1', botName: 'Release Bot', chatId: 'c3', title: '旧卡2', question: '旧问2？', options: [], updatedAt: nowMs - 32 * 3600_000, host: 'local' }
    ]

    const host = mockHost({
      results: {
        'workspace.list': { workspaces: [{ id: 'ws-1', kind: 'worktree', name: 'island-copilot', path: '/tmp/ws', branch: 'main', hostId: 'local' }], truncated: false },
        'workspace.readContext': { workspaceId: 'ws-1', branch: 'main', displayName: 'island-copilot', terminals: [{ id: 't-1', title: 'Codex' }] },
        'agents.list': { agents: [{ terminalId: 't-1', title: 'Codex', agent: 'codex', state: 'working', stateStartedAt: nowMs - 1000 }] },
        'terminal.focus': { focused: true },
        'terminal.sendText': { accepted: true },
        'workspace.open': { opened: true },
        'commands.run': { ran: true }
      }
    })

    const worker = await mountWorker(
      {
        default: (orca) =>
          workerModule.activateWithDeps(orca, {
            enableBridge: false,
            enablePolling: false,
            triageStateFile: triageFile,
            now: () => nowMs,
            readNeedsYouSummary: async () => ({ totalCount: mockItems.length, items: mockItems, maxCreatedByChat: new Map() }),
            readBotChatsLastActivity: async () => new Map(),
            readRecentDoneItems: async () => [
              {
                id: 'item:888',
                source: 'item',
                number: 888,
                botName: 'Release Bot',
                chatId: 'c888',
                host: 'local',
                title: '昨日战果',
                summary: '已完成',
                completedAt: nowMs - 600_000,
                isUnread: false
              }
            ],
            readWorktreeDoneSessions: async () => [],
            runOrcaCli: async (args) => {
              cliCalls.push(args)
              return '{"ok":true}'
            }
          }),
        deactivate: workerModule.deactivate
      },
      { host }
    )

    try {
      const snap1 = await worker.request('island.snapshot', { refresh: true })
      assert.equal(snap1.counts.needsYou, 1) // ONLY fresh counted!
      assert.equal(snap1.counts.staleNeedsYou, 2)
      assert.equal(snap1.counts.unreadDone, 1)

      // Mark completed seen -> unreadDone drops to 0
      const seenRes = await worker.request('island.markCompletedSeen', { at: nowMs })
      assert.equal(seenRes.ok, true)
      const snapSeen = await worker.request('island.snapshot', { refresh: false })
      assert.equal(snapSeen.counts.unreadDone, 0)

      // Ignore u-stale-1 -> hidden without calling CLI
      const ignRes = await worker.request('island.ignoreItem', { uid: 'u-stale-1' })
      assert.equal(ignRes.ok, true)
      assert.equal(cliCalls.length, 0)
      const snapIgn = await worker.request('island.snapshot', { refresh: false })
      assert.equal(snapIgn.counts.staleNeedsYou, 1)
      assert.equal(snapIgn.ignoredCount, 1)

      // Restore ignored -> back to 2
      const restRes = await worker.request('island.restoreIgnored', undefined)
      assert.equal(restRes.ok, true)
      const snapRest = await worker.request('island.snapshot', { refresh: false })
      assert.equal(snapRest.counts.staleNeedsYou, 2)

      // Complete single fresh item -> calls mock CLI with `bot item done 901`
      const doneRes = await worker.request('island.completeItem', { number: 901, uid: 'u-fresh', host: 'local', title: '鲜活卡', botName: 'Release Bot' })
      assert.equal(doneRes.ok, true)
      assert.ok(cliCalls.some(args => args[0] === 'bot' && args[1] === 'item' && args[2] === 'done' && args[3] === '901'))

      // Batch done stale items via mock CLI
      const batchRes = await worker.request('island.batchResolveStale', {
        mode: 'done',
        items: [
          { uid: 'u-stale-1', number: 902, host: 'local' },
          { uid: 'u-stale-2', number: 903, host: 'local' }
        ]
      })
      assert.equal(batchRes.ok, true)
      assert.equal(batchRes.succeeded, 2)
      assert.deepEqual(worker.refusals, [])
    } finally {
      await worker.deactivate()
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('localhost bridge writes 0600 discovery file, enforces Bearer token, rejects Origin & unknown methods', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-island-bridge-test-'))
    const discoveryFile = join(dir, 'bridge.json')
    let focusedId = ''
    let pinnedState = false
    let ignoredUid = ''

    const bridge = await startIslandBridge(
      {
        getSnapshot: async () => ({
          updatedAt: 1,
          bridgePort: 0,
          islandConnected: false,
          islandAppAvailable: true,
          pinned: pinnedState,
          settings: { voicePack: 'sanguo', volume: 65, cooldownSec: 12, muted: false, rainAmbient: false, screenFollow: 'orca' },
          counts: { working: 1, waiting: 0, needsYou: 2, staleNeedsYou: 35, unreadDone: 3, done: 0, workspaces: 1, toolPulses: 0 },
          agents: [],
          needsYou: [],
          staleNeedsYou: [],
          recentCompleted: [],
          usageRings: [],
          recentEvents: [],
          lastSound: null
        }),
        openWorkspace: async () => ({ ok: true, message: 'ok' }),
        focusTerminal: async (id) => {
          focusedId = id
          return { ok: true, message: 'focused' }
        },
        sendTerminalText: async () => ({ ok: true, message: 'sent' }),
        runCommand: async () => ({ ok: true, message: 'ran' }),
        updateSettings: async (patch) => ({
          voicePack: patch.voicePack ?? 'sanguo',
          volume: patch.volume ?? 65,
          cooldownSec: patch.cooldownSec ?? 12,
          muted: patch.muted ?? false,
          rainAmbient: patch.rainAmbient ?? false,
          screenFollow: patch.screenFollow ?? 'orca'
        }),
        testSound: async () => ({
          played: true,
          throttled: false,
          muted: false,
          pack: 'sanguo',
          category: 'task.complete',
          label: 'ok',
          deliveredToIsland: false
        }),
        setPinned: async (p) => {
          pinnedState = p
          return pinnedState
        },
        ignoreItem: async (uid) => {
          ignoredUid = uid
          return { ok: true, message: 'ignored' }
        }
      },
      { discoveryFile, hostOrcaPid: 12345, orcaAppPath: '/Applications/Orca.app' }
    )

    try {
      const info = JSON.parse(await readFile(discoveryFile, 'utf8'))
      assert.equal(info.port, bridge.port)
      const st = await stat(discoveryFile)
      assert.equal(st.mode & 0o777, 0o600)

      const base = `http://127.0.0.1:${bridge.port}`
      assert.equal((await fetch(`${base}/health`)).status, 401)
      assert.equal((await fetch(`${base}/health`, { headers: { Authorization: `Bearer ${bridge.token}`, Origin: 'https://evil.example' } })).status, 403)
      assert.equal((await fetch(`${base}/health`, { headers: { Authorization: `Bearer ${bridge.token}` } })).status, 200)

      const denied = await fetch(`${base}/action`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ method: 'shell.exec', params: { cmd: 'rm -rf' } })
      })
      assert.equal(denied.status, 403)

      const focusRes = await fetch(`${base}/action`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ method: 'terminal.focus', params: { terminalId: 'term-99' } })
      })
      assert.equal(focusRes.status, 200)
      assert.equal(focusedId, 'term-99')

      const ignoreRes = await fetch(`${base}/action`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ method: 'triage.ignoreItem', params: { uid: 'uid-abc' } })
      })
      assert.equal(ignoreRes.status, 200)
      assert.equal(ignoredUid, 'uid-abc')

      const snapRes = await fetch(`${base}/snapshot`, { headers: { Authorization: `Bearer ${bridge.token}` } })
      const snapJson = await snapRes.json() as { snapshot: { counts: { needsYou: number; staleNeedsYou: number; unreadDone: number } } }
      assert.equal(snapJson.snapshot.counts.needsYou, 2)
      assert.equal(snapJson.snapshot.counts.staleNeedsYou, 35)
      assert.equal(snapJson.snapshot.counts.unreadDone, 3)
    } finally {
      await bridge.close()
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('resolves deterministic workspace jumps across local Bots folders, paired nodes & synthetic group chats', () => {
    const workspaces: WorkspaceCandidate[] = [
      { id: 'folder:ws-rel', kind: 'folder', name: 'Release Bot', path: '/Users/demo/.orca/bots/release-bot', hostId: 'local' },
      { id: 'folder:ws-plan', kind: 'folder', name: 'Content Planner', path: '/Users/demo/.orca/bots/content-planner', hostId: 'local' },
      { id: 'folder:ws-fe', kind: 'folder', name: 'Frontend Architect', path: '/Users/demo/.orca/bots/frontend-arch', hostId: 'runtime:peer-node-1' }
    ]

    const byId = resolveWorkspaceForJump(workspaces, { workspaceId: 'ws-rel', host: 'local' })
    assert.equal(byId?.workspace.id, 'folder:ws-rel')

    const byBot = resolveWorkspaceForJump(workspaces, { botName: 'Content Planner', chatId: 'bot-group-member-fcab', host: 'local' })
    assert.equal(byBot?.workspace.id, 'folder:ws-plan')
    assert.equal(isSyntheticGroupChatId('bot-group-member-fcab'), true)

    const byRemote = resolveWorkspaceForJump(workspaces, { botName: 'Frontend Architect', workspaceName: 'Bots', host: 'local' })
    assert.equal(byRemote?.workspace.id, 'folder:ws-fe')

    assert.equal(resolveEffectiveThemeMode('auto', 'dark', false), 'dark')
    assert.equal(resolveEffectiveThemeMode('auto', 'light', true), 'light')
    assert.equal(resolveEffectiveThemeMode('dark', 'light', false), 'dark')
    assert.equal(resolveEffectiveThemeMode('light', 'dark', true), 'light')
  })

  test('groups active sessions by Bot / Bot Group, bans generic titles & deduplicates recent completed placeholders', () => {
    assert.equal(isGenericAgentTitle('Agent 会话'), true)
    assert.equal(isGenericAgentTitle('antigravity'), true)
    assert.equal(isGenericAgentTitle('claude'), true)
    assert.equal(isGenericAgentTitle('codex'), true)
    assert.equal(isGenericAgentTitle('Design Squad'), false)

    const botGroups = parseBotGroupsSqliteJson(
      JSON.stringify([
        {
          id: 'grp-design',
          record: JSON.stringify({
            id: 'grp-design',
            name: 'Design Squad',
            folder: 'group-design-squad',
            folderWorkspaceId: 'ws-grp-design',
            members: [
              { botId: 'b-fe', sessionId: 'bot-group-member-aaa' },
              { botId: 'b-qa', sessionId: 'bot-group-member-bbb' }
            ],
            remoteMembers: []
          })
        }
      ]),
      new Map([
        ['b-fe', 'Frontend Architect'],
        ['b-qa', 'QA Bot']
      ])
    )
    assert.equal(botGroups.length, 1)
    assert.equal(botGroups[0].name, 'Design Squad')

    const workspacesById = new Map<string, WorkspaceCandidate>([
      ['folder:ws-rel', { id: 'folder:ws-rel', kind: 'folder', name: 'Release Bot', project: 'Bots', path: '/Users/demo/.orca/bots/release-bot', hostId: 'local' }],
      ['folder:ws-grp-design', { id: 'folder:ws-grp-design', kind: 'folder', name: 'Design Squad', project: 'Bots', path: '/Users/demo/.orca/bots/group-design-squad', hostId: 'local' }],
      ['wt-web', { id: 'wt-web', kind: 'worktree', name: 'web-portal', project: 'web-portal', path: '/Users/demo/code/web-portal', branch: 'main', hostId: 'local' }]
    ])
    const nowMs = 1_800_000_000_000

    // 1. Same Bot duplicate: generic agent.status.changed + concrete worktree ps -> 1 card
    const dedupedBot = groupActiveAgentSessions(
      [
        { id: 'term-1', workspaceId: 'folder:ws-rel', workspaceName: 'Release Bot', terminalId: 'term-1', title: 'Agent 会话', agent: 'agent', state: 'working', updatedAt: nowMs - 500 },
        { id: 'pane-1', workspaceId: 'folder:ws-rel', workspaceName: 'Bots', terminalId: null, title: 'antigravity', agent: 'antigravity', state: 'working', updatedAt: nowMs, botName: 'Release Bot', host: 'local' }
      ],
      { botGroups, workspacesById }
    )
    assert.equal(dedupedBot.length, 1)
    assert.equal(dedupedBot[0].title, 'Release Bot')
    assert.equal(dedupedBot[0].entityKind, 'bot')
    assert.equal(dedupedBot[0].agent, 'antigravity')
    assert.equal(dedupedBot[0].terminalId, 'term-1')

    // 2. Bot Group concurrent sessions -> 1 grouped card with entityKind='group'
    const groupedSquad = groupActiveAgentSessions(
      [
        { id: 'pane-g1', workspaceId: 'folder:ws-grp-design', workspaceName: 'Design Squad', terminalId: null, title: 'Agent 会话', agent: 'claude', state: 'working', updatedAt: nowMs - 1000, botName: 'Frontend Architect' },
        { id: 'pane-g2', workspaceId: 'folder:ws-grp-design', workspaceName: 'Design Squad', terminalId: null, title: 'antigravity', agent: 'antigravity', state: 'working', updatedAt: nowMs, botName: 'QA Bot' }
      ],
      { botGroups, workspacesById }
    )
    assert.equal(groupedSquad.length, 1)
    assert.equal(groupedSquad[0].title, 'Design Squad')
    assert.equal(groupedSquad[0].entityKind, 'group')
    assert.equal(groupedSquad[0].sessionCount, 2)

    // 3. Same Bot running multiple engines -> 1 card showing 2 sessions
    const multiEngine = groupActiveAgentSessions(
      [
        { id: 'p-c', workspaceId: 'folder:ws-rel', workspaceName: 'Release Bot', terminalId: null, title: 'Release Bot', agent: 'claude', state: 'working', updatedAt: nowMs - 100, botName: 'Release Bot' },
        { id: 'p-a', workspaceId: 'folder:ws-rel', workspaceName: 'Release Bot', terminalId: null, title: 'Release Bot', agent: 'antigravity', state: 'working', updatedAt: nowMs, botName: 'Release Bot' }
      ],
      { botGroups, workspacesById }
    )
    assert.equal(multiEngine.length, 1)
    assert.equal(multiEngine[0].sessionCount, 2)
    assert.ok(multiEngine[0].detail?.includes('2 个会话'))

    // 4. Non-Bot Git project fallback
    const proj = resolveSessionEntity({
      workspaceId: 'wt-web',
      workspaceName: 'web-portal',
      workspacePath: '/Users/demo/code/web-portal',
      repo: 'web-portal',
      branch: 'main',
      title: 'Agent 会话'
    })
    assert.equal(proj.entityKind, 'project')
    assert.equal(proj.entityName, 'web-portal · main')

    // 5. Recent Completed suppresses placeholder Agent 会话 for same Bot
    const cleaned = aggregateRecentCompleted(
      [
        { id: 's-dup', source: 'session', botName: 'Release Bot', workspaceId: 'folder:ws-rel', host: 'local', title: 'Agent 会话', summary: 'Release Bot · Agent 会话', completedAt: nowMs - 1000, isUnread: false },
        { id: 'item:501', source: 'item', number: 501, botName: 'Release Bot', workspaceId: 'folder:ws-rel', host: 'local', title: 'v1.0.0 打包验收', summary: '全部门禁通过', completedAt: nowMs - 2000, isUnread: false }
      ],
      { lastSeenCompletedAt: 0, nowMs, botGroups, workspacesById }
    )
    assert.equal(cleaned.items.length, 1)
    assert.equal(cleaned.items[0].botName, 'Release Bot')
    assert.equal(cleaned.items[0].title.includes('Agent 会话'), false)
  })

  test('bridge jump.open & theme.setPref enforce auth and route cleanly', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'island-bridge-jump-'))
    const discoveryFile = join(dir, 'bridge.json')
    const jumpedTargets: Array<{ botName?: string }> = []
    let appliedThemePref = 'auto'

    const bridge = await startIslandBridge(
      {
        getSnapshot: async () => ({
          updatedAt: Date.now(),
          bridgePort: null,
          islandConnected: true,
          islandAppAvailable: true,
          themePref: appliedThemePref as 'auto' | 'light' | 'dark',
          hostTheme: 'dark',
          settings: { voicePack: 'sanguo', volume: 65, cooldownSec: 12, muted: false, rainAmbient: false, screenFollow: 'orca' },
          counts: { working: 0, waiting: 0, needsYou: 0, done: 0, workspaces: 1, toolPulses: 0 },
          agents: [],
          needsYou: [],
          usageRings: [],
          recentEvents: [],
          lastSound: null
        }),
        openWorkspace: async () => ({ ok: true, message: 'ok' }),
        focusTerminal: async () => ({ ok: true, message: 'ok' }),
        sendTerminalText: async () => ({ ok: true, message: 'ok' }),
        runCommand: async () => ({ ok: true, message: 'ok' }),
        updateSettings: async (p) => ({ voicePack: 'sanguo', volume: 65, cooldownSec: 12, muted: false, rainAmbient: false, screenFollow: 'orca', ...p }),
        testSound: async () => ({ played: true, throttled: false, muted: false, pack: 'sanguo', category: 'task.complete', label: 'ok', deliveredToIsland: true }),
        jumpOpen: async (target) => {
          jumpedTargets.push({ botName: target.botName })
          return { ok: true, message: '已切到目标工作区' }
        },
        setThemePref: async (pref) => {
          appliedThemePref = pref
          return { ok: true, themePref: pref, hostTheme: 'dark' }
        }
      },
      { discoveryFile, hostOrcaPid: 29078, orcaAppPath: null }
    )

    try {
      const base = `http://127.0.0.1:${bridge.port}`
      const jumpRes = await fetch(`${base}/action`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ method: 'jump.open', params: { kind: 'completed', botName: 'Frontend Architect', host: 'runtime:peer-node-1' } })
      })
      assert.equal(jumpRes.status, 200)
      assert.equal(jumpedTargets[0]?.botName, 'Frontend Architect')

      const themeRes = await fetch(`${base}/action`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ method: 'theme.setPref', params: { themePref: 'dark' } })
      })
      assert.equal(themeRes.status, 200)
      assert.equal(appliedThemePref, 'dark')
    } finally {
      await bridge.close()
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('persists hostTheme from env.theme via orca.storage for cold starts without raw disk theme scans', async () => {
    assert.equal('readOrcaActiveThemeFromDisk' in dataModule, false)

    const dir = await mkdtemp(join(tmpdir(), 'island-host-theme-storage-'))
    const triageFile = join(dir, 'triage-state.json')
    const sharedStore = new Map<string, unknown>()
    const makeDeps = () => ({
      enableBridge: false,
      enablePolling: false,
      triageStateFile: triageFile,
      readNeedsYouSummary: async () => ({ totalCount: 0, items: [], maxCreatedByChat: new Map<string, number>() }),
      readBotChatsLastActivity: async () => new Map<string, number>(),
      readRecentDoneItems: async () => [],
      readWorktreeDoneSessions: async () => [],
      readBotGroups: async () => [],
      readBotNames: async () => new Map<string, string>(),
      readUsageRings: async () => [],
      findIslandApp: async () => null
    })
    const withSharedStorage = (orca: import('orca/worker').OrcaWorkerApi): import('orca/worker').OrcaWorkerApi => ({
      ...orca,
      storage: {
        ...orca.storage,
        get: async (key: string) => (sharedStore.has(key) ? (sharedStore.get(key) as import('orca/worker').JsonValue) : null),
        set: async (key: string, value: import('orca/worker').JsonValue) => {
          sharedStore.set(key, value)
        }
      }
    })

    const host = mockHost()
    const worker1 = await mountWorker(
      {
        default: (orca) => workerModule.activateWithDeps(withSharedStorage(orca), makeDeps()),
        deactivate: workerModule.deactivate
      },
      { host }
    )
    try {
      const initialSnap = await worker1.request('island.snapshot', { refresh: false })
      assert.equal(initialSnap.hostTheme, null)

      const rep = await worker1.request('island.reportHostTheme', { colorScheme: 'dark' })
      assert.equal(rep.ok, true)
      assert.equal(rep.hostTheme, 'dark')
      assert.equal(sharedStore.get('island.hostTheme'), 'dark')

      const snapAfterReport = await worker1.request('island.snapshot', { refresh: false })
      assert.equal(snapAfterReport.hostTheme, 'dark')
    } finally {
      await worker1.deactivate()
    }

    // Cold-start second worker before panel reports env.theme -> hydrates 'dark' from orca.storage
    const worker2 = await mountWorker(
      {
        default: (orca) => workerModule.activateWithDeps(withSharedStorage(orca), makeDeps()),
        deactivate: workerModule.deactivate
      },
      { host }
    )
    try {
      const coldSnap = await worker2.request('island.snapshot', { refresh: false })
      assert.equal(coldSnap.hostTheme, 'dark')

      // Live env.theme update overrides cached theme and updates orca.storage
      await worker2.request('island.reportHostTheme', { colorScheme: 'light' })
      const updatedSnap = await worker2.request('island.snapshot', { refresh: false })
      assert.equal(updatedSnap.hostTheme, 'light')
      assert.equal(sharedStore.get('island.hostTheme'), 'light')
    } finally {
      await worker2.deactivate()
      await rm(dir, { recursive: true, force: true })
    }
  })
})
