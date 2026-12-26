import CoreGraphics
import Foundation

// Pure, AppKit-free window geometry, menu-bar avoidance, and mouse hit-testing engine
// for Orca灵动岛.app (Vibe Island architecture: fixed top-anchored CG Y=0 transparent stage
// + dynamic activeHitRect click-through + hover dwell expand/collapse state machine).

let kIslandStageSize = CGSize(width: 520, height: 440)
let kDefaultLeftMenuSafeWidth: CGFloat = 270
let kDefaultLeftGapPadding: CGFloat = 24
let kDefaultRightIconsBuffer: CGFloat = 96
let kDefaultMenuBarClearance: CGFloat = 14
let kHoverExpandDelaySec: TimeInterval = 0.13
let kHoverCollapseDelaySec: TimeInterval = 0.26
let kPeriodicRepositionThresholdPt: CGFloat = 6.0

enum IslandMode: String, Codable, Equatable {
    case compact
    case toast
    case expanded

    var defaultHitSize: CGSize {
        switch self {
        case .compact:
            return CGSize(width: 248, height: 30)
        case .toast:
            return CGSize(width: 440, height: 104)
        case .expanded:
            return CGSize(width: 480, height: 396)
        }
    }

    var panelSize: CGSize {
        defaultHitSize
    }
}

enum ScreenFollowPolicy: String, Codable, Equatable {
    case orca
    case mouse
    case primary
}

struct IslandHitRect: Codable, Equatable {
    let x: Double
    let y: Double
    let width: Double
    let height: Double

    init(x: Double, y: Double, width: Double, height: Double) {
        self.x = x
        self.y = y
        self.width = width
        self.height = height
    }

    init(_ rect: CGRect) {
        self.x = Double(rect.origin.x)
        self.y = Double(rect.origin.y)
        self.width = Double(rect.size.width)
        self.height = Double(rect.size.height)
    }

    var cgRect: CGRect {
        CGRect(x: x, y: y, width: width, height: height)
    }
}

struct IslandSizeDTO: Codable, Equatable {
    let width: Double
    let height: Double

    init(_ size: CGSize) {
        self.width = Double(size.width)
        self.height = Double(size.height)
    }
}

struct ScreenDescriptor: Equatable {
    let id: String
    let frame: CGRect        // Cocoa points (origin bottom-left, Y upward)
    let visibleFrame: CGRect // Cocoa points
    let safeAreaTop: CGFloat // > 0 on hardware-notch MacBooks
    let isPrimary: Bool
}

struct MenuBarWindowCandidate: Equatable {
    let windowNumber: Int
    let ownerPID: Int
    let layer: Int
    let cgRect: CGRect
}

struct StageLayoutResult: Equatable {
    let screenId: String
    let stageCocoaFrame: CGRect
    let hasNotch: Bool
    let targetCenterX: CGFloat
    let anchorOffsetX: CGFloat
    let rightIconsMinX: CGFloat?
    let leftMenuSafeMaxX: CGFloat
    let defaultCompactHitRect: CGRect // stage-local top-left coordinates
}

func cgRectToCocoa(_ cgRect: CGRect, primaryScreenHeight: CGFloat) -> CGRect {
    CGRect(
        x: cgRect.minX,
        y: primaryScreenHeight - cgRect.origin.y - cgRect.height,
        width: cgRect.width,
        height: cgRect.height
    )
}

func cocoaRectToCG(_ cocoaRect: CGRect, primaryScreenHeight: CGFloat) -> CGRect {
    CGRect(
        x: cocoaRect.minX,
        y: primaryScreenHeight - cocoaRect.maxY,
        width: cocoaRect.width,
        height: cocoaRect.height
    )
}

func defaultHitRect(
    for mode: IslandMode,
    stageSize: CGSize = kIslandStageSize,
    anchorOffsetX: CGFloat = 0,
    widthOverride: CGFloat? = nil
) -> CGRect {
    let desired = mode.defaultHitSize
    let w = min(widthOverride ?? desired.width, stageSize.width)
    let h = min(desired.height, stageSize.height)
    let rawX = floor((stageSize.width - w) / 2.0 + anchorOffsetX)
    let x = max(0, min(rawX, stageSize.width - w))
    return CGRect(x: x, y: 0, width: w, height: h)
}

func sanitizeHitRect(_ candidate: CGRect, stageSize: CGSize, fallback: CGRect) -> CGRect {
    guard candidate.origin.x.isFinite,
          candidate.origin.y.isFinite,
          candidate.size.width.isFinite,
          candidate.size.height.isFinite,
          candidate.size.width > 4,
          candidate.size.height > 4,
          stageSize.width > 4,
          stageSize.height > 4 else {
        return fallback
    }
    let x = max(0, min(candidate.origin.x, stageSize.width - 4))
    let y = max(0, min(candidate.origin.y, stageSize.height - 4))
    let maxW = max(4, stageSize.width - x)
    let maxH = max(4, stageSize.height - y)
    let w = max(4, min(candidate.size.width, maxW))
    let h = max(4, min(candidate.size.height, maxH))
    return CGRect(x: x, y: y, width: w, height: h)
}

/// Converts a stage-local top-left hit rect (DOM coordinates, y=0 at top of stage)
/// into global Cocoa screen coordinates (origin bottom-left, Y upward).
func stageLocalHitRectToCocoa(_ localRect: CGRect, stageCocoaFrame: CGRect) -> CGRect {
    CGRect(
        x: stageCocoaFrame.minX + localRect.minX,
        y: stageCocoaFrame.maxY - localRect.maxY,
        width: localRect.width,
        height: localRect.height
    )
}

/// Converts a stage-local top-left hit rect into global CoreGraphics coordinates (Y downward).
func stageLocalHitRectToCG(
    _ localRect: CGRect,
    stageCocoaFrame: CGRect,
    primaryScreenHeight: CGFloat
) -> CGRect {
    cocoaRectToCG(
        stageLocalHitRectToCocoa(localRect, stageCocoaFrame: stageCocoaFrame),
        primaryScreenHeight: primaryScreenHeight
    )
}

func pickTargetScreen(
    policy: ScreenFollowPolicy,
    screens: [ScreenDescriptor],
    orcaCocoaRect: CGRect?,
    wingCocoaRect: CGRect?,
    mouseCocoaPoint: CGPoint?
) -> ScreenDescriptor? {
    guard !screens.isEmpty else { return nil }

    func screenIntersecting(_ rect: CGRect?) -> ScreenDescriptor? {
        guard let rect, rect.width > 10, rect.height > 10 else { return nil }
        return screens.max(by: { a, b in
            let ia = a.frame.intersection(rect)
            let ib = b.frame.intersection(rect)
            let areaA = ia.isNull ? 0 : ia.width * ia.height
            let areaB = ib.isNull ? 0 : ib.width * ib.height
            return areaA < areaB
        }).flatMap { best in
            let inter = best.frame.intersection(rect)
            return (!inter.isNull && inter.width * inter.height > 0) ? best : nil
        }
    }

    switch policy {
    case .primary:
        return screens.first(where: { $0.isPrimary }) ?? screens.first
    case .mouse:
        if let pt = mouseCocoaPoint, let hit = screens.first(where: { $0.frame.contains(pt) }) {
            return hit
        }
        return screens.first(where: { $0.isPrimary }) ?? screens.first
    case .orca:
        if let orca = orcaCocoaRect, orca.width >= 360, orca.height >= 220, let hit = screenIntersecting(orca) {
            return hit
        }
        if let wingHit = screenIntersecting(wingCocoaRect) {
            return wingHit
        }
        if let hit = screenIntersecting(orcaCocoaRect) {
            return hit
        }
        return screens.first(where: { $0.isPrimary }) ?? screens.first
    }
}

/// Scans on-screen layer=25 menu-bar status icon windows on `screen` (plus optional own NSStatusItem
/// Cocoa frame for macOS 27+ where third-party status windows are hidden from CGWindowList) and
/// returns the leftmost X coordinate of the right-side status bar icon cluster.
func detectRightIconsMinX(
    windows: [MenuBarWindowCandidate],
    screen: ScreenDescriptor,
    primaryScreenHeight: CGFloat,
    excludingPanelWindowNumber: Int,
    ownStatusItemCocoaRect: CGRect? = nil,
    leftMenuSafeWidth: CGFloat = kDefaultLeftMenuSafeWidth
) -> CGFloat? {
    let screenMinX = screen.frame.minX
    let screenMaxX = screen.frame.maxX
    let screenTopCG = primaryScreenHeight - screen.frame.maxY
    let minValidX = screenMinX + leftMenuSafeWidth

    var leftmostX: CGFloat?

    for win in windows {
        if win.windowNumber == excludingPanelWindowNumber { continue }
        guard win.layer == 25 else { continue }
        let r = win.cgRect
        guard r.width > 1, r.width < screen.frame.width else { continue }
        guard r.height > 0, r.height <= 40 else { continue }
        let relY = r.minY - screenTopCG
        guard relY >= -4, relY <= 6 else { continue }
        guard r.minX >= minValidX, r.minX < screenMaxX else { continue }
        if let current = leftmostX {
            leftmostX = min(current, r.minX)
        } else {
            leftmostX = r.minX
        }
    }

    // Also include own NSStatusItem frame if visible on this screen (zero-TCC fallback for macOS 27+)
    if let own = ownStatusItemCocoaRect,
       own.width > 1,
       own.height > 0,
       own.height <= 40,
       own.minX >= minValidX,
       own.maxX <= screenMaxX + 2,
       abs(own.maxY - screen.frame.maxY) <= 6 {
        if let current = leftmostX {
            leftmostX = min(current, own.minX)
        } else {
            leftmostX = own.minX
        }
    }

    return leftmostX
}

/// Computes the fixed top-anchored transparent stage frame (ALWAYS CG Y = 0 relative to `screen` top).
/// On non-notch displays, anchors the compact island at the true midpoint of the empty menu-bar band
/// `[leftSafe, rightSafe]` with generous right-icon breathing room (>= 96pt) so right-side icons are
/// never crowded or overlapped. Hardware-notch displays remain centered on the physical notch.
func computeStageLayout(
    screen: ScreenDescriptor,
    stageSize: CGSize = kIslandStageSize,
    compactWidth: CGFloat = IslandMode.compact.defaultHitSize.width,
    rightIconsMinX: CGFloat? = nil,
    leftMenuSafeWidth: CGFloat = kDefaultLeftMenuSafeWidth,
    minClearance: CGFloat = kDefaultMenuBarClearance,
    rightBuffer: CGFloat = kDefaultRightIconsBuffer
) -> StageLayoutResult {
    let hasNotch = screen.safeAreaTop > 0
    let screenMinX = screen.frame.minX
    let screenMaxX = screen.frame.maxX
    let screenMidX = screenMinX + floor(screen.frame.width / 2.0)

    let actualStageW = min(stageSize.width, max(compactWidth + 16, screen.frame.width - 16))
    let actualStageH = min(stageSize.height, max(120, screen.frame.height - 16))
    let effectiveCompactW = min(compactWidth, actualStageW)
    let leftMenuSafeMaxX = min(screenMaxX - effectiveCompactW, screenMinX + leftMenuSafeWidth)

    let targetCenterX: CGFloat
    if hasNotch {
        // Hardware-notch display: strictly horizontally centered on the physical notch at CG Y = 0
        targetCenterX = screenMidX
    } else {
        let effectiveRightMinX: CGFloat
        if let rightMinX = rightIconsMinX,
           rightMinX > screenMinX,
           rightMinX <= screenMaxX {
            effectiveRightMinX = rightMinX
        } else {
            // Conservative fallback when layer-25 window probing is unavailable
            effectiveRightMinX = screenMaxX - max(320, floor(screen.frame.width * 0.24))
        }

        let leftSafe = max(leftMenuSafeMaxX + kDefaultLeftGapPadding, screenMinX + 300)
        let effectiveRightBuf = max(rightBuffer, minClearance)
        let rightSafe = effectiveRightMinX - effectiveRightBuf

        if rightSafe - leftSafe >= effectiveCompactW {
            // Anchor strictly at the midpoint of the empty menu-bar band [leftSafe, rightSafe]
            targetCenterX = floor((leftSafe + rightSafe) / 2.0)
        } else {
            // Narrow menu-bar band: center within available clearance, never crushing left app menus
            let minCenterForLeft = leftMenuSafeMaxX + max(20, minClearance) + effectiveCompactW / 2.0
            let maxCenterForRight = effectiveRightMinX - max(20, minClearance) - effectiveCompactW / 2.0
            let bandCenter: CGFloat
            if maxCenterForRight >= minCenterForLeft {
                bandCenter = floor((minCenterForLeft + maxCenterForRight) / 2.0)
            } else {
                bandCenter = floor(minCenterForLeft)
            }
            let hardLeftFloor = screenMinX + effectiveCompactW / 2.0
            let hardRightCeil = screenMaxX - effectiveCompactW / 2.0
            targetCenterX = min(hardRightCeil, max(hardLeftFloor, bandCenter))
        }
    }

    // Clamp stage horizontally inside the target screen while anchoring top edge strictly to screen.frame.maxY (CG Y = 0)
    var stageX = floor(targetCenterX - actualStageW / 2.0)
    stageX = max(screenMinX, min(stageX, screenMaxX - actualStageW))
    let stageY = screen.frame.maxY - actualStageH
    let stageCocoaFrame = CGRect(x: stageX, y: stageY, width: actualStageW, height: actualStageH)

    let stageMidX = stageCocoaFrame.minX + stageCocoaFrame.width / 2.0
    let anchorOffsetX = targetCenterX - stageMidX
    let compactRect = defaultHitRect(
        for: .compact,
        stageSize: stageCocoaFrame.size,
        anchorOffsetX: anchorOffsetX,
        widthOverride: effectiveCompactW
    )

    return StageLayoutResult(
        screenId: screen.id,
        stageCocoaFrame: stageCocoaFrame,
        hasNotch: hasNotch,
        targetCenterX: targetCenterX,
        anchorOffsetX: anchorOffsetX,
        rightIconsMinX: rightIconsMinX,
        leftMenuSafeMaxX: leftMenuSafeMaxX,
        defaultCompactHitRect: compactRect
    )
}

func rectsOverlapPixels(_ a: CGRect, _ b: CGRect) -> CGFloat {
    let inter = a.intersection(b)
    if inter.isNull || inter.width <= 0 || inter.height <= 0 {
        return 0
    }
    return inter.width * inter.height
}

// MARK: - Pure Hover Expand / Collapse & Click-Through State Machine

struct IslandHoverDecision: Equatable {
    let ignoresMouseEvents: Bool
    let insideHitRect: Bool
    let requestedMode: IslandMode?
}

final class IslandHoverStateMachine {
    let expandDelay: TimeInterval
    let collapseDelay: TimeInterval

    private(set) var hoverEnterAt: TimeInterval?
    private(set) var hoverExitAt: TimeInterval?
    private(set) var autoCollapseArmed: Bool = false

    init(
        expandDelay: TimeInterval = kHoverExpandDelaySec,
        collapseDelay: TimeInterval = kHoverCollapseDelaySec
    ) {
        self.expandDelay = expandDelay
        self.collapseDelay = collapseDelay
    }

    func onModeChanged(to newMode: IslandMode, triggeredByHover: Bool) {
        hoverEnterAt = nil
        hoverExitAt = nil
        if newMode == .expanded {
            autoCollapseArmed = triggeredByHover
        } else {
            autoCollapseArmed = false
        }
    }

    func evaluate(
        mouseCocoaPoint: CGPoint,
        now: TimeInterval,
        mode: IslandMode,
        pinned: Bool,
        stageCocoaFrame: CGRect,
        activeHitRect: CGRect
    ) -> IslandHoverDecision {
        let hitCocoa = stageLocalHitRectToCocoa(activeHitRect, stageCocoaFrame: stageCocoaFrame)
        let inside = hitCocoa.contains(mouseCocoaPoint)
        let ignoresMouse = !inside

        switch mode {
        case .compact:
            hoverExitAt = nil
            if inside {
                if hoverEnterAt == nil {
                    hoverEnterAt = now
                }
                if let enterAt = hoverEnterAt, now - enterAt >= expandDelay {
                    hoverEnterAt = nil
                    autoCollapseArmed = true
                    return IslandHoverDecision(
                        ignoresMouseEvents: false,
                        insideHitRect: true,
                        requestedMode: .expanded
                    )
                }
            } else {
                hoverEnterAt = nil
            }
            return IslandHoverDecision(
                ignoresMouseEvents: ignoresMouse,
                insideHitRect: inside,
                requestedMode: nil
            )

        case .expanded:
            hoverEnterAt = nil
            if pinned {
                hoverExitAt = nil
                return IslandHoverDecision(
                    ignoresMouseEvents: ignoresMouse,
                    insideHitRect: inside,
                    requestedMode: nil
                )
            }
            if inside {
                autoCollapseArmed = true
                hoverExitAt = nil
                return IslandHoverDecision(
                    ignoresMouseEvents: false,
                    insideHitRect: true,
                    requestedMode: nil
                )
            }
            if autoCollapseArmed {
                if hoverExitAt == nil {
                    hoverExitAt = now
                }
                if let exitAt = hoverExitAt, now - exitAt >= collapseDelay {
                    hoverExitAt = nil
                    autoCollapseArmed = false
                    return IslandHoverDecision(
                        ignoresMouseEvents: true,
                        insideHitRect: false,
                        requestedMode: .compact
                    )
                }
            }
            return IslandHoverDecision(
                ignoresMouseEvents: true,
                insideHitRect: false,
                requestedMode: nil
            )

        case .toast:
            hoverEnterAt = nil
            hoverExitAt = nil
            return IslandHoverDecision(
                ignoresMouseEvents: ignoresMouse,
                insideHitRect: inside,
                requestedMode: nil
            )
        }
    }

    func shouldCollapseOnOutsideClick(
        mouseCocoaPoint: CGPoint,
        mode: IslandMode,
        pinned: Bool,
        stageCocoaFrame: CGRect,
        activeHitRect: CGRect,
        statusItemCocoaRect: CGRect? = nil
    ) -> Bool {
        guard mode == .expanded, !pinned else { return false }
        let hitCocoa = stageLocalHitRectToCocoa(activeHitRect, stageCocoaFrame: stageCocoaFrame)
        if hitCocoa.contains(mouseCocoaPoint) { return false }
        if let statusRect = statusItemCocoaRect, statusRect.contains(mouseCocoaPoint) {
            return false
        }
        return true
    }
}
