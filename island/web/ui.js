/* Orca Dynamic Island v2.1 — Event-Delegated, Click-Safe State Engine, Dual-Theme Linkage & Hit-Rect Reporter */
(() => {
  'use strict';

  const VALID_MODES = ['compact', 'toast', 'expanded'];
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const RING_R = 5.5;
  const RING_C = 2 * Math.PI * RING_R;

  const PACK_ALIASES = {
    strategist: 'strategist', sanguo: 'strategist', three_kingdoms: 'strategist', 'three-kingdoms': 'strategist', junshi: 'strategist',
    peon: 'peon', warcraft: 'peon', orc: 'peon', kugong: 'peon',
    zen: 'zen', muyu: 'zen', woodfish: 'zen', chan: 'zen'
  };

  const $ = (id) => document.getElementById(id);
  const setHidden = (node, hide) => {
    if (!node) return;
    if (hide) node.setAttribute('hidden', '');
    else node.removeAttribute('hidden');
  };
  const el = {
    shell: $('island-shell'), body: $('island-body'),
    viewCompact: $('view-compact'), viewToast: $('view-toast'), viewExpanded: $('view-expanded'),
    compactTrigger: $('compact-trigger'), compactIdleDot: $('compact-idle-dot'),
    compactWorkingPill: $('compact-working-pill'), compactWorkingCount: $('compact-working-count'),
    compactNeedsPill: $('compact-needs-pill'), compactNeedsCount: $('compact-needs-count'),
    compactDonePill: $('compact-done-pill'), compactDoneCount: $('compact-done-count'),
    compactQuotaWarn: $('compact-quota-warn'), compactQuotaArc: $('compact-quota-arc'),
    compactMutedGlyph: $('compact-muted-glyph'),
    toastHalo: $('toast-halo'), toastMonogram: $('toast-monogram'), toastBot: $('toast-bot'),
    toastNode: $('toast-node'), toastKindBadge: $('toast-kind-badge'), toastSummary: $('toast-summary'),
    btnToastApprove: $('btn-toast-approve'), btnToastDismiss: $('btn-toast-dismiss'),
    toastApproveLabel: $('toast-approve-label'), toastDismissLabel: $('toast-dismiss-label'),
    toastProgressBar: $('toast-progress-bar'),
    btnCollapse: $('btn-collapse'), headerStatusDot: $('header-status-dot'),
    usageStrip: $('usage-strip'), bridgeBadge: $('bridge-badge'),
    btnTheme: $('btn-theme'), iconThemeAuto: $('icon-theme-auto'), iconThemeDark: $('icon-theme-dark'), iconThemeLight: $('icon-theme-light'),
    btnBottomTheme: $('btn-bottom-theme'), iconBThemeAuto: $('icon-btheme-auto'), iconBThemeDark: $('icon-btheme-dark'), iconBThemeLight: $('icon-btheme-light'),
    bottomThemeLabel: $('bottom-theme-label'),
    btnDemo: $('btn-demo'), btnMute: $('btn-mute'), iconSoundOn: $('icon-sound-on'), iconSoundOff: $('icon-sound-off'),
    btnPin: $('btn-pin'),
    triageStream: $('triage-stream'),
    sectionSessions: $('section-sessions'), sectionSessionsCount: $('section-sessions-count'), sessionsList: $('sessions-list'),
    sectionNeeds: $('section-needs'), sectionNeedsCount: $('section-needs-count'), needsList: $('needs-list'),
    sectionCompleted: $('section-completed'), sectionCompletedCount: $('section-completed-count'),
    btnMarkAllSeen: $('btn-mark-all-seen'), completedList: $('completed-list'),
    sectionEmpty: $('section-empty'),
    sectionStale: $('section-stale'), staleBarDefault: $('stale-bar-default'), staleBarConfirm: $('stale-bar-confirm'),
    btnStaleToggle: $('btn-stale-toggle'), staleSummaryText: $('stale-summary-text'), btnStaleClean: $('btn-stale-clean'),
    btnStaleBatchDone: $('btn-stale-batch-done'), btnStaleBatchIgnore: $('btn-stale-batch-ignore'), btnStaleBatchCancel: $('btn-stale-batch-cancel'),
    staleProgressBar: $('stale-progress-bar'), staleList: $('stale-list'),
    packButtons: Array.from(document.querySelectorAll('.pack-pill')),
    btnRain: $('btn-rain'), btnMixerToggle: $('btn-mixer-toggle'), mixerDrawer: $('mixer-drawer'),
    cueButtons: Array.from(document.querySelectorAll('.cue-btn')),
    volumeSlider: $('volume-slider'), volumeValue: $('volume-value')
  };

  const runtime = {
    mode: 'compact',
    mixerOpen: false,
    staleOpen: false,
    staleConfirmOpen: false,
    lastHitRect: null,
    rafTrackUntil: 0,
    rafHandle: 0,
    // Click-safety: defer DOM rebuilds while a pointer press is in flight
    pointerDown: false,
    pointerUnlockTimer: 0,
    deferredState: null,
    // Anti-bounce lock for themePref clicks against ~2s SSE/poll snapshots
    localThemePref: null,
    localThemeLockUntil: 0,
    // Render signature memoization to prevent needless DOM rebuilds
    sigs: { usage: '', sessions: '', needs: '', completed: '', stale: '' },
    // Lookup maps for delegated click handlers
    lookup: {
      sessions: new Map(),
      needs: new Map(),
      completed: new Map(),
      stale: new Map()
    },
    state: null
  };

  /* ---- Swift WKWebView Bridge & Safe Local Preview Fallback ---- */
  function postToWebKit(names, payload) {
    const handlers = window.webkit && window.webkit.messageHandlers;
    if (!handlers) return false;
    for (const name of names) {
      if (handlers[name] && typeof handlers[name].postMessage === 'function') {
        try { handlers[name].postMessage(payload); return true; } catch (err) { console.warn('[OrcaIsland] postMessage error:', name, err); }
      }
    }
    return false;
  }

  const existing = window.IslandBridge && typeof window.IslandBridge === 'object' ? window.IslandBridge : null;
  const existingOnAction = existing && typeof existing.onAction === 'function' ? existing.onAction.bind(existing) : null;
  const existingReportHitRect = existing && typeof existing.reportHitRect === 'function' ? existing.reportHitRect.bind(existing) : null;

  const defaultBridge = {
    onAction(type, data) {
      if (existingOnAction) { existingOnAction(type, data || {}); return; }
      if (!postToWebKit(['islandAction', 'islandBridge', 'island', 'orcaIsland'], { type, data: data || {} })) {
        console.debug('[OrcaIsland:preview] onAction', type, data || {});
      }
    },
    reportHitRect(rect) {
      if (existingReportHitRect) { existingReportHitRect(rect); return; }
      if (!postToWebKit(['hitRect', 'islandHitRect', 'islandBridge', 'island'], { type: 'hitRect', rect })) {
        console.debug('[OrcaIsland:preview] hitRect', rect);
      }
    }
  };

  if (!window.IslandBridge || typeof window.IslandBridge !== 'object') {
    window.IslandBridge = defaultBridge;
  } else {
    if (typeof window.IslandBridge.onAction !== 'function') window.IslandBridge.onAction = defaultBridge.onAction;
    if (typeof window.IslandBridge.reportHitRect !== 'function') window.IslandBridge.reportHitRect = defaultBridge.reportHitRect;
  }

  function hasNativeBridge() {
    if (existingOnAction) return true;
    if (window.IslandBridge && typeof window.IslandBridge.onAction === 'function' && window.IslandBridge.onAction !== defaultBridge.onAction) return true;
    const h = window.webkit && window.webkit.messageHandlers;
    return Boolean(h && (h.islandAction || h.islandBridge || h.island || h.orcaIsland || h.hitRect));
  }

  function emitAction(type, data) {
    try {
      if (window.IslandBridge && typeof window.IslandBridge.onAction === 'function') {
        window.IslandBridge.onAction(type, data || {});
      }
    } catch (err) {
      console.warn('[OrcaIsland] onAction error:', type, err);
    }
  }

  /* ---- Exact Hit-Rect Measurement ---- */
  function measureAndReportHitRect(force = false) {
    if (!el.shell) return;
    const r = el.shell.getBoundingClientRect();
    const rect = {
      x: Math.max(0, Math.floor(r.left)),
      y: Math.max(0, Math.floor(r.top)),
      width: Math.ceil(r.width),
      height: Math.ceil(r.height)
    };
    const p = runtime.lastHitRect;
    if (!force && p && p.x === rect.x && p.y === rect.y && p.width === rect.width && p.height === rect.height) return;
    runtime.lastHitRect = rect;
    try {
      if (window.IslandBridge && typeof window.IslandBridge.reportHitRect === 'function') {
        window.IslandBridge.reportHitRect(rect);
      }
    } catch (err) {
      console.warn('[OrcaIsland] reportHitRect error:', err);
    }
  }

  function trackTransitionHitRect(durationMs = 400) {
    runtime.rafTrackUntil = Math.max(runtime.rafTrackUntil, performance.now() + durationMs);
    if (runtime.rafHandle) return;
    const tick = (ts) => {
      measureAndReportHitRect(false);
      if (ts < runtime.rafTrackUntil) {
        runtime.rafHandle = requestAnimationFrame(tick);
      } else {
        runtime.rafHandle = 0;
        measureAndReportHitRect(false);
      }
    };
    runtime.rafHandle = requestAnimationFrame(tick);
  }

  /* ---- Normalization & Time Formatting ---- */
  const clampPct = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Math.min(100, Math.round(Number(v)))) : 0);
  const normalizePack = (v) => (typeof v === 'string' && v.trim() ? (PACK_ALIASES[v.trim().toLowerCase()] || v.trim().toLowerCase()) : 'strategist');
  const normalizeVol = (v) => {
    if (v === undefined || v === null || v === '') return 0.72;
    const n = Number(v);
    if (!Number.isFinite(n)) return 0.72;
    return Math.max(0, Math.min(1, n > 1 ? n / 100 : n));
  };

  function resolveLocalEffectiveTheme(pref, hostTheme, fallbackEffective) {
    if (pref === 'light') return 'light';
    if (pref === 'dark') return 'dark';
    if (hostTheme === 'light' || hostTheme === 'dark') return hostTheme;
    return fallbackEffective === 'light' ? 'light' : 'dark';
  }

  function formatRelativeAge(tsMs) {
    if (!Number.isFinite(Number(tsMs)) || Number(tsMs) <= 0) return '';
    const diffSec = Math.max(0, Math.floor((Date.now() - Number(tsMs)) / 1000));
    if (diffSec < 60) return '刚刚';
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m 前`;
    const diffHour = Math.floor(diffMin / 60);
    if (diffHour < 48) return `${diffHour}h 前`;
    const diffDay = Math.floor(diffHour / 24);
    return `${diffDay}d 前`;
  }

  function normalizeMeters(list) {
    if (!Array.isArray(list)) return [];
    return list.filter(Boolean).slice(0, 4).map((m, i) => {
      const name = String(m.shortName || m.label || m.name || m.provider || `M${i + 1}`).trim();
      let usedPercent = 0;
      if (m.usedPercent != null) usedPercent = clampPct(m.usedPercent);
      else if (m.percent != null) usedPercent = clampPct(m.percent);
      else if (m.utilization != null) usedPercent = clampPct(m.utilization <= 1 ? m.utilization * 100 : m.utilization);
      else if (m.remainingPercent != null) usedPercent = 100 - clampPct(m.remainingPercent);
      const remainingPercent = m.remainingPercent != null ? clampPct(m.remainingPercent) : Math.max(0, 100 - usedPercent);
      return {
        id: String(m.id || name.toLowerCase()),
        name,
        usedPercent,
        remainingPercent,
        windowLabel: m.windowLabel || m.window || m.resetAt || '',
        displayText: m.displayText || `${usedPercent}%`
      };
    });
  }

  function normalizeNeeds(list) {
    if (!Array.isArray(list)) return [];
    return list.filter(Boolean).map((item, i) => {
      const options = Array.isArray(item.options)
        ? item.options
            .map((o) => (typeof o === 'string' ? { label: o, value: o } : o && typeof o === 'object' ? { label: String(o.label || o.title || o.value || ''), value: o.value ?? o.label ?? '' } : null))
            .filter((o) => o && o.label)
        : [];
      return {
        id: item.id != null ? String(item.id) : `needs-${i}`,
        uid: String(item.uid || item.id || ''),
        number: Number.isFinite(Number(item.number)) ? Math.floor(Number(item.number)) : 0,
        title: String(item.title || item.subject || '待确认事项'),
        summary: String(item.summary || item.question || item.prompt || item.description || ''),
        botName: String(item.botName || item.bot || item.owner || ''),
        node: String(item.node || item.host || item.machine || item.server || ''),
        host: String(item.host || 'local'),
        chatId: String(item.chatId || ''),
        updatedAt: Number.isFinite(Number(item.updatedAt)) ? Number(item.updatedAt) : 0,
        staleReason: item.staleReason ? String(item.staleReason) : null,
        options,
        quickApprove: Boolean(item.quickApprove || item.canQuickApprove),
        raw: item
      };
    });
  }

  function normalizeSessions(list) {
    if (!Array.isArray(list)) return [];
    return list.filter(Boolean).map((s, i) => ({
      id: s.id != null ? String(s.id) : `session-${i}`,
      name: String(s.name || s.title || s.botName || s.bot || s.terminal || '工作区任务'),
      botName: String(s.botName || s.bot || s.name || s.title || ''),
      entityKind: String(s.entityKind || 'bot'),
      sessionCount: Number.isFinite(Number(s.sessionCount)) ? Math.max(1, Math.floor(Number(s.sessionCount))) : 1,
      workspaceName: String(s.workspaceName || ''),
      summary: String(s.summary || s.task || s.subtitle || s.statusText || ''),
      node: String(s.node || s.host || s.machine || s.server || ''),
      host: String(s.host || 'local'),
      tool: String(s.tool || s.currentTool || s.toolName || s.activity || ''),
      raw: s
    }));
  }

  function normalizeCompleted(list) {
    if (!Array.isArray(list)) return [];
    return list.filter(Boolean).slice(0, 8).map((c, i) => ({
      id: c.id != null ? String(c.id) : `done-${i}`,
      source: String(c.source || 'item'),
      number: Number.isFinite(Number(c.number)) ? Math.floor(Number(c.number)) : null,
      botName: String(c.botName || c.title || 'Orca'),
      entityKind: String(c.entityKind || 'bot'),
      node: String(c.node || '本机'),
      title: String(c.title || c.botName || '已完成任务'),
      summary: String(c.summary || ''),
      completedAt: Number.isFinite(Number(c.completedAt)) ? Number(c.completedAt) : Date.now(),
      isUnread: Boolean(c.isUnread),
      raw: c
    }));
  }

  function normalizeToast(raw) {
    if (!raw || typeof raw !== 'object') return null;
    return {
      id: raw.id != null ? String(raw.id) : 'toast-active',
      botName: String(raw.botName || raw.bot || raw.title || 'Orca'),
      node: String(raw.node || raw.host || raw.machine || ''),
      summary: String(raw.summary || raw.message || raw.question || raw.subtitle || '有新请求等待确认'),
      kind: String(raw.kind || 'needs'),
      isDemo: Boolean(raw.isDemo),
      approveLabel: String(raw.approveLabel || '批准'),
      dismissLabel: String(raw.dismissLabel || '稍后'),
      durationMs: Number.isFinite(Number(raw.durationMs)) ? Number(raw.durationMs) : 9000,
      raw
    };
  }

  function normalizeState(input) {
    const src = input && typeof input === 'object' ? input : {};
    const needsYouItems = normalizeNeeds(src.needsYouItems);
    const staleNeedsYouItems = normalizeNeeds(src.staleNeedsYouItems);
    const activeSessions = normalizeSessions(src.activeSessions);
    const recentCompleted = normalizeCompleted(src.recentCompleted);
    const usageMeters = normalizeMeters(src.usageMeters);

    const incomingPref = ['auto', 'dark', 'light'].includes(src.themePref) ? src.themePref : 'auto';
    const hostTheme = src.hostTheme === 'light' || src.hostTheme === 'dark' ? src.hostTheme : null;
    let themePref = incomingPref;
    let effectiveTheme = src.effectiveTheme === 'light' ? 'light' : 'dark';

    // Anti-bounce protection: honor local theme switch during brief window against stale in-flight snapshots
    if (runtime.localThemePref && performance.now() < runtime.localThemeLockUntil) {
      if (incomingPref === runtime.localThemePref) {
        runtime.localThemeLockUntil = 0;
        runtime.localThemePref = null;
      } else {
        themePref = runtime.localThemePref;
        effectiveTheme = resolveLocalEffectiveTheme(themePref, hostTheme, effectiveTheme);
      }
    }

    return {
      themePref,
      hostTheme,
      effectiveTheme,
      workingCount: Number.isFinite(Number(src.workingCount)) ? Math.max(0, Math.floor(Number(src.workingCount))) : activeSessions.length,
      needsYouCount: Number.isFinite(Number(src.needsYouCount)) ? Math.max(0, Math.floor(Number(src.needsYouCount))) : needsYouItems.length,
      staleNeedsYouCount: Number.isFinite(Number(src.staleNeedsYouCount)) ? Math.max(0, Math.floor(Number(src.staleNeedsYouCount))) : staleNeedsYouItems.length,
      ignoredCount: Number.isFinite(Number(src.ignoredCount)) ? Math.max(0, Math.floor(Number(src.ignoredCount))) : 0,
      unreadDoneCount: Number.isFinite(Number(src.unreadDoneCount)) ? Math.max(0, Math.floor(Number(src.unreadDoneCount))) : recentCompleted.filter((c) => c.isUnread).length,
      needsYouItems,
      staleNeedsYouItems,
      activeSessions,
      recentCompleted,
      usageMeters,
      soundPack: normalizePack(src.soundPack),
      volume: normalizeVol(src.volume),
      muted: Boolean(src.muted),
      rainAmbient: Boolean(src.rainAmbient),
      pinned: Boolean(src.pinned),
      bridgeMode: String(src.bridgeMode || 'live'),
      toast: normalizeToast(src.toast),
      demoActive: Boolean(src.demoActive),
      batchProgressText: src.batchProgressText ? String(src.batchProgressText) : null
    };
  }

  /* ---- Pure DOM / Linear SVG Helpers ---- */
  function h(tag, props, ...children) {
    const node = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v == null || v === false) continue;
        if (k === 'className') node.className = v;
        else if (k === 'text') node.textContent = v;
        else if (k === 'onClick') node.addEventListener('click', v);
        else node.setAttribute(k, String(v));
      }
    }
    for (const c of children) {
      if (c == null || c === false) continue;
      node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return node;
  }

  function svgEl(tag, attrs, children = []) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    for (const c of children) node.appendChild(c);
    return node;
  }

  const arrowUpRightSvg = (size = 10) =>
    svgEl(
      'svg',
      { viewBox: '0 0 12 12', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': '1.45', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
      [svgEl('path', { d: 'M3.5 8.5L8.5 3.5' }), svgEl('path', { d: 'M4.4 3.5H8.5V7.6' })]
    );

  const checkSvg = (size = 10) =>
    svgEl(
      'svg',
      { viewBox: '0 0 12 12', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
      [svgEl('path', { d: 'M2.2 6.3L4.8 8.9L9.8 3.3' })]
    );

  const closeSvg = (size = 10) =>
    svgEl(
      'svg',
      { viewBox: '0 0 12 12', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'aria-hidden': 'true' },
      [svgEl('path', { d: 'M3.2 3.2L8.8 8.8M8.8 3.2L3.2 8.8' })]
    );

  function microRingSvg(usedPercent, size = 10) {
    const level = usedPercent >= 95 ? 'level-critical' : usedPercent >= 80 ? '' : usedPercent <= 45 ? 'level-healthy' : 'level-normal';
    const offset = RING_C * (1 - clampPct(usedPercent) / 100);
    return svgEl('svg', { class: 'micro-ring-svg', viewBox: '0 0 16 16', width: size, height: size, 'aria-hidden': 'true' }, [
      svgEl('circle', { class: 'ring-track', cx: 8, cy: 8, r: RING_R }),
      svgEl('circle', { class: `ring-fill ${level}`.trim(), cx: 8, cy: 8, r: RING_R, 'stroke-dasharray': RING_C.toFixed(2), 'stroke-dashoffset': offset.toFixed(2) })
    ]);
  }

  /* ---- Render Views (Signature-Memoized for Zero Dropped Clicks) ---- */
  function renderCompact(s) {
    const maxMeter = s.usageMeters.reduce((best, m) => (!best || m.usedPercent > best.usedPercent ? m : best), null);
    const showQuotaWarn = Boolean(maxMeter && maxMeter.usedPercent >= 80);
    const hasWorking = s.workingCount > 0;
    const hasNeeds = s.needsYouCount > 0;
    const hasUnreadDone = s.unreadDoneCount > 0;

    const signalCount = (hasWorking ? 1 : 0) + (hasNeeds ? 1 : 0) + (hasUnreadDone ? 1 : 0) + (showQuotaWarn ? 1 : 0);
    el.shell.classList.toggle('state-idle', signalCount === 0);
    el.shell.classList.toggle('has-signal', signalCount >= 1);
    el.shell.classList.toggle('has-dual-signal', signalCount >= 2);

    el.compactIdleDot.hidden = hasWorking;
    el.compactWorkingPill.hidden = !hasWorking;
    el.compactWorkingCount.textContent = String(s.workingCount);

    el.compactNeedsPill.hidden = !hasNeeds;
    el.compactNeedsCount.textContent = String(s.needsYouCount);

    el.compactDonePill.hidden = !hasUnreadDone;
    el.compactDoneCount.textContent = String(s.unreadDoneCount);

    el.compactQuotaWarn.hidden = !showQuotaWarn;
    if (showQuotaWarn && maxMeter) {
      el.compactQuotaArc.setAttribute('stroke-dasharray', RING_C.toFixed(2));
      el.compactQuotaArc.setAttribute('stroke-dashoffset', (RING_C * (1 - maxMeter.usedPercent / 100)).toFixed(2));
      el.compactQuotaArc.classList.toggle('level-critical', maxMeter.usedPercent >= 95);
      el.compactQuotaWarn.title = `${maxMeter.name} 已用 ${maxMeter.usedPercent}%（剩余 ${maxMeter.remainingPercent}%）`;
    }

    el.compactMutedGlyph.hidden = !(s.muted && !hasNeeds && !hasUnreadDone && !showQuotaWarn);
  }

  function restartToastCountdown(durationMs) {
    const bar = el.toastProgressBar;
    if (!bar) return;
    bar.classList.remove('is-counting');
    bar.style.animationDuration = '';
    if (!durationMs || durationMs <= 0) return;
    void bar.offsetWidth;
    bar.style.animationDuration = `${durationMs}ms`;
    bar.classList.add('is-counting');
  }

  function renderToast(s) {
    const t = s.toast || {
      id: 'toast-fallback', botName: 'Orca', node: '', summary: '等待确认当前操作',
      kind: 'needs', isDemo: s.demoActive, approveLabel: '批准', dismissLabel: '稍后', durationMs: 9000
    };
    el.toastHalo.className = 'toast-halo';
    if (t.kind === 'info' || t.kind === 'working') el.toastHalo.classList.add('kind-info');
    else if (t.kind === 'alert' || t.kind === 'error') el.toastHalo.classList.add('kind-alert');

    el.toastMonogram.textContent = (String(t.botName || 'O').trim().charAt(0) || 'O').toUpperCase();
    el.toastBot.textContent = t.botName;
    el.toastNode.hidden = !t.node;
    if (t.node) el.toastNode.textContent = t.node;
    el.toastKindBadge.hidden = !(t.isDemo || s.demoActive);
    el.toastKindBadge.textContent = '演练';
    el.toastSummary.textContent = t.summary;
    el.toastApproveLabel.textContent = t.approveLabel;
    el.toastDismissLabel.textContent = t.dismissLabel;

    if (runtime.mode === 'toast') restartToastCountdown(t.durationMs);
  }

  function renderUsageMeters(meters) {
    const sig = meters.map((m) => `${m.id}:${m.name}:${m.usedPercent}:${m.displayText}`).join('|');
    if (sig === runtime.sigs.usage) return;
    runtime.sigs.usage = sig;

    el.usageStrip.textContent = '';
    const frag = document.createDocumentFragment();
    for (const m of meters) {
      const cls = `quota-pill${m.usedPercent >= 95 ? ' level-critical' : m.usedPercent >= 80 ? ' level-warn' : ''}`;
      const tip = [m.name, `已用 ${m.usedPercent}%`, `剩余 ${m.remainingPercent}%`, m.windowLabel ? `窗口 ${m.windowLabel}` : ''].filter(Boolean).join(' · ');
      frag.appendChild(
        h('div', { className: cls, role: 'listitem', title: tip },
          microRingSvg(m.usedPercent, 10),
          h('span', { className: 'quota-name', text: m.name }),
          h('span', { className: 'quota-val mono-num', text: m.displayText })
        )
      );
    }
    el.usageStrip.appendChild(frag);
  }

  function buildNeedsCardElement(item, isStale) {
    const bucket = isStale ? 'stale' : 'needs';
    const reasonTag = isStale && item.staleReason
      ? h('span', {
          className: `stale-reason-tag${item.staleReason === '超 24h' ? ' reason-age' : ''}`,
          text: item.staleReason
        })
      : null;

    const ageStr = isStale ? formatRelativeAge(item.updatedAt) : '';
    const tags = h('div', { className: 'needs-card-tags' },
      reasonTag,
      item.botName && h('span', { className: 'node-tag', text: item.botName }),
      !isStale && item.node && h('span', { className: 'node-tag', text: item.node }),
      ageStr && h('span', { className: 'completed-age mono-num', text: ageStr })
    );

    const quickRow = h('div', { className: 'needs-quick-row' });
    if (!isStale && item.options.length > 0) {
      item.options.slice(0, 2).forEach((opt, idx) => {
        quickRow.appendChild(
          h('button', {
            type: 'button',
            className: 'option-chip',
            title: opt.label,
            'data-row-action': 'openOption',
            'data-bucket': bucket,
            'data-item-id': item.id,
            'data-opt-idx': String(idx)
          }, h('span', { className: 'option-chip-label', text: opt.label }))
        );
      });
    }

    const doneBtn = h('button', {
      type: 'button',
      className: 'resolve-done-btn',
      title: '同步关闭 Orca 原生待办卡',
      'data-row-action': 'completeItem',
      'data-bucket': bucket,
      'data-item-id': item.id
    }, checkSvg(10), h('span', { text: '完结' }));

    const ignoreBtn = h('button', {
      type: 'button',
      className: 'resolve-ignore-btn',
      title: '仅在灵动岛隐藏，保留 Orca 原卡',
      'aria-label': '仅在灵动岛隐藏，保留 Orca 原卡',
      'data-row-action': 'ignoreItem',
      'data-bucket': bucket,
      'data-item-id': item.id
    }, closeSvg(10));

    const portalBtn = h('button', {
      type: 'button',
      className: 'portal-btn',
      'data-row-action': 'openNeedsYou',
      'data-bucket': bucket,
      'data-item-id': item.id
    }, arrowUpRightSvg(10), h('span', { text: '直达' }));

    const actionCluster = h('div', { className: 'card-action-cluster' }, doneBtn, ignoreBtn, portalBtn);

    return h('article', { className: `needs-card${isStale ? ' is-stale' : ''}` },
      h('div', { className: 'needs-card-top' },
        h('div', { className: 'needs-card-title', text: item.title, title: item.title }),
        tags
      ),
      item.summary && h('p', { className: 'needs-card-summary', text: item.summary }),
      h('div', { className: 'needs-card-footer' }, quickRow, actionCluster)
    );
  }

  function renderNeedsList(items) {
    runtime.lookup.needs.clear();
    for (const item of items) runtime.lookup.needs.set(item.id, item);

    el.sectionNeeds.hidden = items.length === 0;
    el.sectionNeedsCount.textContent = String(items.length);

    const sig = items.map((i) => `${i.id}:${i.number}:${i.title}:${i.summary}:${i.botName}:${i.options.length}`).join('|');
    if (sig === runtime.sigs.needs) return;
    runtime.sigs.needs = sig;

    el.needsList.textContent = '';
    if (!items.length) return;
    const frag = document.createDocumentFragment();
    for (const item of items) frag.appendChild(buildNeedsCardElement(item, false));
    el.needsList.appendChild(frag);
  }

  function renderSessionsList(sessions) {
    runtime.lookup.sessions.clear();
    for (const s of sessions) runtime.lookup.sessions.set(s.id, s);

    el.sectionSessions.hidden = sessions.length === 0;
    el.sectionSessionsCount.textContent = String(sessions.length);

    const sig = sessions.map((s) => `${s.id}:${s.name}:${s.entityKind}:${s.sessionCount}:${s.node}:${s.summary}:${s.tool}`).join('|');
    if (sig === runtime.sigs.sessions) return;
    runtime.sigs.sessions = sig;

    el.sessionsList.textContent = '';
    if (!sessions.length) return;

    const frag = document.createDocumentFragment();
    for (const s of sessions) {
      const toolBadge = s.tool
        ? h('span', { className: 'tool-badge' }, h('span', { className: 'tool-badge-dot', 'aria-hidden': 'true' }), s.tool)
        : null;
      const jumpBtn = h('button', {
        type: 'button',
        className: 'session-jump-btn',
        title: '直达会话',
        'aria-label': `直达会话 ${s.name}`,
        'data-row-action': 'openSession',
        'data-bucket': 'sessions',
        'data-item-id': s.id
      }, arrowUpRightSvg(11));

      frag.appendChild(
        h('div', { className: 'session-row' },
          h('div', { className: 'session-main' },
            h('span', { className: 'session-live-dot', 'aria-hidden': 'true' }),
            h('div', { className: 'session-text' },
              h('span', { className: 'session-name', text: s.name, title: s.name }),
              s.entityKind === 'group' && h('span', { className: 'group-tag', text: '群组' }),
              s.node && h('span', { className: 'node-tag', text: s.node }),
              s.summary && h('span', { className: 'session-sub', text: s.summary, title: s.summary })
            )
          ),
          h('div', { className: 'session-right' }, toolBadge, jumpBtn)
        )
      );
    }
    el.sessionsList.appendChild(frag);
  }

  function renderCompletedList(items, unreadCount) {
    runtime.lookup.completed.clear();
    for (const c of items) runtime.lookup.completed.set(c.id, c);

    el.sectionCompleted.hidden = items.length === 0;
    el.sectionCompletedCount.textContent = String(items.length);
    el.btnMarkAllSeen.hidden = unreadCount <= 0;

    const sig = items.map((c) => `${c.id}:${c.isUnread ? 1 : 0}:${c.botName}:${c.entityKind}:${c.node}:${c.summary}:${formatRelativeAge(c.completedAt)}`).join('|');
    if (sig === runtime.sigs.completed) return;
    runtime.sigs.completed = sig;

    el.completedList.textContent = '';
    if (!items.length) return;

    const frag = document.createDocumentFragment();
    for (const item of items) {
      const age = formatRelativeAge(item.completedAt);
      const primaryTitle = item.botName || item.title;
      const summaryText =
        item.number && item.summary && !item.summary.includes(`#${item.number}`)
          ? `#${item.number} · ${item.summary}`
          : (item.summary || (item.number ? `#${item.number} · ${item.title}` : item.title));
      const jumpBtn = h('button', {
        type: 'button',
        className: 'portal-btn',
        'data-row-action': 'openCompleted',
        'data-bucket': 'completed',
        'data-item-id': item.id
      }, arrowUpRightSvg(10), h('span', { text: '直达' }));

      frag.appendChild(
        h('article', { className: `completed-card${item.isUnread ? ' is-unread' : ''}` },
          h('div', { className: 'completed-body' },
            h('div', { className: 'completed-top' },
              h('span', { className: 'completed-title', text: primaryTitle, title: primaryTitle }),
              item.entityKind === 'group' && h('span', { className: 'group-tag', text: '群组' }),
              item.node && item.node !== '本机' && h('span', { className: 'node-tag', text: item.node }),
              age && h('span', { className: 'completed-age mono-num', text: age })
            ),
            summaryText && h('div', { className: 'completed-summary', text: summaryText, title: summaryText })
          ),
          jumpBtn
        )
      );
    }
    el.completedList.appendChild(frag);
  }

  function renderStaleDrawer(items, totalCount, progressText) {
    runtime.lookup.stale.clear();
    for (const item of items) runtime.lookup.stale.set(item.id, item);

    const count = Math.max(totalCount, items.length);
    el.sectionStale.hidden = count === 0;
    if (count === 0) {
      runtime.staleOpen = false;
      runtime.staleConfirmOpen = false;
      runtime.sigs.stale = '';
      return;
    }

    el.staleSummaryText.textContent = `已自动收拢 ${count} 条已翻篇 / 超 24h 历史待办`;
    el.btnStaleBatchDone.textContent = `同步完结全部 ${count} 条原卡`;

    el.staleBarDefault.hidden = runtime.staleConfirmOpen;
    el.staleBarConfirm.hidden = !runtime.staleConfirmOpen;

    el.staleProgressBar.hidden = !progressText;
    if (progressText) el.staleProgressBar.textContent = progressText;

    el.btnStaleToggle.setAttribute('aria-expanded', String(runtime.staleOpen));
    el.sectionStale.classList.toggle('is-open', runtime.staleOpen);
    el.staleList.hidden = !runtime.staleOpen;

    if (!runtime.staleOpen) {
      if (runtime.sigs.stale !== 'closed') {
        runtime.sigs.stale = 'closed';
        el.staleList.textContent = '';
      }
      return;
    }

    const sig = 'open:' + items.map((i) => `${i.id}:${i.number}:${i.staleReason || ''}:${formatRelativeAge(i.updatedAt)}`).join('|');
    if (sig === runtime.sigs.stale) return;
    runtime.sigs.stale = sig;

    el.staleList.textContent = '';
    const frag = document.createDocumentFragment();
    for (const item of items) frag.appendChild(buildNeedsCardElement(item, true));
    el.staleList.appendChild(frag);
  }

  function renderThemeControls(themePref, effectiveTheme) {
    el.shell.setAttribute('data-theme', effectiveTheme);

    // Top-right micro icon button (use attribute helper because SVGElement lacks .hidden in WebKit)
    setHidden(el.iconThemeAuto, themePref !== 'auto');
    setHidden(el.iconThemeDark, themePref !== 'dark');
    setHidden(el.iconThemeLight, themePref !== 'light');

    // Bottom skin capsule (always synced bidirectionally)
    if (el.btnBottomTheme) {
      setHidden(el.iconBThemeAuto, themePref !== 'auto');
      setHidden(el.iconBThemeDark, themePref !== 'dark');
      setHidden(el.iconBThemeLight, themePref !== 'light');
      el.bottomThemeLabel.textContent = themePref === 'light' ? '宣纸' : themePref === 'dark' ? '深海' : '跟随';
      el.btnBottomTheme.classList.toggle('is-manual', themePref !== 'auto');
    }

    const label =
      themePref === 'auto'
        ? `外观：跟随外观（当前${effectiveTheme === 'light' ? '宣纸白' : '深海夜 OLED'}）`
        : themePref === 'light'
          ? '外观：宣纸白（手动）'
          : '外观：深海夜 OLED（手动）';
    el.btnTheme.title = `${label} · 点击切换`;
    el.btnTheme.setAttribute('aria-label', label);
    if (el.btnBottomTheme) {
      el.btnBottomTheme.title = `${label} · 点击切换（跟随 / 宣纸 / 深海）`;
      el.btnBottomTheme.setAttribute('aria-label', label);
    }
  }

  function renderExpanded(s) {
    renderThemeControls(s.themePref, s.effectiveTheme);
    el.headerStatusDot.className = 'header-status-dot' + (s.needsYouCount > 0 ? ' status-needs' : s.workingCount > 0 ? ' status-working' : '');
    renderUsageMeters(s.usageMeters);

    const bm = s.bridgeMode.toLowerCase();
    if (bm === 'offline' || bm === 'disconnected') {
      el.bridgeBadge.textContent = '离线';
      el.bridgeBadge.className = 'bridge-badge is-offline';
      el.bridgeBadge.hidden = false;
    } else if (bm === 'demo' || s.demoActive) {
      el.bridgeBadge.textContent = '演练';
      el.bridgeBadge.className = 'bridge-badge is-demo';
      el.bridgeBadge.hidden = false;
    } else {
      el.bridgeBadge.hidden = true;
    }

    el.btnDemo.classList.toggle('is-demo-active', s.demoActive);
    el.btnMute.classList.toggle('is-muted', s.muted);
    el.btnMute.setAttribute('aria-pressed', String(s.muted));
    setHidden(el.iconSoundOn, s.muted);
    setHidden(el.iconSoundOff, !s.muted);
    el.btnPin.classList.toggle('is-active', s.pinned);
    el.btnPin.setAttribute('aria-pressed', String(s.pinned));

    renderSessionsList(s.activeSessions);
    renderNeedsList(s.needsYouItems);
    renderCompletedList(s.recentCompleted, s.unreadDoneCount);
    renderStaleDrawer(s.staleNeedsYouItems, s.staleNeedsYouCount, s.batchProgressText);

    const isAllEmpty =
      s.activeSessions.length === 0 &&
      s.needsYouItems.length === 0 &&
      s.recentCompleted.length === 0 &&
      s.staleNeedsYouItems.length === 0;
    el.sectionEmpty.hidden = !isAllEmpty;

    for (const btn of el.packButtons) {
      const selected = btn.getAttribute('data-pack') === s.soundPack;
      btn.classList.toggle('is-selected', selected);
      btn.setAttribute('aria-checked', String(selected));
    }

    el.btnRain.classList.toggle('is-active', s.rainAmbient);
    el.btnRain.setAttribute('aria-pressed', String(s.rainAmbient));

    const pct = Math.round(s.volume * 100);
    el.volumeSlider.value = String(pct);
    el.volumeSlider.disabled = s.muted;
    el.volumeSlider.style.setProperty('--vol-pct', `${pct}%`);
    el.volumeValue.textContent = s.muted ? '0%' : `${pct}%`;
  }

  function setMixerOpen(open) {
    runtime.mixerOpen = Boolean(open);
    el.shell.classList.toggle('mixer-open', runtime.mixerOpen);
    el.btnMixerToggle.setAttribute('aria-expanded', String(runtime.mixerOpen));
    el.mixerDrawer.setAttribute('aria-hidden', String(!runtime.mixerOpen));
    trackTransitionHitRect(360);
  }

  function applyModeClasses() {
    const m = runtime.mode;
    el.shell.classList.remove('mode-compact', 'mode-toast', 'mode-expanded');
    el.shell.classList.add(`mode-${m}`);
    el.shell.setAttribute('data-mode', m);
    if (m !== 'expanded') {
      if (runtime.mixerOpen) setMixerOpen(false);
      runtime.staleConfirmOpen = false;
    }
    el.viewCompact.hidden = m !== 'compact';
    el.viewToast.hidden = m !== 'toast';
    el.viewExpanded.hidden = m !== 'expanded';
    el.compactTrigger.setAttribute('aria-expanded', String(m === 'expanded'));
    if (m === 'toast') renderToast(runtime.state);
  }

  /* ---- Render Entry Point (With Pointer-Press Click-Safety Deferral) ---- */
  function commitStateRender(nextState) {
    runtime.state = normalizeState(nextState);
    renderCompact(runtime.state);
    renderToast(runtime.state);
    renderExpanded(runtime.state);
    trackTransitionHitRect(380);
  }

  function renderIslandState(nextState) {
    if (runtime.pointerDown) {
      runtime.deferredState = nextState;
      return;
    }
    commitStateRender(nextState);
  }

  function releasePointerLock() {
    clearTimeout(runtime.pointerUnlockTimer);
    if (!runtime.pointerDown) return;
    runtime.pointerDown = false;
    if (runtime.deferredState) {
      const pending = runtime.deferredState;
      runtime.deferredState = null;
      setTimeout(() => commitStateRender(pending), 0);
    }
  }

  function setIslandMode(mode) {
    const target = VALID_MODES.includes(mode) ? mode : 'compact';
    if (runtime.mode === target) { measureAndReportHitRect(false); return; }
    runtime.mode = target;
    applyModeClasses();
    trackTransitionHitRect(420);
  }

  window.renderIslandState = renderIslandState;
  window.setIslandMode = setIslandMode;
  window.measureIslandHitRect = () => measureAndReportHitRect(true);

  /* ---- Tactile Jump Feedback + Delegated List Action Handler ---- */
  function flashJumpFeedback(btn) {
    if (!btn) return false;
    if (btn.dataset.jumpBusy === '1') return false;
    btn.dataset.jumpBusy = '1';
    btn.classList.add('is-jumping');
    setTimeout(() => {
      btn.classList.remove('is-jumping');
      delete btn.dataset.jumpBusy;
    }, 260);
    return true;
  }

  function handleDelegatedListClick(ev) {
    const btn = ev.target && ev.target.closest ? ev.target.closest('[data-row-action]') : null;
    if (!btn) return;
    const action = btn.getAttribute('data-row-action');
    const bucket = btn.getAttribute('data-bucket') || '';
    const itemId = btn.getAttribute('data-item-id') || '';
    const map = runtime.lookup[bucket];
    const record = map ? map.get(itemId) : null;
    if (!record) return;

    if (action === 'openSession') {
      if (!flashJumpFeedback(btn)) return;
      emitAction('openSession', { id: record.id, session: record.raw });
    } else if (action === 'openNeedsYou') {
      if (!flashJumpFeedback(btn)) return;
      emitAction('openNeedsYou', { id: record.id, number: record.number, item: record.raw });
    } else if (action === 'openOption') {
      if (!flashJumpFeedback(btn)) return;
      const idx = Number(btn.getAttribute('data-opt-idx'));
      const opt = Number.isFinite(idx) && record.options ? record.options[idx] : null;
      emitAction('openNeedsYou', {
        id: record.id,
        number: record.number,
        option: opt ? opt.value : undefined,
        optionLabel: opt ? opt.label : undefined,
        item: record.raw
      });
    } else if (action === 'completeItem') {
      emitAction('completeItem', { id: record.id, uid: record.uid, number: record.number, item: record.raw });
    } else if (action === 'ignoreItem') {
      emitAction('ignoreItem', { id: record.id, uid: record.uid, number: record.number, item: record.raw });
    } else if (action === 'openCompleted') {
      if (!flashJumpFeedback(btn)) return;
      emitAction('openCompleted', { id: record.id, item: record.raw });
    }
  }

  function cycleThemePref() {
    const order = ['auto', 'light', 'dark'];
    const cur = runtime.state ? runtime.state.themePref : 'auto';
    const nextPref = order[(order.indexOf(cur) + 1) % order.length];

    // Apply immediately with anti-bounce lock so ~2s snapshots cannot revert the user's click
    runtime.localThemePref = nextPref;
    runtime.localThemeLockUntil = performance.now() + 2600;
    if (runtime.state) {
      runtime.state.themePref = nextPref;
      runtime.state.effectiveTheme = resolveLocalEffectiveTheme(nextPref, runtime.state.hostTheme, runtime.state.effectiveTheme);
      renderThemeControls(runtime.state.themePref, runtime.state.effectiveTheme);
    }
    emitAction('setThemePref', { themePref: nextPref });
  }

  /* ---- Interactions ---- */
  function bindEvents() {
    // Pointer-press deferral guard prevents periodic redraws from swallowing clicks mid-press
    el.body.addEventListener('pointerdown', (ev) => {
      if (ev.target && ev.target.closest && ev.target.closest('button, input, [data-row-action]')) {
        runtime.pointerDown = true;
        clearTimeout(runtime.pointerUnlockTimer);
        runtime.pointerUnlockTimer = setTimeout(releasePointerLock, 600);
      }
    }, true);
    window.addEventListener('pointerup', releasePointerLock, true);
    window.addEventListener('pointercancel', releasePointerLock, true);
    window.addEventListener('blur', releasePointerLock);

    // Right-click anywhere on the Island pops the native macOS control menu
    el.body.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      emitAction('showContextMenu', {});
    });

    // Static delegated click listeners on stream & stale drawer (zero lost listeners)
    el.triageStream.addEventListener('click', handleDelegatedListClick);
    el.staleList.addEventListener('click', handleDelegatedListClick);

    el.compactTrigger.addEventListener('click', () => {
      emitAction('toggleExpand', { expanded: true });
      if (!hasNativeBridge()) setIslandMode('expanded');
    });

    el.btnCollapse.addEventListener('click', () => {
      emitAction('toggleExpand', { expanded: false });
      if (!hasNativeBridge()) setIslandMode('compact');
    });

    el.btnTheme.addEventListener('click', cycleThemePref);
    if (el.btnBottomTheme) {
      el.btnBottomTheme.addEventListener('click', cycleThemePref);
    }

    el.btnDemo.addEventListener('click', () => {
      emitAction('triggerDemo', {});
      if (!hasNativeBridge()) {
        runtime.state.demoActive = true;
        runtime.state.toast = normalizeToast({
          id: 'demo-toast', botName: 'Release Bot', node: 'Local',
          summary: '是否执行 v1.0.0 正式版打包校验并推送更新清单？',
          kind: 'needs', isDemo: true, durationMs: 8500
        });
        commitStateRender(runtime.state);
        setIslandMode('toast');
      }
    });

    el.btnMute.addEventListener('click', () => {
      const muted = !runtime.state.muted;
      emitAction('toggleMute', { muted });
      if (!hasNativeBridge()) { runtime.state.muted = muted; commitStateRender(runtime.state); }
    });

    el.btnPin.addEventListener('click', () => {
      const pinned = !runtime.state.pinned;
      emitAction('togglePin', { pinned });
      if (!hasNativeBridge()) { runtime.state.pinned = pinned; commitStateRender(runtime.state); }
    });

    el.btnMarkAllSeen.addEventListener('click', () => {
      emitAction('markCompletedSeen', {});
      if (!hasNativeBridge()) {
        runtime.state.unreadDoneCount = 0;
        runtime.state.recentCompleted.forEach((c) => { c.isUnread = false; });
        commitStateRender(runtime.state);
      }
    });

    el.btnStaleToggle.addEventListener('click', () => {
      runtime.staleOpen = !runtime.staleOpen;
      renderStaleDrawer(runtime.state.staleNeedsYouItems, runtime.state.staleNeedsYouCount, runtime.state.batchProgressText);
      trackTransitionHitRect(280);
    });

    el.btnStaleClean.addEventListener('click', () => {
      runtime.staleConfirmOpen = true;
      renderStaleDrawer(runtime.state.staleNeedsYouItems, runtime.state.staleNeedsYouCount, runtime.state.batchProgressText);
      trackTransitionHitRect(240);
    });

    el.btnStaleBatchCancel.addEventListener('click', () => {
      runtime.staleConfirmOpen = false;
      renderStaleDrawer(runtime.state.staleNeedsYouItems, runtime.state.staleNeedsYouCount, runtime.state.batchProgressText);
      trackTransitionHitRect(240);
    });

    el.btnStaleBatchDone.addEventListener('click', () => {
      runtime.staleConfirmOpen = false;
      emitAction('batchResolveStale', { mode: 'done' });
    });

    el.btnStaleBatchIgnore.addEventListener('click', () => {
      runtime.staleConfirmOpen = false;
      emitAction('batchResolveStale', { mode: 'ignore' });
    });

    el.btnToastApprove.addEventListener('click', () => {
      const t = runtime.state.toast;
      emitAction('approveToast', { id: t ? t.id : null, toast: t ? t.raw : null });
      if (!hasNativeBridge()) { runtime.state.demoActive = false; setIslandMode('compact'); }
    });

    el.btnToastDismiss.addEventListener('click', () => {
      const t = runtime.state.toast;
      emitAction('dismissToast', { id: t ? t.id : null, toast: t ? t.raw : null });
      if (!hasNativeBridge()) { runtime.state.demoActive = false; setIslandMode('compact'); }
    });

    for (const btn of el.packButtons) {
      btn.addEventListener('click', () => {
        const pack = btn.getAttribute('data-pack');
        emitAction('selectPack', { pack });
        if (!hasNativeBridge()) { runtime.state.soundPack = normalizePack(pack); commitStateRender(runtime.state); }
      });
    }

    el.btnRain.addEventListener('click', () => {
      const rainAmbient = !runtime.state.rainAmbient;
      emitAction('toggleRain', { rainAmbient });
      if (!hasNativeBridge()) { runtime.state.rainAmbient = rainAmbient; commitStateRender(runtime.state); }
    });

    el.btnMixerToggle.addEventListener('click', () => setMixerOpen(!runtime.mixerOpen));

    for (const btn of el.cueButtons) {
      btn.addEventListener('click', () => {
        const cue = btn.getAttribute('data-cue');
        btn.classList.add('is-playing');
        setTimeout(() => btn.classList.remove('is-playing'), 320);
        emitAction('previewCue', { cue, pack: runtime.state.soundPack });
      });
    }

    el.volumeSlider.addEventListener('input', (ev) => {
      const percent = clampPct(ev.target.value);
      const volume = Number((percent / 100).toFixed(2));
      el.volumeSlider.style.setProperty('--vol-pct', `${percent}%`);
      el.volumeValue.textContent = `${percent}%`;
      runtime.state.volume = volume;
      emitAction('setVolume', { volume, percent });
    });

    document.addEventListener('keydown', (ev) => {
      if (ev.altKey && (ev.code === 'KeyY' || ev.key.toLowerCase() === 'y') && runtime.mode === 'toast') {
        ev.preventDefault(); el.btnToastApprove.click();
      } else if (ev.altKey && (ev.code === 'KeyN' || ev.key.toLowerCase() === 'n') && runtime.mode === 'toast') {
        ev.preventDefault(); el.btnToastDismiss.click();
      } else if (ev.key === 'Escape' && runtime.mode === 'expanded' && !runtime.state.pinned) {
        ev.preventDefault(); el.btnCollapse.click();
      }
    });

    el.body.addEventListener('transitionend', () => measureAndReportHitRect(false));
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(() => measureAndReportHitRect(false));
      ro.observe(el.shell);
      ro.observe(el.body);
    }
    window.addEventListener('resize', () => measureAndReportHitRect(true));
  }

  function init() {
    runtime.state = normalizeState({});
    bindEvents();
    applyModeClasses();
    commitStateRender(runtime.state);
    requestAnimationFrame(() => measureAndReportHitRect(true));
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
