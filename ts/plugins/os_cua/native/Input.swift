import AppKit
import ApplicationServices

struct InputBounds: Decodable {
    let x: Double
    let y: Double
    let w: Double
    let h: Double
    var rect: CGRect { CGRect(x: x, y: y, width: w, height: h) }
}

struct InputAction: Decodable {
    var type: String
    let windowId: String?
    let x: Int?
    let y: Int?
    let toX: Int?
    let toY: Int?
    var button: String?
    let count: Int?
    let deltaY: Int?
    let deltaX: Int?
    let direction: String?
    let pages: Double?
    let key: String?
    let times: Int?
    let holdSeconds: Double?
    let seconds: Double?
    let modifiers: [String]?
    let text: String?
    /// Where the window stood when the points were taken from its picture.
    let expect: InputBounds?
    /// Elements of a snapshot (Elements.swift) instead of a point, and the name the caller saw on the first.
    let rid: String?
    let toRid: String?
    let label: String?
    let strategy: String?
    let html: String?
    let option: String?
    let prefix: String?
    let suffix: String?
    let selectionType: String?
    let action: String?

    enum CodingKeys: String, CodingKey {
        case type, windowId, x, y, toX, toY, button, count, deltaY, deltaX, direction, pages, key, times = "repeat", holdSeconds, seconds, modifiers, text, expect, rid, toRid, label, strategy, html, option, prefix, suffix, selectionType, action
    }
}

/// One event, and how long to wait after it.
struct Step {
    let event: CGEvent
    var pause = 0
}

let invalidInput = WorkerError("invalid_request", "Invalid macOS input action.")
private let noEvent = WorkerError("execution_failed", "macOS could not create the input event.")

private let browserBundleIds: Set<String> = [
    "com.apple.safari", "com.apple.safaritechnologypreview",
    "com.google.chrome", "com.google.chrome.canary", "com.google.chrome.beta",
    "com.microsoft.edgemac", "com.microsoft.edgemac.beta", "com.microsoft.edgemac.dev", "com.microsoft.edgemac.canary",
    "org.mozilla.firefox", "org.mozilla.firefoxdeveloperedition", "org.mozilla.nightly",
    "com.brave.browser", "com.brave.browser.beta", "com.brave.browser.nightly",
    "com.operasoftware.opera", "com.vivaldi.vivaldi", "company.thebrowser.browser",
    "org.chromium.chromium", "io.gitlab.librewolf-community.librewolf", "net.waterfox.waterfox",
    "com.kagi.kagimacos", "com.sigmaos.sigmaos.macos", "app.zen-browser.zen",
]
private let browserAppNames: Set<String> = [
    "safari", "safari technology preview", "google chrome", "google chrome canary",
    "microsoft edge", "firefox", "firefox developer edition", "brave browser",
    "opera", "vivaldi", "arc", "chromium", "librewolf", "waterfox", "orion",
    "zen browser", "qqbrowser", "360chrome", "sogouexplorer",
]
private let terminalBundleIds: Set<String> = [
    "com.apple.terminal", "com.googlecode.iterm2", "dev.warp.warp-stable", "dev.warp.warp",
    "io.alacritty", "org.alacritty", "com.github.wez.wezterm", "net.kovidgoyal.kitty",
    "co.zeit.hyper", "org.tabby", "com.mitchellh.ghostty", "com.termius-dmg.mac", "com.rio.rio",
]
private let terminalAppNames: Set<String> = [
    "terminal", "iterm", "iterm2", "warp", "alacritty", "wezterm", "wezterm-gui",
    "kitty", "hyper", "tabby", "ghostty", "termius", "rio",
]

private func isBrowser(_ target: DesktopWindow) -> Bool {
    let bundleId = NSRunningApplication(processIdentifier: target.pid)?.bundleIdentifier?.lowercased() ?? ""
    return browserBundleIds.contains(bundleId) || browserAppNames.contains(target.app.trimmingCharacters(in: .whitespacesAndNewlines).lowercased())
}

/// `browsers`: the request comes from the one plugin the person allowed to work browser windows (platform.ts, AdapterScope).
private func checkAppPolicy(_ target: DesktopWindow, keyboard: Bool, browsers: Bool) throws {
    let bundleId = NSRunningApplication(processIdentifier: target.pid)?.bundleIdentifier?.lowercased() ?? ""
    let appName = target.app.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if !browsers && isBrowser(target) {
        throw WorkerError("app_restricted", "Browser windows are read-only for OS Computer Use. Use the browser tools for web pages.")
    }
    if keyboard && (terminalBundleIds.contains(bundleId) || terminalAppNames.contains(appName)) {
        throw WorkerError("app_restricted", "Terminal windows accept pointer actions only. Use the shell tool to run commands.")
    }
}

private func isSensitiveKeyboardAction(_ action: InputAction) -> Bool {
    if ["text", "paste", "set_value", "select_text"].contains(action.type) { return true }
    guard action.type == "key", let key = action.key else { return false }
    let lower = key.lowercased()
    let mods = Set((action.modifiers ?? []).map { $0.lowercased() })
    if lower.count == 1 && (mods.isEmpty || mods == ["shift"]) { return true }
    if lower == "v" && (mods.contains("cmd") || mods.contains("ctrl")) && !mods.contains("alt") { return true }
    if (lower == "insert" || lower == "ins") && mods.contains("shift") && !mods.contains("cmd") && !mods.contains("ctrl") && !mods.contains("alt") { return true }
    return false
}

func isSecureElement(_ element: AXUIElement) -> Bool {
    let role = attribute(element, kAXRoleAttribute) as? String ?? ""
    let subrole = attribute(element, kAXSubroleAttribute) as? String ?? ""
    return subrole == kAXSecureTextFieldSubrole || role == "AXSecureTextField"
}

/// What has the keyboard, as the app says or else the system; nil when neither does.
func keyboardElement(app: AXUIElement) -> AXUIElement? {
    if let focused = axElement(attribute(app, kAXFocusedUIElementAttribute)) { return focused }
    return axElement(attribute(AXUIElementCreateSystemWide(), kAXFocusedUIElementAttribute))
}

private func isFocusedSecureField(app: AXUIElement) -> Bool {
    if let focused = axElement(attribute(app, kAXFocusedUIElementAttribute)), isSecureElement(focused) { return true }
    return axElement(attribute(AXUIElementCreateSystemWide(), kAXFocusedUIElementAttribute)).map(isSecureElement) == true
}
private let keyCodes: [String: CGKeyCode] = [
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9,
    "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17,
    "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25,
    "7": 26, "-": 27, "8": 28, "0": 29, "]": 30, "o": 31, "u": 32, "[": 33,
    "i": 34, "p": 35, "enter": 36, "l": 37, "j": 38, "'": 39, "k": 40, ";": 41,
    "\\": 42, ",": 43, "/": 44, "n": 45, "m": 46, ".": 47, "tab": 48, "space": 49,
    "`": 50, "backspace": 51, "esc": 53, "escape": 53, "home": 115, "pageup": 116,
    "delete": 117, "end": 119, "pagedown": 121, "left": 123, "right": 124, "down": 125, "up": 126, "insert": 114,
    "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100, "f9": 101, "f10": 109, "f11": 103, "f12": 111,
]
/// Signs that need Shift on the ANSI layout.
private let shiftedKeys: [String: String] = ["+": "=", "_": "-", "?": "/", ":": ";", "\"": "'", "<": ",", ">": ".", "{": "[", "}": "]", "|": "\\", "~": "`",
                                             "!": "1", "@": "2", "#": "3", "$": "4", "%": "5", "^": "6", "&": "7", "*": "8", "(": "9", ")": "0"]
private let modifierFlags: [String: CGEventFlags] = ["cmd": .maskCommand, "ctrl": .maskControl, "alt": .maskAlternate, "shift": .maskShift]

private func keyboardPair(source: CGEventSource, code: CGKeyCode, flags: CGEventFlags, text: [UInt16]? = nil) throws -> [CGEvent] {
    try [true, false].map { down in
        guard let event = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down) else { throw noEvent }
        event.flags = flags
        if let text { event.keyboardSetUnicodeString(stringLength: text.count, unicodeString: text) }
        return event
    }
}

private func eventFlags(_ modifiers: [String]?) throws -> CGEventFlags {
    var flags = CGEventFlags()
    let modifiers = modifiers ?? []
    guard Set(modifiers).count == modifiers.count else { throw invalidInput }
    for modifier in modifiers {
        guard let flag = modifierFlags[modifier] else { throw invalidInput }
        flags.insert(flag)
    }
    return flags
}

private func keyboardEvents(_ action: InputAction, source: CGEventSource) throws -> [Step] {
    if action.type == "key" { return try keyEvents(action.key ?? "", modifiers: action.modifiers, times: action.times ?? 1, hold: action.holdSeconds ?? 0, source: source) }
    return try textEvents(action.text ?? "", source: source)
}

func keyEvents(_ name: String, modifiers: [String]?, times: Int = 1, hold: Double = 0, source: CGEventSource) throws -> [Step] {
    let key = name.lowercased()
    guard let code = keyCodes[shiftedKeys[key] ?? key] else {
        throw WorkerError("invalid_request", "Use a named or ANSI key for key input. Use text for Unicode characters.")
    }
    var flags = try eventFlags(modifiers)
    if shiftedKeys[key] != nil { flags.insert(.maskShift) }
    guard (1...50).contains(times), (0...8).contains(hold) else { throw invalidInput }
    var steps = [Step]()
    for _ in 0..<times {
        let pair = try keyboardPair(source: source, code: code, flags: flags)
        steps.append(Step(event: pair[0], pause: Int(hold * 1000)))
        steps.append(Step(event: pair[1], pause: times > 1 ? 30 : 0))
    }
    return steps
}

func textEvents(_ text: String, source: CGEventSource) throws -> [Step] {
    guard !text.isEmpty, !text.contains("\0"), text.utf16.count <= 5000 else { throw invalidInput }
    let utf16 = Array(text.utf16)
    var events = [CGEvent]()
    var start = 0
    while start < utf16.count {
        var end = min(start + 16, utf16.count)
        if end < utf16.count && (0xD800...0xDBFF).contains(utf16[end - 1]) { end -= 1 }
        events += try keyboardPair(source: source, code: 0, flags: [], text: Array(utf16[start..<end]))
        start = end
    }
    return events.map { Step(event: $0) }
}

/// How far to scroll, in points: down and right are positive.
private func scrollDistance(_ action: InputAction, window: CGRect) throws -> (x: Int, y: Int) {
    guard let direction = action.direction else { return (action.deltaX ?? 0, action.deltaY ?? 0) }
    let pages = action.pages ?? 1
    guard (0.1...20).contains(pages) else { throw invalidInput }
    switch direction {
    case "up": return (0, -Int(window.height * 0.8 * pages))
    case "down": return (0, Int(window.height * 0.8 * pages))
    case "left": return (-Int(window.width * 0.8 * pages), 0)
    case "right": return (Int(window.width * 0.8 * pages), 0)
    default: throw invalidInput
    }
}

private func mouseEvent(_ type: CGEventType, at point: CGPoint, button: CGMouseButton, flags: CGEventFlags, clicks: Int = 1, source: CGEventSource) throws -> CGEvent {
    guard let event = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: point, mouseButton: button) else { throw noEvent }
    event.setIntegerValueField(.mouseEventClickState, value: Int64(clicks))
    event.flags = flags
    return event
}

private func pointerEvents(_ action: InputAction, source: CGEventSource, point: CGPoint, end: CGPoint?, window: CGRect) throws -> [Step] {
    let flags = try eventFlags(action.modifiers)
    if action.type == "scroll" {
        let distance = try scrollDistance(action, window: window)
        guard distance.x != 0 || distance.y != 0, abs(distance.x) <= 40000, abs(distance.y) <= 40000 else { throw invalidInput }
        guard let event = CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2,
                                  wheel1: Int32(-distance.y), wheel2: Int32(-distance.x), wheel3: 0) else { throw noEvent }
        event.location = point
        event.flags = flags
        return [Step(event: event)]
    }
    if action.type == "mouse_move" {
        return [Step(event: try mouseEvent(.mouseMoved, at: point, button: .left, flags: flags, source: source))]
    }
    if action.type == "drag" {
        guard let end else { throw invalidInput }
        var steps = [Step(event: try mouseEvent(.leftMouseDown, at: point, button: .left, flags: flags, source: source), pause: 120)]
        for part in 1...16 {
            let way = CGFloat(part) / 16
            let at = CGPoint(x: point.x + (end.x - point.x) * way, y: point.y + (end.y - point.y) * way)
            steps.append(Step(event: try mouseEvent(.leftMouseDragged, at: at, button: .left, flags: flags, source: source), pause: part == 16 ? 120 : 15))
        }
        steps.append(Step(event: try mouseEvent(.leftMouseUp, at: end, button: .left, flags: flags, source: source)))
        return steps
    }
    guard action.type == "click" || action.type == "double_click" else { throw invalidInput }
    let clicks = action.type == "double_click" ? 2 : action.count ?? 1
    guard (1...3).contains(clicks) else { throw invalidInput }
    let kinds: (CGMouseButton, CGEventType, CGEventType)
    switch action.button ?? "left" {
    case "left": kinds = (.left, .leftMouseDown, .leftMouseUp)
    case "right": kinds = (.right, .rightMouseDown, .rightMouseUp)
    case "middle": kinds = (.center, .otherMouseDown, .otherMouseUp)
    default: throw invalidInput
    }
    return try (1...clicks).flatMap { count in
        try [kinds.1, kinds.2].map { kind in
            Step(event: try mouseEvent(kind, at: point, button: kinds.0, flags: flags, clicks: count, source: source))
        }
    }
}

/// The element that has the keyboard afterwards, by its name; what stands in it is never read.
private func brief(_ element: AXUIElement) -> [String: Any] {
    var row: [String: Any] = ["role": attribute(element, kAXRoleAttribute) as? String ?? "AXUnknown"]
    for key in [kAXTitleAttribute, kAXDescriptionAttribute, "AXPlaceholderValue"] {
        if let name = attribute(element, key) as? String, !name.isEmpty { row["label"] = String(name.prefix(160)); break }
    }
    if isSecureElement(element) { row["password"] = true }
    else { row.merge(stateOf(element, role: row["role"] as? String ?? "")) { old, _ in old } }
    if attribute(element, kAXSelectedAttribute) as? Bool == true { row["selected"] = true }
    return row
}

private func isFocused(pid: pid_t, app: AXUIElement, window: AXUIElement) -> Bool {
    guard isFrontmost(app, pid: pid),
          let focused = axElement(attribute(app, kAXFocusedWindowAttribute)) else { return false }
    return CFEqual(window, focused)
}

@MainActor
func focus(_ target: DesktopWindow, app: AXUIElement, window: AXUIElement) async throws {
    if isFocused(pid: target.pid, app: app, window: window) { return }
    AXUIElementSetAttributeValue(app, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
    AXUIElementPerformAction(window, kAXRaiseAction as CFString)
    AXUIElementSetAttributeValue(window, kAXMainAttribute as CFString, kCFBooleanTrue)
    for _ in 0..<8 {
        if isFocused(pid: target.pid, app: app, window: window) { return }
        try await Task.sleep(for: .milliseconds(60))
    }
    throw WorkerError("window_not_focused", "The target window could not be focused. Check for a modal dialog or choose another visible window.")
}

/// `element`: what the click is meant for; nothing that moved into its place may take it.
private func requireUncovered(_ point: CGPoint, window: AXUIElement, element: AXUIElement? = nil) throws {
    var display = CGDirectDisplayID()
    var count: UInt32 = 0
    guard CGGetDisplaysWithPoint(point, 1, &display, &count) == .success, count > 0 else {
        throw WorkerError("point_offscreen", "That point is outside the active displays.")
    }
    let system = AXUIElementCreateSystemWide()
    var hit: AXUIElement?
    guard AXUIElementCopyElementAtPosition(system, Float(point.x), Float(point.y), &hit) == .success, let hit else {
        throw WorkerError("point_unresolved", "macOS could not identify the element at that point.")
    }
    let hitWindow = axElement(attribute(hit, kAXWindowAttribute))
    guard CFEqual(hit, window) || hitWindow.map({ CFEqual($0, window) }) == true else {
        throw WorkerError("point_covered", "The point is covered or belongs to another window. Inspect the target again.")
    }
    if let element, !reaches(hit, element) {
        throw WorkerError("target_moved", "Another element lies at that element's position: it may be covered, scrolled away or still moving. Run os_snapshot again, and act on the element in front if that is what you want.")
    }
}

@MainActor
func post(_ steps: [Step], to pid: pid_t? = nil) async throws {
    for step in steps {
        if let pid { step.event.postToPid(pid) } else { step.event.post(tap: .cghidEventTap) }
        if step.pause > 0 { try await Task.sleep(for: .milliseconds(step.pause)) }
    }
}

/// A plain click on an element, at a point of the screen.
@MainActor
func click(_ point: CGPoint, on element: AXUIElement, at place: Workplace) async throws {
    try requireUncovered(point, window: place.window, element: element)
    let events = try [CGEventType.leftMouseDown, .leftMouseUp].map { Step(event: try mouseEvent($0, at: point, button: .left, flags: [], source: place.source)) }
    try await post(events)
}

/// What the caller reads afterwards: which window is in front, what has the keyboard and what the element shows now.
private func answer(_ outcome: Outcome, _ target: DesktopWindow, app: AXUIElement, window: AXUIElement, element: AXUIElement?) -> [String: Any] {
    var after: [String: Any] = ["targetInFront": isFocused(pid: target.pid, app: app, window: window)]
    if let focused = keyboardElement(app: app) { after["focused"] = brief(focused) }
    if let element {
        if attribute(element, kAXRoleAttribute) == nil { after["targetGone"] = true } else { after["target"] = brief(element) }
    }
    if let dialog = dialogOver(target) { after["dialog"] = dialog.row(focused: isFrontmost(app, pid: target.pid)) }
    var result: [String: Any] = ["applied": true, "path": outcome.path, "after": after]
    if outcome.pending { result["pending"] = true }
    if let confirmed = outcome.confirmed, !outcome.pending { result["confirmed"] = confirmed }
    return result
}

private let elementActions: Set<String> = ["set_value", "select", "select_text", "perform_action"]
private let secureField = WorkerError("secure_field", "The focused field is a password field. Ask the user to type it themselves.")

@MainActor
func perform(_ given: InputAction, browsers: Bool = false) async throws -> [String: Any] {
    var action = given
    if action.type == "wait" {
        try await Task.sleep(for: .milliseconds(Int(min(max(action.seconds ?? 1, 0.05), 8) * 1000)))
        return ["applied": true, "path": "input"]
    }
    // What a right click brings up is the menu of the element.
    if action.type == "perform_action", action.action == "context_menu" { action.type = "click"; action.button = "right" }
    try requireAccessibility()
    guard CGPreflightPostEventAccess() else {
        throw WorkerError("accessibility_permission", "macOS is blocking synthetic input. Check Accessibility for Xueness in Privacy & Security.")
    }
    let target = try targetWindow(action.windowId)
    // The points belong to a picture of the window where it stood then.
    if let expect = action.expect, !sameRect(expect.rect, target.bounds) { throw windowChanged }
    let keyboard = ["key", "text", "paste"].contains(action.type)
    // Text that arrives without a key press is still text for the terminal and the password field.
    let writes = keyboard || action.type == "set_value" || action.type == "select_text"
    try checkAppPolicy(target, keyboard: writes, browsers: browsers)
    guard let source = CGEventSource(stateID: .hidSystemState) else { throw noEvent }
    var events = keyboard && action.type != "paste" ? try keyboardEvents(action, source: source) : []
    if let dialog = dialogOver(target) {
        throw WorkerError("dialog_open", "A dialog is open over this window: \"\(clipped(dialog.title, limit: 120))\" windowId=\(dialog.id). The window takes no input until it closes; act on the dialog (os_snapshot it) or dismiss it first.")
    }
    let (app, window) = try accessibilityWindow(target)
    let element = try action.rid.map { try Elements.find($0, in: target, root: window, label: action.label) }
    let toElement = try action.toRid.map { try Elements.find($0, in: target, root: window, label: nil) }
    if let element, writes, isSensitiveKeyboardAction(action), isSecureElement(element) { throw secureField }
    let place = Workplace(target: target, app: app, window: window, source: source)
    if elementActions.contains(action.type) || action.strategy == "a11y" {
        guard let element else { throw WorkerError("invalid_request", "A ref from os_snapshot is required for this action.") }
        let outcome = try await act(action, on: element, at: place)
        try await Task.sleep(for: .milliseconds(120))
        return answer(outcome, target, app: app, window: window, element: element)
    }
    var from = CGPoint(x: action.x ?? -1, y: action.y ?? -1), to = CGPoint(x: action.toX ?? -1, y: action.toY ?? -1)
    if !keyboard {
        // Where the elements stand now counts, not where the snapshot saw them.
        if let element { from = try pointOf(element, in: target) }
        if let toElement { to = try pointOf(toElement, in: target) }
        let inside = CGRect(origin: .zero, size: target.bounds.size)
        guard inside.contains(from) else { throw WorkerError("point_outside_window", "The pointer coordinates are outside the target window.") }
        guard action.type != "drag" || inside.contains(to) else { throw WorkerError("point_outside_window", "The end of the drag is outside the target window.") }
    }
    try await focus(target, app: app, window: window)
    let current = try targetWindow(action.windowId)
    try checkAppPolicy(current, keyboard: writes, browsers: browsers)
    if keyboard, let element { try await focusElement(element, at: place, clicking: true) }
    if keyboard && isSensitiveKeyboardAction(action) {
        if browsers { wakeAccessibility(app, pid: current.pid) }
        if isFocusedSecureField(app: app) { throw secureField }
        // A page has password fields: where nobody says what has the keyboard, nothing is typed into it.
        if browsers && isBrowser(current) && keyboardElement(app: app) == nil {
            throw WorkerError("focus_unknown", "Which field of the page has the keyboard could not be read, so nothing was typed. Click the field first.")
        }
    }
    if !keyboard {
        let screen = { (point: CGPoint) in CGPoint(x: current.bounds.minX + point.x, y: current.bounds.minY + point.y) }
        try requireUncovered(screen(from), window: window, element: element)
        if action.type == "drag" { try requireUncovered(screen(to), window: window, element: toElement) }
        events = try pointerEvents(action, source: source, point: screen(from), end: action.type == "drag" ? screen(to) : nil, window: current.bounds)
    }
    guard isFocused(pid: current.pid, app: app, window: window) else {
        throw WorkerError("window_not_focused", "The target window lost focus before input. Observe the desktop again.")
    }
    var outcome = Outcome(path: "input")
    if action.type == "paste" {
        guard let html = action.html, let plain = action.text, !plain.isEmpty else { throw invalidInput }
        let keys = try keyEvents("v", modifiers: ["cmd"], source: source)
        if !(try await pasteFormatted(html: html, plain: plain, send: { try await post(keys, to: current.pid) })) { outcome.confirmed = false }
    } else {
        try await post(events, to: keyboard ? current.pid : nil)
    }
    // Let WindowServer drain the queued key or pointer pairs before anything is read back.
    try await Task.sleep(for: .milliseconds(90))
    return answer(outcome, current, app: app, window: window, element: element)
}
