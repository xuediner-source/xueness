import AppKit
import ApplicationServices

private struct InstalledApp {
    /// As the Finder shows it in the person's language, and as the file is called.
    let name: String
    let file: String
    let url: URL
}

private func installedApps() -> [InstalledApp] {
    let files = FileManager.default
    let folders = ["/Applications", "/Applications/Utilities", "/System/Applications", "/System/Applications/Utilities"].map { URL(fileURLWithPath: $0) }
        + [files.homeDirectoryForCurrentUser.appendingPathComponent("Applications")]
    var urls = folders.flatMap { (try? files.contentsOfDirectory(at: $0, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles])) ?? [] }
        .filter { $0.pathExtension == "app" }
    urls.append(URL(fileURLWithPath: "/System/Library/CoreServices/Finder.app"))
    var seen = Set<String>()
    return urls.compactMap { url in
        let file = url.deletingPathExtension().lastPathComponent
        var name = files.displayName(atPath: url.path)
        if name.hasSuffix(".app") { name = String(name.dropLast(4)) }
        return seen.insert(url.path).inserted ? InstalledApp(name: name.isEmpty ? file : name, file: file, url: url) : nil
    }
}

func listApps() -> [[String: Any]] {
    installedApps().map { $0.name }.sorted { $0.localizedStandardCompare($1) == .orderedAscending }.prefix(500).map { ["name": $0] }
}

func listRunningApps() -> [[String: Any]] {
    let windows = (try? visibleWindows()) ?? []
    return NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }.prefix(200).map { app in
        ["pid": Int(app.processIdentifier), "name": app.localizedName ?? "", "active": app.isActive, "windowCount": windows.filter { $0.pid == app.processIdentifier }.count]
    }
}

/// Opens an application by the name the person or the Finder uses, and waits until it has a window.
@MainActor
func openApp(_ wanted: String?) async throws -> [String: Any] {
    let key = (wanted ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    guard !key.isEmpty, key.count <= 200 else { throw WorkerError("invalid_request", "The name of an application is required.") }
    guard let app = installedApps().first(where: { $0.name.lowercased() == key || $0.file.lowercased() == key }) else {
        throw WorkerError("app_not_found", "No installed application named \"\(wanted ?? "")\".")
    }
    let configuration = NSWorkspace.OpenConfiguration()
    configuration.activates = true
    let pid: pid_t
    do { pid = try await NSWorkspace.shared.openApplication(at: app.url, configuration: configuration).processIdentifier }
    catch { throw WorkerError("execution_failed", "macOS could not open \(app.name).") }
    var windows = [DesktopWindow]()
    for _ in 0..<30 {
        windows = ((try? visibleWindows()) ?? []).filter { $0.pid == pid }
        if !windows.isEmpty { break }
        try await Task.sleep(for: .milliseconds(150))
    }
    let active = NSWorkspace.shared.frontmostApplication?.processIdentifier == pid
    return ["name": app.name, "windows": windows.prefix(10).enumerated().map { $1.row(focused: active && $0 == 0) }]
}

func listDisplays() -> [[String: Any]] {
    var count: UInt32 = 0
    guard CGGetActiveDisplayList(0, nil, &count) == .success, count > 0 else { return [] }
    var ids = [CGDirectDisplayID](repeating: 0, count: Int(count))
    guard CGGetActiveDisplayList(count, &ids, &count) == .success else { return [] }
    return ids.prefix(Int(count)).map { id in
        let mode = CGDisplayCopyDisplayMode(id)
        let scale = mode.map { $0.width > 0 ? Double($0.pixelWidth) / Double($0.width) : 1 } ?? 1
        return ["id": String(id), "bounds": rectRow(CGDisplayBounds(id)), "scaleFactor": scale, "primary": CGDisplayIsMain(id) != 0]
    }
}

func cursorPosition() -> [String: Any] {
    let point = CGEvent(source: nil)?.location ?? .zero
    return ["x": Int(point.x), "y": Int(point.y)]
}

/// What macOS lets this program do now, asked by the program that does it.
func accessStatus() -> [String: Any] {
    let input = AXIsProcessTrusted() && CGPreflightPostEventAccess()
    let screen = CGPreflightScreenCaptureAccess()
    var status: [String: Any] = ["ready": input && screen, "platform": "darwin", "backend": "swift", "accessibility": input ? "granted" : "denied",
                                 "screenRecording": screen ? "granted" : "denied", "displays": listDisplays(), "cursor": cursorPosition()]
    let missing = [input ? nil : "Accessibility", screen ? nil : "Screen & System Audio Recording"].compactMap { $0 }
    if !missing.isEmpty {
        status["message"] = "Missing for Xueness in System Settings > Privacy & Security: \(missing.joined(separator: ", ")). If Xueness is switched on there already, remove it from the list, add it again and reopen Xueness: after an update macOS takes it for another program."
    }
    return status
}
