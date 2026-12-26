import Carbon.HIToolbox
import Foundation

// Zero-TCC Carbon RegisterEventHotKey manager.
// Persistent hotkeys: ⌥⇧I (toggle drawer), ⌥⇧M (toggle mute).
// Dynamic approval hotkeys: ⌥Y (approve/jump) & ⌥N (defer/dismiss) are ONLY registered
// while an approval toast bubble is actively visible, and immediately unregistered the
// instant it closes so Option+Y keeps typing '¥' during normal writing.

let kIslandHotKeySignature: OSType = 0x4F49534C // 'OISL'

enum IslandHotKeyAction: UInt32, CaseIterable, Equatable {
    case toggleDrawer = 1 // ⌥⇧I
    case toggleMute = 2   // ⌥⇧M
    case approveToast = 3 // ⌥Y (dynamic only)
    case dismissToast = 4 // ⌥N (dynamic only)

    var keyCode: UInt32 {
        switch self {
        case .toggleDrawer: return UInt32(kVK_ANSI_I)
        case .toggleMute: return UInt32(kVK_ANSI_M)
        case .approveToast: return UInt32(kVK_ANSI_Y)
        case .dismissToast: return UInt32(kVK_ANSI_N)
        }
    }

    var modifiers: UInt32 {
        switch self {
        case .toggleDrawer, .toggleMute:
            return UInt32(optionKey | shiftKey)
        case .approveToast, .dismissToast:
            return UInt32(optionKey)
        }
    }
}

protocol HotKeyBackend: AnyObject {
    func installHandler(_ callback: @escaping (IslandHotKeyAction) -> Void) -> Bool
    func register(_ action: IslandHotKeyAction) -> Bool
    func unregister(_ action: IslandHotKeyAction)
    func teardown()
}

final class CarbonHotKeyBackend: HotKeyBackend {
    private var handlerRef: EventHandlerRef?
    private var refs: [IslandHotKeyAction: EventHotKeyRef] = [:]
    private var callback: ((IslandHotKeyAction) -> Void)?

    func installHandler(_ callback: @escaping (IslandHotKeyAction) -> Void) -> Bool {
        self.callback = callback
        guard handlerRef == nil else { return true }
        var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        let target = GetApplicationEventTarget()
        let ctx = Unmanaged.passUnretained(self).toOpaque()
        let status = InstallEventHandler(target, { _, event, userData in
            guard let event, let userData else { return OSStatus(eventNotHandledErr) }
            var hkID = EventHotKeyID()
            let err = GetEventParameter(
                event,
                EventParamName(kEventParamDirectObject),
                EventParamType(typeEventHotKeyID),
                nil,
                MemoryLayout<EventHotKeyID>.size,
                nil,
                &hkID
            )
            guard err == noErr, hkID.signature == kIslandHotKeySignature,
                  let action = IslandHotKeyAction(rawValue: hkID.id) else {
                return OSStatus(eventNotHandledErr)
            }
            let backend = Unmanaged<CarbonHotKeyBackend>.fromOpaque(userData).takeUnretainedValue()
            DispatchQueue.main.async {
                backend.callback?(action)
            }
            return noErr
        }, 1, &spec, ctx, &handlerRef)
        return status == noErr
    }

    func register(_ action: IslandHotKeyAction) -> Bool {
        if refs[action] != nil { return true }
        var ref: EventHotKeyRef?
        let hkID = EventHotKeyID(signature: kIslandHotKeySignature, id: action.rawValue)
        let status = RegisterEventHotKey(action.keyCode, action.modifiers, hkID, GetApplicationEventTarget(), 0, &ref)
        if status == noErr, let ref {
            refs[action] = ref
            return true
        }
        return false
    }

    func unregister(_ action: IslandHotKeyAction) {
        if let ref = refs.removeValue(forKey: action) {
            UnregisterEventHotKey(ref)
        }
    }

    func teardown() {
        for (_, ref) in refs {
            UnregisterEventHotKey(ref)
        }
        refs.removeAll()
        if let handlerRef {
            RemoveEventHandler(handlerRef)
            self.handlerRef = nil
        }
        callback = nil
    }
}

final class IslandHotKeyManager {
    private let backend: HotKeyBackend
    private(set) var registeredActions: Set<IslandHotKeyAction> = []
    private(set) var isApprovalActive: Bool = false

    init(backend: HotKeyBackend = CarbonHotKeyBackend()) {
        self.backend = backend
    }

    @discardableResult
    func start(onAction: @escaping (IslandHotKeyAction) -> Void) -> Bool {
        guard backend.installHandler(onAction) else { return false }
        for action in [IslandHotKeyAction.toggleDrawer, .toggleMute] {
            if backend.register(action) {
                registeredActions.insert(action)
            }
        }
        return true
    }

    func setApprovalToastVisible(_ visible: Bool) {
        guard visible != isApprovalActive else { return }
        isApprovalActive = visible
        let dynamicActions: [IslandHotKeyAction] = [.approveToast, .dismissToast]
        if visible {
            for action in dynamicActions {
                if backend.register(action) {
                    registeredActions.insert(action)
                }
            }
        } else {
            for action in dynamicActions {
                backend.unregister(action)
                registeredActions.remove(action)
            }
        }
    }

    func stop() {
        setApprovalToastVisible(false)
        for action in Array(registeredActions) {
            backend.unregister(action)
        }
        registeredActions.removeAll()
        backend.teardown()
    }
}
