import AppKit
import CoreGraphics
import Foundation

// True top-bar CG Y = 0 notch-layer NSPanel for Orca灵动岛.app.
// Overrides constrainFrameRect so AppKit never pushes the panel down below visibleFrame.maxY (CG Y = 35),
// and floats above macOS menu bar & status icons (level >= 27).

let kIslandWindowLevel = NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.statusWindow)) + 2)

final class IslandPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect {
        return frameRect
    }

    static func makeStagePanel(initialFrame: NSRect) -> IslandPanel {
        let panel = IslandPanel(
            contentRect: initialFrame,
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        panel.title = "Orca 灵动岛"
        panel.level = kIslandWindowLevel
        panel.collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle, .fullScreenAuxiliary]
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.isMovable = false
        panel.hidesOnDeactivate = false
        panel.ignoresMouseEvents = true
        return panel
    }
}
