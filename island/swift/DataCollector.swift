import AVFoundation
import AppKit
import Foundation

// MARK: - Shared Snapshot Models (sent to WKWebView)

struct IslandBotItem: Codable, Equatable {
    let id: String
    let name: String
    let agent: String
    let host: String
    let hostLabel: String
    let status: String // working | waiting | idle | paused
    let avatarDataUrl: String?
    let avatarColor: String
    let emoji: String
    let chatsCount: Int
}

struct IslandNodeStatus: Codable, Equatable {
    let id: String
    let name: String
    let online: Bool
    let botCount: Int
}

struct IslandNeedsYouCard: Codable, Equatable {
    let uid: String
    let number: Int
    let botId: String
    let botName: String
    let botAvatarUrl: String?
    let botEmoji: String
    let chatId: String
    let title: String
    let question: String
    let options: [String]
    let updatedAt: Double
    let host: String
    let isDemo: Bool
    var staleReason: String? = nil
}

struct IslandRecentCompletedItem: Codable, Equatable {
    let id: String
    let source: String // "item" | "session"
    let number: Int?
    let botName: String
    var entityKind: String? = nil
    var entityId: String? = nil
    let chatId: String?
    let workspaceId: String?
    let terminalId: String?
    let host: String
    let title: String
    let summary: String
    let completedAt: Double
    var isUnread: Bool
}

struct IslandTriageState: Codable, Equatable {
    var version: Int = 1
    var ignoredItemUids: [String] = []
    var lastSeenCompletedAt: Double = 0
    var updatedAt: Double = 0
}

struct IslandUsageRing: Codable, Equatable {
    let id: String
    let provider: String
    let label: String
    let percent: Int
    let windowLabel: String
    let resetAt: Double?
    let source: String
}

struct IslandAgentActivity: Codable, Equatable {
    let id: String
    let title: String
    let workspace: String
    let agent: String
    let state: String
    let terminalId: String?
    let workspaceId: String?
    var botName: String? = nil
    var host: String = "local"
    var entityKind: String? = nil
    var entityId: String? = nil
    var sessionCount: Int? = nil
    var detail: String? = nil
    var workspacePath: String? = nil
    var chatId: String? = nil
}

struct IslandBotGroupInfo: Equatable {
    let id: String
    let name: String
    let folder: String
    let folderWorkspaceId: String
    let memberSessionIds: Set<String>
    let memberBotIds: Set<String>
    let memberNames: Set<String>
}

struct IslandEntityResolution: Equatable {
    let entityKind: String // "group" | "bot" | "project"
    let entityId: String
    let entityName: String
}

private let kGenericAgentTitles: Set<String> = [
    "", "agent", "agent 会话", "agent session", "antigravity", "claude", "claude code",
    "codex", "cursor", "gemini", "orca", "orca 工作区", "orca workspace", "bots", "bot",
    "当前工作区", "工作区任务", "运行中任务", "已完成", "已完成会话", "已完成任务", "local",
    "default", "session", "terminal", "unknown"
]

func isGenericAgentTitle(_ raw: String?) -> Bool {
    let clean = (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if clean.isEmpty { return true }
    if kGenericAgentTitles.contains(clean) { return true }
    let suffixes = [" session", " 会话", " code"]
    for prefix in ["antigravity", "claude", "codex", "cursor", "gemini", "agent"] {
        if clean == prefix { return true }
        for suf in suffixes where clean == prefix + suf { return true }
    }
    return false
}

private func stripFolderPrefix(_ id: String) -> String {
    id.hasPrefix("folder:") ? String(id.dropFirst("folder:".count)) : id
}

private func pathBasename(_ path: String) -> String {
    let trimmed = path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    guard let idx = trimmed.lastIndex(of: "/") else { return trimmed }
    return String(trimmed[trimmed.index(after: idx)...])
}

private func isLocalHostString(_ host: String?) -> Bool {
    let lower = (host ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    return lower.isEmpty || lower == "local"
}

private func isConcreteEngine(_ engine: String?) -> Bool {
    let lower = (engine ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    return !lower.isEmpty && lower != "agent" && lower != "unknown"
}

func parseBotGroupsJson(_ raw: String, botNamesById: [String: String] = [:]) -> [IslandBotGroupInfo] {
    guard let data = raw.data(using: .utf8),
          let rows = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else {
        return []
    }
    var groups: [IslandBotGroupInfo] = []
    for row in rows {
        var rec = row
        if let recStr = row["record"] as? String,
           let recData = recStr.data(using: .utf8),
           let parsed = try? JSONSerialization.jsonObject(with: recData) as? [String: Any] {
            rec = parsed
        }
        let id = ((rec["id"] as? String) ?? (row["id"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let name = ((rec["name"] as? String) ?? (rec["title"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !id.isEmpty, !name.isEmpty else { continue }
        let folder = ((rec["folder"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let folderWsId = ((rec["folderWorkspaceId"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)

        var sessionIds = Set<String>()
        var botIds = Set<String>()
        var names = Set<String>()

        if let members = rec["members"] as? [[String: Any]] {
            for m in members {
                if let sid = m["sessionId"] as? String, !sid.isEmpty { sessionIds.insert(sid) }
                if let bid = m["botId"] as? String, !bid.isEmpty {
                    botIds.insert(bid)
                    if let bn = botNamesById[bid], !bn.isEmpty { names.insert(bn) }
                }
                if let n = m["name"] as? String, !n.isEmpty { names.insert(n) }
            }
        }
        if let remotes = rec["remoteMembers"] as? [[String: Any]] {
            for rm in remotes {
                if let csid = rm["chatSessionId"] as? String, !csid.isEmpty { sessionIds.insert(csid) }
                if let sid = rm["sessionId"] as? String, !sid.isEmpty { sessionIds.insert(sid) }
                if let bid = rm["botId"] as? String, !bid.isEmpty { botIds.insert(bid) }
                if let n = rm["name"] as? String, !n.isEmpty { names.insert(n) }
            }
        }
        groups.append(IslandBotGroupInfo(
            id: id,
            name: name,
            folder: folder,
            folderWorkspaceId: folderWsId,
            memberSessionIds: sessionIds,
            memberBotIds: botIds,
            memberNames: names
        ))
    }
    return groups
}

func matchBotGroup(
    groups: [IslandBotGroupInfo],
    workspaceId: String?,
    workspacePath: String?,
    workspaceName: String?,
    chatId: String?,
    paneKey: String?
) -> IslandBotGroupInfo? {
    guard !groups.isEmpty else { return nil }
    let bareWid = stripFolderPrefix((workspaceId ?? "").trimmingCharacters(in: .whitespacesAndNewlines))
    let cleanPath = (workspacePath ?? "").trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    let cleanWsName = (workspaceName ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let cleanChat = (chatId ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let cleanPane = (paneKey ?? "").trimmingCharacters(in: .whitespacesAndNewlines)

    if !bareWid.isEmpty {
        if let hit = groups.first(where: { !$0.folderWorkspaceId.isEmpty && stripFolderPrefix($0.folderWorkspaceId) == bareWid }) {
            return hit
        }
    }
    if !cleanChat.isEmpty || !cleanPane.isEmpty {
        for g in groups {
            for sid in g.memberSessionIds {
                if (!cleanChat.isEmpty && cleanChat == sid) || (!cleanPane.isEmpty && cleanPane.contains(sid)) {
                    return g
                }
            }
        }
    }
    for g in groups {
        if !g.folder.isEmpty && !cleanPath.isEmpty && (cleanPath.hasSuffix("/\(g.folder)") || pathBasename(cleanPath) == g.folder) {
            return g
        }
        if !cleanWsName.isEmpty && (cleanWsName == g.name || (!g.folder.isEmpty && cleanWsName == g.folder)) {
            return g
        }
    }
    return nil
}

func resolveSessionEntity(
    workspaceId: String?,
    workspaceName: String?,
    workspacePath: String?,
    repo: String?,
    branch: String?,
    botName: String?,
    title: String?,
    chatId: String?,
    paneKey: String?,
    botGroups: [IslandBotGroupInfo] = [],
    knownBotNames: Set<String> = []
) -> IslandEntityResolution {
    // Priority 1: Bot Group
    if let g = matchBotGroup(
        groups: botGroups,
        workspaceId: workspaceId,
        workspacePath: workspacePath,
        workspaceName: workspaceName,
        chatId: chatId,
        paneKey: paneKey
    ) {
        return IslandEntityResolution(entityKind: "group", entityId: g.id, entityName: g.name)
    }

    let cBot = (botName ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let cWs = (workspaceName ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let cRepo = (repo ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let cBranch = (branch ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let cPath = (workspacePath ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let cTitle = (title ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let pBase = pathBasename(cPath)

    let isBotSignal =
        !isGenericAgentTitle(cBot)
        || cRepo.lowercased() == "bots"
        || cPath.contains("/.orca/bots/")
        || (!isGenericAgentTitle(cWs) && knownBotNames.contains(cWs))
        || (!isGenericAgentTitle(cTitle) && knownBotNames.contains(cTitle))

    // Priority 2: Single Bot
    if isBotSignal {
        let botCandidates: [String] = [cBot, cWs, cTitle, pBase]
        if let picked = botCandidates.first(where: { !isGenericAgentTitle($0) }) {
            return IslandEntityResolution(entityKind: "bot", entityId: picked.lowercased(), entityName: picked)
        }
    }

    // Priority 3: Non-Bot Git Project / Workspace
    var repoLabel = ""
    if !isGenericAgentTitle(cRepo) && cRepo.lowercased() != "bots" {
        if !isGenericAgentTitle(cBranch) && cBranch != cRepo {
            repoLabel = "\(cRepo) · \(cBranch)"
        } else {
            repoLabel = cRepo
        }
    }
    var wsLabel = ""
    if !isGenericAgentTitle(cWs) {
        if !isGenericAgentTitle(cBranch) && cBranch != cWs && !cWs.contains(cBranch) {
            wsLabel = "\(cWs) · \(cBranch)"
        } else {
            wsLabel = cWs
        }
    }
    let projectCandidates: [String] = [repoLabel, wsLabel, pBase, cTitle]
    let pickedProject = projectCandidates.first(where: { !isGenericAgentTitle($0) }) ?? "工作区任务"
    let bareWid = stripFolderPrefix((workspaceId ?? "").trimmingCharacters(in: .whitespacesAndNewlines))
    return IslandEntityResolution(
        entityKind: "project",
        entityId: bareWid.isEmpty ? pickedProject.lowercased() : bareWid,
        entityName: pickedProject
    )
}

func groupActiveAgentSessions(
    _ items: [IslandAgentActivity],
    botGroups: [IslandBotGroupInfo] = [],
    knownBotNames: Set<String> = []
) -> [IslandAgentActivity] {
    func stateRank(_ s: String) -> Int {
        switch s {
        case "blocked": return 0
        case "waiting": return 1
        case "working": return 2
        default: return 3
        }
    }

    struct Enriched {
        let item: IslandAgentActivity
        let entity: IslandEntityResolution
        let host: String
        let originalTitle: String
        let memberHint: String
    }

    let active = items.filter { $0.state == "working" || $0.state == "waiting" || $0.state == "blocked" }
    let enriched: [Enriched] = active.map { ag in
        let isBotWs = ag.workspace.lowercased() == "bots" || (ag.workspacePath?.contains("/.orca/bots/") == true)
        let entity = resolveSessionEntity(
            workspaceId: ag.workspaceId,
            workspaceName: ag.workspace,
            workspacePath: ag.workspacePath,
            repo: isBotWs ? "Bots" : ag.workspace,
            branch: nil,
            botName: ag.botName,
            title: isGenericAgentTitle(ag.botName) && isGenericAgentTitle(ag.workspace) ? ag.title : nil,
            chatId: ag.chatId,
            paneKey: ag.id,
            botGroups: botGroups,
            knownBotNames: knownBotNames
        )
        let hint: String
        if entity.entityKind == "group", let bn = ag.botName, !isGenericAgentTitle(bn), bn != entity.entityName {
            hint = bn
        } else {
            hint = ""
        }
        return Enriched(
            item: ag,
            entity: entity,
            host: ag.host.isEmpty ? "local" : ag.host,
            originalTitle: ag.title.trimmingCharacters(in: .whitespacesAndNewlines),
            memberHint: hint
        )
    }

    var specificHostByEntity: [String: String] = [:]
    for e in enriched {
        let ek = "\(e.entity.entityKind)::\(e.entity.entityId)"
        if !isLocalHostString(e.host) {
            specificHostByEntity[ek] = e.host
        }
    }

    var buckets: [String: [Enriched]] = [:]
    for e in enriched {
        let ek = "\(e.entity.entityKind)::\(e.entity.entityId)"
        let unifiedHost: String
        if isLocalHostString(e.host), !isConcreteEngine(e.item.agent), let remoteH = specificHostByEntity[ek] {
            unifiedHost = remoteH
        } else {
            unifiedHost = e.host
        }
        let hostKey = isLocalHostString(unifiedHost) ? "local" : unifiedHost.lowercased()
        let key = "\(hostKey)::\(ek)"
        buckets[key, default: []].append(Enriched(
            item: e.item,
            entity: e.entity,
            host: unifiedHost,
            originalTitle: e.originalTitle,
            memberHint: e.memberHint
        ))
    }

    var out: [IslandAgentActivity] = []
    for (_, entries) in buckets {
        let sorted = entries.sorted { a, b in
            let at = (a.item.terminalId?.isEmpty == false) ? 0 : 1
            let bt = (b.item.terminalId?.isEmpty == false) ? 0 : 1
            if at != bt { return at < bt }
            let aw = (a.item.workspaceId?.isEmpty == false) ? 0 : 1
            let bw = (b.item.workspaceId?.isEmpty == false) ? 0 : 1
            if aw != bw { return aw < bw }
            let ae = isConcreteEngine(a.item.agent) ? 0 : 1
            let be = isConcreteEngine(b.item.agent) ? 0 : 1
            if ae != be { return ae < be }
            return stateRank(a.item.state) < stateRank(b.item.state)
        }
        guard let primary = sorted.first else { continue }
        let worstState = entries.map(\.item.state).min(by: { stateRank($0) < stateRank($1) }) ?? primary.item.state

        let concreteEntries = entries.filter { isConcreteEngine($0.item.agent) }
        let effectiveEntries = concreteEntries.isEmpty ? entries : concreteEntries
        var distinctKeys = Set<String>()
        for e in effectiveEntries {
            distinctKeys.insert((e.item.terminalId?.isEmpty == false) ? e.item.terminalId! : e.item.id)
        }
        let maxDeclaredCount = entries.compactMap(\.item.sessionCount).max() ?? 1
        let sessionCount = max(1, max(distinctKeys.count, maxDeclaredCount))

        var engines: [String] = []
        for e in effectiveEntries {
            let eng = e.item.agent.trimmingCharacters(in: .whitespacesAndNewlines)
            if isConcreteEngine(eng) && !engines.contains(eng) {
                engines.append(eng)
            }
        }
        let engineSummary = engines.isEmpty ? (primary.item.agent.isEmpty ? "agent" : primary.item.agent) : engines.joined(separator: " / ")

        var memberHints: [String] = []
        for e in entries where !e.memberHint.isEmpty && !memberHints.contains(e.memberHint) {
            memberHints.append(e.memberHint)
        }
        var subTitles: [String] = []
        for e in entries where !isGenericAgentTitle(e.originalTitle) && e.originalTitle != primary.entity.entityName && !subTitles.contains(e.originalTitle) {
            subTitles.append(e.originalTitle)
        }

        let detail: String
        if primary.entity.entityKind == "group" {
            var parts: [String] = []
            if sessionCount > 1 { parts.append("\(sessionCount) 个会话") }
            if !memberHints.isEmpty { parts.append(memberHints.prefix(3).joined(separator: "、")) }
            else if let firstSub = subTitles.first { parts.append(firstSub) }
            if !engines.isEmpty { parts.append(engineSummary) }
            detail = parts.isEmpty ? engineSummary : parts.joined(separator: " · ")
        } else if sessionCount > 1 {
            detail = "\(sessionCount) 个会话 · \(engineSummary)"
        } else if let firstSub = subTitles.first {
            detail = "\(firstSub) · \(engineSummary)"
        } else {
            detail = engineSummary
        }

        let bestWsId = entries.first(where: { $0.item.workspaceId?.isEmpty == false })?.item.workspaceId
        let bestTermId = entries.first(where: { $0.item.terminalId?.isEmpty == false })?.item.terminalId

        out.append(IslandAgentActivity(
            id: primary.item.id,
            title: primary.entity.entityName,
            workspace: primary.item.workspace.isEmpty ? primary.entity.entityName : primary.item.workspace,
            agent: engineSummary,
            state: worstState,
            terminalId: bestTermId,
            workspaceId: bestWsId,
            botName: primary.entity.entityName,
            host: primary.host,
            entityKind: primary.entity.entityKind,
            entityId: primary.entity.entityId,
            sessionCount: sessionCount,
            detail: detail,
            workspacePath: primary.item.workspacePath,
            chatId: primary.item.chatId
        ))
    }

    return out.sorted { a, b in
        let ra = stateRank(a.state)
        let rb = stateRank(b.state)
        if ra != rb { return ra < rb }
        return a.title.localizedCompare(b.title) == .orderedAscending
    }
}

struct IslandSettingsState: Codable, Equatable {
    var voicePack: String
    var volume: Int
    var cooldownSec: Int
    var muted: Bool
    var rainAmbient: Bool
    var screenFollow: String
}

struct IslandPackInfo: Codable, Equatable {
    let id: String
    let icon: String
    let displayName: String
    let description: String
    let isCustom: Bool
}

// MARK: - Constants & Theme / Pack / Cue / Volume Mappers

let kStaleAfterMs: Double = 24.0 * 3600.0 * 1000.0
let kChatMovedOnGraceMs: Double = 90_000.0
let kRecentCompletedWindowMs: Double = 24.0 * 3600.0 * 1000.0
let kTriageStateURL = FileManager.default.homeDirectoryForCurrentUser
    .appendingPathComponent("Library/Application Support/OrcaIsland/triage-state.json")

func normalizeThemePref(_ raw: String?) -> String {
    switch (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
    case "dark", "deep-sea", "oled": return "dark"
    case "light", "xuan", "paper": return "light"
    default: return "auto"
    }
}

func resolveEffectiveTheme(themePref: String, systemIsDark: Bool, hostTheme: String? = nil) -> String {
    switch normalizeThemePref(themePref) {
    case "dark": return "dark"
    case "light": return "light"
    default:
        if let ht = hostTheme?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
           ht == "dark" || ht == "light" {
            return ht
        }
        return systemIsDark ? "dark" : "light"
    }
}

func shouldAdoptRemoteThemePref(nowSec: TimeInterval, lastLocalChangeSec: TimeInterval, graceSec: TimeInterval = 3.0) -> Bool {
    guard lastLocalChangeSec > 0 else { return true }
    return (nowSec - lastLocalChangeSec) >= graceSec
}

func canonicalPackId(from raw: String) -> String {
    switch raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
    case "strategist", "sanguo", "three_kingdoms", "three-kingdoms", "junshi":
        return "sanguo"
    case "peon", "warcraft", "orc", "kugong":
        return "warcraft"
    case "zen", "muyu", "woodfish", "chan":
        return "zen"
    default:
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? "sanguo" : trimmed
    }
}

func uiPackId(from canonical: String) -> String {
    switch canonicalPackId(from: canonical) {
    case "sanguo": return "strategist"
    case "warcraft": return "peon"
    case "zen": return "zen"
    case let other: return other
    }
}

func canonicalCueCategory(from raw: String) -> String {
    switch raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
    case "start", "working", "task.working", "task_working":
        return "task.working"
    case "needs_you", "needs-you", "needsyou", "input.required", "input_required":
        return "input.required"
    case "done", "complete", "task.complete", "task_complete":
        return "task.complete"
    case "alert", "error", "task.error", "task_error":
        return "task.error"
    default:
        return "task.complete"
    }
}

func normalizeVolumePercent(volume: Double?, percent: Double?, fallback: Int = 65) -> Int {
    if let p = percent, p.isFinite {
        return max(0, min(100, Int(p.rounded())))
    }
    if let v = volume, v.isFinite {
        let scaled = (v >= 0.0 && v <= 1.0) ? (v * 100.0) : v
        return max(0, min(100, Int(scaled.rounded())))
    }
    return max(0, min(100, fallback))
}

func shortUsageMeterName(provider: String, id: String, windowLabel: String) -> String {
    let lowerId = id.lowercased()
    if lowerId == "antigravity|gemini-5h" { return "Gemini 5h" }
    if lowerId == "antigravity|gemini-weekly" { return "Gemini 周" }
    if provider == "Antigravity" {
        return windowLabel.contains("5h") ? "Gemini 5h" : "Gemini"
    }
    return provider
}

// MARK: - Triage State File Persistence (0600 atomic)

func loadTriageState(from url: URL = kTriageStateURL) -> IslandTriageState {
    guard let data = try? Data(contentsOf: url),
          let decoded = try? JSONDecoder().decode(IslandTriageState.self, from: data) else {
        return IslandTriageState()
    }
    let cleanUids = Array(Set(decoded.ignoredItemUids.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty })).sorted()
    return IslandTriageState(
        version: 1,
        ignoredItemUids: cleanUids,
        lastSeenCompletedAt: max(0, decoded.lastSeenCompletedAt),
        updatedAt: max(0, decoded.updatedAt)
    )
}

func saveTriageState(_ state: IslandTriageState, to url: URL = kTriageStateURL) {
    let cleanUids = Array(Set(state.ignoredItemUids.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty })).sorted()
    let normalized = IslandTriageState(
        version: 1,
        ignoredItemUids: cleanUids,
        lastSeenCompletedAt: max(0, state.lastSeenCompletedAt),
        updatedAt: max(state.updatedAt, Date().timeIntervalSince1970 * 1000)
    )
    let dir = url.deletingLastPathComponent()
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let enc = JSONEncoder()
    enc.outputFormatting = [.prettyPrinted, .sortedKeys]
    guard let data = try? enc.encode(normalized) else { return }
    let tmp = dir.appendingPathComponent(".\(url.lastPathComponent).\(UUID().uuidString).tmp")
    do {
        try data.write(to: tmp, options: .atomic)
        try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: tmp.path)
        _ = try FileManager.default.replaceItemAt(url, withItemAt: tmp)
    } catch {
        try? FileManager.default.removeItem(at: tmp)
    }
}

// MARK: - System Noise Filtering & Recent Completions Aggregation

private let kSystemNoisePrefixes: [String] = [
    "[orca:",
    "──── from:",
    "--- from:",
    "<user_request>",
    "you are working inside orca",
    "orca_session_id:",
    "your coordinator's orca session id",
    "=== task ===",
    "=== cli commands ===",
    "dispatch:ctx_"
]

func isSystemNoiseText(_ raw: String?) -> Bool {
    let trimmed = (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { return true }
    let lower = trimmed.lowercased()
    return kSystemNoisePrefixes.contains { lower.hasPrefix($0) }
}

func cleanCompletionSummary(_ raw: String?, fallback: String = "") -> String {
    let source = (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    if source.isEmpty { return String(fallback.trimmingCharacters(in: .whitespacesAndNewlines).prefix(96)) }

    let keptLines = source
        .components(separatedBy: .newlines)
        .map { $0.trimmingCharacters(in: .whitespaces) }
        .filter { !$0.isEmpty && !isSystemNoiseText($0) && $0.lowercased() != "subject:" }

    guard !keptLines.isEmpty else {
        return String(fallback.trimmingCharacters(in: .whitespacesAndNewlines).prefix(96))
    }

    var text = keptLines.joined(separator: " ")
    let regexReplacements: [(String, String)] = [
        (#"\[([^\]]+)\]\((?:file|https?|item|conversation):\/\/[^)]+\)"#, "$1"),
        (#"\[([^\]]+)\]\(item:\d+\)"#, "$1"),
        (#"\[Orca:[^\]]*\]"#, ""),
        (#"────\s*From:.*"#, ""),
        (#"<USER_REQUEST>[\s\S]*"#, ""),
        (#"`([^`]+)`"#, "$1"),
        (#"\*\*([^*]+)\*\*"#, "$1"),
        (#"^#+\s*"#, ""),
        (#"\s+"#, " ")
    ]
    for (pattern, repl) in regexReplacements {
        if let re = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) {
            let range = NSRange(text.startIndex..<text.endIndex, in: text)
            text = re.stringByReplacingMatches(in: text, options: [], range: range, withTemplate: repl)
        }
    }
    text = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if text.isEmpty || isSystemNoiseText(text) {
        return String(fallback.trimmingCharacters(in: .whitespacesAndNewlines).prefix(96))
    }
    if text.count > 96 {
        return String(text.prefix(95)) + "…"
    }
    return text
}

// MARK: - Smart Staleness Partitioning (Moved-On + 24h Dual Rule)

func partitionNeedsYouCards(
    _ cards: [IslandNeedsYouCard],
    ignoredUids: Set<String>,
    maxCreatedByChat: [String: Double],
    chatLastActivityByBotChat: [String: Double],
    nowMs: Double,
    staleAfterMs: Double = kStaleAfterMs,
    movedOnGraceMs: Double = kChatMovedOnGraceMs
) -> (fresh: [IslandNeedsYouCard], stale: [IslandNeedsYouCard], ignoredCount: Int) {
    var fresh: [IslandNeedsYouCard] = []
    var stale: [IslandNeedsYouCard] = []
    var ignoredCount = 0

    for var card in cards {
        if !card.uid.isEmpty && ignoredUids.contains(card.uid) {
            ignoredCount += 1
            continue
        }
        let botIdChatKey = "\(card.botId)::\(card.chatId)"
        let botNameChatKey = "\(card.botName)::\(card.chatId)"
        let newerCreated = maxCreatedByChat[botIdChatKey] ?? 0
        let latestChatAt = chatLastActivityByBotChat[botNameChatKey] ?? chatLastActivityByBotChat[botIdChatKey] ?? 0

        let reason: String?
        if newerCreated > card.updatedAt || latestChatAt > card.updatedAt + movedOnGraceMs {
            reason = "同会话已翻篇"
        } else if nowMs - card.updatedAt > staleAfterMs {
            reason = "超 24h"
        } else {
            reason = nil
        }

        if let reason {
            card.staleReason = reason
            stale.append(card)
        } else {
            card.staleReason = nil
            fresh.append(card)
        }
    }
    return (fresh, stale, ignoredCount)
}

private func isPlaceholderCompleted(_ entry: IslandRecentCompletedItem) -> Bool {
    guard entry.source == "session" else { return false }
    let summaryClean = entry.summary.trimmingCharacters(in: .whitespacesAndNewlines)
    return isGenericAgentTitle(entry.title)
        || isGenericAgentTitle(summaryClean)
        || summaryClean == "已完成本轮执行"
        || summaryClean.hasSuffix("· Agent 会话")
}

func aggregateRecentCompleted(
    _ candidates: [IslandRecentCompletedItem],
    lastSeenCompletedAt: Double,
    nowMs: Double,
    limit: Int = 8,
    botGroups: [IslandBotGroupInfo] = [],
    knownBotNames: Set<String> = []
) -> (items: [IslandRecentCompletedItem], unreadCount: Int) {
    let cutoff = nowMs - kRecentCompletedWindowMs
    var normalized: [IslandRecentCompletedItem] = []

    for raw in candidates {
        guard raw.completedAt >= cutoff && raw.completedAt <= nowMs + 120_000 else { continue }
        let entity = resolveSessionEntity(
            workspaceId: raw.workspaceId,
            workspaceName: isGenericAgentTitle(raw.botName) ? nil : raw.botName,
            workspacePath: nil,
            repo: nil,
            branch: nil,
            botName: isGenericAgentTitle(raw.botName) ? nil : raw.botName,
            title: isGenericAgentTitle(raw.title) ? nil : raw.title,
            chatId: raw.chatId,
            paneKey: raw.id,
            botGroups: botGroups,
            knownBotNames: knownBotNames
        )
        let cleanTitle = cleanCompletionSummary(raw.title, fallback: "")
        var cleanSummary = cleanCompletionSummary(raw.summary, fallback: "")
        if cleanSummary.hasSuffix("· Agent 会话") { cleanSummary = "" }

        let finalTitle: String
        var finalSummary: String
        if raw.source == "item" {
            let numPrefix = raw.number.map { "#\($0)" } ?? ""
            let itemLabel = [numPrefix, isGenericAgentTitle(cleanTitle) ? "" : cleanTitle].filter { !$0.isEmpty }.joined(separator: " ")
            finalTitle = isGenericAgentTitle(cleanTitle) ? entity.entityName : cleanTitle
            if cleanSummary.isEmpty || isGenericAgentTitle(cleanSummary) {
                finalSummary = itemLabel.isEmpty ? "已确认完结" : itemLabel
            } else if !itemLabel.isEmpty && !cleanSummary.contains(cleanTitle) && cleanTitle != entity.entityName {
                finalSummary = "\(itemLabel) · \(cleanSummary)"
            } else {
                finalSummary = cleanSummary
            }
        } else {
            let taskHint = (!isGenericAgentTitle(cleanTitle) && cleanTitle != entity.entityName) ? cleanTitle : ""
            finalTitle = entity.entityName
            if cleanSummary.isEmpty || isGenericAgentTitle(cleanSummary) || cleanSummary == entity.entityName {
                finalSummary = taskHint.isEmpty ? "已完成本轮执行" : taskHint
            } else if !taskHint.isEmpty && !cleanSummary.contains(taskHint) {
                finalSummary = "\(taskHint) · \(cleanSummary)"
            } else {
                finalSummary = cleanSummary
            }
        }
        if finalSummary.count > 96 {
            finalSummary = String(finalSummary.prefix(95)) + "…"
        }

        normalized.append(IslandRecentCompletedItem(
            id: raw.id,
            source: raw.source,
            number: raw.number,
            botName: entity.entityName,
            entityKind: raw.entityKind ?? entity.entityKind,
            entityId: raw.entityId ?? entity.entityId,
            chatId: raw.chatId,
            workspaceId: raw.workspaceId,
            terminalId: raw.terminalId,
            host: raw.host,
            title: finalTitle,
            summary: finalSummary,
            completedAt: raw.completedAt,
            isUnread: raw.isUnread
        ))
    }

    var richEntities = Set<String>()
    for e in normalized where !isPlaceholderCompleted(e) {
        richEntities.insert("\(e.entityKind ?? "bot")::\((e.entityId ?? e.botName).lowercased())")
    }

    let sorted = normalized
        .filter { e in
            let ek = "\(e.entityKind ?? "bot")::\((e.entityId ?? e.botName).lowercased())"
            return !(isPlaceholderCompleted(e) && richEntities.contains(ek))
        }
        .sorted { a, b in
            if a.completedAt != b.completedAt { return a.completedAt > b.completedAt }
            if a.source != b.source { return a.source == "item" }
            return a.id < b.id
        }

    var seenIds = Set<String>()
    var seenFingerprints = Set<String>()
    var seenPlaceholders = Set<String>()
    var out: [IslandRecentCompletedItem] = []

    for var entry in sorted {
        guard seenIds.insert(entry.id).inserted else { continue }
        let ek = "\(entry.entityKind ?? "bot")::\((entry.entityId ?? entry.botName).lowercased())"
        if isPlaceholderCompleted(entry) {
            guard seenPlaceholders.insert(ek).inserted else { continue }
        }
        let normSummary = String(entry.summary.lowercased().replacingOccurrences(of: " ", with: "").prefix(36))
        let fp = "\(ek)::\(normSummary)"
        guard seenFingerprints.insert(fp).inserted else { continue }
        entry.isUnread = entry.completedAt > lastSeenCompletedAt
        out.append(entry)
        if out.count >= limit { break }
    }
    let unread = out.filter(\.isUnread).count
    return (out, unread)
}

// MARK: - Vibe Island v2.1 Render DTOs

struct IslandV2UsageMeter: Codable, Equatable {
    let id: String
    let provider: String
    let shortName: String
    let label: String
    let usedPercent: Int
    let remainingPercent: Int
    let windowLabel: String
}

struct IslandV2NeedsItem: Codable, Equatable {
    let id: String
    let uid: String
    let number: Int
    let title: String
    let summary: String
    let botName: String
    let node: String
    let host: String
    let chatId: String
    let options: [String]
    let quickApprove: Bool
    let updatedAt: Double
    let staleReason: String?
}

struct IslandV2SessionItem: Codable, Equatable {
    let id: String
    let botName: String
    let name: String
    let entityKind: String
    let sessionCount: Int
    let workspaceName: String
    let summary: String
    let node: String
    let host: String
    let tool: String
    let terminalId: String?
    let workspaceId: String?
}

struct IslandV2CompletedItem: Codable, Equatable {
    let id: String
    let source: String
    let number: Int?
    let botName: String
    let entityKind: String
    let node: String
    let host: String
    let chatId: String
    let workspaceId: String?
    let terminalId: String?
    let title: String
    let summary: String
    let completedAt: Double
    let isUnread: Bool
}

struct IslandV2Toast: Codable, Equatable {
    let id: String
    let botName: String
    let node: String
    let summary: String
    let kind: String
    let isDemo: Bool
    let approveLabel: String
    let dismissLabel: String
    let durationMs: Int
}

struct IslandV2RenderState: Codable {
    let updatedAt: Double
    let dataSource: String
    let bridgeConnected: Bool
    let bridgeMode: String
    let mode: String
    let pinned: Bool
    let hasNotch: Bool
    let dynamicHotkeysActive: Bool
    let stageSize: IslandSizeDTO
    let hitRect: IslandHitRect
    let anchorOffsetX: Double
    let themePref: String
    let hostTheme: String?
    let effectiveTheme: String
    let workingCount: Int
    let needsYouCount: Int
    let staleNeedsYouCount: Int
    let ignoredCount: Int
    let unreadDoneCount: Int
    let needsYouItems: [IslandV2NeedsItem]
    let staleNeedsYouItems: [IslandV2NeedsItem]
    let activeSessions: [IslandV2SessionItem]
    let recentCompleted: [IslandV2CompletedItem]
    let usageMeters: [IslandV2UsageMeter]
    let soundPack: String
    let volume: Double
    let muted: Bool
    let rainAmbient: Bool
    let toast: IslandV2Toast?
    let demoActive: Bool
    let batchProgressText: String?
}

// MARK: - CESP Offline Sound Engine

struct CespManifest: Codable {
    struct SoundEntry: Codable {
        let file: String
        let label: String?
    }
    struct CategoryEntry: Codable {
        let sounds: [SoundEntry]
    }
    let cesp_version: String?
    let name: String
    let display_name: String?
    let icon: String?
    let description: String?
    let categories: [String: CategoryEntry]
}

final class SoundEngine {
    private var players: [AVAudioPlayer] = []
    private var lastPlayedAt: [String: Date] = [:]
    private(set) var packRoots: [String: URL] = [:]
    private(set) var packInfos: [IslandPackInfo] = []
    private(set) var manifests: [String: CespManifest] = [:]
    var silentTestMode: Bool = false

    init() {
        reloadPacks()
    }

    func reloadPacks() {
        packRoots.removeAll()
        packInfos.removeAll()
        manifests.removeAll()

        var searchDirs: [(URL, Bool)] = []
        if let res = Bundle.main.resourceURL {
            searchDirs.append((res.appendingPathComponent("packs", isDirectory: true), false))
        }
        let devPacks = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
            .appendingPathComponent("packs", isDirectory: true)
        searchDirs.append((devPacks, false))

        let customDir = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Application Support/OrcaIsland/custom-packs", isDirectory: true)
        searchDirs.append((customDir, true))

        let builtInOrder = ["sanguo", "warcraft", "zen"]
        var discovered: [(String, URL, CespManifest, Bool)] = []
        var seen = Set<String>()

        for (baseDir, isCustom) in searchDirs {
            guard let items = try? FileManager.default.contentsOfDirectory(
                at: baseDir,
                includingPropertiesForKeys: [.isDirectoryKey],
                options: [.skipsHiddenFiles]
            ) else { continue }
            for dir in items {
                let manifestUrl = dir.appendingPathComponent("openpeon.json")
                guard let data = try? Data(contentsOf: manifestUrl),
                      let manifest = try? JSONDecoder().decode(CespManifest.self, from: data) else { continue }
                let id = manifest.name.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !id.isEmpty, !seen.contains(id) else { continue }
                seen.insert(id)
                discovered.append((id, dir, manifest, isCustom))
            }
        }

        discovered.sort { a, b in
            let ia = builtInOrder.firstIndex(of: a.0) ?? 999
            let ib = builtInOrder.firstIndex(of: b.0) ?? 999
            if ia != ib { return ia < ib }
            return a.0 < b.0
        }

        for (id, dir, manifest, isCustom) in discovered {
            packRoots[id] = dir
            manifests[id] = manifest
            packInfos.append(IslandPackInfo(
                id: id,
                icon: manifest.icon ?? (isCustom ? "🎵" : "🔊"),
                displayName: manifest.display_name ?? id,
                description: manifest.description ?? "",
                isCustom: isCustom
            ))
        }
    }

    func importCustomPack(from folderURL: URL) -> Result<String, Error> {
        let manifestURL = folderURL.appendingPathComponent("openpeon.json")
        guard let data = try? Data(contentsOf: manifestURL),
              let manifest = try? JSONDecoder().decode(CespManifest.self, from: data) else {
            return .failure(NSError(domain: "CESP", code: 1, userInfo: [NSLocalizedDescriptionKey: "目录中未找到有效的 openpeon.json"]))
        }
        let safeName = manifest.name.replacingOccurrences(of: "[^a-zA-Z0-9_-]", with: "_", options: .regularExpression)
        guard !safeName.isEmpty else {
            return .failure(NSError(domain: "CESP", code: 2, userInfo: [NSLocalizedDescriptionKey: "语音包名称无效"]))
        }
        let destBase = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Application Support/OrcaIsland/custom-packs", isDirectory: true)
        let dest = destBase.appendingPathComponent(safeName, isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: destBase, withIntermediateDirectories: true)
            if FileManager.default.fileExists(atPath: dest.path) {
                try FileManager.default.removeItem(at: dest)
            }
            try FileManager.default.copyItem(at: folderURL, to: dest)
            reloadPacks()
            return .success(manifest.name)
        } catch {
            return .failure(error)
        }
    }

    @discardableResult
    func play(
        packId: String,
        category: String,
        volume: Int,
        cooldownSec: Int,
        muted: Bool,
        force: Bool = false
    ) -> (played: Bool, label: String?) {
        let targetPack = manifests[packId] != nil ? packId : "sanguo"
        guard let manifest = manifests[targetPack],
              let root = packRoots[targetPack],
              let entry = manifest.categories[category]?.sounds.first else {
            return (false, nil)
        }
        let label = entry.label ?? category
        if muted && !force { return (false, label) }
        let now = Date()
        if !force && cooldownSec > 0, let prev = lastPlayedAt[category],
           now.timeIntervalSince(prev) < Double(cooldownSec) {
            return (false, label)
        }
        lastPlayedAt[category] = now
        if silentTestMode {
            return (true, label)
        }

        let audioURL = root.appendingPathComponent(entry.file)
        guard FileManager.default.fileExists(atPath: audioURL.path) else {
            return (false, label)
        }
        do {
            let player = try AVAudioPlayer(contentsOf: audioURL)
            player.volume = max(0.0, min(1.0, Float(volume) / 100.0))
            player.prepareToPlay()
            player.play()
            players.removeAll(where: { !$0.isPlaying })
            players.append(player)
            return (true, label)
        } catch {
            return (false, label)
        }
    }
}

// MARK: - Subprocess & Clean-Environment `orca bot item done`

struct BridgeDiscovery: Codable {
    let version: Int
    let port: Int
    let token: String
    let pid: Int
    let hostOrcaPid: Int?
    let orcaAppPath: String?
    let updatedAt: Double
}

struct ProcessResult {
    let stdout: String
    let exitCode: Int32
    let timedOut: Bool
}

func sanitizedSubprocessEnv() -> [String: String] {
    var env = ProcessInfo.processInfo.environment
    env.removeValue(forKey: "ORCA_AGENT_SESSION_ID")
    env.removeValue(forKey: "ORCA_TASK_ID")
    env.removeValue(forKey: "ORCA_DISPATCH_ID")
    env.removeValue(forKey: "ORCA_BOT_ID")
    return env
}

func runSubprocess(
    _ executable: String,
    args: [String],
    timeout: TimeInterval = 3.0,
    environment: [String: String]? = nil
) -> ProcessResult {
    let proc = Process()
    proc.executableURL = URL(fileURLWithPath: executable)
    proc.arguments = args
    if let environment {
        proc.environment = environment
    }
    let outPipe = Pipe()
    let errPipe = Pipe()
    proc.standardOutput = outPipe
    proc.standardError = errPipe

    var outputData = Data()
    let lock = NSLock()
    let readGroup = DispatchGroup()
    readGroup.enter()
    DispatchQueue.global(qos: .utility).async {
        let data = outPipe.fileHandleForReading.readDataToEndOfFile()
        lock.lock()
        outputData = data
        lock.unlock()
        readGroup.leave()
    }

    let exitSem = DispatchSemaphore(value: 0)
    proc.terminationHandler = { _ in exitSem.signal() }

    do {
        try proc.run()
    } catch {
        return ProcessResult(stdout: "", exitCode: -1, timedOut: false)
    }

    var timedOut = false
    if exitSem.wait(timeout: .now() + timeout) == .timedOut {
        timedOut = true
        proc.terminate()
        _ = exitSem.wait(timeout: .now() + 0.3)
        if proc.isRunning { kill(proc.processIdentifier, SIGKILL) }
    }
    _ = readGroup.wait(timeout: .now() + 0.5)
    lock.lock()
    let str = String(data: outputData, encoding: .utf8) ?? ""
    lock.unlock()
    return ProcessResult(stdout: str, exitCode: proc.isRunning ? -1 : proc.terminationStatus, timedOut: timedOut)
}

func completeBotItemViaCli(
    cliPath: String,
    number: Int,
    host: String = "local",
    runner: ((String, [String], [String: String]?) -> ProcessResult)? = nil
) -> (ok: Bool, forced: Bool) {
    let envName = host.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "local" : host
    let cleanEnv = sanitizedSubprocessEnv()
    let exec = runner ?? { path, args, env in runSubprocess(path, args: args, timeout: 6.0, environment: env) }

    let primaryArgs = [
        "bot", "item", "done", String(number),
        "--environment", envName,
        "--note", "已在 Orca 灵动岛确认完结",
        "--json"
    ]
    let res1 = exec(cliPath, primaryArgs, cleanEnv)
    if res1.exitCode == 0 && !res1.timedOut {
        return (true, false)
    }

    // Retry once with --force --reason only on explicit user click when open link/dispatch blocks close.
    let forceArgs = [
        "bot", "item", "done", String(number),
        "--environment", envName,
        "--force",
        "--reason", "已在 Orca 灵动岛手动确认完结归档",
        "--json"
    ]
    let res2 = exec(cliPath, forceArgs, cleanEnv)
    return (res2.exitCode == 0 && !res2.timedOut, true)
}

func resolveRunningOrcaBundle() -> URL? {
    for app in NSWorkspace.shared.runningApplications {
        if app.bundleIdentifier == "com.stablyai.orca", let url = app.bundleURL {
            return url
        }
    }
    let fallback = URL(fileURLWithPath: "/Applications/Orca.app")
    if FileManager.default.fileExists(atPath: fallback.path) {
        return fallback
    }
    return nil
}

func resolveHostOrcaCliPath() -> String? {
    if let envCli = ProcessInfo.processInfo.environment["ORCA_CLI_COMMAND"],
       FileManager.default.isExecutableFile(atPath: envCli) {
        return envCli
    }
    if let bundle = resolveRunningOrcaBundle() {
        let bundled = bundle.appendingPathComponent("Contents/Resources/bin/orca").path
        if FileManager.default.isExecutableFile(atPath: bundled) {
            return bundled
        }
    }
    for candidate in ["/usr/local/bin/orca", "/opt/homebrew/bin/orca"] {
        if FileManager.default.isExecutableFile(atPath: candidate) {
            return candidate
        }
    }
    return nil
}

func parseDecisionFromComment(_ text: String?, fallbackTitle: String) -> (question: String, options: [String]) {
    let trimmed = (text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return (fallbackTitle, []) }
    let lines = trimmed.components(separatedBy: .newlines)
        .map { $0.trimmingCharacters(in: .whitespaces) }
        .filter { !$0.isEmpty }
    var options: [String] = []
    var question = ""
    for line in lines {
        if line.hasPrefix("- ") || line.hasPrefix("* ") || line.hasPrefix("• ") {
            let item = String(line.dropFirst(2))
                .replacingOccurrences(of: "**", with: "")
                .trimmingCharacters(in: .whitespaces)
            if !item.isEmpty && !item.contains("http://") && !item.contains("https://") && item.count <= 60 && options.count < 4 {
                options.append(item)
            }
            continue
        }
        if (line.hasSuffix("?") || line.hasSuffix("？")) && line.count <= 160 {
            question = line
        }
    }
    if question.isEmpty {
        question = String((lines.first ?? fallbackTitle).prefix(110))
    }
    return (question, options)
}

private func nonEmptyTrimmed(_ value: Any?) -> String? {
    guard let s = value as? String else { return nil }
    let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
    return t.isEmpty ? nil : t
}

func parseWorktreePsOutput(
    _ raw: String,
    nowMs: Double,
    botGroups: [IslandBotGroupInfo] = [],
    knownBotNames: Set<String> = []
) -> (agents: [IslandAgentActivity], busyNames: Set<String>, doneSessions: [IslandRecentCompletedItem]) {
    guard let data = raw.data(using: .utf8),
          let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let result = obj["result"] as? [String: Any],
          let worktrees = result["worktrees"] as? [[String: Any]] else {
        return ([], [], [])
    }

    let cutoff = nowMs - kRecentCompletedWindowMs
    var parsedAgents: [IslandAgentActivity] = []
    var busyNames = Set<String>()
    var doneSessions: [IslandRecentCompletedItem] = []

    for wt in worktrees {
        let repo = nonEmptyTrimmed(wt["repo"]) ?? ""
        let displayName = nonEmptyTrimmed(wt["displayName"]) ?? ""
        let rawBot = nonEmptyTrimmed(wt["bot"])
        let wsPath = nonEmptyTrimmed(wt["path"])
        let branch = nonEmptyTrimmed(wt["branch"])
        let wtId = nonEmptyTrimmed(wt["worktreeId"])
        let hostId = nonEmptyTrimmed(wt["hostId"]) ?? "local"
        let wtLastAct = (wt["lastActivityAt"] as? NSNumber)?.doubleValue ?? 0
        guard let agents = wt["agents"] as? [[String: Any]] else { continue }

        for ag in agents {
            let state = (ag["state"] as? String) ?? "done"
            let rawTitle = nonEmptyTrimmed(ag["taskTitle"])
                ?? nonEmptyTrimmed(ag["conversationName"])
                ?? nonEmptyTrimmed(ag["displayName"])
                ?? ""
            let kind = nonEmptyTrimmed(ag["agentType"]) ?? "agent"
            let pane = nonEmptyTrimmed(ag["paneKey"]) ?? UUID().uuidString
            let chatId = nonEmptyTrimmed(ag["orcaSessionId"])

            let entity = resolveSessionEntity(
                workspaceId: wtId,
                workspaceName: displayName,
                workspacePath: wsPath,
                repo: repo,
                branch: branch,
                botName: rawBot,
                title: rawTitle,
                chatId: chatId,
                paneKey: pane,
                botGroups: botGroups,
                knownBotNames: knownBotNames
            )

            if state == "working" || state == "waiting" || state == "blocked" {
                if let b = rawBot { busyNames.insert(b) }
                parsedAgents.append(IslandAgentActivity(
                    id: pane,
                    title: !isGenericAgentTitle(rawTitle) ? rawTitle : entity.entityName,
                    workspace: !displayName.isEmpty ? displayName : (!repo.isEmpty ? repo : entity.entityName),
                    agent: kind,
                    state: state,
                    terminalId: nil,
                    workspaceId: wtId,
                    botName: rawBot ?? (entity.entityKind == "bot" ? entity.entityName : nil),
                    host: hostId,
                    entityKind: entity.entityKind,
                    entityId: entity.entityId,
                    sessionCount: 1,
                    detail: nil,
                    workspacePath: wsPath,
                    chatId: chatId
                ))
            } else if state == "done" {
                let mainAg = ag["mainAgent"] as? [String: Any]
                let startedAt = (mainAg?["stateStartedAt"] as? NSNumber)?.doubleValue ?? 0
                let completedAt = startedAt > 0 ? startedAt : wtLastAct
                guard completedAt >= cutoff else { continue }
                let rawMsg = (ag["lastAssistantMessage"] as? String) ?? ""
                if isSystemNoiseText(rawTitle) && isSystemNoiseText(rawMsg) { continue }
                let cleanTask = cleanCompletionSummary(rawTitle, fallback: "")
                let cleanMsg = cleanCompletionSummary(rawMsg, fallback: "")
                let fallbackSummary = (!isGenericAgentTitle(cleanTask) && cleanTask != entity.entityName)
                    ? cleanTask
                    : (!isGenericAgentTitle(kind) ? kind : "已完成本轮执行")
                let summary = cleanMsg.isEmpty ? fallbackSummary : cleanMsg
                guard !summary.isEmpty && !isSystemNoiseText(summary) else { continue }
                doneSessions.append(IslandRecentCompletedItem(
                    id: "session:\(pane)",
                    source: "session",
                    number: nil,
                    botName: entity.entityName,
                    entityKind: entity.entityKind,
                    entityId: entity.entityId,
                    chatId: chatId,
                    workspaceId: wtId,
                    terminalId: nil,
                    host: hostId,
                    title: entity.entityName,
                    summary: summary,
                    completedAt: completedAt,
                    isUnread: false
                ))
            }
        }
    }
    return (parsedAgents, busyNames, doneSessions)
}

func parseUsageReadingsData(_ data: Data) -> [IslandUsageRing] {
    guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let series = json["series"] as? [String: [String: Any]] else {
        return []
    }
    struct RankedRing {
        let ring: IslandUsageRing
        let sampledAt: Double
    }
    var bestByBucket: [String: RankedRing] = [:]

    for (key, entry) in series {
        let parts = key.split(separator: "|").map(String.init)
        guard parts.count >= 4 else { continue }
        let provider = parts[1]
        let account = parts[2]
        let bucket = parts[3]
        guard let points = entry["points"] as? [[Any]], let last = points.last, last.count >= 2 else { continue }
        let sampledAt = (last[0] as? NSNumber)?.doubleValue ?? 0
        let rawPct = (last[1] as? NSNumber)?.intValue ?? 0
        let percent = max(0, min(100, rawPct))
        let resetAt: Double? = (last.count >= 3 ? (last[2] as? NSNumber)?.doubleValue : nil).map { $0 * 1000.0 }
        let winMin = (entry["windowMinutes"] as? NSNumber)?.intValue ?? 0
        let windowLabel: String
        switch winMin {
        case 300: windowLabel = "5h 窗口"
        case 10080: windowLabel = "周额度"
        case 40000...: windowLabel = "月额度"
        default: windowLabel = bucket
        }
        let providerLabel: String
        switch provider {
        case "codex": providerLabel = "Codex"
        case "antigravity": providerLabel = "Antigravity"
        case "cursor": providerLabel = "Cursor"
        case "claude": providerLabel = "Claude"
        case "grok": providerLabel = "Grok"
        case "zcode": providerLabel = "ZCode"
        default: providerLabel = provider
        }

        let dedupeKey = "\(provider)|\(bucket)"
        let ring = IslandUsageRing(
            id: dedupeKey,
            provider: providerLabel,
            label: "\(providerLabel) \(windowLabel)",
            percent: percent,
            windowLabel: windowLabel,
            resetAt: resetAt,
            source: "orca-usage-readings.json"
        )
        if let existing = bestByBucket[dedupeKey] {
            if sampledAt > existing.sampledAt || (sampledAt == existing.sampledAt && account != "default") {
                bestByBucket[dedupeKey] = RankedRing(ring: ring, sampledAt: sampledAt)
            }
        } else {
            bestByBucket[dedupeKey] = RankedRing(ring: ring, sampledAt: sampledAt)
        }
    }

    let priority = ["codex|weekly", "antigravity|gemini-5h", "antigravity|gemini-weekly", "cursor|Cursor Models", "grok|weekly", "zcode|session"]
    return bestByBucket.values.sorted { a, b in
        let pa = priority.firstIndex(of: a.ring.id) ?? 999
        let pb = priority.firstIndex(of: b.ring.id) ?? 999
        if pa != pb { return pa < pb }
        return a.sampledAt > b.sampledAt
    }.prefix(4).map(\.ring)
}

struct RawNeedsYouRow: Equatable {
    let uid: String
    let number: Int
    let ownerBotId: String
    let chatId: String
    let title: String
    let description: String?
    let latestComment: String?
    let status: String
    let lastActivityAt: Double
    let closedAt: Double?
    let snoozedUntil: Double?
}

func filterAuthoritativeNeedsYouRows(
    _ rows: [RawNeedsYouRow],
    activeBotIds: Set<String>?,
    nowMs: Double
) -> [RawNeedsYouRow] {
    var seenUids = Set<String>()
    var out: [RawNeedsYouRow] = []
    out.reserveCapacity(rows.count)
    for row in rows {
        guard row.status == "needs_you" else { continue }
        guard row.closedAt == nil else { continue }
        if let snoozed = row.snoozedUntil, snoozed > nowMs { continue }
        if let allowed = activeBotIds, !allowed.contains(row.ownerBotId) { continue }
        if !row.uid.isEmpty {
            guard seenUids.insert(row.uid).inserted else { continue }
        }
        out.append(row)
    }
    return out
}

func mergeDualEngineState(
    directAgents: [IslandAgentActivity],
    bridgeAgents: [IslandAgentActivity],
    directNeedsYou: [IslandNeedsYouCard],
    bridgeConnected: Bool = false,
    bridgeNeedsYouCount: Int? = nil,
    bridgeNeedsYou: [IslandNeedsYouCard] = [],
    botGroups: [IslandBotGroupInfo] = [],
    knownBotNames: Set<String> = []
) -> (agents: [IslandAgentActivity], working: Int, waiting: Int, needsYouCount: Int, needsYou: [IslandNeedsYouCard]) {
    var byId: [String: IslandAgentActivity] = [:]
    for a in directAgents { byId[a.id] = a }
    for b in bridgeAgents {
        if let existing = byId[b.id] {
            byId[b.id] = IslandAgentActivity(
                id: b.id,
                title: !isGenericAgentTitle(b.title) ? b.title : existing.title,
                workspace: !isGenericAgentTitle(b.workspace) ? b.workspace : existing.workspace,
                agent: isConcreteEngine(b.agent) ? b.agent : existing.agent,
                state: b.state,
                terminalId: b.terminalId ?? existing.terminalId,
                workspaceId: b.workspaceId ?? existing.workspaceId,
                botName: b.botName ?? existing.botName,
                host: !isLocalHostString(b.host) ? b.host : existing.host,
                entityKind: b.entityKind ?? existing.entityKind,
                entityId: b.entityId ?? existing.entityId,
                sessionCount: b.sessionCount ?? existing.sessionCount,
                detail: b.detail ?? existing.detail,
                workspacePath: b.workspacePath ?? existing.workspacePath,
                chatId: b.chatId ?? existing.chatId
            )
        } else {
            byId[b.id] = b
        }
    }
    let merged = groupActiveAgentSessions(
        Array(byId.values),
        botGroups: botGroups,
        knownBotNames: knownBotNames
    )
    let working = merged.filter { $0.state == "working" }.count
    let waiting = merged.filter { $0.state == "waiting" || $0.state == "blocked" }.count
    if bridgeConnected, let authoritativeCount = bridgeNeedsYouCount {
        let authoritativeItems = bridgeNeedsYou.isEmpty && authoritativeCount == 0
            ? []
            : (bridgeNeedsYou.isEmpty ? directNeedsYou : bridgeNeedsYou)
        return (merged, working, waiting, max(0, authoritativeCount), authoritativeItems)
    }
    return (merged, working, waiting, directNeedsYou.count, directNeedsYou)
}

// MARK: - Dual-Engine Collector (Bridge SSE + Direct SQLite/CLI)

final class DualEngineCollector: NSObject, URLSessionDataDelegate {
    private let queue = DispatchQueue(label: "com.local.orca-island.collector", qos: .utility)
    private let bridgeStateLock = NSLock()
    private var mascotCache: [String: String] = [:]
    private var localMetaById: [String: (avatarUrl: String?, color: String, emoji: String, name: String)] = [:]
    private var botChatsCache: [String: (fetchedAt: Double, map: [String: Double])] = [:]
    private var bridgeDiscovery: BridgeDiscovery?
    private var sseTask: URLSessionDataTask?
    private var sseBuffer = Data()
    private var sseSession: URLSession?
    private(set) var bridgeConnected: Bool = false
    private(set) var bridgeAgents: [IslandAgentActivity] = []
    private(set) var bridgeNeedsYouCount: Int?
    private(set) var bridgeNeedsYou: [IslandNeedsYouCard] = []
    private(set) var bridgeStaleNeedsYou: [IslandNeedsYouCard] = []
    private(set) var bridgeRecentCompleted: [IslandRecentCompletedItem] = []
    private(set) var bridgeUnreadDoneCount: Int?
    private(set) var bridgeIgnoredCount: Int?
    private(set) var lastPulseText: String?
    private(set) var lastPulseToolByTerminal: [String: String] = [:]
    private(set) var lastPulseToolName: String?
    private(set) var lastBotGroups: [IslandBotGroupInfo] = []
    private(set) var lastKnownBotNames: Set<String> = []
    var hostOrcaPid: Int? { bridgeDiscovery?.hostOrcaPid }

    var onBridgeSound: ((String, String, String?) -> Void)?
    var onBridgeControl: ((String) -> Void)?
    var onBridgeSettings: ((IslandSettingsState) -> Void)?
    var onBridgePulse: ((String) -> Void)?
    var onBridgeTheme: ((String?, String?) -> Void)?
    var onBridgeSnapshot: ((BridgeSnapshotUpdate) -> Void)?

    struct BridgeSnapshotUpdate {
        let needsYouCount: Int?
        let freshNeedsYou: [IslandNeedsYouCard]
        let staleNeedsYou: [IslandNeedsYouCard]
        let recentCompleted: [IslandRecentCompletedItem]
        let unreadDoneCount: Int?
        let ignoredCount: Int?
        let agents: [IslandAgentActivity]
        let hostTheme: String?
        let themePref: String?
    }

    private let orcaProfileDir: URL
    private let bridgeFileURL: URL

    override init() {
        let home = FileManager.default.homeDirectoryForCurrentUser
        let envProfile = ProcessInfo.processInfo.environment["ORCA_USER_DATA_PATH"]
        orcaProfileDir = envProfile.map { URL(fileURLWithPath: $0) }
            ?? home.appendingPathComponent("Library/Application Support/orca", isDirectory: true)
        bridgeFileURL = home.appendingPathComponent("Library/Application Support/OrcaIsland/bridge.json")
        super.init()
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 300
        config.timeoutIntervalForResource = 0
        sseSession = URLSession(configuration: config, delegate: self, delegateQueue: nil)
    }

    func connectBridgeIfAvailable() {
        guard let data = try? Data(contentsOf: bridgeFileURL),
              let info = try? JSONDecoder().decode(BridgeDiscovery.self, from: data),
              info.port > 0, !info.token.isEmpty else {
            bridgeConnected = false
            return
        }
        if bridgeDiscovery?.token == info.token && sseTask != nil && bridgeConnected {
            return
        }
        sseTask?.cancel()
        bridgeDiscovery = info
        guard let url = URL(string: "http://127.0.0.1:\(info.port)/events") else { return }
        var req = URLRequest(url: url)
        req.setValue("Bearer \(info.token)", forHTTPHeaderField: "Authorization")
        req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        sseBuffer.removeAll()
        let task = sseSession?.dataTask(with: req)
        sseTask = task
        task?.resume()
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse, completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        if let http = response as? HTTPURLResponse, http.statusCode == 200 {
            bridgeConnected = true
        }
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        sseBuffer.append(data)
        let sep = Data("\n\n".utf8)
        while let range = sseBuffer.range(of: sep) {
            let chunk = sseBuffer.subdata(in: 0..<range.lowerBound)
            sseBuffer.removeSubrange(0..<range.upperBound)
            if let text = String(data: chunk, encoding: .utf8) {
                handleSseFrame(text)
            }
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        bridgeStateLock.lock()
        bridgeConnected = false
        bridgeNeedsYouCount = nil
        bridgeNeedsYou = []
        bridgeStaleNeedsYou = []
        bridgeRecentCompleted = []
        bridgeUnreadDoneCount = nil
        bridgeIgnoredCount = nil
        bridgeStateLock.unlock()
        sseTask = nil
    }

    private func parseBridgeNeedsYouCard(_ row: [String: Any]) -> IslandNeedsYouCard {
        let botId = (row["botId"] as? String) ?? ""
        let meta = localMetaById[botId]
        let number = (row["number"] as? NSNumber)?.intValue ?? 0
        let title = ((row["title"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let safeTitle = title.isEmpty ? "待拍板事项 #\(number)" : title
        let options = (row["options"] as? [String]) ?? []
        return IslandNeedsYouCard(
            uid: (row["uid"] as? String) ?? "",
            number: number,
            botId: botId,
            botName: (row["botName"] as? String) ?? meta?.name ?? "Bot \(String(botId.prefix(6)))",
            botAvatarUrl: meta?.avatarUrl,
            botEmoji: meta?.emoji ?? "",
            chatId: (row["chatId"] as? String) ?? "",
            title: safeTitle,
            question: (row["question"] as? String) ?? safeTitle,
            options: options,
            updatedAt: (row["updatedAt"] as? NSNumber)?.doubleValue ?? Date().timeIntervalSince1970 * 1000,
            host: (row["host"] as? String) ?? "local",
            isDemo: false,
            staleReason: row["staleReason"] as? String
        )
    }

    private func parseBridgeCompletedItem(_ row: [String: Any]) -> IslandRecentCompletedItem {
        IslandRecentCompletedItem(
            id: (row["id"] as? String) ?? UUID().uuidString,
            source: (row["source"] as? String) ?? "item",
            number: (row["number"] as? NSNumber)?.intValue,
            botName: (row["botName"] as? String) ?? "Orca",
            entityKind: row["entityKind"] as? String,
            entityId: row["entityId"] as? String,
            chatId: row["chatId"] as? String,
            workspaceId: row["workspaceId"] as? String,
            terminalId: row["terminalId"] as? String,
            host: (row["host"] as? String) ?? "local",
            title: (row["title"] as? String) ?? "已完成",
            summary: (row["summary"] as? String) ?? "",
            completedAt: (row["completedAt"] as? NSNumber)?.doubleValue ?? Date().timeIntervalSince1970 * 1000,
            isUnread: (row["isUnread"] as? Bool) ?? false
        )
    }

    private func handleSseFrame(_ frame: String) {
        var eventName = ""
        var dataLines: [String] = []
        for line in frame.components(separatedBy: .newlines) {
            if line.hasPrefix("event:") {
                eventName = line.dropFirst(6).trimmingCharacters(in: .whitespaces)
            } else if line.hasPrefix("data:") {
                dataLines.append(line.dropFirst(5).trimmingCharacters(in: .whitespaces))
            }
        }
        guard !eventName.isEmpty, !dataLines.isEmpty,
              let jsonData = dataLines.joined(separator: "\n").data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: jsonData) as? [String: Any] else {
            return
        }
        switch eventName {
        case "tool_pulse":
            let agent = obj["agent"] as? String ?? "agent"
            let tool = obj["tool"] as? String ?? "tool"
            let phase = obj["phase"] as? String ?? "before"
            let tid = obj["terminalId"] as? String
            let label = "\(agent) · \(tool) (\(phase))"
            bridgeStateLock.lock()
            lastPulseText = label
            lastPulseToolName = phase == "before" ? tool : nil
            if let tid, !tid.isEmpty {
                if phase == "before" {
                    lastPulseToolByTerminal[tid] = tool
                } else {
                    lastPulseToolByTerminal.removeValue(forKey: tid)
                }
            }
            bridgeStateLock.unlock()
            DispatchQueue.main.async { self.onBridgePulse?(label) }
        case "sound":
            let pack = obj["pack"] as? String ?? "sanguo"
            let category = obj["category"] as? String ?? "task.complete"
            let label = obj["label"] as? String
            DispatchQueue.main.async { self.onBridgeSound?(pack, category, label) }
        case "control":
            if let cmd = obj["command"] as? String {
                DispatchQueue.main.async { self.onBridgeControl?(cmd) }
            }
        case "settings":
            if let decoded = try? JSONDecoder().decode(IslandSettingsState.self, from: jsonData) {
                DispatchQueue.main.async { self.onBridgeSettings?(decoded) }
            }
        case "theme":
            let pref = obj["themePref"] as? String
            let ht = obj["hostTheme"] as? String
            DispatchQueue.main.async { self.onBridgeTheme?(pref, ht) }
        case "snapshot":
            var parsedAgents: [IslandAgentActivity] = []
            if let agents = obj["agents"] as? [[String: Any]] {
                parsedAgents = agents.map { row in
                    IslandAgentActivity(
                        id: row["id"] as? String ?? UUID().uuidString,
                        title: row["title"] as? String ?? "Agent",
                        workspace: row["workspaceName"] as? String ?? "Orca",
                        agent: row["agent"] as? String ?? "agent",
                        state: row["state"] as? String ?? "done",
                        terminalId: row["terminalId"] as? String,
                        workspaceId: row["workspaceId"] as? String,
                        botName: row["botName"] as? String,
                        host: (row["host"] as? String) ?? "local",
                        entityKind: row["entityKind"] as? String,
                        entityId: row["entityId"] as? String,
                        sessionCount: (row["sessionCount"] as? NSNumber)?.intValue,
                        detail: row["detail"] as? String
                    )
                }
            }
            let countsObj = obj["counts"] as? [String: Any]
            let nyCount = (countsObj?["needsYou"] as? NSNumber)?.intValue
            let unreadDone = (countsObj?["unreadDone"] as? NSNumber)?.intValue
            let ignoredCnt = (obj["ignoredCount"] as? NSNumber)?.intValue ?? (countsObj?["ignoredNeedsYou"] as? NSNumber)?.intValue
            let snapHostTheme = obj["hostTheme"] as? String
            let snapThemePref = obj["themePref"] as? String

            let parsedFresh = ((obj["needsYou"] as? [[String: Any]]) ?? []).map(parseBridgeNeedsYouCard)
            let parsedStale = ((obj["staleNeedsYou"] as? [[String: Any]]) ?? []).map(parseBridgeNeedsYouCard)
            let parsedCompleted = ((obj["recentCompleted"] as? [[String: Any]]) ?? []).map(parseBridgeCompletedItem)

            bridgeStateLock.lock()
            bridgeAgents = parsedAgents
            bridgeNeedsYouCount = nyCount
            bridgeNeedsYou = parsedFresh
            bridgeStaleNeedsYou = parsedStale
            bridgeRecentCompleted = parsedCompleted
            bridgeUnreadDoneCount = unreadDone
            bridgeIgnoredCount = ignoredCnt
            bridgeStateLock.unlock()

            let update = BridgeSnapshotUpdate(
                needsYouCount: nyCount,
                freshNeedsYou: parsedFresh,
                staleNeedsYou: parsedStale,
                recentCompleted: parsedCompleted,
                unreadDoneCount: unreadDone,
                ignoredCount: ignoredCnt,
                agents: parsedAgents,
                hostTheme: snapHostTheme,
                themePref: snapThemePref
            )
            DispatchQueue.main.async {
                self.onBridgeSnapshot?(update)
            }
        default:
            break
        }
    }

    func postBridgeAction(method: String, params: [String: Any], completion: ((Bool) -> Void)? = nil) {
        guard let info = bridgeDiscovery, bridgeConnected,
              let url = URL(string: "http://127.0.0.1:\(info.port)/action"),
              let body = try? JSONSerialization.data(withJSONObject: ["method": method, "params": params]) else {
            completion?(false)
            return
        }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.httpBody = body
        req.setValue("Bearer \(info.token)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.timeoutInterval = 15.0
        URLSession.shared.dataTask(with: req) { _, resp, _ in
            let ok = (resp as? HTTPURLResponse)?.statusCode == 200
            completion?(ok)
        }.resume()
    }

    // MARK: - Local Avatars & Mascots

    private func loadMascotDataUrl(_ mascotId: String) -> String? {
        if let cached = mascotCache[mascotId] { return cached }
        guard let bundle = resolveRunningOrcaBundle() else { return nil }
        let assetsDir = bundle.appendingPathComponent("Contents/Resources/app.asar.unpacked/out/renderer/assets")
        guard let files = try? FileManager.default.contentsOfDirectory(atPath: assetsDir.path) else { return nil }
        for ext in ["webp", "svg", "png"] {
            if let file = files.first(where: {
                $0.hasPrefix("\(mascotId)-") && $0.hasSuffix(".\(ext)") && !$0.contains("-rim") && !$0.contains("-cut")
            }) {
                let full = assetsDir.appendingPathComponent(file)
                if let data = try? Data(contentsOf: full), data.count <= 140_000 {
                    let mime = ext == "svg" ? "image/svg+xml" : "image/\(ext)"
                    let url = "data:\(mime);base64,\(data.base64EncodedString())"
                    mascotCache[mascotId] = url
                    return url
                }
            }
        }
        return nil
    }

    private func loadLocalBotMetadata() {
        let botsDir = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".orca/bots")
        guard let slugs = try? FileManager.default.contentsOfDirectory(atPath: botsDir.path) else { return }
        for slug in slugs {
            let dir = botsDir.appendingPathComponent(slug)
            let jsonURL = dir.appendingPathComponent("bot.json")
            guard let data = try? Data(contentsOf: jsonURL),
                  let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let id = obj["id"] as? String, !id.isEmpty else { continue }
            let name = (obj["name"] as? String) ?? slug
            let avatarSpec = (obj["avatar"] as? String) ?? ""
            let color = (obj["avatarColor"] as? String) ?? "#38bdf8"
            var avatarUrl: String?
            if avatarSpec.hasPrefix("mascot:") {
                let mid = String(avatarSpec.dropFirst("mascot:".count))
                avatarUrl = loadMascotDataUrl(mid)
            } else {
                for cand in ["avatar.png", "avatar.webp", "avatar.jpg", "avatar.svg"] {
                    let f = dir.appendingPathComponent(cand)
                    if let img = try? Data(contentsOf: f), img.count > 0 && img.count <= 140_000 {
                        let mime = cand.hasSuffix(".svg") ? "image/svg+xml" :
                            cand.hasSuffix(".webp") ? "image/webp" :
                            cand.hasSuffix(".jpg") ? "image/jpeg" : "image/png"
                        avatarUrl = "data:\(mime);base64,\(img.base64EncodedString())"
                        break
                    }
                }
            }
            localMetaById[id] = (avatarUrl, color, "", name)
        }
    }

    // MARK: - Full Direct + Bridge Snapshot Refresh

    struct CollectedRaw {
        let nodes: [IslandNodeStatus]
        let bots: [IslandBotItem]
        let agents: [IslandAgentActivity]
        let needsYouCount: Int
        let needsYou: [IslandNeedsYouCard]
        let staleNeedsYou: [IslandNeedsYouCard]
        let ignoredCount: Int
        let recentCompleted: [IslandRecentCompletedItem]
        let unreadDoneCount: Int
        let usageRings: [IslandUsageRing]
        let totalAgentsSpawned: Int
        let quotaAlert: String?
    }

    private func fetchBotChatsActivityWithCache(cli: String, botNames: [String], nowMs: Double) -> [String: Double] {
        var combined: [String: Double] = [:]
        var toFetch: [String] = []
        for name in Array(Set(botNames)).filter({ !$0.isEmpty }) {
            if let cached = botChatsCache[name], nowMs - cached.fetchedAt < 45_000 {
                for (k, v) in cached.map { combined[k] = v }
            } else {
                toFetch.append(name)
            }
        }
        guard !toFetch.isEmpty else { return combined }

        let lock = NSLock()
        let group = DispatchGroup()
        let sem = DispatchSemaphore(value: 4)
        let cleanEnv = sanitizedSubprocessEnv()

        for botName in toFetch.prefix(12) {
            group.enter()
            DispatchQueue.global(qos: .utility).async {
                sem.wait()
                defer { sem.signal(); group.leave() }
                let res = runSubprocess(cli, args: ["bot", "chats", "--bot", botName, "--json"], timeout: 3.0, environment: cleanEnv)
                var parsed: [String: Double] = [:]
                if res.exitCode == 0,
                   let data = res.stdout.data(using: .utf8),
                   let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                   let result = obj["result"] as? [String: Any],
                   let chats = result["chats"] as? [[String: Any]] {
                    for c in chats {
                        if let cid = c["id"] as? String, !cid.isEmpty,
                           let act = (c["lastActivityAt"] as? NSNumber)?.doubleValue, act > 0 {
                            parsed["\(botName)::\(cid)"] = act
                        }
                    }
                }
                lock.lock()
                self.botChatsCache[botName] = (nowMs, parsed)
                for (k, v) in parsed { combined[k] = v }
                lock.unlock()
            }
        }
        _ = group.wait(timeout: .now() + 4.0)
        return combined
    }

    func collectAll(completion: @escaping (CollectedRaw) -> Void) {
        queue.async {
            self.connectBridgeIfAvailable()
            self.loadLocalBotMetadata()
            let botNamesById = Dictionary(uniqueKeysWithValues: self.localMetaById.map { ($0.key, $0.value.name) })
            let loadedBotGroups = self.readLocalBotGroups(botNamesById: botNamesById)
            let initialKnownNames = Set(self.localMetaById.values.map(\.name))

            let cli = resolveHostOrcaCliPath()
            let nowMs = Date().timeIntervalSince1970 * 1000
            let triage = loadTriageState()
            let lock = NSLock()
            let group = DispatchGroup()

            var nodes: [IslandNodeStatus] = []
            var localBots: [IslandBotItem] = []
            var activeLocalBotIds: Set<String>? = nil
            var remoteBots: [IslandBotItem] = []
            var remoteNodes: [IslandNodeStatus] = []
            var directAgents: [IslandAgentActivity] = []
            var worktreeDoneSessions: [IslandRecentCompletedItem] = []
            var activeBotNames = Set<String>()
            var rawNeedsYouRows: [RawNeedsYouRow] = []
            var maxCreatedByChat: [String: Double] = [:]
            var directDoneItems: [IslandRecentCompletedItem] = []
            var usageRings: [IslandUsageRing] = []
            var totalSpawned = 0

            // Task A: worktree ps --since 24h (active agents + 24h done wins)
            if let cli {
                group.enter()
                DispatchQueue.global(qos: .utility).async {
                    let psRes = runSubprocess(cli, args: ["worktree", "ps", "--since", "24h", "--json"], timeout: 5.5, environment: sanitizedSubprocessEnv())
                    let parsed = parseWorktreePsOutput(
                        psRes.stdout,
                        nowMs: nowMs,
                        botGroups: loadedBotGroups,
                        knownBotNames: initialKnownNames
                    )
                    lock.lock()
                    directAgents = parsed.agents
                    activeBotNames.formUnion(parsed.busyNames)
                    worktreeDoneSessions = parsed.doneSessions
                    lock.unlock()
                    group.leave()
                }
            }

            // Task B: Local bots
            group.enter()
            DispatchQueue.global(qos: .utility).async {
                var parsed: [IslandBotItem] = []
                var online = false
                var resolvedActiveIds: Set<String>? = nil
                if let cli {
                    let localRes = runSubprocess(cli, args: ["bot", "list", "--environment", "local", "--json"], timeout: 6.5, environment: sanitizedSubprocessEnv())
                    parsed = self.parseBotsFromCli(localRes.stdout, hostId: "local", hostLabel: "本机", activeNames: [], onlyOwnHost: true)
                    online = !parsed.isEmpty || localRes.exitCode == 0
                    if !localRes.timedOut && localRes.exitCode == 0 && (!parsed.isEmpty || localRes.stdout.contains("\"bots\"")) {
                        resolvedActiveIds = Set(parsed.filter { $0.status != "paused" }.map(\.id))
                    }
                }
                if parsed.isEmpty {
                    parsed = self.localMetaById.map { id, meta in
                        IslandBotItem(
                            id: id,
                            name: meta.name,
                            agent: "agent",
                            host: "local",
                            hostLabel: "本机",
                            status: "idle",
                            avatarDataUrl: meta.avatarUrl,
                            avatarColor: meta.color,
                            emoji: meta.emoji,
                            chatsCount: 1
                        )
                    }.sorted { $0.name < $1.name }
                    online = !parsed.isEmpty
                }
                lock.lock()
                localBots = parsed
                activeLocalBotIds = resolvedActiveIds
                nodes.append(IslandNodeStatus(id: "local", name: "本机", online: online, botCount: parsed.count))
                lock.unlock()
                group.leave()
            }

            // Task C: Paired remote environments
            if let cli {
                group.enter()
                DispatchQueue.global(qos: .utility).async {
                    let envRes = runSubprocess(cli, args: ["environment", "list", "--json"], timeout: 2.5, environment: sanitizedSubprocessEnv())
                    if let data = envRes.stdout.data(using: .utf8),
                       let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                       let result = obj["result"] as? [String: Any],
                       let envs = result["environments"] as? [[String: Any]] {
                        let rGroup = DispatchGroup()
                        for env in envs {
                            guard let envId = env["id"] as? String, envId != "local",
                                  let envName = env["name"] as? String else { continue }
                            rGroup.enter()
                            DispatchQueue.global(qos: .utility).async {
                                let res = runSubprocess(cli, args: ["bot", "list", "--environment", envId, "--json"], timeout: 2.5, environment: sanitizedSubprocessEnv())
                                let list = res.timedOut || res.exitCode != 0
                                    ? []
                                    : self.parseBotsFromCli(res.stdout, hostId: envId, hostLabel: envName, activeNames: [], onlyOwnHost: true)
                                let isOnline = !res.timedOut && res.exitCode == 0 && !list.isEmpty
                                lock.lock()
                                remoteNodes.append(IslandNodeStatus(id: envId, name: envName, online: isOnline, botCount: list.count))
                                remoteBots.append(contentsOf: list)
                                lock.unlock()
                                rGroup.leave()
                            }
                        }
                        _ = rGroup.wait(timeout: .now() + 3.0)
                    }
                    group.leave()
                }
            }

            // Task D: SQLite Needs you + maxCreatedByChat + 24h Done items + Usage rings
            group.enter()
            DispatchQueue.global(qos: .utility).async {
                let nyRaw = self.readNeedsYouRawRows(nowMs: nowMs)
                let maxCreated = self.readMaxCreatedByChat()
                let doneRaw = self.readRecentDoneItems(nowMs: nowMs)
                let usageURL = self.orcaProfileDir.appendingPathComponent("orca-usage-readings.json")
                let rings = (try? Data(contentsOf: usageURL)).map(parseUsageReadingsData) ?? []
                var spawned = 0
                let statsURL = self.orcaProfileDir.appendingPathComponent("orca-stats.json")
                if let sData = try? Data(contentsOf: statsURL),
                   let sObj = try? JSONSerialization.jsonObject(with: sData) as? [String: Any],
                   let agg = sObj["aggregates"] as? [String: Any],
                   let n = agg["totalAgentsSpawned"] as? Int {
                    spawned = n
                }
                lock.lock()
                rawNeedsYouRows = nyRaw
                maxCreatedByChat = maxCreated
                directDoneItems = doneRaw
                usageRings = rings
                totalSpawned = spawned
                lock.unlock()
                group.leave()
            }

            _ = group.wait(timeout: .now() + 7.2)

            // Authoritative Needs you filtering & dual-rule staleness partitioning
            let filteredRows = filterAuthoritativeNeedsYouRows(
                rawNeedsYouRows,
                activeBotIds: activeLocalBotIds,
                nowMs: nowMs
            )
            let directCards = self.mapNeedsYouRowsToCards(filteredRows)

            var chatActivity: [String: Double] = [:]
            if let cli {
                let botsToCheck = directCards
                    .filter { (maxCreatedByChat["\($0.botId)::\($0.chatId)"] ?? 0) <= $0.updatedAt }
                    .map(\.botName)
                if !botsToCheck.isEmpty {
                    chatActivity = self.fetchBotChatsActivityWithCache(cli: cli, botNames: botsToCheck, nowMs: nowMs)
                }
            }

            let directPartition = partitionNeedsYouCards(
                directCards,
                ignoredUids: Set(triage.ignoredItemUids),
                maxCreatedByChat: maxCreatedByChat,
                chatLastActivityByBotChat: chatActivity,
                nowMs: nowMs
            )

            // Filter direct done items by active bots
            let activeDoneItems = directDoneItems.filter { item in
                guard let allowed = activeLocalBotIds else { return true }
                // Keep if bot matches active list or botName is in localBots
                if localBots.contains(where: { $0.name == item.botName && allowed.contains($0.id) }) {
                    return true
                }
                return false
            }
            var knownNames = initialKnownNames
            for bot in localBots + remoteBots {
                knownNames.insert(bot.name)
            }
            self.bridgeStateLock.lock()
            self.lastBotGroups = loadedBotGroups
            self.lastKnownBotNames = knownNames
            self.bridgeStateLock.unlock()

            let directCompletedAgg = aggregateRecentCompleted(
                activeDoneItems + worktreeDoneSessions,
                lastSeenCompletedAt: triage.lastSeenCompletedAt,
                nowMs: nowMs,
                limit: 8,
                botGroups: loadedBotGroups,
                knownBotNames: knownNames
            )

            // Merge local + remote bots
            var seenBotKeys = Set<String>()
            var allBots: [IslandBotItem] = []
            for bot in localBots + remoteBots {
                let key = "\(bot.host)::\(bot.id)"
                if seenBotKeys.insert(key).inserted {
                    if bot.status != "paused" && activeBotNames.contains(bot.name) {
                        allBots.append(IslandBotItem(
                            id: bot.id, name: bot.name, agent: bot.agent, host: bot.host,
                            hostLabel: bot.hostLabel, status: "working", avatarDataUrl: bot.avatarDataUrl,
                            avatarColor: bot.avatarColor, emoji: bot.emoji, chatsCount: bot.chatsCount
                        ))
                    } else {
                        allBots.append(bot)
                    }
                }
            }

            let allNodes = nodes + remoteNodes.sorted { ($0.online ? 0 : 1) < ($1.online ? 0 : 1) }
            let quotaAlert = usageRings.first(where: { $0.percent >= 98 }).map { "\($0.label)已达 \($0.percent)%" }

            self.bridgeStateLock.lock()
            let bConnected = self.bridgeConnected
            let bAgents = self.bridgeAgents
            let bNeedsCount = self.bridgeNeedsYouCount
            let bFresh = self.bridgeNeedsYou
            let bStale = self.bridgeStaleNeedsYou
            let bCompleted = self.bridgeRecentCompleted
            let bUnreadDone = self.bridgeUnreadDoneCount
            let bIgnored = self.bridgeIgnoredCount
            self.bridgeStateLock.unlock()

            let merged = mergeDualEngineState(
                directAgents: directAgents,
                bridgeAgents: bAgents,
                directNeedsYou: directPartition.fresh,
                bridgeConnected: bConnected,
                bridgeNeedsYouCount: bNeedsCount,
                bridgeNeedsYou: bFresh,
                botGroups: loadedBotGroups,
                knownBotNames: knownNames
            )

            let finalStale = (bConnected && (!bStale.isEmpty || bNeedsCount != nil)) ? bStale : directPartition.stale
            let combinedCompleted = bConnected && !bCompleted.isEmpty
                ? aggregateRecentCompleted(
                    bCompleted + directCompletedAgg.items,
                    lastSeenCompletedAt: triage.lastSeenCompletedAt,
                    nowMs: nowMs,
                    limit: 8,
                    botGroups: loadedBotGroups,
                    knownBotNames: knownNames
                ).items
                : directCompletedAgg.items
            let finalCompleted = combinedCompleted
            let finalUnreadDone = (bConnected && bUnreadDone != nil) ? (bUnreadDone ?? 0) : directCompletedAgg.unreadCount
            let finalIgnored = (bConnected && bIgnored != nil) ? (bIgnored ?? 0) : triage.ignoredItemUids.count

            DispatchQueue.main.async {
                completion(CollectedRaw(
                    nodes: allNodes,
                    bots: allBots,
                    agents: merged.agents,
                    needsYouCount: merged.needsYouCount,
                    needsYou: merged.needsYou,
                    staleNeedsYou: finalStale,
                    ignoredCount: finalIgnored,
                    recentCompleted: finalCompleted,
                    unreadDoneCount: finalUnreadDone,
                    usageRings: usageRings,
                    totalAgentsSpawned: totalSpawned,
                    quotaAlert: quotaAlert
                ))
            }
        }
    }

    private func parseBotsFromCli(
        _ raw: String,
        hostId: String,
        hostLabel: String,
        activeNames: Set<String>,
        onlyOwnHost: Bool = false
    ) -> [IslandBotItem] {
        guard let data = raw.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              obj["ok"] as? Bool != false,
              let result = obj["result"] as? [String: Any],
              let bots = result["bots"] as? [[String: Any]] else {
            return []
        }
        return bots.compactMap { b in
            if onlyOwnHost && (b["server"] != nil || b["client"] != nil) { return nil }
            guard let id = b["id"] as? String, let name = b["name"] as? String else { return nil }
            let agent = (b["agent"] as? String) ?? "unknown"
            let paused = (b["paused"] as? Bool) ?? false
            let chatsCount = ((b["chats"] as? [String: Any])?["count"] as? Int) ?? 1
            let meta = localMetaById[id]
            let status: String
            if paused { status = "paused" }
            else if activeNames.contains(name) { status = "working" }
            else { status = "idle" }
            return IslandBotItem(
                id: id,
                name: name,
                agent: agent,
                host: hostId,
                hostLabel: hostLabel,
                status: status,
                avatarDataUrl: meta?.avatarUrl,
                avatarColor: meta?.color ?? "#38bdf8",
                emoji: "",
                chatsCount: chatsCount
            )
        }
    }

    private func readLocalBotGroups(botNamesById: [String: String]) -> [IslandBotGroupInfo] {
        let candidates = [
            orcaProfileDir.appendingPathComponent("orchestration.db").path,
            FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".orca/orchestration.db").path
        ]
        for dbPath in candidates {
            guard FileManager.default.fileExists(atPath: dbPath) else { continue }
            let res = runSubprocess("/usr/bin/sqlite3", args: ["-readonly", "-json", dbPath, "SELECT id, record FROM bot_groups;"], timeout: 2.5)
            if res.exitCode == 0 && !res.stdout.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                return parseBotGroupsJson(res.stdout, botNamesById: botNamesById)
            }
        }
        return []
    }

    private func readMaxCreatedByChat() -> [String: Double] {
        let dbPath = orcaProfileDir.appendingPathComponent("bot-items.sqlite").path
        guard FileManager.default.fileExists(atPath: dbPath) else { return [:] }
        let sql = "SELECT owner_bot_id, chat_id, MAX(created_at) AS max_created_at FROM items GROUP BY owner_bot_id, chat_id;"
        let res = runSubprocess("/usr/bin/sqlite3", args: ["-readonly", "-json", dbPath, sql], timeout: 2.5)
        guard res.exitCode == 0,
              let data = res.stdout.data(using: .utf8),
              let rows = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else {
            return [:]
        }
        var out: [String: Double] = [:]
        for r in rows {
            if let bid = r["owner_bot_id"] as? String,
               let cid = r["chat_id"] as? String,
               let mc = (r["max_created_at"] as? NSNumber)?.doubleValue, mc > 0 {
                out["\(bid)::\(cid)"] = mc
            }
        }
        return out
    }

    private func readNeedsYouRawRows(nowMs: Double) -> [RawNeedsYouRow] {
        let dbPath = orcaProfileDir.appendingPathComponent("bot-items.sqlite").path
        guard FileManager.default.fileExists(atPath: dbPath) else { return [] }
        let nowInt = Int64(nowMs)
        let sql = """
        SELECT
          i.uid,
          i.number,
          i.owner_bot_id,
          i.chat_id,
          i.title,
          i.description,
          i.status,
          i.last_activity_at,
          i.closed_at,
          i.snoozed_until,
          (
            SELECT json_extract(ie.data, '$.text')
            FROM item_events ie
            WHERE ie.item_uid = i.uid AND ie.kind = 'commented'
            ORDER BY ie.id DESC
            LIMIT 1
          ) AS latest_comment
        FROM items i
        WHERE i.status = 'needs_you'
          AND i.closed_at IS NULL
          AND (i.snoozed_until IS NULL OR i.snoozed_until <= \(nowInt))
        ORDER BY i.last_activity_at DESC;
        """
        let res = runSubprocess("/usr/bin/sqlite3", args: ["-readonly", "-json", dbPath, sql], timeout: 2.5)
        guard res.exitCode == 0,
              let data = res.stdout.data(using: .utf8),
              let rows = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else {
            return []
        }
        return rows.map { row in
            RawNeedsYouRow(
                uid: (row["uid"] as? String) ?? "",
                number: (row["number"] as? NSNumber)?.intValue ?? 0,
                ownerBotId: (row["owner_bot_id"] as? String) ?? "",
                chatId: (row["chat_id"] as? String) ?? "",
                title: ((row["title"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines),
                description: row["description"] as? String,
                latestComment: row["latest_comment"] as? String,
                status: (row["status"] as? String) ?? "needs_you",
                lastActivityAt: (row["last_activity_at"] as? NSNumber)?.doubleValue ?? nowMs,
                closedAt: (row["closed_at"] as? NSNumber)?.doubleValue,
                snoozedUntil: (row["snoozed_until"] as? NSNumber)?.doubleValue
            )
        }
    }

    private func readRecentDoneItems(nowMs: Double) -> [IslandRecentCompletedItem] {
        let dbPath = orcaProfileDir.appendingPathComponent("bot-items.sqlite").path
        guard FileManager.default.fileExists(atPath: dbPath) else { return [] }
        let cutoff = Int64(nowMs - kRecentCompletedWindowMs)
        let sql = """
        SELECT
          i.uid,
          i.number,
          i.owner_bot_id,
          i.chat_id,
          i.title,
          i.close_note,
          COALESCE(i.closed_at, i.last_activity_at) AS completed_at,
          (
            SELECT json_extract(ie.data, '$.text')
            FROM item_events ie
            WHERE ie.item_uid = i.uid AND ie.kind = 'commented'
            ORDER BY ie.id DESC
            LIMIT 1
          ) AS latest_comment
        FROM items i
        WHERE i.status = 'done'
          AND COALESCE(i.closed_at, i.last_activity_at) >= \(cutoff)
        ORDER BY COALESCE(i.closed_at, i.last_activity_at) DESC
        LIMIT 20;
        """
        let res = runSubprocess("/usr/bin/sqlite3", args: ["-readonly", "-json", dbPath, sql], timeout: 2.5)
        guard res.exitCode == 0,
              let data = res.stdout.data(using: .utf8),
              let rows = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else {
            return []
        }
        return rows.map { row in
            let uid = (row["uid"] as? String) ?? ""
            let num = (row["number"] as? NSNumber)?.intValue ?? 0
            let bid = (row["owner_bot_id"] as? String) ?? ""
            let meta = localMetaById[bid]
            let botName = meta?.name ?? "Bot \(String(bid.prefix(6)))"
            let rawTitle = (row["title"] as? String) ?? "事项 #\(num)"
            let title = cleanCompletionSummary(rawTitle, fallback: "事项 #\(num)")
            let note = (row["close_note"] as? String) ?? ""
            let comment = (row["latest_comment"] as? String) ?? ""
            let summary = cleanCompletionSummary(note.isEmpty ? comment : note, fallback: title)
            let completedAt = (row["completed_at"] as? NSNumber)?.doubleValue ?? nowMs
            return IslandRecentCompletedItem(
                id: "item:\(uid.isEmpty ? String(num) : uid)",
                source: "item",
                number: num > 0 ? num : nil,
                botName: botName,
                chatId: row["chat_id"] as? String,
                workspaceId: nil,
                terminalId: nil,
                host: "local",
                title: title,
                summary: summary,
                completedAt: completedAt,
                isUnread: false
            )
        }
    }

    private func mapNeedsYouRowsToCards(_ rows: [RawNeedsYouRow]) -> [IslandNeedsYouCard] {
        rows.map { row in
            let safeTitle = row.title.isEmpty ? "待拍板事项 #\(row.number)" : row.title
            let comment = row.latestComment ?? row.description
            let parsed = parseDecisionFromComment(comment, fallbackTitle: safeTitle)
            let meta = localMetaById[row.ownerBotId]
            return IslandNeedsYouCard(
                uid: row.uid,
                number: row.number,
                botId: row.ownerBotId,
                botName: meta?.name ?? "Bot \(String(row.ownerBotId.prefix(6)))",
                botAvatarUrl: meta?.avatarUrl,
                botEmoji: "",
                chatId: row.chatId,
                title: safeTitle,
                question: parsed.question,
                options: parsed.options,
                updatedAt: row.lastActivityAt,
                host: "local",
                isDemo: false
            )
        }
    }

    // MARK: - Dual-Track Triage & Jump Actions

    func completeItem(
        number: Int,
        uid: String,
        host: String,
        title: String,
        botName: String,
        chatId: String,
        completion: @escaping (Bool) -> Void
    ) {
        if bridgeConnected {
            postBridgeAction(method: "triage.completeItem", params: [
                "number": number,
                "uid": uid,
                "host": host,
                "title": title,
                "botName": botName,
                "chatId": chatId
            ]) { ok in
                DispatchQueue.main.async { completion(ok) }
            }
            return
        }
        queue.async {
            guard let cli = resolveHostOrcaCliPath() else {
                DispatchQueue.main.async { completion(false) }
                return
            }
            let res = completeBotItemViaCli(cliPath: cli, number: number, host: host)
            DispatchQueue.main.async { completion(res.ok) }
        }
    }

    func ignoreItem(uid: String, completion: @escaping (Bool) -> Void) {
        if bridgeConnected {
            postBridgeAction(method: "triage.ignoreItem", params: ["uid": uid]) { ok in
                DispatchQueue.main.async { completion(ok) }
            }
            return
        }
        queue.async {
            var state = loadTriageState()
            if !state.ignoredItemUids.contains(uid) {
                state.ignoredItemUids.append(uid)
            }
            saveTriageState(state)
            DispatchQueue.main.async { completion(true) }
        }
    }

    func batchResolveStale(
        mode: String,
        items: [IslandNeedsYouCard],
        onProgress: @escaping (Int, Int) -> Void,
        completion: @escaping (Int, Int) -> Void
    ) {
        if mode == "ignore" {
            if bridgeConnected {
                let payload = items.map { ["uid": $0.uid, "number": $0.number, "host": $0.host] as [String: Any] }
                postBridgeAction(method: "triage.batchResolveStale", params: ["mode": "ignore", "items": payload]) { ok in
                    DispatchQueue.main.async { completion(ok ? items.count : 0, ok ? 0 : items.count) }
                }
                return
            }
            queue.async {
                var state = loadTriageState()
                let existing = Set(state.ignoredItemUids)
                let merged = existing.union(items.map(\.uid).filter { !$0.isEmpty })
                state.ignoredItemUids = Array(merged).sorted()
                saveTriageState(state)
                DispatchQueue.main.async { completion(items.count, 0) }
            }
            return
        }

        // Batch `done` with controlled concurrency = 4 and smooth progress feedback
        queue.async {
            guard let cli = resolveHostOrcaCliPath() else {
                DispatchQueue.main.async { completion(0, items.count) }
                return
            }
            let total = items.count
            var succeeded = 0
            var failed = 0
            var processed = 0
            let lock = NSLock()
            let sem = DispatchSemaphore(value: 4)
            let group = DispatchGroup()

            for item in items {
                group.enter()
                DispatchQueue.global(qos: .utility).async {
                    sem.wait()
                    defer { sem.signal(); group.leave() }
                    let res = completeBotItemViaCli(cliPath: cli, number: item.number, host: item.host)
                    lock.lock()
                    if res.ok { succeeded += 1 } else { failed += 1 }
                    processed += 1
                    let doneSoFar = processed
                    lock.unlock()
                    DispatchQueue.main.async { onProgress(doneSoFar, total) }
                }
            }
            group.wait()
            DispatchQueue.main.async { completion(succeeded, failed) }
        }
    }

    func restoreIgnored(completion: @escaping (Bool) -> Void) {
        if bridgeConnected {
            postBridgeAction(method: "triage.restoreIgnored", params: [:]) { ok in
                DispatchQueue.main.async { completion(ok) }
            }
            return
        }
        queue.async {
            var state = loadTriageState()
            state.ignoredItemUids = []
            saveTriageState(state)
            DispatchQueue.main.async { completion(true) }
        }
    }

    func markCompletedSeen(at: Double, completion: @escaping (Bool) -> Void) {
        if bridgeConnected {
            postBridgeAction(method: "triage.markCompletedSeen", params: ["at": at]) { ok in
                DispatchQueue.main.async { completion(ok) }
            }
            return
        }
        queue.async {
            var state = loadTriageState()
            state.lastSeenCompletedAt = max(state.lastSeenCompletedAt, at)
            saveTriageState(state)
            DispatchQueue.main.async { completion(true) }
        }
    }

    func readOrcaActiveThemeFromDisk() -> String? {
        let ldbDir = orcaProfileDir.appendingPathComponent("Local Storage/leveldb", isDirectory: true)
        guard let urls = try? FileManager.default.contentsOfDirectory(
            at: ldbDir,
            includingPropertiesForKeys: [.contentModificationDateKey, .fileSizeKey],
            options: [.skipsHiddenFiles]
        ) else { return nil }

        let candidates = urls.filter { u in
            let ext = u.pathExtension.lowercased()
            return ext == "log" || ext == "ldb"
        }.sorted { a, b in
            let aLog = a.pathExtension.lowercased() == "log"
            let bLog = b.pathExtension.lowercased() == "log"
            if aLog != bLog { return aLog }
            let ad = (try? a.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
            let bd = (try? b.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
            return ad > bd
        }

        let baseRegex = try? NSRegularExpression(pattern: #""base"\s*:\s*"(light|dark)""#, options: [])
        for file in candidates.prefix(6) {
            guard let data = try? Data(contentsOf: file), data.count <= 8 * 1024 * 1024,
                  let text = String(data: data, encoding: .isoLatin1) else { continue }
            if let baseRegex {
                let matches = baseRegex.matches(in: text, options: [], range: NSRange(text.startIndex..<text.endIndex, in: text))
                if let last = matches.last, let r = Range(last.range(at: 1), in: text) {
                    return String(text[r])
                }
            }
            let xuanRange = text.range(of: "aura-themes/xuan", options: .backwards)
            let deepRange = text.range(of: "aura-themes/deep-sea", options: .backwards)
            if let x = xuanRange, let d = deepRange {
                return d.lowerBound > x.lowerBound ? "dark" : "light"
            } else if deepRange != nil {
                return "dark"
            } else if xuanRange != nil {
                return "light"
            }
        }
        return nil
    }

    func syncThemePrefToBridge(_ pref: String) {
        postBridgeAction(method: "theme.setPref", params: ["themePref": normalizeThemePref(pref)])
    }

    func jumpViaBridge(_ params: [String: Any], completion: @escaping (Bool) -> Void) {
        postBridgeAction(method: "jump.open", params: params) { ok in
            DispatchQueue.main.async { completion(ok) }
        }
    }

    func jumpToBotChat(botName: String, chatId: String, host: String) {
        queue.async {
            if let cli = resolveHostOrcaCliPath(), !chatId.isEmpty, !botName.isEmpty {
                var args = ["bot", "chats", "open", chatId, "--bot", botName, "--focus", "--json"]
                if host != "local" && !host.isEmpty {
                    args.append(contentsOf: ["--environment", host])
                }
                _ = runSubprocess(cli, args: args, timeout: 4.0, environment: sanitizedSubprocessEnv())
            }
        }
    }

    func jumpToCompleted(_ item: IslandRecentCompletedItem) {
        if let tid = item.terminalId, !tid.isEmpty {
            postBridgeAction(method: "terminal.focus", params: ["terminalId": tid])
            if let orca = NSWorkspace.shared.runningApplications.first(where: { $0.bundleIdentifier == "com.stablyai.orca" }) {
                orca.activate()
            }
            return
        }
        if let cid = item.chatId, !cid.isEmpty, !item.botName.isEmpty {
            jumpToBotChat(botName: item.botName, chatId: cid, host: item.host)
            return
        }
        if let wid = item.workspaceId, !wid.isEmpty {
            postBridgeAction(method: "workspace.open", params: ["workspaceId": wid])
            if let orca = NSWorkspace.shared.runningApplications.first(where: { $0.bundleIdentifier == "com.stablyai.orca" }) {
                orca.activate()
            }
        }
    }
}
