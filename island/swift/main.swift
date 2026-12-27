import AppKit
import CoreGraphics
import Foundation
import WebKit

// MARK: - Single-Instance & Control Notification

let kIslandAppBundleId = "com.local.orca-island-copilot"
let kIslandControlNotification = Notification.Name("com.local.orca-island-copilot.control")
let kRuntimeStatusURL = FileManager.default.homeDirectoryForCurrentUser
    .appendingPathComponent("Library/Application Support/OrcaIsland/runtime-status.json")

// MARK: - Custom URL Scheme Handler (Zero-network local Web UI)

final class IslandSchemeHandler: NSObject, WKURLSchemeHandler {
    private let webRoot: URL

    init(webRoot: URL) {
        self.webRoot = webRoot.standardizedFileURL
        super.init()
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url else {
            urlSchemeTask.didFailWithError(NSError(domain: "IslandScheme", code: 400))
            return
        }
        var rel = url.path
        if rel.isEmpty || rel == "/" { rel = "/index.html" }
        while rel.hasPrefix("/") { rel.removeFirst() }
        let fileURL = webRoot.appendingPathComponent(rel).standardizedFileURL
        guard fileURL.path.hasPrefix(webRoot.path),
              let data = try? Data(contentsOf: fileURL) else {
            urlSchemeTask.didFailWithError(NSError(domain: "IslandScheme", code: 404))
            return
        }
        let mime: String
        let encoding: String?
        switch fileURL.pathExtension.lowercased() {
        case "html": mime = "text/html"; encoding = "utf-8"
        case "css": mime = "text/css"; encoding = "utf-8"
        case "js", "mjs": mime = "application/javascript"; encoding = "utf-8"
        case "json": mime = "application/json"; encoding = "utf-8"
        case "svg": mime = "image/svg+xml"; encoding = "utf-8"
        case "png": mime = "image/png"; encoding = nil
        default: mime = "application/octet-stream"; encoding = nil
        }
        let resp = URLResponse(url: url, mimeType: mime, expectedContentLength: data.count, textEncodingName: encoding)
        urlSchemeTask.didReceive(resp)
        urlSchemeTask.didReceive(data)
        urlSchemeTask.didFinish()
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {}
}

// MARK: - Main Application Delegate

final class IslandAppDelegate: NSObject, NSApplicationDelegate, WKScriptMessageHandler, WKNavigationDelegate {
    private let defaults = UserDefaults.standard
    private let soundEngine = SoundEngine()
    private let collector = DualEngineCollector()
    private let hotkeys = IslandHotKeyManager()
    private let hoverMachine = IslandHoverStateMachine()

    private var panel: IslandPanel!
    private var webView: WKWebView!
    private var statusItem: NSStatusItem? = nil
    private var webReady = false
    private var lastJsError: String?
    private var jsEvalCount = 0
    private var refreshTimer: Timer?
    private var positionTimer: Timer?
    private var mousePollTimer: Timer?
    private var toastAutoHideTimer: Timer?
    private var markSeenTimer: Timer?
    private var globalMouseMonitor: Any?
    private var localMouseMonitor: Any?

    private var mode: IslandMode = .compact
    private var pinned: Bool = false
    private var hasNotch: Bool = false
    private var currentScreenId: String = ""
    private var currentTargetCenterX: CGFloat = 0
    private var currentAnchorOffsetX: CGFloat = 0
    private var lastRightIconsMinX: CGFloat?
    private var lastLeftMenuSafeMaxX: CGFloat = 0
    private var probedRightIconsMinXByScreen: [String: CGFloat] = [:]
    private var probedRightClusterWidth: CGFloat?
    private var menuBarProbeAttempts = 0
    private var probeInFlight = false
    private var measuredCompactWidth: CGFloat = IslandMode.compact.defaultHitSize.width
    private var activeHitRect: CGRect = defaultHitRect(for: .compact, stageSize: kIslandStageSize)
    private var hasCustomHitRectForMode: Bool = false

    private var activeToast: IslandNeedsYouCard?
    private var snoozedUids = Set<String>()
    private var previousNeedsYouUids = Set<String>()
    private var hasInitialPollCompleted = false
    private var batchProgressText: String?

    private var lastCollected = DualEngineCollector.CollectedRaw(
        nodes: [],
        bots: [],
        agents: [],
        needsYouCount: 0,
        needsYou: [],
        staleNeedsYou: [],
        ignoredCount: 0,
        recentCompleted: [],
        unreadDoneCount: 0,
        usageRings: [],
        totalAgentsSpawned: 0,
        quotaAlert: nil
    )
    private var lastSoundLabel: String?
    private var settings: IslandSettingsState
    private var themePref: String
    private var bridgeHostTheme: String?
    private var lastLocalThemeChangeAt: TimeInterval = 0

    // Menu references for checkmark syncing
    private var muteMenuItem: NSMenuItem?
    private var rainMenuItem: NSMenuItem?
    private var packMenuItems: [String: NSMenuItem] = [:]
    private var followMenuItems: [String: NSMenuItem] = [:]

    override init() {
        let pack = canonicalPackId(from: defaults.string(forKey: "island.voicePack") ?? "sanguo")
        let vol = defaults.object(forKey: "island.volume") != nil ? defaults.integer(forKey: "island.volume") : 65
        let cd = defaults.object(forKey: "island.cooldownSec") != nil ? defaults.integer(forKey: "island.cooldownSec") : 12
        let muted = defaults.bool(forKey: "island.muted")
        let rain = defaults.bool(forKey: "island.rainAmbient")
        let follow = defaults.string(forKey: "island.screenFollow") ?? "orca"
        self.settings = IslandSettingsState(
            voicePack: pack,
            volume: max(0, min(100, vol)),
            cooldownSec: max(0, min(120, cd)),
            muted: muted,
            rainAmbient: rain,
            screenFollow: follow
        )
        self.themePref = normalizeThemePref(defaults.string(forKey: "island.themePref"))
        super.init()
        if CommandLine.arguments.contains("--silent-test") {
            soundEngine.silentTestMode = true
        }
    }

    private func isSystemDarkAppearance() -> Bool {
        let match = NSApp.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua])
        return match == .darkAqua
    }

    private func currentEffectiveTheme() -> String {
        return resolveEffectiveTheme(
            themePref: themePref,
            systemIsDark: isSystemDarkAppearance(),
            hostTheme: bridgeHostTheme
        )
    }

    private func activateHostOrcaWindow() {
        if let pid = collector.hostOrcaPid,
           pid > 0,
           let app = NSRunningApplication(processIdentifier: pid_t(pid)),
           !app.isTerminated {
            app.activate()
            return
        }
        if let orca = NSWorkspace.shared.runningApplications.first(where: {
            $0.bundleIdentifier == "com.stablyai.orca" && !$0.isTerminated
        }) {
            orca.activate()
        }
    }

    private func performDeterministicJump(
        params: [String: Any],
        fallbackBotName: String = "",
        fallbackChatId: String = "",
        fallbackHost: String = "local"
    ) {
        activateHostOrcaWindow()
        if !pinned && mode == .expanded {
            setMode(.compact, toast: nil, reason: "jump", triggeredByHover: false)
        }
        if collector.bridgeConnected {
            collector.jumpViaBridge(params) { [weak self] ok in
                guard let self else { return }
                if !ok && !fallbackChatId.isEmpty && !fallbackBotName.isEmpty {
                    self.collector.jumpToBotChat(botName: fallbackBotName, chatId: fallbackChatId, host: fallbackHost)
                }
                self.activateHostOrcaWindow()
            }
        } else if !fallbackChatId.isEmpty && !fallbackBotName.isEmpty {
            collector.jumpToBotChat(botName: fallbackBotName, chatId: fallbackChatId, host: fallbackHost)
        }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        setupMenuBar()
        setupPanel()
        setupHotKeys()
        setupMouseTracking()
        setupControlListener()
        setupAppearanceListener()
        wireBridgeCallbacks()

        // Initial placement at CG Y = 0 BEFORE loading WebView so WebKit never enters occluded/suspended state
        repositionPanel(animated: false, force: true)
        panel.orderFrontRegardless()
        loadIslandWebUI()
        evaluateMouseInteraction()
        triggerRefresh()

        DispatchQueue.main.asyncAfter(deadline: .now() + 0.45) { [weak self] in
            self?.repositionPanel(animated: false, force: true)
        }

        applyLaunchArguments(CommandLine.arguments)

        refreshTimer = Timer.scheduledTimer(withTimeInterval: 8.0, repeats: true) { [weak self] _ in
            self?.triggerRefresh()
        }
        positionTimer = Timer.scheduledTimer(withTimeInterval: 2.0, repeats: true) { [weak self] _ in
            self?.repositionPanel(animated: true, force: false)
        }
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(screensChanged),
            name: NSApplication.didChangeScreenParametersNotification,
            object: nil
        )
    }

    func applicationWillTerminate(_ notification: Notification) {
        hotkeys.stop()
        refreshTimer?.invalidate()
        positionTimer?.invalidate()
        mousePollTimer?.invalidate()
        toastAutoHideTimer?.invalidate()
        markSeenTimer?.invalidate()
        if let m = globalMouseMonitor { NSEvent.removeMonitor(m); globalMouseMonitor = nil }
        if let m = localMouseMonitor { NSEvent.removeMonitor(m); localMouseMonitor = nil }
    }

    private func setupAppearanceListener() {
        DistributedNotificationCenter.default().addObserver(
            self,
            selector: #selector(systemAppearanceChanged),
            name: Notification.Name("AppleInterfaceThemeChangedNotification"),
            object: nil
        )
    }

    @objc private func systemAppearanceChanged() {
        DispatchQueue.main.async { [weak self] in
            self?.pushSnapshotToWeb()
            self?.writeRuntimeStatusFile()
        }
    }

    // MARK: - Menu Bar Zero-Crowding Probe (No Persistent NSStatusItem)

    private func setupMenuBar() {
        // Intentionally do NOT register a persistent NSStatusItem so the Island occupies
        // 0px of the user's right-side menu bar icons. Full menu is available via right-click
        // on the Island, the Orca bottom status bar, or ⌥⇧I.
        statusItem = nil
    }

    private func scheduleAsyncMenuBarProbeIfNeeded() {
        guard !probeInFlight, probedRightClusterWidth == nil, menuBarProbeAttempts < 3 else { return }
        probeInFlight = true
        menuBarProbeAttempts += 1
        // Ephemeral 1pt probe lives ~180ms on the real AppKit RunLoop to read the exact left edge
        // of the right-side menu bar cluster on macOS 27+, then immediately removes itself (0px steady-state footprint).
        let probe = NSStatusBar.system.statusItem(withLength: 1)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.18) { [weak self] in
            let probedRect = probe.button?.window?.frame ?? .zero
            let probeScreen = probe.button?.window?.screen
            NSStatusBar.system.removeStatusItem(probe)
            guard let self else { return }
            self.probeInFlight = false

            if probedRect.width > 0, let pScreen = probeScreen {
                let pId = (pScreen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.stringValue ?? ""
                let minValidX = pScreen.frame.minX + kDefaultLeftMenuSafeWidth
                if probedRect.minX >= minValidX,
                   probedRect.maxX <= pScreen.frame.maxX + 4,
                   abs(probedRect.maxY - pScreen.frame.maxY) <= 8 {
                    if !pId.isEmpty {
                        self.probedRightIconsMinXByScreen[pId] = probedRect.minX
                    }
                    let clusterW = pScreen.frame.maxX - probedRect.minX
                    if clusterW > 40 && clusterW < pScreen.frame.width * 0.72 {
                        self.probedRightClusterWidth = clusterW
                    }
                    self.repositionPanel(animated: false, force: true)
                    return
                }
            }
            if self.menuBarProbeAttempts < 3 {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [weak self] in
                    self?.scheduleAsyncMenuBarProbeIfNeeded()
                }
            }
        }
    }

    private func probeRightIconsMinXIfNeeded(for screen: ScreenDescriptor) -> CGFloat? {
        guard screen.safeAreaTop <= 0 else { return nil }
        if let cached = probedRightIconsMinXByScreen[screen.id] {
            return cached
        }
        scheduleAsyncMenuBarProbeIfNeeded()
        if let clusterW = probedRightClusterWidth {
            let estimated = screen.frame.maxX - min(clusterW, screen.frame.width * 0.45)
            let floorX = screen.frame.minX + kDefaultLeftMenuSafeWidth + 160
            return max(floorX, floor(estimated))
        }
        return nil
    }

    private func buildContextMenu() -> NSMenu {
        let menu = NSMenu()
        let toggleItem = NSMenuItem(
            title: mode == .expanded ? "收起灵动岛 (⌥⇧I)" : "展开灵动岛抽屉 (⌥⇧I)",
            action: #selector(menuToggleDrawer),
            keyEquivalent: ""
        )
        toggleItem.target = self
        menu.addItem(toggleItem)

        let pinItem = NSMenuItem(
            title: pinned ? "取消固定展开态" : "固定展开态（离开不自动收起）",
            action: #selector(menuTogglePin),
            keyEquivalent: ""
        )
        pinItem.target = self
        pinItem.state = pinned ? .on : .off
        menu.addItem(pinItem)

        let demoItem = NSMenuItem(title: "演练秒批审批气泡 (⌥Y / ⌥N)", action: #selector(menuTriggerDemoToast), keyEquivalent: "")
        demoItem.target = self
        menu.addItem(demoItem)
        menu.addItem(.separator())

        // Appearance theme submenu (跟随外观 / 深海夜 OLED / 宣纸白)
        let themeRoot = NSMenuItem(title: "展开面板外观主题", action: nil, keyEquivalent: "")
        let themeSub = NSMenu()
        for (key, label) in [
            ("auto", "跟随外观（当前：\(currentEffectiveTheme() == "light" ? "宣纸白" : "深海夜 OLED")）"),
            ("dark", "深海夜 OLED"),
            ("light", "宣纸白")
        ] {
            let item = NSMenuItem(title: label, action: #selector(menuSelectTheme(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = key
            item.state = themePref == key ? .on : .off
            themeSub.addItem(item)
        }
        themeRoot.submenu = themeSub
        menu.addItem(themeRoot)

        // Voice packs submenu
        let packRoot = NSMenuItem(title: "CESP 声效语音包", action: nil, keyEquivalent: "")
        let packSub = NSMenu()
        packMenuItems.removeAll()
        for p in soundEngine.packInfos {
            let item = NSMenuItem(title: p.displayName, action: #selector(menuSelectPack(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = p.id
            item.state = settings.voicePack == p.id ? .on : .off
            packSub.addItem(item)
            packMenuItems[p.id] = item
        }
        packSub.addItem(.separator())
        let importItem = NSMenuItem(title: "导入自定义 CESP 语音包...", action: #selector(menuImportPack), keyEquivalent: "")
        importItem.target = self
        packSub.addItem(importItem)
        packRoot.submenu = packSub
        menu.addItem(packRoot)

        let mute = NSMenuItem(title: "勿扰静音 (⌥⇧M)", action: #selector(menuToggleMute), keyEquivalent: "")
        mute.target = self
        mute.state = settings.muted ? .on : .off
        muteMenuItem = mute
        menu.addItem(mute)

        let rain = NSMenuItem(title: "深夜炉火细雨白噪音", action: #selector(menuToggleRain), keyEquivalent: "")
        rain.target = self
        rain.state = settings.rainAmbient ? .on : .off
        rainMenuItem = rain
        menu.addItem(rain)

        // Screen follow policy submenu
        let followRoot = NSMenuItem(title: "屏幕跟随策略", action: nil, keyEquivalent: "")
        let followSub = NSMenu()
        followMenuItems.removeAll()
        for (key, label) in [
            ("orca", "跟随 Orca 所在屏幕（默认）"),
            ("mouse", "跟随鼠标当前屏幕"),
            ("primary", "固定主屏幕")
        ] {
            let item = NSMenuItem(title: label, action: #selector(menuSelectFollow(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = key
            item.state = settings.screenFollow == key ? .on : .off
            followSub.addItem(item)
            followMenuItems[key] = item
        }
        followRoot.submenu = followSub
        menu.addItem(followRoot)

        menu.addItem(.separator())

        let restoreTitle = lastCollected.ignoredCount > 0
            ? "恢复已隐藏待办 (\(lastCollected.ignoredCount))"
            : "恢复已隐藏待办"
        let restoreItem = NSMenuItem(title: restoreTitle, action: #selector(menuRestoreIgnored), keyEquivalent: "")
        restoreItem.target = self
        restoreItem.isEnabled = lastCollected.ignoredCount > 0
        menu.addItem(restoreItem)

        let refreshItem = NSMenuItem(title: "立即刷新数据", action: #selector(menuRefresh), keyEquivalent: "")
        refreshItem.target = self
        menu.addItem(refreshItem)

        let quitItem = NSMenuItem(title: "退出 Orca 灵动岛", action: #selector(menuQuit), keyEquivalent: "q")
        quitItem.target = self
        menu.addItem(quitItem)
        return menu
    }

    @objc private func statusBarClicked(_ sender: NSStatusBarButton) {
        let ev = NSApp.currentEvent
        if ev?.type == .rightMouseUp || (ev?.modifierFlags.contains(.control) == true) {
            let menu = buildContextMenu()
            statusItem?.menu = menu
            statusItem?.button?.performClick(nil)
            statusItem?.menu = nil
        } else {
            toggleExpandedDrawer()
        }
    }

    @objc private func menuToggleDrawer() { toggleExpandedDrawer() }
    @objc private func menuTogglePin() { setPinned(!pinned) }
    @objc private func menuTriggerDemoToast() { triggerDemoApprovalToast() }
    @objc private func menuToggleMute() { updateSettings { $0.muted.toggle() } }
    @objc private func menuToggleRain() { updateSettings { $0.rainAmbient.toggle() } }
    @objc private func menuRefresh() { triggerRefresh() }
    @objc private func menuQuit() { NSApp.terminate(nil) }

    @objc private func menuSelectTheme(_ sender: NSMenuItem) {
        guard let pref = sender.representedObject as? String else { return }
        setThemePref(pref)
    }

    @objc private func menuRestoreIgnored() {
        collector.restoreIgnored { [weak self] _ in
            self?.triggerRefresh()
        }
    }

    @objc private func menuSelectPack(_ sender: NSMenuItem) {
        guard let id = sender.representedObject as? String else { return }
        updateSettings { $0.voicePack = id }
    }

    @objc private func menuSelectFollow(_ sender: NSMenuItem) {
        guard let policy = sender.representedObject as? String else { return }
        updateSettings { $0.screenFollow = policy }
        repositionPanel(animated: true, force: true)
    }

    @objc private func menuImportPack() {
        let dialog = NSOpenPanel()
        dialog.canChooseFiles = false
        dialog.canChooseDirectories = true
        dialog.allowsMultipleSelection = false
        dialog.prompt = "导入 CESP 语音包"
        dialog.message = "请选择包含 openpeon.json 的 CESP 语音包目录"
        NSApp.activate()
        if dialog.runModal() == .OK, let url = dialog.url {
            if case .success(let name) = soundEngine.importCustomPack(from: url) {
                updateSettings { $0.voicePack = name }
            }
        }
    }

    private func setThemePref(_ pref: String, syncToBridge: Bool = true) {
        themePref = normalizeThemePref(pref)
        defaults.set(themePref, forKey: "island.themePref")
        if syncToBridge {
            lastLocalThemeChangeAt = Date().timeIntervalSince1970
            collector.syncThemePrefToBridge(themePref)
        }
        pushSnapshotToWeb()
        writeRuntimeStatusFile()
    }

    // MARK: - Fixed Top-Anchored Transparent Stage & WKWebView Setup

    private func resolveWebRoot() -> URL {
        if let res = Bundle.main.resourceURL {
            let bundled = res.appendingPathComponent("web", isDirectory: true)
            if FileManager.default.fileExists(atPath: bundled.appendingPathComponent("index.html").path) {
                return bundled
            }
        }
        return URL(fileURLWithPath: FileManager.default.currentDirectoryPath).appendingPathComponent("web", isDirectory: true)
    }

    private func setupPanel() {
        let initialFrame = NSRect(origin: .zero, size: kIslandStageSize)
        panel = IslandPanel.makeStagePanel(initialFrame: initialFrame)

        let container = NSView(frame: NSRect(origin: .zero, size: kIslandStageSize))
        container.autoresizingMask = [.width, .height]
        container.wantsLayer = true
        container.layer?.backgroundColor = NSColor.clear.cgColor
        panel.contentView = container

        let config = WKWebViewConfiguration()
        config.userContentController.add(self, name: "islandAction")
        config.userContentController.add(self, name: "hitRect")
        config.userContentController.add(self, name: "island")
        config.userContentController.add(self, name: "reportHitRect")
        config.userContentController.add(self, name: "setIslandMode")
        config.userContentController.add(self, name: "togglePin")
        config.setURLSchemeHandler(IslandSchemeHandler(webRoot: resolveWebRoot()), forURLScheme: "island-app")
        config.mediaTypesRequiringUserActionForPlayback = []

        webView = WKWebView(frame: container.bounds, configuration: config)
        webView.autoresizingMask = [.width, .height]
        webView.setValue(false, forKey: "drawsBackground")
        webView.underPageBackgroundColor = .clear
        webView.navigationDelegate = self
        let occSel = Selector(("_setWindowOcclusionDetectionEnabled:"))
        if webView.responds(to: occSel), let method = class_getInstanceMethod(type(of: webView), occSel) {
            typealias SetOccFn = @convention(c) (AnyObject, Selector, ObjCBool) -> Void
            let fn = unsafeBitCast(method_getImplementation(method), to: SetOccFn.self)
            fn(webView, occSel, ObjCBool(false))
        }
        container.addSubview(webView)
    }

    private func loadIslandWebUI() {
        if let url = URL(string: "island-app://local/index.html") {
            webView.load(URLRequest(url: url))
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        webReady = true
        notifyWebModeChange(mode, reason: "init")
        pushSnapshotToWeb()
        writeRuntimeStatusFile()
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        lastJsError = "navFail: \(error.localizedDescription)"
        writeRuntimeStatusFile()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        lastJsError = "provFail: \(error.localizedDescription)"
        writeRuntimeStatusFile()
    }

    // MARK: - Zero-TCC Mouse Tracking, Click-Through & Hover Dwell

    private func setupMouseTracking() {
        globalMouseMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.mouseMoved, .leftMouseDown]) { [weak self] ev in
            DispatchQueue.main.async {
                guard let self else { return }
                if ev.type == .leftMouseDown {
                    self.handlePotentialOutsideClick()
                }
                self.evaluateMouseInteraction()
            }
        }
        localMouseMonitor = NSEvent.addLocalMonitorForEvents(matching: [.mouseMoved, .leftMouseDown]) { [weak self] ev in
            guard let self else { return ev }
            if ev.type == .leftMouseDown {
                self.handlePotentialOutsideClick()
            }
            self.evaluateMouseInteraction()
            return ev
        }
        mousePollTimer = Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { [weak self] _ in
            self?.evaluateMouseInteraction()
        }
        if let mousePollTimer {
            RunLoop.main.add(mousePollTimer, forMode: .common)
        }
    }

    private func handlePotentialOutsideClick() {
        let mouse = NSEvent.mouseLocation
        let statusRect = statusItem?.button?.window?.frame
        if hoverMachine.shouldCollapseOnOutsideClick(
            mouseCocoaPoint: mouse,
            mode: mode,
            pinned: pinned,
            stageCocoaFrame: panel.frame,
            activeHitRect: activeHitRect,
            statusItemCocoaRect: statusRect
        ) {
            setMode(.compact, toast: nil, reason: "outsideClick", triggeredByHover: false)
        }
    }

    private func evaluateMouseInteraction() {
        guard panel != nil else { return }
        let mouse = NSEvent.mouseLocation
        let now = ProcessInfo.processInfo.systemUptime
        let decision = hoverMachine.evaluate(
            mouseCocoaPoint: mouse,
            now: now,
            mode: mode,
            pinned: pinned,
            stageCocoaFrame: panel.frame,
            activeHitRect: activeHitRect
        )

        if panel.ignoresMouseEvents != decision.ignoresMouseEvents {
            panel.ignoresMouseEvents = decision.ignoresMouseEvents
        }

        if let nextMode = decision.requestedMode, nextMode != mode {
            let reason = nextMode == .expanded ? "hover" : "hoverLeave"
            setMode(nextMode, toast: nil, reason: reason, triggeredByHover: true)
        }
    }

    // MARK: - Window Geometry, Menu-Bar Obstacle Probing & CG Y = 0 Locking

    private func currentScreenDescriptors() -> [ScreenDescriptor] {
        let primary = NSScreen.screens.first
        return NSScreen.screens.enumerated().map { idx, screen in
            var safeTop: CGFloat = 0
            if #available(macOS 12.0, *) {
                safeTop = screen.safeAreaInsets.top
            }
            let num = (screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.stringValue ?? "\(idx)"
            return ScreenDescriptor(
                id: num,
                frame: screen.frame,
                visibleFrame: screen.visibleFrame,
                safeAreaTop: safeTop,
                isPrimary: screen == primary
            )
        }
    }

    private func inspectOnScreenWindows() -> (orca: CGRect?, wing: CGRect?, menuBarCandidates: [MenuBarWindowCandidate]) {
        guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] else {
            return (nil, nil, [])
        }
        let primaryH = CGDisplayBounds(CGMainDisplayID()).height
        var bestOrca: CGRect?
        var bestOrcaArea: CGFloat = 0
        var bestWing: CGRect?
        var menuBarCandidates: [MenuBarWindowCandidate] = []

        for w in list {
            let owner = (w[kCGWindowOwnerName as String] as? String) ?? ""
            let layer = (w[kCGWindowLayer as String] as? Int) ?? 0
            let winNum = (w[kCGWindowNumber as String] as? Int) ?? 0
            let ownerPID = (w[kCGWindowOwnerPID as String] as? Int) ?? 0
            guard let b = w[kCGWindowBounds as String] as? [String: Any],
                  let x = (b["X"] as? NSNumber)?.doubleValue,
                  let y = (b["Y"] as? NSNumber)?.doubleValue,
                  let width = (b["Width"] as? NSNumber)?.doubleValue,
                  let height = (b["Height"] as? NSNumber)?.doubleValue else { continue }
            let cgRect = CGRect(x: x, y: y, width: width, height: height)

            if layer == 25 {
                menuBarCandidates.append(MenuBarWindowCandidate(
                    windowNumber: winNum,
                    ownerPID: ownerPID,
                    layer: layer,
                    cgRect: cgRect
                ))
            } else if layer == 0 {
                let cocoa = cgRectToCocoa(cgRect, primaryScreenHeight: primaryH)
                if owner == "Orca" {
                    let area = cocoa.width * cocoa.height
                    if area > bestOrcaArea {
                        bestOrcaArea = area
                        bestOrca = cocoa
                    }
                } else if owner.contains("Bot指挥台") && cocoa.width >= 180 && cocoa.height >= 240 {
                    bestWing = cocoa
                }
            }
        }
        return (bestOrca, bestWing, menuBarCandidates)
    }

    @objc private func screensChanged() {
        probedRightIconsMinXByScreen.removeAll()
        probedRightClusterWidth = nil
        menuBarProbeAttempts = 0
        repositionPanel(animated: false, force: true)
    }

    private func repositionPanel(animated: Bool, force: Bool) {
        let screens = currentScreenDescriptors()
        let policy = ScreenFollowPolicy(rawValue: settings.screenFollow) ?? .orca
        let inspected = inspectOnScreenWindows()
        let mouse = NSEvent.mouseLocation
        guard let targetScreen = pickTargetScreen(
            policy: policy,
            screens: screens,
            orcaCocoaRect: inspected.orca,
            wingCocoaRect: inspected.wing,
            mouseCocoaPoint: mouse
        ) else { return }

        let screenChanged = (targetScreen.id != currentScreenId)
        if !force && !screenChanged && mode != .compact {
            return
        }

        let primaryH = CGDisplayBounds(CGMainDisplayID()).height
        let ownStatusRect = statusItem?.button?.window?.frame
        let cgRightIconsMinX = detectRightIconsMinX(
            windows: inspected.menuBarCandidates,
            screen: targetScreen,
            primaryScreenHeight: primaryH,
            excludingPanelWindowNumber: panel.windowNumber,
            ownStatusItemCocoaRect: ownStatusRect
        )
        let probedMinX = probeRightIconsMinXIfNeeded(for: targetScreen)
        let rightIconsMinX: CGFloat?
        switch (cgRightIconsMinX, probedMinX) {
        case let (a?, b?): rightIconsMinX = min(a, b)
        case let (a?, nil): rightIconsMinX = a
        case let (nil, b?): rightIconsMinX = b
        case (nil, nil): rightIconsMinX = nil
        }

        let effectiveCompactW = max(IslandMode.compact.defaultHitSize.width, measuredCompactWidth)
        let layout = computeStageLayout(
            screen: targetScreen,
            stageSize: kIslandStageSize,
            compactWidth: effectiveCompactW,
            rightIconsMinX: rightIconsMinX
        )

        let centerDelta = abs(layout.targetCenterX - currentTargetCenterX)
        let topDelta = abs(panel.frame.maxY - layout.stageCocoaFrame.maxY)
        let sizeDelta = abs(panel.frame.width - layout.stageCocoaFrame.width) + abs(panel.frame.height - layout.stageCocoaFrame.height)

        if !force && !screenChanged && topDelta <= 0.5 && sizeDelta <= 0.5 && centerDelta < kPeriodicRepositionThresholdPt {
            return
        }

        hasNotch = layout.hasNotch
        currentScreenId = layout.screenId
        currentTargetCenterX = layout.targetCenterX
        currentAnchorOffsetX = layout.anchorOffsetX
        lastRightIconsMinX = layout.rightIconsMinX
        lastLeftMenuSafeMaxX = layout.leftMenuSafeMaxX

        let targetFrame = layout.stageCocoaFrame
        let totalDiff = abs(panel.frame.minX - targetFrame.minX)
            + abs(panel.frame.minY - targetFrame.minY)
            + abs(panel.frame.width - targetFrame.width)
            + abs(panel.frame.height - targetFrame.height)

        if totalDiff > 0.5 {
            if animated && !screenChanged && topDelta <= 0.5 && sizeDelta <= 0.5 {
                NSAnimationContext.runAnimationGroup({ ctx in
                    ctx.duration = 0.20
                    ctx.timingFunction = CAMediaTimingFunction(name: .easeOut)
                    panel.animator().setFrame(targetFrame, display: true)
                }, completionHandler: { [weak self] in
                    self?.evaluateMouseInteraction()
                    self?.writeRuntimeStatusFile()
                })
            } else {
                panel.setFrame(targetFrame, display: true)
            }
        }

        if !hasCustomHitRectForMode {
            activeHitRect = defaultHitRect(for: mode, stageSize: targetFrame.size, anchorOffsetX: currentAnchorOffsetX)
        }
        evaluateMouseInteraction()
        writeRuntimeStatusFile()
    }

    // MARK: - Mode Transitions, 1.2s Auto-Read & Pin State

    private func scheduleExpandedMarkSeenIfNeeded() {
        markSeenTimer?.invalidate()
        guard mode == .expanded && lastCollected.unreadDoneCount > 0 else { return }
        markSeenTimer = Timer.scheduledTimer(withTimeInterval: 1.2, repeats: false) { [weak self] _ in
            guard let self, self.mode == .expanded, self.lastCollected.unreadDoneCount > 0 else { return }
            self.markCompletedSeenNow()
        }
    }

    private func markCompletedSeenNow(at customAt: Double? = nil) {
        let maxCompleted = lastCollected.recentCompleted.map(\.completedAt).max() ?? 0
        let seenAt = max(customAt ?? (Date().timeIntervalSince1970 * 1000), maxCompleted)
        // Optimistic clear
        let cleared = lastCollected.recentCompleted.map { item -> IslandRecentCompletedItem in
            var copy = item
            copy.isUnread = false
            return copy
        }
        lastCollected = DualEngineCollector.CollectedRaw(
            nodes: lastCollected.nodes,
            bots: lastCollected.bots,
            agents: lastCollected.agents,
            needsYouCount: lastCollected.needsYouCount,
            needsYou: lastCollected.needsYou,
            staleNeedsYou: lastCollected.staleNeedsYou,
            ignoredCount: lastCollected.ignoredCount,
            recentCompleted: cleared,
            unreadDoneCount: 0,
            usageRings: lastCollected.usageRings,
            totalAgentsSpawned: lastCollected.totalAgentsSpawned,
            quotaAlert: lastCollected.quotaAlert
        )
        pushSnapshotToWeb()
        writeRuntimeStatusFile()
        collector.markCompletedSeen(at: seenAt) { _ in }
    }

    private func setMode(
        _ newMode: IslandMode,
        toast: IslandNeedsYouCard? = nil,
        reason: String = "manual",
        triggeredByHover: Bool = false
    ) {
        let modeChanged = (mode != newMode) || (newMode == .toast)
        mode = newMode
        if newMode == .compact {
            markSeenTimer?.invalidate()
            if reason != "hoverLeave" {
                pinned = false
            }
        }
        if newMode == .toast {
            markSeenTimer?.invalidate()
            activeToast = toast
            hotkeys.setApprovalToastVisible(toast != nil)
            toastAutoHideTimer?.invalidate()
            toastAutoHideTimer = Timer.scheduledTimer(withTimeInterval: 35.0, repeats: false) { [weak self] _ in
                guard let self, self.mode == .toast else { return }
                self.setMode(.compact, toast: nil, reason: "toastTimeout", triggeredByHover: false)
            }
        } else {
            toastAutoHideTimer?.invalidate()
            activeToast = nil
            hotkeys.setApprovalToastVisible(false)
        }

        if newMode == .expanded && reason != "command-keep-unread" {
            scheduleExpandedMarkSeenIfNeeded()
        }

        hasCustomHitRectForMode = false
        activeHitRect = defaultHitRect(for: newMode, stageSize: panel.frame.size, anchorOffsetX: currentAnchorOffsetX)
        hoverMachine.onModeChanged(to: newMode, triggeredByHover: triggeredByHover)

        if modeChanged {
            notifyWebModeChange(newMode, reason: reason)
        }
        evaluateMouseInteraction()
        pushSnapshotToWeb()
        writeRuntimeStatusFile()
    }

    private func setPinned(_ nextPinned: Bool) {
        pinned = nextPinned
        if pinned && mode == .compact {
            setMode(.expanded, toast: nil, reason: "pin", triggeredByHover: false)
            return
        }
        notifyWebPinChange(pinned)
        collector.postBridgeAction(method: "island.pinState", params: ["pinned": pinned])
        evaluateMouseInteraction()
        pushSnapshotToWeb()
        writeRuntimeStatusFile()
    }

    func toggleExpandedDrawer() {
        if mode == .expanded {
            setMode(.compact, toast: nil, reason: "toggle", triggeredByHover: false)
        } else {
            setMode(.expanded, toast: nil, reason: "toggle", triggeredByHover: false)
        }
    }

    func triggerDemoApprovalToast() {
        let demo = IslandNeedsYouCard(
            uid: "demo-\(Int(Date().timeIntervalSince1970))",
            number: 999,
            botId: "demo-bot",
            botName: "军师演练助手",
            botAvatarUrl: lastCollected.bots.first(where: { $0.avatarDataUrl != nil })?.avatarDataUrl,
            botEmoji: "",
            chatId: "",
            title: "演练秒批 · 零副作用体验",
            question: "是否批准演练任务推进？按 ⌥Y 秒批通过、⌥N 稍后消隐，平时写作 ⌥Y 仍正常输入 ¥。",
            options: ["批准推进", "稍后处理"],
            updatedAt: Date().timeIntervalSince1970 * 1000,
            host: "local",
            isDemo: true
        )
        let res = soundEngine.play(
            packId: settings.voicePack,
            category: "input.required",
            volume: settings.volume,
            cooldownSec: settings.cooldownSec,
            muted: settings.muted,
            force: false
        )
        if let label = res.label { lastSoundLabel = label }
        setMode(.toast, toast: demo, reason: "demoToast", triggeredByHover: false)
    }

    private func handleToastAction(approve: Bool) {
        guard let toast = activeToast else {
            setMode(.compact, toast: nil, reason: "toastEmpty", triggeredByHover: false)
            return
        }
        if toast.isDemo {
            let cat = approve ? "task.complete" : "task.working"
            let res = soundEngine.play(
                packId: settings.voicePack,
                category: cat,
                volume: settings.volume,
                cooldownSec: 0,
                muted: settings.muted,
                force: false
            )
            if let label = res.label { lastSoundLabel = label }
            setMode(.compact, toast: nil, reason: "demoAction", triggeredByHover: false)
            return
        }
        snoozedUids.insert(toast.uid)
        setMode(.compact, toast: nil, reason: approve ? "toastApprove" : "toastDismiss", triggeredByHover: false)
        if approve {
            performDeterministicJump(
                params: [
                    "kind": "needs_you",
                    "botId": toast.botId,
                    "botName": toast.botName,
                    "chatId": toast.chatId,
                    "host": toast.host,
                    "title": toast.title
                ],
                fallbackBotName: toast.botName,
                fallbackChatId: toast.chatId,
                fallbackHost: toast.host
            )
        }
    }

    // MARK: - Hotkeys & Control Channel

    private func setupHotKeys() {
        _ = hotkeys.start { [weak self] action in
            guard let self else { return }
            switch action {
            case .toggleDrawer:
                self.toggleExpandedDrawer()
            case .toggleMute:
                self.updateSettings { $0.muted.toggle() }
            case .approveToast:
                self.handleToastAction(approve: true)
            case .dismissToast:
                self.handleToastAction(approve: false)
            }
        }
    }

    private func setupControlListener() {
        DistributedNotificationCenter.default().addObserver(
            self,
            selector: #selector(handleControlNotification(_:)),
            name: kIslandControlNotification,
            object: nil
        )
    }

    @objc private func handleControlNotification(_ note: Notification) {
        guard let cmd = note.userInfo?["command"] as? String else { return }
        let arg = note.userInfo?["arg"] as? String
        DispatchQueue.main.async {
            self.executeControlCommand(cmd, arg: arg)
        }
    }

    private func applyLaunchArguments(_ args: [String]) {
        if args.contains("--expand") { executeControlCommand("expand") }
        else if args.contains("--collapse") { executeControlCommand("collapse") }
        else if args.contains("--demo-toast") { executeControlCommand("demo") }
        else if args.contains("--pin") { executeControlCommand("pin") }
    }

    private func captureWebSnapshot(to outputPath: String) {
        let cfg = WKSnapshotConfiguration()
        cfg.rect = webView.bounds
        webView.takeSnapshot(with: cfg) { image, _ in
            guard let image,
                  let tiff = image.tiffRepresentation,
                  let rep = NSBitmapImageRep(data: tiff),
                  let png = rep.representation(using: .png, properties: [:]) else { return }
            let url = URL(fileURLWithPath: outputPath)
            try? png.write(to: url, options: .atomic)
        }
    }

    private func executeControlCommand(_ cmd: String, arg: String? = nil) {
        switch cmd {
        case "toggle": toggleExpandedDrawer()
        case "expand": setMode(.expanded, toast: nil, reason: "command", triggeredByHover: false)
        case "expand-keep-unread":
            setMode(.expanded, toast: nil, reason: "command-keep-unread", triggeredByHover: false)
            let resetJs = """
            (function(){
              var b = document.getElementById('btn-stale-toggle');
              if (b && b.getAttribute('aria-expanded') === 'true') { b.click(); }
              var cancel = document.getElementById('btn-stale-batch-cancel');
              var confirmBar = document.getElementById('stale-bar-confirm');
              if (cancel && confirmBar && !confirmBar.hidden) { cancel.click(); }
              var stream = document.getElementById('triage-stream');
              if (stream) { stream.scrollTop = 0; }
            })();
            """
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) { [weak self] in
                self?.webView.evaluateJavaScript(resetJs, completionHandler: nil)
            }
        case "expand-stale":
            setMode(.expanded, toast: nil, reason: "command-keep-unread", triggeredByHover: false)
            let js = """
            (function(){
              var b = document.getElementById('btn-stale-toggle');
              if (b && b.getAttribute('aria-expanded') !== 'true') { b.click(); }
              var c = document.getElementById('btn-stale-clean');
              if (c) { c.click(); }
              var list = document.getElementById('stale-list');
              if (list) { list.scrollTop = 0; }
            })();
            """
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { [weak self] in
                self?.webView.evaluateJavaScript(js, completionHandler: nil)
            }
        case "expand-mixer", "expand-audio":
            setMode(.expanded, toast: nil, reason: "command", triggeredByHover: false)
            let js = """
            (function(){
              var b = document.getElementById('btn-mixer-toggle');
              if (b && b.getAttribute('aria-expanded') !== 'true') { b.click(); }
            })();
            """
            webView.evaluateJavaScript(js, completionHandler: nil)
        case "expand-needs", "expand-overview":
            setMode(.expanded, toast: nil, reason: "command", triggeredByHover: false)
        case "collapse": setMode(.compact, toast: nil, reason: "command", triggeredByHover: false)
        case "pin": setPinned(true)
        case "unpin": setPinned(false)
        case "togglePin": setPinned(!pinned)
        case "demo": triggerDemoApprovalToast()
        case "mute": updateSettings { $0.muted.toggle() }
        case "theme-light": setThemePref("light")
        case "theme-dark": setThemePref("dark")
        case "theme-auto": setThemePref("auto")
        case "refresh": triggerRefresh()
        case "snapshot":
            if let path = arg, !path.isEmpty {
                captureWebSnapshot(to: path)
            }
        default: break
        }
    }

    private func wireBridgeCallbacks() {
        collector.onBridgeSound = { [weak self] pack, category, _ in
            guard let self else { return }
            let res = self.soundEngine.play(
                packId: pack,
                category: category,
                volume: self.settings.volume,
                cooldownSec: self.settings.cooldownSec,
                muted: self.settings.muted
            )
            if let label = res.label { self.lastSoundLabel = label }
            self.pushSnapshotToWeb()
        }
        collector.onBridgeControl = { [weak self] cmd in
            self?.executeControlCommand(cmd)
        }
        collector.onBridgeSettings = { [weak self] incoming in
            guard let self else { return }
            var normalized = incoming
            normalized.voicePack = canonicalPackId(from: incoming.voicePack)
            self.settings = normalized
            self.persistSettings()
            self.repositionPanel(animated: true, force: true)
            self.pushSnapshotToWeb()
        }
        collector.onBridgePulse = { [weak self] _ in
            self?.pushSnapshotToWeb()
        }
        collector.onBridgeTheme = { [weak self] remotePref, remoteHostTheme in
            guard let self else { return }
            if let ht = remoteHostTheme, ht == "light" || ht == "dark" {
                self.bridgeHostTheme = ht
            }
            if let rp = remotePref,
               shouldAdoptRemoteThemePref(nowSec: Date().timeIntervalSince1970, lastLocalChangeSec: self.lastLocalThemeChangeAt, graceSec: 2.5) {
                let norm = normalizeThemePref(rp)
                if norm != self.themePref {
                    self.themePref = norm
                    self.defaults.set(norm, forKey: "island.themePref")
                }
            }
            self.pushSnapshotToWeb()
            self.writeRuntimeStatusFile()
        }
        collector.onBridgeSnapshot = { [weak self] update in
            guard let self else { return }
            if let ht = update.hostTheme, ht == "light" || ht == "dark" {
                self.bridgeHostTheme = ht
            }
            if let rp = update.themePref,
               shouldAdoptRemoteThemePref(nowSec: Date().timeIntervalSince1970, lastLocalChangeSec: self.lastLocalThemeChangeAt, graceSec: 3.0) {
                let norm = normalizeThemePref(rp)
                if norm != self.themePref {
                    self.themePref = norm
                    self.defaults.set(norm, forKey: "island.themePref")
                }
            }
            let merged = mergeDualEngineState(
                directAgents: self.lastCollected.agents,
                bridgeAgents: update.agents,
                directNeedsYou: self.lastCollected.needsYou,
                bridgeConnected: self.collector.bridgeConnected,
                bridgeNeedsYouCount: update.needsYouCount,
                bridgeNeedsYou: update.freshNeedsYou,
                botGroups: self.collector.lastBotGroups,
                knownBotNames: self.collector.lastKnownBotNames
            )
            let mergedCompleted = update.recentCompleted.isEmpty
                ? self.lastCollected.recentCompleted
                : aggregateRecentCompleted(
                    update.recentCompleted + self.lastCollected.recentCompleted,
                    lastSeenCompletedAt: loadTriageState().lastSeenCompletedAt,
                    nowMs: Date().timeIntervalSince1970 * 1000,
                    limit: 8,
                    botGroups: self.collector.lastBotGroups,
                    knownBotNames: self.collector.lastKnownBotNames
                ).items
            self.lastCollected = DualEngineCollector.CollectedRaw(
                nodes: self.lastCollected.nodes,
                bots: self.lastCollected.bots,
                agents: merged.agents,
                needsYouCount: merged.needsYouCount,
                needsYou: merged.needsYou,
                staleNeedsYou: update.staleNeedsYou,
                ignoredCount: update.ignoredCount ?? self.lastCollected.ignoredCount,
                recentCompleted: mergedCompleted,
                unreadDoneCount: update.unreadDoneCount ?? self.lastCollected.unreadDoneCount,
                usageRings: self.lastCollected.usageRings,
                totalAgentsSpawned: self.lastCollected.totalAgentsSpawned,
                quotaAlert: self.lastCollected.quotaAlert
            )
            self.pushSnapshotToWeb()
            self.writeRuntimeStatusFile()
        }
    }

    // MARK: - Refresh & Auto-Dismissal

    private func triggerRefresh() {
        collector.collectAll { [weak self] collected in
            guard let self else { return }
            let currentUids = Set(collected.needsYou.map(\.uid))

            if let toast = self.activeToast, !toast.isDemo, !currentUids.contains(toast.uid) {
                let res = self.soundEngine.play(
                    packId: self.settings.voicePack,
                    category: "task.complete",
                    volume: self.settings.volume,
                    cooldownSec: self.settings.cooldownSec,
                    muted: self.settings.muted
                )
                if let label = res.label { self.lastSoundLabel = label }
                self.setMode(.compact, toast: nil, reason: "autoDismiss", triggeredByHover: false)
            }

            if self.hasInitialPollCompleted {
                let brandNew = collected.needsYou.first {
                    !self.previousNeedsYouUids.contains($0.uid) && !self.snoozedUids.contains($0.uid)
                }
                if let item = brandNew, self.mode == .compact {
                    let res = self.soundEngine.play(
                        packId: self.settings.voicePack,
                        category: "input.required",
                        volume: self.settings.volume,
                        cooldownSec: self.settings.cooldownSec,
                        muted: self.settings.muted
                    )
                    if let label = res.label { self.lastSoundLabel = label }
                    self.setMode(.toast, toast: item, reason: "newNeedsYou", triggeredByHover: false)
                }
            }

            self.previousNeedsYouUids = currentUids
            self.hasInitialPollCompleted = true
            self.lastCollected = collected
            self.pushSnapshotToWeb()
            self.writeRuntimeStatusFile()
        }
    }

    // MARK: - Settings & Snapshot Serialization

    private func persistSettings() {
        defaults.set(settings.voicePack, forKey: "island.voicePack")
        defaults.set(settings.volume, forKey: "island.volume")
        defaults.set(settings.cooldownSec, forKey: "island.cooldownSec")
        defaults.set(settings.muted, forKey: "island.muted")
        defaults.set(settings.rainAmbient, forKey: "island.rainAmbient")
        defaults.set(settings.screenFollow, forKey: "island.screenFollow")
    }

    private func updateSettings(_ mutate: (inout IslandSettingsState) -> Void) {
        mutate(&settings)
        persistSettings()
        collector.postBridgeAction(method: "settings.update", params: [
            "voicePack": settings.voicePack,
            "volume": settings.volume,
            "cooldownSec": settings.cooldownSec,
            "muted": settings.muted,
            "rainAmbient": settings.rainAmbient,
            "screenFollow": settings.screenFollow
        ])
        pushSnapshotToWeb()
        writeRuntimeStatusFile()
    }

    private func friendlyNodeLabel(for host: String) -> String {
        let trimmed = host.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty || trimmed == "local" { return "本机" }
        let bare = trimmed.hasPrefix("runtime:") ? String(trimmed.dropFirst("runtime:".count)) : trimmed

        func compactLabel(_ raw: String) -> String {
            let parts = raw.split(separator: ".")
            if parts.count == 4, parts.allSatisfy({ Int($0) != nil }), let last = parts.last {
                return ".\(last)"
            }
            return raw
        }

        if let node = lastCollected.nodes.first(where: { $0.id == trimmed || $0.id == bare }) {
            let name = node.name.trimmingCharacters(in: .whitespacesAndNewlines)
            if !name.isEmpty { return compactLabel(name) }
        }
        if trimmed.hasPrefix("runtime:") { return "远端" }
        return compactLabel(trimmed)
    }

    private func mapToV2Needs(_ items: [IslandNeedsYouCard]) -> [IslandV2NeedsItem] {
        items.map { item in
            IslandV2NeedsItem(
                id: item.uid.isEmpty ? "item-\(item.number)" : item.uid,
                uid: item.uid,
                number: item.number,
                title: item.title,
                summary: item.question,
                botName: item.botName,
                node: friendlyNodeLabel(for: item.host),
                host: item.host,
                chatId: item.chatId,
                options: item.options,
                quickApprove: false,
                updatedAt: item.updatedAt,
                staleReason: item.staleReason
            )
        }
    }

    private func buildV2RenderState() -> IslandV2RenderState {
        let activeAgents = lastCollected.agents.filter {
            $0.state == "working" || $0.state == "waiting" || $0.state == "blocked"
        }
        let workingCount = lastCollected.agents.filter { $0.state == "working" }.count

        let v2Fresh = mapToV2Needs(lastCollected.needsYou)
        let v2Stale = mapToV2Needs(lastCollected.staleNeedsYou)

        let v2Sessions: [IslandV2SessionItem] = activeAgents.prefix(8).map { ag in
            let tool = (ag.terminalId.flatMap { collector.lastPulseToolByTerminal[$0] })
                ?? (ag.state == "working" ? (collector.lastPulseToolName ?? "") : "")
            let nodeLabel = friendlyNodeLabel(for: ag.host)
            let detailText = (ag.detail?.isEmpty == false) ? ag.detail! : ag.agent
            return IslandV2SessionItem(
                id: ag.id,
                botName: ag.botName ?? ag.title,
                name: ag.title,
                entityKind: ag.entityKind ?? "bot",
                sessionCount: ag.sessionCount ?? 1,
                workspaceName: ag.workspace,
                summary: detailText,
                node: nodeLabel,
                host: ag.host,
                tool: tool,
                terminalId: ag.terminalId,
                workspaceId: ag.workspaceId
            )
        }

        let v2Completed: [IslandV2CompletedItem] = lastCollected.recentCompleted.prefix(8).map { c in
            IslandV2CompletedItem(
                id: c.id,
                source: c.source,
                number: c.number,
                botName: c.botName,
                entityKind: c.entityKind ?? "bot",
                node: friendlyNodeLabel(for: c.host),
                host: c.host,
                chatId: c.chatId ?? "",
                workspaceId: c.workspaceId,
                terminalId: c.terminalId,
                title: c.title,
                summary: c.summary,
                completedAt: c.completedAt,
                isUnread: c.isUnread
            )
        }

        let v2Meters: [IslandV2UsageMeter] = lastCollected.usageRings.prefix(4).map { ring in
            IslandV2UsageMeter(
                id: ring.id,
                provider: ring.provider,
                shortName: shortUsageMeterName(provider: ring.provider, id: ring.id, windowLabel: ring.windowLabel),
                label: ring.label,
                usedPercent: ring.percent,
                remainingPercent: max(0, 100 - ring.percent),
                windowLabel: ring.windowLabel
            )
        }

        let v2Toast: IslandV2Toast? = activeToast.map { t in
            IslandV2Toast(
                id: t.uid,
                botName: t.botName,
                node: friendlyNodeLabel(for: t.host),
                summary: t.question.isEmpty ? t.title : t.question,
                kind: "needs",
                isDemo: t.isDemo,
                approveLabel: t.isDemo ? "批准" : "直达",
                dismissLabel: "稍后",
                durationMs: 35_000
            )
        }

        let isDemo = activeToast?.isDemo == true
        let bridgeMode = isDemo ? "demo" : (collector.bridgeConnected ? "live" : "direct")

        return IslandV2RenderState(
            updatedAt: Date().timeIntervalSince1970 * 1000,
            dataSource: collector.bridgeConnected ? "bridge+direct" : "direct",
            bridgeConnected: collector.bridgeConnected,
            bridgeMode: bridgeMode,
            mode: mode.rawValue,
            pinned: pinned,
            hasNotch: hasNotch,
            dynamicHotkeysActive: hotkeys.isApprovalActive,
            stageSize: IslandSizeDTO(panel.frame.size),
            hitRect: IslandHitRect(activeHitRect),
            anchorOffsetX: Double(currentAnchorOffsetX),
            themePref: themePref,
            hostTheme: bridgeHostTheme,
            effectiveTheme: currentEffectiveTheme(),
            workingCount: workingCount,
            needsYouCount: lastCollected.needsYouCount,
            staleNeedsYouCount: lastCollected.staleNeedsYou.count,
            ignoredCount: lastCollected.ignoredCount,
            unreadDoneCount: lastCollected.unreadDoneCount,
            needsYouItems: v2Fresh,
            staleNeedsYouItems: v2Stale,
            activeSessions: v2Sessions,
            recentCompleted: v2Completed,
            usageMeters: v2Meters,
            soundPack: uiPackId(from: settings.voicePack),
            volume: Double(settings.volume) / 100.0,
            muted: settings.muted,
            rainAmbient: settings.rainAmbient,
            toast: v2Toast,
            demoActive: isDemo,
            batchProgressText: batchProgressText
        )
    }

    private func notifyWebModeChange(_ nextMode: IslandMode, reason: String) {
        guard webReady else { return }
        let meta: [String: Any] = ["pinned": pinned, "reason": reason]
        let metaJson = (try? JSONSerialization.data(withJSONObject: meta))
            .flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
        let js = "window.setIslandMode && window.setIslandMode('\(nextMode.rawValue)', \(metaJson));"
        webView.evaluateJavaScript(js) { [weak self] _, err in
            if let err {
                self?.lastJsError = "setMode: \(err.localizedDescription)"
                self?.writeRuntimeStatusFile()
            }
        }
    }

    private func notifyWebPinChange(_ isPinned: Bool) {
        guard webReady else { return }
        let js = "window.setIslandPinned && window.setIslandPinned(\(isPinned ? "true" : "false"));"
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    private func pushSnapshotToWeb() {
        guard webReady else { return }
        let v2State = buildV2RenderState()
        guard let data = try? JSONEncoder().encode(v2State),
              let json = String(data: data, encoding: .utf8) else { return }
        let rainEnabled = settings.rainAmbient ? "true" : "false"
        let isMuted = settings.muted ? "true" : "false"
        let volPct = settings.volume
        let offset = String(format: "%.1f", Double(currentAnchorOffsetX))
        let js = """
        (function(s){
          var sh = document.getElementById('island-shell');
          if (sh) { sh.style.transform = Math.abs(\(offset)) > 0.5 ? 'translateX(\(offset)px)' : ''; }
          if (typeof window.renderIslandState === 'function') { window.renderIslandState(s); }
          else if (typeof window.__ISLAND_UPDATE__ === 'function') { window.__ISLAND_UPDATE__(s); }
          if (window.__RAIN_AUDIO__ && typeof window.__RAIN_AUDIO__.sync === 'function') {
            window.__RAIN_AUDIO__.sync(\(rainEnabled), \(isMuted), \(volPct));
          }
        })(\(json));
        """
        jsEvalCount += 1
        webView.evaluateJavaScript(js) { [weak self] _, err in
            if let err {
                self?.lastJsError = "push: \(err.localizedDescription)"
                self?.writeRuntimeStatusFile()
            }
        }
    }

    private func writeRuntimeStatusFile() {
        let primaryH = CGDisplayBounds(CGMainDisplayID()).height
        let stageCG = cocoaRectToCG(panel.frame, primaryScreenHeight: primaryH)
        let hitCG = stageLocalHitRectToCG(activeHitRect, stageCocoaFrame: panel.frame, primaryScreenHeight: primaryH)
        var payload: [String: Any] = [
            "pid": ProcessInfo.processInfo.processIdentifier,
            "webReady": webReady,
            "jsEvalCount": jsEvalCount,
            "lastJsError": lastJsError ?? "",
            "windowNumber": panel.windowNumber,
            "windowLevel": panel.level.rawValue,
            "mode": mode.rawValue,
            "pinned": pinned,
            "hasNotch": hasNotch,
            "themePref": themePref,
            "hostTheme": bridgeHostTheme ?? "",
            "effectiveTheme": currentEffectiveTheme(),
            "ignoresMouseEvents": panel.ignoresMouseEvents,
            "screenId": currentScreenId,
            "anchorOffsetX": Double(currentAnchorOffsetX),
            "leftMenuSafeMaxX": Double(lastLeftMenuSafeMaxX),
            "measuredCompactWidth": Double(measuredCompactWidth),
            "persistentStatusItem": statusItem != nil,
            "dynamicHotkeysActive": hotkeys.isApprovalActive,
            "registeredHotkeys": hotkeys.registeredActions.map(\.rawValue).sorted(),
            "cocoaFrame": ["x": panel.frame.minX, "y": panel.frame.minY, "w": panel.frame.width, "h": panel.frame.height],
            "cgFrame": ["x": stageCG.minX, "y": stageCG.minY, "w": stageCG.width, "h": stageCG.height],
            "activeHitRectLocal": ["x": activeHitRect.minX, "y": activeHitRect.minY, "w": activeHitRect.width, "h": activeHitRect.height],
            "activeHitRectCG": ["x": hitCG.minX, "y": hitCG.minY, "w": hitCG.width, "h": hitCG.height],
            "bridgeConnected": collector.bridgeConnected,
            "totalBots": lastCollected.bots.count,
            "needsYouCount": lastCollected.needsYouCount,
            "staleNeedsYouCount": lastCollected.staleNeedsYou.count,
            "ignoredCount": lastCollected.ignoredCount,
            "recentCompletedCount": lastCollected.recentCompleted.count,
            "unreadDoneCount": lastCollected.unreadDoneCount,
            "usageRingsCount": lastCollected.usageRings.count,
            "nodes": lastCollected.nodes.map { ["id": $0.id, "name": $0.name, "online": $0.online, "botCount": $0.botCount] },
            "settings": [
                "voicePack": settings.voicePack,
                "volume": settings.volume,
                "cooldownSec": settings.cooldownSec,
                "muted": settings.muted,
                "rainAmbient": settings.rainAmbient,
                "screenFollow": settings.screenFollow
            ],
            "updatedAt": Date().timeIntervalSince1970 * 1000
        ]
        if let rightMinX = lastRightIconsMinX {
            payload["rightIconsMinX"] = Double(rightMinX)
        }
        if !probedRightIconsMinXByScreen.isEmpty {
            payload["probedRightIconsByScreen"] = probedRightIconsMinXByScreen.mapValues { Double($0) }
        }
        let dir = kRuntimeStatusURL.deletingLastPathComponent()
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try? FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: dir.path)
        if let data = try? JSONSerialization.data(withJSONObject: payload, options: [.prettyPrinted, .sortedKeys]) {
            try? data.write(to: kRuntimeStatusURL, options: .atomic)
            try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: kRuntimeStatusURL.path)
        }
    }

    // MARK: - WKScriptMessageHandler (JS → Swift)

    private func applyReportedHitRect(from dict: [String: Any]) {
        let src = (dict["rect"] as? [String: Any]) ?? dict
        guard let x = (src["x"] as? NSNumber)?.doubleValue,
              let y = (src["y"] as? NSNumber)?.doubleValue,
              let w = (src["width"] as? NSNumber)?.doubleValue,
              let h = (src["height"] as? NSNumber)?.doubleValue else { return }
        let candidate = CGRect(x: x, y: y, width: w, height: h)
        let fallback = defaultHitRect(for: mode, stageSize: panel.frame.size, anchorOffsetX: currentAnchorOffsetX)
        let sanitized = sanitizeHitRect(candidate, stageSize: panel.frame.size, fallback: fallback)
        hasCustomHitRectForMode = true
        let changed = abs(sanitized.minX - activeHitRect.minX) > 0.5
            || abs(sanitized.minY - activeHitRect.minY) > 0.5
            || abs(sanitized.width - activeHitRect.width) > 0.5
            || abs(sanitized.height - activeHitRect.height) > 0.5
        if changed {
            activeHitRect = sanitized
            if mode == .compact {
                let prevWidth = measuredCompactWidth
                measuredCompactWidth = max(180, min(320, sanitized.width))
                if !hasNotch {
                    let primaryH = CGDisplayBounds(CGMainDisplayID()).height
                    let hitCG = stageLocalHitRectToCG(activeHitRect, stageCocoaFrame: panel.frame, primaryScreenHeight: primaryH)
                    let violatesRight = lastRightIconsMinX.map { hitCG.maxX > $0 - 80 } ?? false
                    let violatesLeft = hitCG.minX < lastLeftMenuSafeMaxX + 20
                    if violatesRight || violatesLeft || abs(measuredCompactWidth - prevWidth) > 4 {
                        repositionPanel(animated: false, force: true)
                    }
                }
            }
            evaluateMouseInteraction()
            writeRuntimeStatusFile()
        }
    }

    private func findNeedsCard(byId targetId: String, number: Int?) -> IslandNeedsYouCard? {
        let combined = lastCollected.needsYou + lastCollected.staleNeedsYou
        if let found = combined.first(where: { !$0.uid.isEmpty && $0.uid == targetId }) {
            return found
        }
        if let number, number > 0, let found = combined.first(where: { $0.number == number }) {
            return found
        }
        return combined.first { "item-\($0.number)" == targetId }
    }

    private func removeCardOptimistically(uid: String, number: Int, injectCompleted: IslandRecentCompletedItem?) {
        let nextFresh = lastCollected.needsYou.filter { $0.uid != uid && $0.number != number }
        let nextStale = lastCollected.staleNeedsYou.filter { $0.uid != uid && $0.number != number }
        var nextCompleted = lastCollected.recentCompleted
        if let injectCompleted {
            nextCompleted.insert(injectCompleted, at: 0)
            if nextCompleted.count > 8 { nextCompleted = Array(nextCompleted.prefix(8)) }
        }
        lastCollected = DualEngineCollector.CollectedRaw(
            nodes: lastCollected.nodes,
            bots: lastCollected.bots,
            agents: lastCollected.agents,
            needsYouCount: nextFresh.count,
            needsYou: nextFresh,
            staleNeedsYou: nextStale,
            ignoredCount: injectCompleted == nil ? lastCollected.ignoredCount + 1 : lastCollected.ignoredCount,
            recentCompleted: nextCompleted,
            unreadDoneCount: lastCollected.unreadDoneCount,
            usageRings: lastCollected.usageRings,
            totalAgentsSpawned: lastCollected.totalAgentsSpawned,
            quotaAlert: lastCollected.quotaAlert
        )
        pushSnapshotToWeb()
        writeRuntimeStatusFile()
    }

    private func handleIslandV2Action(type: String, data: [String: Any]) {
        switch type {
        case "toggleExpand":
            if let expanded = data["expanded"] as? Bool {
                setMode(expanded ? .expanded : .compact, toast: nil, reason: "web", triggeredByHover: false)
            } else {
                toggleExpandedDrawer()
            }
        case "togglePin":
            if let explicit = data["pinned"] as? Bool {
                setPinned(explicit)
            } else {
                setPinned(!pinned)
            }
        case "cycleTheme":
            let next: String
            switch themePref {
            case "auto": next = "light"
            case "light": next = "dark"
            default: next = "auto"
            }
            setThemePref(next)
        case "setThemePref":
            if let pref = data["themePref"] as? String {
                setThemePref(pref)
            }
        case "approveToast":
            if mode == .toast {
                handleToastAction(approve: true)
            } else if let item = data["item"] as? [String: Any] {
                let botName = (item["botName"] as? String) ?? ""
                let chatId = (item["chatId"] as? String) ?? ""
                let host = (item["host"] as? String) ?? "local"
                performDeterministicJump(
                    params: [
                        "kind": "needs_you",
                        "botName": botName,
                        "chatId": chatId,
                        "host": host
                    ],
                    fallbackBotName: botName,
                    fallbackChatId: chatId,
                    fallbackHost: host
                )
            }
        case "dismissToast":
            if mode == .toast {
                handleToastAction(approve: false)
            } else if let id = data["id"] as? String, !id.isEmpty {
                snoozedUids.insert(id)
                pushSnapshotToWeb()
            }
        case "triggerDemo":
            triggerDemoApprovalToast()
        case "openNeedsYou":
            let rawItem = data["item"] as? [String: Any]
            let targetId = (data["id"] as? String) ?? (rawItem?["uid"] as? String) ?? (rawItem?["id"] as? String) ?? ""
            let num = (data["number"] as? NSNumber)?.intValue ?? (rawItem?["number"] as? NSNumber)?.intValue
            let matched = findNeedsCard(byId: targetId, number: num)
            let botId = (rawItem?["botId"] as? String) ?? matched?.botId ?? ""
            let botName = (rawItem?["botName"] as? String) ?? matched?.botName ?? ""
            let chatId = (rawItem?["chatId"] as? String) ?? matched?.chatId ?? ""
            let host = (rawItem?["host"] as? String) ?? matched?.host ?? "local"
            let title = (rawItem?["title"] as? String) ?? matched?.title ?? ""
            let kind = (matched?.staleReason != nil || (rawItem?["staleReason"] as? String) != nil) ? "stale" : "needs_you"
            performDeterministicJump(
                params: [
                    "kind": kind,
                    "botId": botId,
                    "botName": botName,
                    "chatId": chatId,
                    "host": host,
                    "title": title
                ],
                fallbackBotName: botName,
                fallbackChatId: chatId,
                fallbackHost: host
            )
        case "completeItem":
            let rawItem = data["item"] as? [String: Any]
            let targetId = (data["uid"] as? String) ?? (data["id"] as? String) ?? (rawItem?["uid"] as? String) ?? ""
            let num = (data["number"] as? NSNumber)?.intValue ?? (rawItem?["number"] as? NSNumber)?.intValue ?? 0
            let matched = findNeedsCard(byId: targetId, number: num)
            let resolvedNum = num > 0 ? num : (matched?.number ?? 0)
            let resolvedUid = targetId.isEmpty ? (matched?.uid ?? "") : targetId
            guard resolvedNum > 0 else { return }
            let botName = (rawItem?["botName"] as? String) ?? matched?.botName ?? "Orca Bot"
            let title = (rawItem?["title"] as? String) ?? matched?.title ?? "事项 #\(resolvedNum)"
            let host = (rawItem?["host"] as? String) ?? matched?.host ?? "local"
            let chatId = (rawItem?["chatId"] as? String) ?? matched?.chatId ?? ""
            let instantWin = IslandRecentCompletedItem(
                id: "item:\(resolvedUid.isEmpty ? String(resolvedNum) : resolvedUid)",
                source: "item",
                number: resolvedNum,
                botName: botName,
                chatId: chatId,
                workspaceId: nil,
                terminalId: nil,
                host: host,
                title: title,
                summary: "已在 Orca 灵动岛确认完结",
                completedAt: Date().timeIntervalSince1970 * 1000,
                isUnread: false
            )
            removeCardOptimistically(uid: resolvedUid, number: resolvedNum, injectCompleted: instantWin)
            collector.completeItem(number: resolvedNum, uid: resolvedUid, host: host, title: title, botName: botName, chatId: chatId) { [weak self] _ in
                self?.triggerRefresh()
            }
        case "ignoreItem":
            let rawItem = data["item"] as? [String: Any]
            let uid = (data["uid"] as? String) ?? (data["id"] as? String) ?? (rawItem?["uid"] as? String) ?? ""
            let num = (data["number"] as? NSNumber)?.intValue ?? (rawItem?["number"] as? NSNumber)?.intValue ?? 0
            guard !uid.isEmpty else { return }
            removeCardOptimistically(uid: uid, number: num, injectCompleted: nil)
            collector.ignoreItem(uid: uid) { [weak self] _ in
                self?.triggerRefresh()
            }
        case "batchResolveStale":
            let resolveMode = (data["mode"] as? String) ?? "ignore"
            let items = lastCollected.staleNeedsYou
            guard !items.isEmpty else { return }
            if resolveMode == "done" {
                batchProgressText = "正在完结 0/\(items.count)…"
                pushSnapshotToWeb()
            }
            collector.batchResolveStale(
                mode: resolveMode,
                items: items,
                onProgress: { [weak self] done, total in
                    self?.batchProgressText = "正在完结 \(done)/\(total)…"
                    self?.pushSnapshotToWeb()
                },
                completion: { [weak self] _, _ in
                    self?.batchProgressText = nil
                    self?.triggerRefresh()
                }
            )
        case "restoreIgnored":
            collector.restoreIgnored { [weak self] _ in
                self?.triggerRefresh()
            }
        case "markCompletedSeen":
            markCompletedSeenNow()
        case "openCompleted":
            let rawItem = data["item"] as? [String: Any]
            let targetId = (data["id"] as? String) ?? (rawItem?["id"] as? String) ?? ""
            let matched = lastCollected.recentCompleted.first { $0.id == targetId }
            markCompletedSeenNow(at: matched?.completedAt)
            let botName = matched?.botName ?? (rawItem?["botName"] as? String) ?? ""
            let chatId = matched?.chatId ?? (rawItem?["chatId"] as? String) ?? ""
            let host = matched?.host ?? (rawItem?["host"] as? String) ?? "local"
            let wid = matched?.workspaceId ?? (rawItem?["workspaceId"] as? String) ?? ""
            let tid = matched?.terminalId ?? (rawItem?["terminalId"] as? String) ?? ""
            let title = matched?.title ?? (rawItem?["title"] as? String) ?? ""
            var params: [String: Any] = [
                "kind": "completed",
                "botName": botName,
                "chatId": chatId,
                "host": host,
                "title": title
            ]
            if !wid.isEmpty { params["workspaceId"] = wid }
            if !tid.isEmpty { params["terminalId"] = tid }
            performDeterministicJump(
                params: params,
                fallbackBotName: botName,
                fallbackChatId: chatId,
                fallbackHost: host
            )
        case "openSession":
            let rawSession = data["session"] as? [String: Any]
            let targetId = (data["id"] as? String) ?? (rawSession?["id"] as? String) ?? ""
            let matched = lastCollected.agents.first { $0.id == targetId }
            let tid = (rawSession?["terminalId"] as? String) ?? matched?.terminalId ?? ""
            let wid = (rawSession?["workspaceId"] as? String) ?? matched?.workspaceId ?? ""
            let botName = (rawSession?["botName"] as? String) ?? matched?.botName ?? matched?.title ?? ""
            let wsName = (rawSession?["workspaceName"] as? String) ?? matched?.workspace ?? ""
            let title = (rawSession?["name"] as? String) ?? matched?.title ?? ""
            let host = (rawSession?["host"] as? String) ?? matched?.host ?? "local"
            var params: [String: Any] = [
                "kind": "session",
                "botName": botName,
                "workspaceName": wsName,
                "title": title,
                "host": host
            ]
            if !tid.isEmpty { params["terminalId"] = tid }
            if !wid.isEmpty { params["workspaceId"] = wid }
            performDeterministicJump(params: params)
        case "selectPack":
            if let rawPack = data["pack"] as? String {
                let canonical = canonicalPackId(from: rawPack)
                updateSettings { $0.voicePack = canonical }
            }
        case "previewCue":
            let rawCue = (data["cue"] as? String) ?? "done"
            let rawPack = (data["pack"] as? String) ?? settings.voicePack
            let canonicalPack = canonicalPackId(from: rawPack)
            let canonicalCat = canonicalCueCategory(from: rawCue)
            let res = soundEngine.play(
                packId: canonicalPack,
                category: canonicalCat,
                volume: settings.volume,
                cooldownSec: 0,
                muted: settings.muted,
                force: true
            )
            if let label = res.label { lastSoundLabel = label }
            pushSnapshotToWeb()
        case "setVolume":
            let rawVol = (data["volume"] as? NSNumber)?.doubleValue
            let rawPct = (data["percent"] as? NSNumber)?.doubleValue
            let nextVol = normalizeVolumePercent(volume: rawVol, percent: rawPct, fallback: settings.volume)
            updateSettings { $0.volume = nextVol }
        case "toggleMute":
            if let explicit = data["muted"] as? Bool {
                updateSettings { $0.muted = explicit }
            } else {
                updateSettings { $0.muted.toggle() }
            }
        case "toggleRain":
            if let explicit = data["rainAmbient"] as? Bool {
                updateSettings { $0.rainAmbient = explicit }
            } else {
                updateSettings { $0.rainAmbient.toggle() }
            }
        case "showContextMenu":
            let menu = buildContextMenu()
            menu.popUp(positioning: nil, at: NSEvent.mouseLocation, in: nil)
        default:
            break
        }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        if message.name == "hitRect" || message.name == "reportHitRect" {
            if let dict = message.body as? [String: Any] {
                applyReportedHitRect(from: dict)
            }
            return
        }
        if message.name == "islandAction" {
            if let dict = message.body as? [String: Any],
               let type = dict["type"] as? String {
                let data = (dict["data"] as? [String: Any]) ?? dict
                handleIslandV2Action(type: type, data: data)
            }
            return
        }
        if message.name == "setIslandMode" {
            let modeStr: String?
            if let s = message.body as? String {
                modeStr = s
            } else if let dict = message.body as? [String: Any] {
                modeStr = dict["mode"] as? String
            } else {
                modeStr = nil
            }
            if let modeStr, let next = IslandMode(rawValue: modeStr) {
                setMode(next, toast: next == .toast ? activeToast : nil, reason: "web", triggeredByHover: false)
            }
            return
        }
        if message.name == "togglePin" {
            if let dict = message.body as? [String: Any], let explicit = dict["pinned"] as? Bool {
                setPinned(explicit)
            } else if let explicit = message.body as? Bool {
                setPinned(explicit)
            } else {
                setPinned(!pinned)
            }
            return
        }

        guard let body = message.body as? [String: Any] else { return }
        if let type = body["type"] as? String {
            if type == "hitRect" {
                applyReportedHitRect(from: body)
                return
            }
            let data = (body["data"] as? [String: Any]) ?? body
            handleIslandV2Action(type: type, data: data)
            return
        }
        guard let action = body["action"] as? String else { return }

        switch action {
        case "reportHitRect": applyReportedHitRect(from: body)
        case "setIslandMode":
            if let m = body["mode"] as? String, let next = IslandMode(rawValue: m) {
                setMode(next, toast: next == .toast ? activeToast : nil, reason: "web", triggeredByHover: false)
            }
        case "togglePin":
            if let explicit = body["pinned"] as? Bool { setPinned(explicit) } else { setPinned(!pinned) }
        case "setPinned":
            if let explicit = body["pinned"] as? Bool { setPinned(explicit) }
        case "toggle": toggleExpandedDrawer()
        case "collapse": setMode(.compact, toast: nil, reason: "web", triggeredByHover: false)
        case "expand": setMode(.expanded, toast: nil, reason: "web", triggeredByHover: false)
        case "demoToast": triggerDemoApprovalToast()
        case "toastApprove": handleToastAction(approve: true)
        case "toastDismiss": handleToastAction(approve: false)
        case "refresh": triggerRefresh()
        case "setPack":
            if let id = body["pack"] as? String { updateSettings { $0.voicePack = canonicalPackId(from: id) } }
        case "setVolume":
            let rawVol = (body["volume"] as? NSNumber)?.doubleValue
            let rawPct = (body["percent"] as? NSNumber)?.doubleValue
            let nextVol = normalizeVolumePercent(volume: rawVol, percent: rawPct, fallback: settings.volume)
            updateSettings { $0.volume = nextVol }
        case "setCooldown":
            if let c = (body["cooldownSec"] as? NSNumber)?.intValue {
                updateSettings { $0.cooldownSec = max(0, min(120, c)) }
            }
        case "toggleMute": updateSettings { $0.muted.toggle() }
        case "toggleRain": updateSettings { $0.rainAmbient.toggle() }
        case "setFollow":
            if let f = body["screenFollow"] as? String {
                updateSettings { $0.screenFollow = f }
                repositionPanel(animated: true, force: true)
            }
        case "testSound":
            let cat = canonicalCueCategory(from: (body["category"] as? String) ?? "task.complete")
            let pack = canonicalPackId(from: (body["pack"] as? String) ?? settings.voicePack)
            let res = soundEngine.play(packId: pack, category: cat, volume: settings.volume, cooldownSec: 0, muted: settings.muted, force: true)
            if let label = res.label { lastSoundLabel = label }
            pushSnapshotToWeb()
        case "importPack": menuImportPack()
        case "openNeedsYou":
            let botName = (body["botName"] as? String) ?? ""
            let chatId = (body["chatId"] as? String) ?? ""
            let host = (body["host"] as? String) ?? "local"
            collector.jumpToBotChat(botName: botName, chatId: chatId, host: host)
        case "focusAgent":
            if let tid = body["terminalId"] as? String, !tid.isEmpty {
                collector.postBridgeAction(method: "terminal.focus", params: ["terminalId": tid])
            } else if let wid = body["workspaceId"] as? String, !wid.isEmpty {
                collector.postBridgeAction(method: "workspace.open", params: ["workspaceId": wid])
            }
            if let orca = NSWorkspace.shared.runningApplications.first(where: { $0.bundleIdentifier == "com.stablyai.orca" }) {
                orca.activate()
            }
        default:
            break
        }
    }
}

// MARK: - Entrypoint (Single-Instance Dispatch)

let args = CommandLine.arguments
if args.contains("--status-json") {
    if let data = try? Data(contentsOf: kRuntimeStatusURL), let s = String(data: data, encoding: .utf8) {
        print(s)
        exit(0)
    } else {
        print("{\"running\":false}")
        exit(1)
    }
}

let existing = NSRunningApplication.runningApplications(withBundleIdentifier: kIslandAppBundleId)
    .filter { $0.processIdentifier != ProcessInfo.processInfo.processIdentifier }

if !existing.isEmpty {
    var cmd = "toggle"
    var userInfo: [String: String] = [:]
    if let idx = args.firstIndex(of: "--snapshot"), idx + 1 < args.count {
        cmd = "snapshot"
        userInfo["arg"] = args[idx + 1]
    }
    else if args.contains("--expand-stale") { cmd = "expand-stale" }
    else if args.contains("--expand-keep-unread") { cmd = "expand-keep-unread" }
    else if args.contains("--expand-mixer") { cmd = "expand-mixer" }
    else if args.contains("--expand-audio") { cmd = "expand-audio" }
    else if args.contains("--expand-needs") { cmd = "expand-needs" }
    else if args.contains("--expand-overview") { cmd = "expand-overview" }
    else if args.contains("--expand") { cmd = "expand" }
    else if args.contains("--collapse") { cmd = "collapse" }
    else if args.contains("--pin") { cmd = "pin" }
    else if args.contains("--unpin") { cmd = "unpin" }
    else if args.contains("--demo-toast") { cmd = "demo" }
    else if args.contains("--mute") { cmd = "mute" }
    else if args.contains("--theme-light") { cmd = "theme-light" }
    else if args.contains("--theme-dark") { cmd = "theme-dark" }
    else if args.contains("--theme-auto") { cmd = "theme-auto" }
    else if args.contains("--refresh") { cmd = "refresh" }
    userInfo["command"] = cmd

    DistributedNotificationCenter.default().postNotificationName(
        kIslandControlNotification,
        object: nil,
        userInfo: userInfo,
        deliverImmediately: true
    )
    usleep(cmd == "snapshot" ? 350_000 : 120_000)
    exit(0)
}

let app = NSApplication.shared
let delegate = IslandAppDelegate()
app.delegate = delegate
app.run()
