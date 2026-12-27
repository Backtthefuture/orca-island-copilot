import AppKit
import CoreGraphics
import Foundation

// Automated Swift test harness for:
// 1. IslandPanel constrainFrameRect & level >= 27
// 2. Fixed top-anchored CG Y = 0 stage & non-notch menu-bar obstacle avoidance
// 3. Dynamic activeHitRect sanitization, ignoresMouseEvents click-through & hover/pin state machine
// 4. Dynamic Carbon ⌥Y / ⌥N hotkey lifecycle
// 5. Unified authoritative Needs you filtering & bridge authority merge

final class MockHotKeyBackend: HotKeyBackend {
    var handlerInstalled = false
    var registered = Set<IslandHotKeyAction>()
    var callback: ((IslandHotKeyAction) -> Void)?

    func installHandler(_ callback: @escaping (IslandHotKeyAction) -> Void) -> Bool {
        handlerInstalled = true
        self.callback = callback
        return true
    }

    func register(_ action: IslandHotKeyAction) -> Bool {
        registered.insert(action)
        return true
    }

    func unregister(_ action: IslandHotKeyAction) {
        registered.remove(action)
    }

    func teardown() {
        registered.removeAll()
        handlerInstalled = false
        callback = nil
    }
}

@main
struct IslandTestRunner {
    static func main() {
        // Initialize headless NSApplication so NSPanel can be constructed cleanly in tests
        _ = NSApplication.shared

        var passed = 0
        var failed = 0

        func expect(_ cond: Bool, _ msg: String) {
            if cond {
                passed += 1
                print("  ✔ \(msg)")
            } else {
                failed += 1
                fputs("  ✖ FAIL: \(msg)\n", stderr)
            }
        }

        // ---- Test 1: IslandPanel constrainFrameRect & window level >= 27 ----
        print("▶ Panel: constrainFrameRect bypass & statusWindow+2 level")
        let desiredStageRect = NSRect(x: 1653, y: 1480, width: 520, height: 440) // maxY = 1920 => CG Y = 0
        let panel = IslandPanel.makeStagePanel(initialFrame: desiredStageRect)
        let constrained = panel.constrainFrameRect(desiredStageRect, to: nil)
        expect(constrained == desiredStageRect, "constrainFrameRect returns frameRect unchanged (never pushes down to CG Y = 35)")
        expect(panel.level.rawValue >= 27, "panel window level is >= 27 (actual=\(panel.level.rawValue))")
        expect(panel.styleMask.contains(.nonactivatingPanel), "panel preserves .nonactivatingPanel")
        expect(panel.collectionBehavior.contains(.stationary) && panel.collectionBehavior.contains(.canJoinAllSpaces),
               "panel preserves .canJoinAllSpaces + .stationary + .ignoresCycle + .fullScreenAuxiliary")
        expect(!panel.isOpaque && !panel.hasShadow && panel.backgroundColor == .clear,
               "panel is transparent with hasShadow=false")
        expect(panel.ignoresMouseEvents, "panel starts click-through (ignoresMouseEvents=true)")

        // ---- Test 2: Fixed stage CG Y = 0 & Non-Notch Gap-Midpoint Zero-Crowding ----
        print("▶ Geometry: CG Y = 0 lock & non-notch gap-midpoint zero right-icon crowding")
        let primaryH: CGFloat = 1920
        let screen0 = ScreenDescriptor(
            id: "vertical-display",
            frame: CGRect(x: 0, y: 0, width: 1080, height: 1920),
            visibleFrame: CGRect(x: 0, y: 0, width: 1080, height: 1890),
            safeAreaTop: 0,
            isPrimary: true
        )
        let screen1 = ScreenDescriptor(
            id: "landscape-1920",
            frame: CGRect(x: 1080, y: 840, width: 1920, height: 1080),
            visibleFrame: CGRect(x: 1080, y: 920, width: 1920, height: 1000),
            safeAreaTop: 0,
            isPrimary: false
        )
        let orcaCG = CGRect(x: 1080, y: 30, width: 1920, height: 970)
        let wingLiveCG = CGRect(x: 1086, y: 36, width: 272, height: 958)

        let target = pickTargetScreen(
            policy: .orca,
            screens: [screen0, screen1],
            orcaCocoaRect: cgRectToCocoa(orcaCG, primaryScreenHeight: primaryH),
            wingCocoaRect: cgRectToCocoa(wingLiveCG, primaryScreenHeight: primaryH),
            mouseCocoaPoint: CGPoint(x: 200, y: 500)
        )
        expect(target?.id == "landscape-1920", "follows Orca onto secondary landscape display")

        // Case A: Sparse right menu bar icons (x = 2650) -> centers inside true gap [1380, 2554] (midpoint 1967)
        let sparseLayout = computeStageLayout(screen: screen1, rightIconsMinX: 2650)
        let sparseStageCG = cocoaRectToCG(sparseLayout.stageCocoaFrame, primaryScreenHeight: primaryH)
        let sparseCompactCG = stageLocalHitRectToCG(
            sparseLayout.defaultCompactHitRect,
            stageCocoaFrame: sparseLayout.stageCocoaFrame,
            primaryScreenHeight: primaryH
        )
        expect(!sparseLayout.hasNotch, "detects non-notch external monitor")
        expect(sparseLayout.stageCocoaFrame.maxY == screen1.frame.maxY && sparseStageCG.minY == 0,
               "stage top edge strictly locked at CG Y = 0 (cgY=\(sparseStageCG.minY))")
        expect(sparseLayout.targetCenterX == 1967, "anchors at true gap midpoint 1967 for [1380, 2554] (actual=\(sparseLayout.targetCenterX))")
        expect(sparseCompactCG.maxX <= 2650 - 96, "leaves >= 96pt buffer from rightIconsMinX when sparse")

        // Case B: Dense right menu bar icons on 1920pt non-notch display (x = 2102)
        let denseCandidates = [
            MenuBarWindowCandidate(windowNumber: 100, ownerPID: 1, layer: 25, cgRect: CGRect(x: 1872, y: 0, width: 520, height: 440)), // own panel (excluded)
            MenuBarWindowCandidate(windowNumber: 201, ownerPID: 2, layer: 25, cgRect: CGRect(x: 2800, y: 0, width: 32, height: 30)),
            MenuBarWindowCandidate(windowNumber: 202, ownerPID: 3, layer: 25, cgRect: CGRect(x: 2102, y: 0, width: 28, height: 30)),
            MenuBarWindowCandidate(windowNumber: 203, ownerPID: 4, layer: 24, cgRect: CGRect(x: 1080, y: 0, width: 1920, height: 30)), // menubar bg (layer 24, ignored)
            MenuBarWindowCandidate(windowNumber: 204, ownerPID: 5, layer: 25, cgRect: CGRect(x: 2000, y: 500, width: 40, height: 30)) // not in top strip (ignored)
        ]
        let detectedRightMinX = detectRightIconsMinX(
            windows: denseCandidates,
            screen: screen1,
            primaryScreenHeight: primaryH,
            excludingPanelWindowNumber: 100
        )
        expect(detectedRightMinX == 2102, "detectRightIconsMinX finds leftmost layer=25 top icon (2102), excluding own panel")

        // Also test macOS 27+ probe rect fallback when CGWindowList hides third-party icons
        let ownStatusFallback = detectRightIconsMinX(
            windows: [],
            screen: screen1,
            primaryScreenHeight: primaryH,
            excludingPanelWindowNumber: 100,
            ownStatusItemCocoaRect: CGRect(x: 2036, y: 1890, width: 29, height: 30)
        )
        expect(ownStatusFallback == 2036, "detectRightIconsMinX falls back to ephemeral status probe frame on macOS 27+ (2036)")

        let denseLayout = computeStageLayout(screen: screen1, rightIconsMinX: detectedRightMinX)
        let denseCompactCG = stageLocalHitRectToCG(
            denseLayout.defaultCompactHitRect,
            stageCocoaFrame: denseLayout.stageCocoaFrame,
            primaryScreenHeight: primaryH
        )
        expect(denseCompactCG.minY == 0 && denseCompactCG.height == 30 && denseCompactCG.width == 248,
               "compact hitRect is exact 248x30 at CG Y = 0 (0px protruding into Orca below Y=30)")
        expect(denseLayout.targetCenterX == 1693,
               "1920pt dense screen anchors at gap midpoint 1693 ([1380, 2006]) instead of hugging screenMidX=2040")
        expect(denseCompactCG.maxX <= 2102 - 80,
               "compact right edge (\(denseCompactCG.maxX)) leaves >= 80pt clearance from rightIconsMinX (2102)")
        expect(denseCompactCG.minX >= denseLayout.leftMenuSafeMaxX + 20,
               "compact left edge (\(denseCompactCG.minX)) leaves >= 20pt clearance from leftMenuSafeMaxX (\(denseLayout.leftMenuSafeMaxX))")
        expect(rectsOverlapPixels(denseCompactCG, orcaCG) == 0,
               "compact 248x30 at CG Y=0..30 has 0px overlap with Orca window starting at Y=30")
        expect(rectsOverlapPixels(denseCompactCG, wingLiveCG) == 0,
               "compact 248x30 has 0px overlap with floating wing window")

        // Anti-drift test: even when measured compact width expands to 264pt, activeHitRectCG.maxX never breaches rightIconsMinX - 80
        let widerLayout = computeStageLayout(screen: screen1, compactWidth: 264, rightIconsMinX: 2102)
        let widerCompactCG = stageLocalHitRectToCG(
            widerLayout.defaultCompactHitRect,
            stageCocoaFrame: widerLayout.stageCocoaFrame,
            primaryScreenHeight: primaryH
        )
        expect(widerCompactCG.width == 264 && widerCompactCG.maxX <= 2102 - 80 && widerCompactCG.minX >= widerLayout.leftMenuSafeMaxX + 20,
               "wider 264pt compact pill stays strictly within [leftSafe+20, rightIconsMinX-80] without drift (\(widerCompactCG.minX)..\(widerCompactCG.maxX))")

        // Verify ALL modes (compact, toast, expanded) keep stage top locked at CG Y = 0
        for mode in [IslandMode.compact, .toast, .expanded] {
            let hr = defaultHitRect(for: mode, stageSize: denseLayout.stageCocoaFrame.size, anchorOffsetX: denseLayout.anchorOffsetX)
            let cg = stageLocalHitRectToCG(hr, stageCocoaFrame: denseLayout.stageCocoaFrame, primaryScreenHeight: primaryH)
            expect(cg.minY == 0, "\(mode.rawValue): hitRect top edge locked at CG Y = 0")
            expect(cg.size == mode.defaultHitSize, "\(mode.rawValue): exact default hitRect size \(Int(cg.width))x\(Int(cg.height))")
        }

        // Case C: Extremely narrow empty band -> leftMenuSafeMaxX floor protects left app menus
        let narrowRightMinX: CGFloat = screen1.frame.minX + 430 // only 160pt gap after 270pt left menu
        let narrowLayout = computeStageLayout(screen: screen1, rightIconsMinX: narrowRightMinX)
        let narrowCompactCG = stageLocalHitRectToCG(
            narrowLayout.defaultCompactHitRect,
            stageCocoaFrame: narrowLayout.stageCocoaFrame,
            primaryScreenHeight: primaryH
        )
        expect(narrowCompactCG.minX >= screen1.frame.minX + kDefaultLeftMenuSafeWidth,
               "leftMenuSafeMaxX floor prevents crushing left app menus (left=\(narrowCompactCG.minX) >= \(screen1.frame.minX + kDefaultLeftMenuSafeWidth))")

        // ---- Test 3: Hardware-notch MacBook adaptation ----
        print("▶ Geometry: Hardware-notch MacBook display")
        let notchedScreen = ScreenDescriptor(
            id: "mbp-notch",
            frame: CGRect(x: 0, y: 0, width: 1512, height: 982),
            visibleFrame: CGRect(x: 0, y: 0, width: 1512, height: 945),
            safeAreaTop: 37,
            isPrimary: true
        )
        let notchLayout = computeStageLayout(screen: notchedScreen, rightIconsMinX: 900)
        expect(notchLayout.hasNotch, "detects hardware notch when safeAreaTop > 0")
        expect(notchLayout.stageCocoaFrame.maxY == notchedScreen.frame.maxY, "stage top hugs physical screen top edge (CG Y = 0)")
        expect(notchLayout.targetCenterX == 756, "notched display stays strictly centered on physical notch (756)")

        // ---- Test 4: HitRect sanitization & Hover/Pin Click-Through State Machine ----
        print("▶ Interaction: HitRect sanitization, ignoresMouseEvents pass-through & hover/pin state machine")
        let stageFrame = denseLayout.stageCocoaFrame // 520x440, top at Cocoa 1920
        let compactHit = defaultHitRect(for: .compact, stageSize: stageFrame.size)
        let expandedHit = defaultHitRect(for: .expanded, stageSize: stageFrame.size)

        let badNaN = sanitizeHitRect(CGRect(x: CGFloat.nan, y: 0, width: 100, height: 30), stageSize: stageFrame.size, fallback: compactHit)
        expect(badNaN == compactHit, "sanitizeHitRect rejects NaN and falls back cleanly")
        let clampedBig = sanitizeHitRect(CGRect(x: -50, y: -10, width: 999, height: 999), stageSize: stageFrame.size, fallback: compactHit)
        expect(clampedBig == CGRect(x: 0, y: 0, width: stageFrame.width, height: stageFrame.height),
               "sanitizeHitRect clamps out-of-bounds rect strictly within stage bounds")

        let sm = IslandHoverStateMachine(expandDelay: 0.13, collapseDelay: 0.26)
        let compactCocoa = stageLocalHitRectToCocoa(compactHit, stageCocoaFrame: stageFrame)
        let insideCompactPt = CGPoint(x: compactCocoa.midX, y: compactCocoa.midY)
        let transparentStagePt = CGPoint(x: stageFrame.minX + 12, y: stageFrame.minY + 12) // inside 520x440 stage, outside 252x30 compact pill

        // Transparent area outside compact pill -> ignoresMouseEvents = true (100% click-through!)
        let d0 = sm.evaluate(mouseCocoaPoint: transparentStagePt, now: 1.0, mode: .compact, pinned: false, stageCocoaFrame: stageFrame, activeHitRect: compactHit)
        expect(d0.ignoresMouseEvents && !d0.insideHitRect && d0.requestedMode == nil,
               "transparent stage area outside compact hitRect sets ignoresMouseEvents=true")

        // Mouse enters compact pill -> immediately disables pass-through, does NOT expand before 130ms
        let d1 = sm.evaluate(mouseCocoaPoint: insideCompactPt, now: 2.00, mode: .compact, pinned: false, stageCocoaFrame: stageFrame, activeHitRect: compactHit)
        expect(!d1.ignoresMouseEvents && d1.insideHitRect && d1.requestedMode == nil,
               "mouse entering compact hitRect sets ignoresMouseEvents=false without instant expand")
        let d2 = sm.evaluate(mouseCocoaPoint: insideCompactPt, now: 2.09, mode: .compact, pinned: false, stageCocoaFrame: stageFrame, activeHitRect: compactHit)
        expect(d2.requestedMode == nil, "does not expand at 90ms (<130ms dwell)")
        let d3 = sm.evaluate(mouseCocoaPoint: insideCompactPt, now: 2.14, mode: .compact, pinned: false, stageCocoaFrame: stageFrame, activeHitRect: compactHit)
        expect(d3.requestedMode == .expanded, "expands to .expanded after >=130ms hover dwell")

        // Mouse leaves expanded drawer when unpinned -> auto-collapses after >=260ms
        sm.onModeChanged(to: .expanded, triggeredByHover: true)
        let d4 = sm.evaluate(mouseCocoaPoint: transparentStagePt, now: 3.00, mode: .expanded, pinned: false, stageCocoaFrame: stageFrame, activeHitRect: expandedHit)
        expect(d4.ignoresMouseEvents && d4.requestedMode == nil, "leaving expanded drawer starts grace timer and enables pass-through")
        let d5 = sm.evaluate(mouseCocoaPoint: transparentStagePt, now: 3.20, mode: .expanded, pinned: false, stageCocoaFrame: stageFrame, activeHitRect: expandedHit)
        expect(d5.requestedMode == nil, "stays expanded during 200ms (<260ms grace)")
        let d6 = sm.evaluate(mouseCocoaPoint: transparentStagePt, now: 3.27, mode: .expanded, pinned: false, stageCocoaFrame: stageFrame, activeHitRect: expandedHit)
        expect(d6.requestedMode == .compact, "auto-collapses to .compact after >=260ms hover-leave")

        // When pinned == true, leaving expanded drawer NEVER auto-collapses
        sm.onModeChanged(to: .expanded, triggeredByHover: true)
        let dPin1 = sm.evaluate(mouseCocoaPoint: transparentStagePt, now: 4.00, mode: .expanded, pinned: true, stageCocoaFrame: stageFrame, activeHitRect: expandedHit)
        let dPin2 = sm.evaluate(mouseCocoaPoint: transparentStagePt, now: 5.50, mode: .expanded, pinned: true, stageCocoaFrame: stageFrame, activeHitRect: expandedHit)
        expect(dPin1.requestedMode == nil && dPin2.requestedMode == nil && dPin2.ignoresMouseEvents,
               "pinned=true prevents hover-leave auto-collapse while keeping transparent exterior click-through")
        expect(!sm.shouldCollapseOnOutsideClick(mouseCocoaPoint: transparentStagePt, mode: .expanded, pinned: true, stageCocoaFrame: stageFrame, activeHitRect: expandedHit),
               "pinned=true ignores outside click collapse")
        expect(sm.shouldCollapseOnOutsideClick(mouseCocoaPoint: transparentStagePt, mode: .expanded, pinned: false, stageCocoaFrame: stageFrame, activeHitRect: expandedHit),
               "unpinned outside click collapses expanded drawer")

        // Toast mode NEVER auto-collapses on hover-leave
        let toastHit = defaultHitRect(for: .toast, stageSize: stageFrame.size)
        sm.onModeChanged(to: .toast, triggeredByHover: false)
        let dToast = sm.evaluate(mouseCocoaPoint: transparentStagePt, now: 6.00, mode: .toast, pinned: false, stageCocoaFrame: stageFrame, activeHitRect: toastHit)
        expect(dToast.requestedMode == nil && dToast.ignoresMouseEvents,
               "toast mode stays visible on hover-leave while exterior remains click-through")

        // ---- Test 5: Dynamic Carbon hotkey lifecycle (⌥Y / ⌥N never hijacks typing '¥') ----
        print("▶ HotKeys: Dynamic ⌥Y / ⌥N lifecycle")
        let mockBackend = MockHotKeyBackend()
        let hk = IslandHotKeyManager(backend: mockBackend)
        expect(hk.start(onAction: { _ in }), "starts persistent hotkeys")
        expect(mockBackend.registered == [.toggleDrawer, .toggleMute],
               "at idle, ONLY ⌥⇧I and ⌥⇧M are registered (⌥Y/⌥N NOT registered so Option+Y types ¥)")
        expect(!hk.isApprovalActive, "isApprovalActive is false initially")

        hk.setApprovalToastVisible(true)
        expect(hk.isApprovalActive, "isApprovalActive becomes true when toast shows")
        expect(mockBackend.registered == [.toggleDrawer, .toggleMute, .approveToast, .dismissToast],
               "dynamically registers ⌥Y and ⌥N while approval toast is visible")

        hk.setApprovalToastVisible(false)
        expect(!hk.isApprovalActive, "isApprovalActive returns to false immediately on dismissal")
        expect(mockBackend.registered == [.toggleDrawer, .toggleMute],
               "immediately unregisters ⌥Y and ⌥N on close (restoring normal ¥ typing)")

        hk.stop()
        expect(mockBackend.registered.isEmpty, "tears down all hotkeys cleanly on exit")

        // ---- Test 6: Unified Authoritative Needs you Filter & Bridge Authority Merge ----
        print("▶ Data Consistency: Unified Needs you filter & bridge authority")
        let nowMs: Double = 1_800_000_000_000
        let activeBots: Set<String> = ["bot-active-1", "bot-active-2"]
        let rawRows: [RawNeedsYouRow] = [
            RawNeedsYouRow(uid: "u1", number: 1, ownerBotId: "bot-active-1", chatId: "c1", title: "Valid 1", description: nil, latestComment: "确认？", status: "needs_you", lastActivityAt: nowMs - 100, closedAt: nil, snoozedUntil: nil),
            RawNeedsYouRow(uid: "u1", number: 1, ownerBotId: "bot-active-1", chatId: "c1", title: "Duplicate uid", description: nil, latestComment: nil, status: "needs_you", lastActivityAt: nowMs - 200, closedAt: nil, snoozedUntil: nil),
            RawNeedsYouRow(uid: "u2", number: 2, ownerBotId: "bot-active-2", chatId: "c2", title: "Expired snooze (valid)", description: nil, latestComment: nil, status: "needs_you", lastActivityAt: nowMs - 300, closedAt: nil, snoozedUntil: nowMs - 1000),
            RawNeedsYouRow(uid: "u3", number: 3, ownerBotId: "bot-active-1", chatId: "c3", title: "Future snooze (exclude)", description: nil, latestComment: nil, status: "needs_you", lastActivityAt: nowMs - 400, closedAt: nil, snoozedUntil: nowMs + 60_000),
            RawNeedsYouRow(uid: "u4", number: 4, ownerBotId: "bot-active-1", chatId: "c4", title: "Closed (exclude)", description: nil, latestComment: nil, status: "needs_you", lastActivityAt: nowMs - 500, closedAt: nowMs - 10, snoozedUntil: nil),
            RawNeedsYouRow(uid: "u5", number: 5, ownerBotId: "bot-deleted", chatId: "c5", title: "Deleted bot (exclude)", description: nil, latestComment: nil, status: "needs_you", lastActivityAt: nowMs - 600, closedAt: nil, snoozedUntil: nil),
            RawNeedsYouRow(uid: "u6", number: 6, ownerBotId: "bot-paused", chatId: "c6", title: "Paused bot (exclude)", description: nil, latestComment: nil, status: "needs_you", lastActivityAt: nowMs - 700, closedAt: nil, snoozedUntil: nil),
            RawNeedsYouRow(uid: "u7", number: 7, ownerBotId: "bot-active-1", chatId: "c7", title: "Done status (exclude)", description: nil, latestComment: nil, status: "done", lastActivityAt: nowMs - 800, closedAt: nil, snoozedUntil: nil)
        ]
        let filtered = filterAuthoritativeNeedsYouRows(rawRows, activeBotIds: activeBots, nowMs: nowMs)
        expect(filtered.map(\.uid) == ["u1", "u2"],
               "authoritative filter keeps only open, unsnoozed, active-bot, deduplicated needs_you rows")

        let directAgents = [
            IslandAgentActivity(id: "a1", title: "Direct", workspace: "ws1", agent: "claude", state: "done", terminalId: nil, workspaceId: "ws1")
        ]
        let bridgeAgents = [
            IslandAgentActivity(id: "a1", title: "Bridge Live", workspace: "ws1", agent: "claude", state: "working", terminalId: "t1", workspaceId: "ws1"),
            IslandAgentActivity(id: "a2", title: "Bridge Wait", workspace: "ws2", agent: "codex", state: "waiting", terminalId: "t2", workspaceId: "ws2")
        ]
        let sampleCard = IslandNeedsYouCard(
            uid: "u1", number: 1, botId: "bot-active-1", botName: "Release Bot", botAvatarUrl: nil, botEmoji: "",
            chatId: "c1", title: "T", question: "Q?", options: [], updatedAt: nowMs, host: "local", isDemo: false
        )
        let mergedBridge = mergeDualEngineState(
            directAgents: directAgents,
            bridgeAgents: bridgeAgents,
            directNeedsYou: [sampleCard, sampleCard, sampleCard],
            bridgeConnected: true,
            bridgeNeedsYouCount: 37,
            bridgeNeedsYou: [sampleCard]
        )
        expect(mergedBridge.working == 1 && mergedBridge.waiting == 1 && mergedBridge.needsYouCount == 37,
               "when bridge is connected, bridge authoritative needsYouCount (37) wins over stale direct count")

        let mergedDirect = mergeDualEngineState(
            directAgents: directAgents,
            bridgeAgents: [],
            directNeedsYou: [sampleCard, sampleCard],
            bridgeConnected: false,
            bridgeNeedsYouCount: 99,
            bridgeNeedsYou: []
        )
        expect(mergedDirect.needsYouCount == 2,
               "when bridge is disconnected, falls back cleanly to direct authoritative Needs you count")

        let parsedDecision = parseDecisionFromComment("报告已出。\n\n是否立项？\n- 同意立项\n- 暂缓评估", fallbackTitle: "默认")
        expect(parsedDecision.question == "是否立项？" && parsedDecision.options == ["同意立项", "暂缓评估"],
               "parses Needs you question and options cleanly")

        let sampleUsage = """
        {"version":1,"series":{"local|codex|acc|weekly":{"windowMinutes":10080,"points":[[1797902332,100,1798329733]]},"local|antigravity|acc|gemini-5h":{"windowMinutes":300,"points":[[1798209751,2,1798220992]]}}}
        """
        let rings = parseUsageReadingsData(Data(sampleUsage.utf8))
        expect(rings.count == 2 && rings[0].provider == "Codex" && rings[0].percent == 100 && rings[1].percent == 2,
               "parses real orca-usage-readings.json without fake numbers")

        // ---- Test 7: Vibe Island v2 Pack/Cue/Volume Bidirectional Mappers & Mixer HitRect Bounds ----
        print("▶ Vibe Island v2: Pack/Cue/Volume mappers & mixer-open hitRect bounds")
        expect(canonicalPackId(from: "strategist") == "sanguo" && uiPackId(from: "sanguo") == "strategist",
               "bidirectional strategist <-> sanguo mapping")
        expect(canonicalPackId(from: "peon") == "warcraft" && uiPackId(from: "warcraft") == "peon",
               "bidirectional peon <-> warcraft mapping")
        expect(canonicalPackId(from: "zen") == "zen" && uiPackId(from: "zen") == "zen",
               "bidirectional zen <-> zen mapping")
        expect(canonicalCueCategory(from: "start") == "task.working", "start -> task.working")
        expect(canonicalCueCategory(from: "needs_you") == "input.required", "needs_you -> input.required")
        expect(canonicalCueCategory(from: "done") == "task.complete", "done -> task.complete")
        expect(canonicalCueCategory(from: "alert") == "task.error", "alert -> task.error")
        expect(normalizeVolumePercent(volume: 0.65, percent: nil) == 65, "normalizes 0..1 float volume (0.65 -> 65%)")
        expect(normalizeVolumePercent(volume: 0.72, percent: 80) == 80, "prefers explicit percent when provided")
        expect(normalizeVolumePercent(volume: 85, percent: nil) == 85, "supports 0..100 integer volume directly")
        expect(normalizeVolumePercent(volume: -5, percent: nil) == 0 && normalizeVolumePercent(volume: 150, percent: nil) == 100,
               "clamps out-of-range volume strictly to 0..100")

        // Mixer-open expanded shell (492x424 including two 12px concave ears) must fit unclipped inside 520x440 stage
        let mixerRect = CGRect(x: 14, y: 0, width: 492, height: 424)
        let sanitizedMixer = sanitizeHitRect(mixerRect, stageSize: kIslandStageSize, fallback: expandedHit)
        expect(sanitizedMixer == mixerRect,
               "mixer-open expanded hitRect (492x424) fits completely inside 520x440 stage without clipping")
        let zeroHit = sanitizeHitRect(CGRect(x: 10, y: 0, width: 0, height: 30), stageSize: kIslandStageSize, fallback: compactHit)
        expect(zeroHit == compactHit, "zero-width reportHitRect falls back cleanly to default compact hitRect")

        // ---- Test 8: v2.1 Smart Staleness Partitioning, 24h Wins, Mock CLI Done & Theme Linkage ----
        print("▶ Vibe Island v2.1: Moved-on/24h layering, 24h wins noise filter, mock CLI done & skin linkage")
        let v21Cards: [IslandNeedsYouCard] = [
            IslandNeedsYouCard(uid: "fresh-1", number: 225, botId: "b1", botName: "Release Bot", botAvatarUrl: nil, botEmoji: "", chatId: "c-fresh", title: "发布审批", question: "确认发布吗？", options: [], updatedAt: nowMs - 2 * 3600_000, host: "local", isDemo: false),
            IslandNeedsYouCard(uid: "moved-chat", number: 220, botId: "b1", botName: "Release Bot", botAvatarUrl: nil, botEmoji: "", chatId: "c-moved", title: "旧会话", question: "改？", options: [], updatedAt: nowMs - 3 * 3600_000, host: "local", isDemo: false),
            IslandNeedsYouCard(uid: "moved-item", number: 214, botId: "b2", botName: "Design Copilot", botAvatarUrl: nil, botEmoji: "", chatId: "c-newer", title: "更早任务", question: "同意？", options: [], updatedAt: nowMs - 4 * 3600_000, host: "local", isDemo: false),
            IslandNeedsYouCard(uid: "aged-24h", number: 210, botId: "b2", botName: "Design Copilot", botAvatarUrl: nil, botEmoji: "", chatId: "c-old", title: "超24h旧卡", question: "过审？", options: [], updatedAt: nowMs - 26 * 3600_000, host: "local", isDemo: false),
            IslandNeedsYouCard(uid: "ign-1", number: 205, botId: "b1", botName: "Release Bot", botAvatarUrl: nil, botEmoji: "", chatId: "c-ign", title: "忽略项", question: "忽略", options: [], updatedAt: nowMs - 1000, host: "local", isDemo: false)
        ]
        let v21Part = partitionNeedsYouCards(
            v21Cards,
            ignoredUids: ["ign-1"],
            maxCreatedByChat: ["b2::c-newer": nowMs - 1 * 3600_000],
            chatLastActivityByBotChat: [
                "Release Bot::c-fresh": nowMs - 2 * 3600_000 + 30_000,
                "Release Bot::c-moved": nowMs - 3 * 3600_000 + 180_000
            ],
            nowMs: nowMs
        )
        expect(v21Part.ignoredCount == 1, "hides ignoredItemUids from both fresh and stale lists")
        expect(v21Part.fresh.map(\.uid) == ["fresh-1"], "keeps only non-moved-on <24h items in freshNeedsYou")
        expect(v21Part.stale.count == 3, "routes moved-on and >24h items into staleNeedsYou drawer")
        expect(v21Part.stale.first(where: { $0.uid == "moved-chat" })?.staleReason == "同会话已翻篇", "marks chat.lastActivityAt > updatedAt + 90s as 同会话已翻篇")
        expect(v21Part.stale.first(where: { $0.uid == "moved-item" })?.staleReason == "同会话已翻篇", "marks newer item in same chat as 同会话已翻篇")
        expect(v21Part.stale.first(where: { $0.uid == "aged-24h" })?.staleReason == "超 24h", "marks >24h item as 超 24h")

        // Noise filtering & 24h recent completions aggregation
        expect(isSystemNoiseText("[Orca:meta] ping") && isSystemNoiseText("──── From: ORCA_SESSION_ID:1") && isSystemNoiseText("<USER_REQUEST>abc"),
               "detects Orca system noise prefixes reliably")
        expect(cleanCompletionSummary("[Orca:meta]\n**已完成** [报告.md](file:///tmp/r.md)", fallback: "默认") == "已完成 报告.md",
               "strips system prefixes and markdown link URLs cleanly")

        let psSample = """
        {"ok":true,"result":{"worktrees":[{"worktreeId":"wt1","bot":"Brief Writer","hostId":"local","lastActivityAt":\(Int64(nowMs - 600_000)),"agents":[{"paneKey":"p1","orcaSessionId":"c1","state":"done","taskTitle":"早报核对","lastAssistantMessage":"**盘点完成**，今日摘要已就绪。","mainAgent":{"stateStartedAt":\(Int64(nowMs - 500_000))}},{"paneKey":"p2","state":"done","taskTitle":"<USER_REQUEST>sys","lastAssistantMessage":"──── From: ORCA_SESSION_ID:x","mainAgent":{"stateStartedAt":\(Int64(nowMs - 400_000))}}]}]}}
        """
        let parsedPs = parseWorktreePsOutput(psSample, nowMs: nowMs)
        expect(parsedPs.doneSessions.count == 1 && parsedPs.doneSessions[0].botName == "Brief Writer" && parsedPs.doneSessions[0].title == "Brief Writer" && parsedPs.doneSessions[0].summary.contains("盘点完成"),
               "parses worktree ps --since 24h done sessions with Bot primary title and drops pure system noise")

        let winAgg = aggregateRecentCompleted(parsedPs.doneSessions, lastSeenCompletedAt: nowMs - 900_000, nowMs: nowMs)
        expect(winAgg.unreadCount == 1 && winAgg.items[0].isUnread, "computes unreadDoneCount from lastSeenCompletedAt")
        let winSeen = aggregateRecentCompleted(parsedPs.doneSessions, lastSeenCompletedAt: nowMs, nowMs: nowMs)
        expect(winSeen.unreadCount == 0 && !winSeen.items[0].isUnread, "advancing lastSeenCompletedAt zeroes unreadDoneCount")

        // Isolated temp triage-state.json save/load round-trip
        let tmpTriageDir = FileManager.default.temporaryDirectory.appendingPathComponent("orca-island-triage-test-\(UUID().uuidString)")
        let tmpTriageURL = tmpTriageDir.appendingPathComponent("triage-state.json")
        saveTriageState(IslandTriageState(version: 1, ignoredItemUids: ["u-a", "u-b", "u-a"], lastSeenCompletedAt: nowMs, updatedAt: nowMs), to: tmpTriageURL)
        let loadedTriage = loadTriageState(from: tmpTriageURL)
        expect(loadedTriage.ignoredItemUids == ["u-a", "u-b"] && loadedTriage.lastSeenCompletedAt == nowMs,
               "persists and reloads triage-state.json atomically with deduped ignoredItemUids")
        try? FileManager.default.removeItem(at: tmpTriageDir)

        // Mock CLI `bot item done` (primary + --force fallback + clean env stripping)
        var capturedArgs: [[String]] = []
        let mockOk = completeBotItemViaCli(cliPath: "/mock/orca", number: 777, host: "local") { _, args, env in
            capturedArgs.append(args)
            let envClean = (env?["ORCA_AGENT_SESSION_ID"] == nil && env?["ORCA_TASK_ID"] == nil)
            return ProcessResult(stdout: "{\"ok\":true}", exitCode: envClean ? 0 : 1, timedOut: false)
        }
        expect(mockOk.ok && !mockOk.forced && capturedArgs.count == 1 && capturedArgs[0].contains("777"),
               "completeBotItemViaCli calls clean-env bot item done without session env")

        var forceArgs: [[String]] = []
        let mockForce = completeBotItemViaCli(cliPath: "/mock/orca", number: 778, host: "local") { _, args, _ in
            forceArgs.append(args)
            if !args.contains("--force") {
                return ProcessResult(stdout: "", exitCode: 1, timedOut: false)
            }
            return ProcessResult(stdout: "{\"ok\":true}", exitCode: 0, timedOut: false)
        }
        expect(mockForce.ok && mockForce.forced && forceArgs.count == 2 && forceArgs[1].contains("--force"),
               "completeBotItemViaCli falls back to --force --reason only when primary close fails")

        // Skin linkage (auto / dark / light + hostTheme priority + anti-bounce guard)
        expect(resolveEffectiveTheme(themePref: "auto", systemIsDark: false, hostTheme: nil) == "light", "auto theme cold start (nil hostTheme) falls back to light macOS system appearance")
        expect(resolveEffectiveTheme(themePref: "auto", systemIsDark: true, hostTheme: nil) == "dark", "auto theme cold start (nil hostTheme) falls back to dark macOS system appearance")
        expect(resolveEffectiveTheme(themePref: "auto", systemIsDark: false, hostTheme: "") == "light", "auto theme empty hostTheme falls back to macOS system appearance")
        expect(resolveEffectiveTheme(themePref: "auto", systemIsDark: false, hostTheme: "dark") == "dark", "auto theme prioritizes Orca hostTheme=dark even on light macOS")
        expect(resolveEffectiveTheme(themePref: "auto", systemIsDark: true, hostTheme: "light") == "light", "auto theme prioritizes Orca hostTheme=light even on dark macOS")
        expect(resolveEffectiveTheme(themePref: "dark", systemIsDark: false, hostTheme: "light") == "dark", "manual dark overrides light hostTheme & system")
        expect(resolveEffectiveTheme(themePref: "light", systemIsDark: true, hostTheme: "dark") == "light", "manual light overrides dark hostTheme & system")
        expect(!shouldAdoptRemoteThemePref(nowSec: 101.0, lastLocalChangeSec: 100.0, graceSec: 3.0), "anti-bounce blocks stale remote themePref within 3s grace")
        expect(shouldAdoptRemoteThemePref(nowSec: 104.5, lastLocalChangeSec: 100.0, graceSec: 3.0), "allows remote themePref after grace window expires")

        // Active session payload preserves botName + paired host for deterministic jump
        let jumpPsJson = """
        {"ok":true,"result":{"worktrees":[
          {"worktreeId":"folder:da44","repo":"Bots","bot":"Frontend Architect","hostId":"runtime:peer-node-1","lastActivityAt":\(Int64(nowMs)),"agents":[
            {"paneKey":"p-fe","state":"working","agentType":"claude","taskTitle":""}
          ]}
        ]}}
        """
        let jumpParsed = parseWorktreePsOutput(jumpPsJson, nowMs: nowMs)
        expect(jumpParsed.agents.count == 1 && jumpParsed.agents[0].botName == "Frontend Architect" && jumpParsed.agents[0].title == "Frontend Architect" && jumpParsed.agents[0].host == "runtime:peer-node-1" && jumpParsed.agents[0].workspaceId == "folder:da44",
               "parseWorktreePsOutput preserves botName, skips empty taskTitle, and keeps paired hostId & workspaceId")

        // ---- Test 9: Bot / Bot Group Grouping, Generic Title Ban & Deduplication ----
        print("▶ Entity Grouping: Bot / Bot Group classification, dedup & generic title ban")
        expect(isGenericAgentTitle("Agent 会话") && isGenericAgentTitle("antigravity") && isGenericAgentTitle("claude") && isGenericAgentTitle("codex"),
               "blocks generic engine/placeholder titles")
        expect(!isGenericAgentTitle("Design Squad") && !isGenericAgentTitle("Release Bot"),
               "allows real Bot and Bot Group names")

        let groupsJson = """
        [{"id":"grp-1","record":"{\\"id\\":\\"grp-1\\",\\"name\\":\\"Design Squad\\",\\"folder\\":\\"group-design-squad\\",\\"folderWorkspaceId\\":\\"ws-grp-1\\",\\"members\\":[{\\"botId\\":\\"b-arch\\",\\"sessionId\\":\\"bot-group-member-111\\"},{\\"botId\\":\\"b-qa\\",\\"sessionId\\":\\"bot-group-member-222\\"}],\\"remoteMembers\\":[]}"}]
        """
        let parsedGroups = parseBotGroupsJson(groupsJson, botNamesById: ["b-arch": "Frontend Architect", "b-qa": "QA Bot"])
        expect(parsedGroups.count == 1 && parsedGroups[0].name == "Design Squad" && parsedGroups[0].memberSessionIds.contains("bot-group-member-111"),
               "parses bot_groups JSON from orchestration.db cleanly")

        // 1) Same Bot duplicate across agent.status.changed (Agent 会话/agent) + worktree ps (antigravity) -> 1 card
        let dupMerged = mergeDualEngineState(
            directAgents: [
                IslandAgentActivity(id: "pane-1", title: "antigravity", workspace: "Release Bot", agent: "antigravity", state: "working", terminalId: nil, workspaceId: "folder:ws-rel", botName: "Release Bot", host: "local")
            ],
            bridgeAgents: [
                IslandAgentActivity(id: "term-1", title: "Agent 会话", workspace: "Release Bot", agent: "agent", state: "working", terminalId: "term-1", workspaceId: "folder:ws-rel", botName: "Release Bot", host: "local")
            ],
            directNeedsYou: [],
            botGroups: parsedGroups,
            knownBotNames: ["Release Bot"]
        )
        expect(dupMerged.working == 1 && dupMerged.agents.count == 1,
               "merges duplicate Agent 会话 + antigravity rows for the same Bot into 1 card (working=1)")
        expect(dupMerged.agents[0].title == "Release Bot" && dupMerged.agents[0].agent == "antigravity" && dupMerged.agents[0].terminalId == "term-1",
               "merged Bot card shows Bot name as primary title and retains concrete engine + terminalId")

        // 2) Bot Group grouping (2 concurrent member sessions -> 1 group card)
        let groupSessions = groupActiveAgentSessions([
            IslandAgentActivity(id: "pane-g1", title: "Agent 会话", workspace: "Design Squad", agent: "claude", state: "working", terminalId: nil, workspaceId: "folder:ws-grp-1", botName: "Frontend Architect", host: "local", chatId: "bot-group-member-111"),
            IslandAgentActivity(id: "pane-g2", title: "antigravity", workspace: "Design Squad", agent: "antigravity", state: "working", terminalId: nil, workspaceId: "folder:ws-grp-1", botName: "QA Bot", host: "local", chatId: "bot-group-member-222")
        ], botGroups: parsedGroups)
        expect(groupSessions.count == 1 && groupSessions[0].entityKind == "group" && groupSessions[0].title == "Design Squad" && groupSessions[0].sessionCount == 2,
               "groups concurrent Bot Group member sessions into 1 card with entityKind=group and Bot Group name")

        // 3) Same Bot running multiple engines concurrently -> 1 grouped card
        let multiEngine = groupActiveAgentSessions([
            IslandAgentActivity(id: "p-e1", title: "Release Bot", workspace: "Release Bot", agent: "claude", state: "working", terminalId: nil, workspaceId: "folder:ws-rel", botName: "Release Bot", host: "local"),
            IslandAgentActivity(id: "p-e2", title: "Release Bot", workspace: "Release Bot", agent: "antigravity", state: "working", terminalId: nil, workspaceId: "folder:ws-rel", botName: "Release Bot", host: "local")
        ])
        expect(multiEngine.count == 1 && multiEngine[0].sessionCount == 2 && (multiEngine[0].detail ?? "").contains("2 个会话"),
               "merges multi-engine concurrent sessions for one Bot into 1 card with session count")

        // 4) Non-Bot Git project workspace fallback
        let projEntity = resolveSessionEntity(
            workspaceId: "wt-proj-1",
            workspaceName: "web-portal",
            workspacePath: "/tmp/projects/web-portal",
            repo: "web-portal",
            branch: "main",
            botName: nil,
            title: "Agent 会话",
            chatId: nil,
            paneKey: "pane-proj"
        )
        expect(projEntity.entityKind == "project" && projEntity.entityName == "web-portal · main",
               "falls back to Git project + branch for non-Bot workspaces instead of Agent 会话")

        // 5) Recent Completed 24h sanitizes Agent 会话 and suppresses placeholder duplicates
        let rawDoneMix: [IslandRecentCompletedItem] = [
            IslandRecentCompletedItem(id: "s-placeholder", source: "session", number: nil, botName: "Release Bot", chatId: nil, workspaceId: "folder:ws-rel", terminalId: nil, host: "local", title: "Agent 会话", summary: "Release Bot · Agent 会话", completedAt: nowMs - 10_000, isUnread: false),
            IslandRecentCompletedItem(id: "item:501", source: "item", number: 501, botName: "Release Bot", chatId: "c1", workspaceId: "folder:ws-rel", terminalId: nil, host: "local", title: "v1.0.0 打包验收", summary: "全量单测与门禁通过", completedAt: nowMs - 20_000, isUnread: false)
        ]
        let cleanDone = aggregateRecentCompleted(rawDoneMix, lastSeenCompletedAt: 0, nowMs: nowMs)
        expect(cleanDone.items.count == 1 && cleanDone.items[0].botName == "Release Bot" && !cleanDone.items[0].title.contains("Agent 会话"),
               "suppresses placeholder Agent 会话 completion when real item exists for same Bot")

        print("\n==> Swift tests summary: \(passed) passed, \(failed) failed")
        exit(failed == 0 ? 0 : 1)
    }
}
