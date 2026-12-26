// Right-sidebar Island Copilot panel (v2.1: golden order triage + 24h recent wins + dual-track resolution).
// Zero Emoji; adapts cleanly to both Orca light (宣纸白) and dark (深海夜) themes via --orca-* tokens.

import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Card,
  EmptyState,
  env,
  Grid,
  Heading,
  IconButton,
  List,
  ListItem,
  plugin,
  read,
  RelativeTime,
  Row,
  Select,
  Separator,
  set,
  Slider,
  Stack,
  Switch,
  Text,
  type PanelContext
} from 'orca'
import {
  shortUsageProviderLabel,
  type HostThemeMode,
  type IslandSettings,
  type IslandSnapshot,
  type IslandThemePref,
  type NeedsYouItem,
  type SoundCategory,
  type ToolPulsePayload,
  type VoicePackId
} from './protocol'
import { SOUND_CATEGORIES, VOICE_PACK_LIST, VOICE_PACKS } from './sound-packs'

const snapshotAtom = atom<IslandSnapshot | null>('island.snapshot', null)
const noticeAtom = atom<string | null>('island.notice', null)
const lastPulseAtom = atom<ToolPulsePayload | null>('island.lastPulse', null)
const loadingAtom = atom<boolean>('island.loading', true)
const staleExpandedAtom = atom<boolean>('island.staleExpanded', false)
const batchConfirmAtom = atom<boolean>('island.batchConfirm', false)
const batchBusyAtom = atom<boolean>('island.batchBusy', false)
const localThemePrefAtom = atom<IslandThemePref | null>('island.localThemePref', null)
let lastReportedHostTheme: HostThemeMode | null = null

const THEME_PREF_OPTIONS: Array<{ id: IslandThemePref; label: string }> = [
  { id: 'auto', label: '跟随外观' },
  { id: 'light', label: '宣纸白' },
  { id: 'dark', label: '深海夜' }
]

const CUE_SHORT_LABEL: Record<SoundCategory, string> = {
  'task.working': '开工',
  'input.required': '待决',
  'task.complete': '完工',
  'task.error': '告警'
}

async function loadSnapshot(refresh = false): Promise<void> {
  try {
    const snap = await plugin.request('island.snapshot', { refresh })
    set(snapshotAtom, snap)
  } catch {
    // Keep last snapshot on transient errors.
  } finally {
    set(loadingAtom, false)
  }
}

async function updateSettings(patch: Partial<IslandSettings>): Promise<void> {
  try {
    const next = await plugin.request('island.updateSettings', patch)
    const current = read(snapshotAtom)
    if (current) {
      set(snapshotAtom, { ...current, settings: next })
    }
  } catch {
    set(noticeAtom, '更新设置失败，请稍后重试。')
  }
}

async function selectThemePref(themePref: IslandThemePref): Promise<void> {
  set(localThemePrefAtom, themePref)
  const current = read(snapshotAtom)
  if (current) {
    set(snapshotAtom, { ...current, themePref })
  }
  try {
    const res = await plugin.request('island.setThemePref', { themePref })
    set(noticeAtom, res.message)
  } catch {
    set(noticeAtom, '切换灵动岛外观失败，请稍后重试。')
  }
}

function reportHostThemeIfNeeded(colorScheme: HostThemeMode): void {
  if (colorScheme === lastReportedHostTheme) return
  lastReportedHostTheme = colorScheme
  void plugin.request('island.reportHostTheme', { colorScheme }).catch(() => {
    // Allow retry on next render if worker is still starting.
    lastReportedHostTheme = null
  })
}

async function runToggle(mode: 'toggle' | 'expand' | 'collapse' | 'demo'): Promise<void> {
  try {
    const res = await plugin.request('island.toggleApp', { mode })
    set(noticeAtom, res.message)
  } catch {
    set(noticeAtom, '无法联系灵动岛伴侣应用，请确认已构建。')
  }
}

async function auditionCue(category: SoundCategory): Promise<void> {
  const snap = read(snapshotAtom)
  const pack = snap?.settings.voicePack ?? 'sanguo'
  try {
    const res = await plugin.request('island.testSound', { category, pack, force: true })
    const cue = VOICE_PACKS[res.pack].cues[res.category]
    set(
      noticeAtom,
      res.deliveredToIsland
        ? `已由灵动岛播报：${VOICE_PACKS[res.pack].shortName} · ${cue.line}`
        : `已触发试听（${VOICE_PACKS[res.pack].shortName} · ${CUE_SHORT_LABEL[res.category]}）：${cue.line}`
    )
  } catch {
    set(noticeAtom, '试听触发失败。')
  }
}

async function completeItem(item: NeedsYouItem): Promise<void> {
  try {
    const res = await plugin.request('island.completeItem', {
      number: item.number,
      uid: item.uid,
      host: item.host,
      title: item.title,
      botName: item.botName,
      chatId: item.chatId
    })
    set(noticeAtom, res.message)
  } catch {
    set(noticeAtom, `完结 #${item.number} 失败。`)
  }
}

async function ignoreItem(item: NeedsYouItem): Promise<void> {
  try {
    const res = await plugin.request('island.ignoreItem', { uid: item.uid })
    set(noticeAtom, res.message)
  } catch {
    set(noticeAtom, '隐藏待办失败。')
  }
}

async function batchResolveStale(mode: 'done' | 'ignore', items: NeedsYouItem[]): Promise<void> {
  set(batchBusyAtom, true)
  try {
    const res = await plugin.request('island.batchResolveStale', {
      mode,
      items: items.map(i => ({ uid: i.uid, number: i.number, host: i.host }))
    })
    set(noticeAtom, res.message)
    set(batchConfirmAtom, false)
  } catch {
    set(noticeAtom, '批量清退失败，请稍后重试。')
  } finally {
    set(batchBusyAtom, false)
  }
}

export function setup(ctx: PanelContext): void {
  lastReportedHostTheme = null
  ctx.subscriptions.push(
    plugin.on('island.state', (next) => {
      set(snapshotAtom, next)
      if (next.themePref) set(localThemePrefAtom, next.themePref)
      set(loadingAtom, false)
    }),
    plugin.on('island.pulse', (pulse) => {
      set(lastPulseAtom, pulse)
    })
  )
  // Instant cached paint first (prevents cold-start spinner stall), then refresh asynchronously.
  void loadSnapshot(false)
}

function quotaTone(percent: number): 'danger' | 'warning' | 'neutral' {
  if (percent >= 95) return 'danger'
  if (percent >= 80) return 'warning'
  return 'neutral'
}

function sessionStateLabel(state: 'working' | 'blocked' | 'waiting' | 'done'): string {
  if (state === 'working') return '运行中'
  if (state === 'blocked') return '待授权'
  if (state === 'waiting') return '待回复'
  return '已完成'
}

export default function IslandDeckPanel() {
  // Reading env.theme subscribes this panel to Orca light/dark switches (宣纸白 ↔ 深海夜) in real time.
  const hostColorScheme: HostThemeMode = env.theme?.colorScheme === 'dark' ? 'dark' : 'light'
  reportHostThemeIfNeeded(hostColorScheme)

  const snap = read(snapshotAtom)
  const notice = read(noticeAtom)
  const pulse = read(lastPulseAtom)
  const loading = read(loadingAtom)
  const staleExpanded = read(staleExpandedAtom)
  const batchConfirm = read(batchConfirmAtom)
  const batchBusy = read(batchBusyAtom)
  const activeThemePref: IslandThemePref = read(localThemePrefAtom) ?? snap?.themePref ?? 'auto'

  const settings = snap?.settings ?? {
    voicePack: 'sanguo' as VoicePackId,
    volume: 65,
    cooldownSec: 12,
    muted: false,
    rainAmbient: false,
    screenFollow: 'orca' as const
  }

  const freshNeedsItems = snap?.needsYou ?? []
  const freshNeedsCount = snap?.counts.needsYou ?? freshNeedsItems.length
  const staleNeedsItems = snap?.staleNeedsYou ?? []
  const staleNeedsCount = snap?.counts.staleNeedsYou ?? staleNeedsItems.length
  const recentCompleted = snap?.recentCompleted ?? []
  const unreadDoneCount = snap?.counts.unreadDone ?? recentCompleted.filter(c => c.isUnread).length
  const ignoredCount = snap?.ignoredCount ?? snap?.counts.ignoredNeedsYou ?? 0

  const activeSessions = (snap?.agents ?? []).filter(
    (ag) => ag.state === 'working' || ag.state === 'waiting' || ag.state === 'blocked'
  )
  const workingCount = snap?.counts.working ?? activeSessions.filter((ag) => ag.state === 'working').length
  const usageRings = (snap?.usageRings ?? []).slice(0, 4)
  const isAllClear = activeSessions.length === 0 && freshNeedsItems.length === 0 && recentCompleted.length === 0 && staleNeedsItems.length === 0

  return (
    <Box direction="column" gap="md" padding="md">
      {/* Top Bar: Identity + Compact Quota Strip + Quick Actions */}
      <Stack gap="sm">
        <Row justify="between" align="center" gap="sm">
          <Row align="center" gap="xs">
            <Heading level={2}>灵动岛副驾</Heading>
            <Badge tone={snap?.islandConnected ? 'success' : 'neutral'}>
              {snap?.islandConnected ? '已直连' : '独立就绪'}
            </Badge>
          </Row>
          <IconButton
            icon="refresh"
            label="刷新状态"
            variant="ghost"
            size="sm"
            onPress={() => void loadSnapshot(true)}
          />
        </Row>

        {usageRings.length > 0 ? (
          <Row gap="xs" wrap align="center">
            {usageRings.map((ring) => (
              <Badge key={ring.id} tone={quotaTone(ring.percent)}>
                {`${shortUsageProviderLabel(ring)} ${ring.percent}%`}
              </Badge>
            ))}
          </Row>
        ) : null}

        <Row gap="xs" wrap>
          <Button
            variant="solid"
            tone="accent"
            size="sm"
            icon="activity"
            onPress={() => void runToggle('toggle')}
          >
            唤起灵动岛
          </Button>
          <Button
            variant="outline"
            tone="warning"
            size="sm"
            icon="zap"
            onPress={() => void runToggle('demo')}
          >
            演练秒批
          </Button>
          <Button
            variant={settings.muted ? 'solid' : 'outline'}
            tone="neutral"
            size="sm"
            icon="bell"
            onPress={() => void updateSettings({ muted: !settings.muted })}
          >
            {settings.muted ? '已静音' : '静音'}
          </Button>
        </Row>
      </Stack>

      {notice ? (
        <Callout tone="accent" icon="info" title="状态提示">
          <Text size="xs">{notice}</Text>
        </Callout>
      ) : null}

      {pulse ? (
        <Box direction="row" justify="between" align="center" padding="sm" border="accent" radius="md" background="muted">
          <Text size="xs" weight="medium">
            {`工具脉冲 · ${pulse.agent} / ${pulse.tool} (${pulse.phase})`}
          </Text>
          <RelativeTime at={pulse.at} muted />
        </Box>
      ) : null}

      <Separator />

      {/* Golden Order Triage Stream: 1. Active Sessions -> 2. Fresh Needs You -> 3. Recent Completed (24h) -> 4. Stale Drawer */}
      {isAllClear ? (
        <EmptyState
          icon="check"
          title={loading ? '正在同步灵动岛状态' : '此刻澄明 · 无待决事项'}
          description="任务开工、待拍板或完工时，顶栏会以微光静默提醒。"
        />
      ) : (
        <Stack gap="md">
          {/* 1. Active Sessions */}
          {activeSessions.length > 0 ? (
            <Card title={`运行中 (${workingCount})`}>
              <List label="运行中会话">
                {activeSessions.slice(0, 6).map((ag) => (
                  <ListItem
                    key={ag.id}
                    title={ag.title}
                    description={ag.detail || `${ag.workspaceName} · ${ag.agent}`}
                    icon="terminal"
                    onPress={() =>
                      void plugin
                        .request('island.focusAgent', {
                          workspaceId: ag.workspaceId,
                          terminalId: ag.terminalId,
                          botName: ag.botName,
                          workspaceName: ag.workspaceName,
                          title: ag.title,
                          host: ag.host
                        })
                        .then((r) => set(noticeAtom, r.message))
                        .catch(() => set(noticeAtom, `直达 ${ag.title} 失败，请重试。`))
                    }
                  >
                    <Row align="center" gap="xs">
                      {ag.entityKind === 'group' ? <Badge tone="accent">群组</Badge> : null}
                      {ag.sessionCount && ag.sessionCount > 1 ? (
                        <Badge tone="neutral">{`${ag.sessionCount} 会话`}</Badge>
                      ) : null}
                      {ag.state !== 'working' ? (
                        <Badge tone="warning">{sessionStateLabel(ag.state)}</Badge>
                      ) : null}
                    </Row>
                  </ListItem>
                ))}
              </List>
            </Card>
          ) : null}

          {/* 2. Fresh Needs You (24h non-moved-on) */}
          {freshNeedsItems.length > 0 ? (
            <Card title={`鲜活待决 (${freshNeedsCount})`}>
              <Stack gap="sm">
                {freshNeedsItems.slice(0, 8).map((item) => (
                  <Box
                    key={item.uid || String(item.number)}
                    direction="column"
                    gap="xs"
                    padding="sm"
                    border
                    radius="md"
                    background="muted"
                  >
                    <Row justify="between" align="center" gap="xs">
                      <Text size="xs" muted>{`#${item.number}`}</Text>
                      <Badge tone="warning">{item.botName}</Badge>
                    </Row>
                    <Text size="sm" weight="medium">{item.title}</Text>
                    <Text size="xs" muted>{item.question}</Text>
                    <Row justify="between" align="center" gap="xs">
                      <Row gap="xs">
                        <Button
                          variant="outline"
                          tone="success"
                          size="xs"
                          icon="check"
                          tooltip="同步关闭 Orca 原生待办卡"
                          onPress={() => void completeItem(item)}
                        >
                          完结
                        </Button>
                        <Button
                          variant="outline"
                          tone="neutral"
                          size="xs"
                          tooltip="仅在灵动岛隐藏，保留 Orca 原卡"
                          onPress={() => void ignoreItem(item)}
                        >
                          隐藏
                        </Button>
                      </Row>
                      <Button
                        variant="outline"
                        tone="accent"
                        size="xs"
                        onPress={() =>
                          void plugin
                            .request('island.openNeedsYou', {
                              botId: item.botId,
                              botName: item.botName,
                              chatId: item.chatId,
                              host: item.host,
                              title: item.title
                            })
                            .then((r) => set(noticeAtom, r.message))
                            .catch(() => set(noticeAtom, `直达 ${item.botName} 失败，请重试。`))
                        }
                      >
                        直达
                      </Button>
                    </Row>
                  </Box>
                ))}
              </Stack>
            </Card>
          ) : null}

          {/* 3. Recent Completed (24h Wins) */}
          {recentCompleted.length > 0 ? (
            <Card title={`近期完成（24h 战果 · ${recentCompleted.length}）`}>
              <Stack gap="xs">
                {unreadDoneCount > 0 ? (
                  <Row justify="between" align="center">
                    <Badge tone="success">{`${unreadDoneCount} 条未读完工`}</Badge>
                    <Button
                      variant="ghost"
                      size="xs"
                      onPress={() =>
                        void plugin
                          .request('island.markCompletedSeen', {})
                          .then((r) => set(noticeAtom, r.message))
                      }
                    >
                      全部已阅
                    </Button>
                  </Row>
                ) : null}
                <List label="近期完成">
                  {recentCompleted.slice(0, 8).map((item) => {
                    const primaryTitle = item.botName || item.title
                    const descText =
                      item.number && !item.summary.includes(`#${item.number}`)
                        ? `#${item.number} · ${item.summary}`
                        : item.summary
                    return (
                    <ListItem
                      key={item.id}
                      title={primaryTitle}
                      description={descText}
                      icon="check"
                      onPress={() =>
                          void plugin
                            .request('island.openCompleted', {
                              source: item.source,
                              botId: item.botId,
                              botName: item.botName,
                              title: item.title,
                              chatId: item.chatId,
                              host: item.host,
                              workspaceId: item.workspaceId,
                              terminalId: item.terminalId,
                              completedAt: item.completedAt
                            })
                            .then((r) => set(noticeAtom, r.message))
                            .catch(() => set(noticeAtom, `直达 ${primaryTitle} 失败，请重试。`))
                      }
                    >
                      <Row align="center" gap="xs">
                        {item.entityKind === 'group' ? <Badge tone="accent">群组</Badge> : null}
                        <RelativeTime at={item.completedAt} muted />
                        {item.isUnread ? <Badge tone="success">新</Badge> : null}
                      </Row>
                    </ListItem>
                    )
                  })}
                </List>
              </Stack>
            </Card>
          ) : null}

          {/* 4. Bottom Single-Line Stale Backlog Drawer */}
          {staleNeedsItems.length > 0 ? (
            <Box direction="column" gap="xs" padding="sm" border radius="md" background="muted">
              {!batchConfirm ? (
                <Row justify="between" align="center" gap="xs">
                  <Button
                    variant="ghost"
                    size="xs"
                    onPress={() => set(staleExpandedAtom, !staleExpanded)}
                  >
                    {`${staleExpanded ? '收起' : '已自动收拢'} ${staleNeedsCount} 条已翻篇 / 超 24h 历史待办`}
                  </Button>
                  <Button
                    variant="outline"
                    tone="neutral"
                    size="xs"
                    onPress={() => set(batchConfirmAtom, true)}
                  >
                    一键清退
                  </Button>
                </Row>
              ) : (
                <Stack gap="xs">
                  <Text size="xs" weight="medium">{`选择清退 ${staleNeedsCount} 条历史待办的方式：`}</Text>
                  <Row gap="xs" wrap>
                    <Button
                      variant="solid"
                      tone="accent"
                      size="xs"
                      disabled={batchBusy}
                      onPress={() => void batchResolveStale('done', staleNeedsItems)}
                    >
                      {`同步完结全部 ${staleNeedsCount} 条原卡`}
                    </Button>
                    <Button
                      variant="outline"
                      tone="neutral"
                      size="xs"
                      disabled={batchBusy}
                      onPress={() => void batchResolveStale('ignore', staleNeedsItems)}
                    >
                      仅在灵动岛隐藏
                    </Button>
                    <Button
                      variant="ghost"
                      size="xs"
                      disabled={batchBusy}
                      onPress={() => set(batchConfirmAtom, false)}
                    >
                      取消
                    </Button>
                  </Row>
                </Stack>
              )}

              {staleExpanded ? (
                <Stack gap="xs">
                  <Separator />
                  {staleNeedsItems.slice(0, 12).map((item) => (
                    <Box key={item.uid || String(item.number)} direction="column" gap="xs" padding="xs" border radius="sm">
                      <Row justify="between" align="center" gap="xs">
                        <Text size="xs" weight="medium">{`#${item.number} · ${item.title}`}</Text>
                        <Badge tone="neutral">{item.staleReason ?? '超 24h'}</Badge>
                      </Row>
                      <Row justify="between" align="center" gap="xs">
                        <Text size="xs" muted>{item.botName}</Text>
                        <Row gap="xs">
                          <Button variant="outline" tone="success" size="xs" onPress={() => void completeItem(item)}>
                            完结
                          </Button>
                          <Button variant="ghost" size="xs" onPress={() => void ignoreItem(item)}>
                            隐藏
                          </Button>
                          <Button
                            variant="outline"
                            tone="accent"
                            size="xs"
                            onPress={() =>
                              void plugin
                                .request('island.openNeedsYou', {
                                  botId: item.botId,
                                  botName: item.botName,
                                  chatId: item.chatId,
                                  host: item.host,
                                  title: item.title
                                })
                                .then((r) => set(noticeAtom, r.message))
                                .catch(() => set(noticeAtom, `直达 ${item.botName} 失败，请重试。`))
                            }
                          >
                            直达
                          </Button>
                        </Row>
                      </Row>
                    </Box>
                  ))}
                </Stack>
              ) : null}
            </Box>
          ) : null}

          {ignoredCount > 0 ? (
            <Row justify="end">
              <Button
                variant="ghost"
                size="xs"
                onPress={() =>
                  void plugin
                    .request('island.restoreIgnored', undefined)
                    .then((r) => set(noticeAtom, r.message))
                }
              >
                {`恢复已隐藏待办 (${ignoredCount})`}
              </Button>
            </Row>
          ) : null}
        </Stack>
      )}

      {/* Bottom Integrated CESP Sound Micro-Control */}
      <Card title="声效副驾">
        <Stack gap="sm">
          <Grid columns={3} gap="xs">
            {VOICE_PACK_LIST.map((pack) => {
              const selected = settings.voicePack === pack.id
              return (
                <Button
                  key={pack.id}
                  variant={selected ? 'solid' : 'outline'}
                  tone={selected ? 'accent' : 'neutral'}
                  size="xs"
                  onPress={() => void updateSettings({ voicePack: pack.id })}
                >
                  {pack.shortName}
                </Button>
              )
            })}
          </Grid>

          <Grid columns={4} gap="xs">
            {SOUND_CATEGORIES.map((cat) => (
              <Button
                key={cat}
                variant="outline"
                size="xs"
                icon="play"
                tooltip={VOICE_PACKS[settings.voicePack].cues[cat].line}
                onPress={() => void auditionCue(cat)}
              >
                {CUE_SHORT_LABEL[cat]}
              </Button>
            ))}
          </Grid>

          <Separator />

          <Grid columns={2} gap="sm">
            <Switch
              label="细雨白噪音"
              checked={settings.rainAmbient}
              onChange={(checked) => void updateSettings({ rainAmbient: checked })}
            />
            <Switch
              label="勿扰静音"
              checked={settings.muted}
              onChange={(checked) => void updateSettings({ muted: checked })}
            />
          </Grid>
          <Slider
            label="音量 (%)"
            value={settings.volume}
            min={0}
            max={100}
            step={5}
            showValue
            onChange={(val) => void updateSettings({ volume: val })}
          />
          <Select
            label="屏幕跟随"
            value={settings.screenFollow}
            options={[
              { value: 'orca', label: '跟随 Orca 所在屏' },
              { value: 'mouse', label: '跟随鼠标当前屏' },
              { value: 'primary', label: '固定主屏幕' }
            ]}
            onChange={(value) =>
              void updateSettings({ screenFollow: value as IslandSettings['screenFollow'] })
            }
          />

          <Separator />

          <Stack gap="xs">
            <Row justify="between" align="center">
              <Text size="xs" weight="medium">灵动岛外观皮肤</Text>
              <Text size="xs" muted>{hostColorScheme === 'dark' ? '当前 Orca：深海夜' : '当前 Orca：宣纸白'}</Text>
            </Row>
            <Grid columns={3} gap="xs">
              {THEME_PREF_OPTIONS.map((opt) => {
                const selected = activeThemePref === opt.id
                return (
                  <Button
                    key={opt.id}
                    variant={selected ? 'solid' : 'outline'}
                    tone={selected ? 'accent' : 'neutral'}
                    size="xs"
                    onPress={() => void selectThemePref(opt.id)}
                  >
                    {opt.label}
                  </Button>
                )
              })}
            </Grid>
          </Stack>
        </Stack>
      </Card>
    </Box>
  )
}
