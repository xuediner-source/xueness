import AppKit
import ApplicationServices

let windowChanged = WorkerError("window_changed", "The window has closed, moved to another Space, or resized. Run os_windows again.")

/// Where AppKit puts a dialog that holds up its whole app.
private let modalLayer = Int(CGWindowLevelForKey(.modalPanelWindow))

struct DesktopWindow {
    let number: CGWindowID
    let pid: pid_t
    let bounds: CGRect
    let title: String
    let app: String
    let layer: Int

    // Bind the ID to the owning process and observed size. Moving the window is safe.
    var id: String { "\(pid):\(number):\(Int(bounds.width)):\(Int(bounds.height))" }

    func row(focused: Bool) -> [String: Any] {
        ["id": id, "bounds": rectRow(bounds), "title": title, "app": app, "focused": focused]
    }
}

func rectRow(_ rect: CGRect) -> [String: CGFloat] {
    ["x": rect.minX, "y": rect.minY, "w": rect.width, "h": rect.height]
}

func sameRect(_ left: CGRect, _ right: CGRect) -> Bool {
    abs(left.minX - right.minX) < 2 && abs(left.minY - right.minY) < 2
        && abs(left.width - right.width) < 2 && abs(left.height - right.height) < 2
}

func windowInfo() throws -> [[String: Any]] {
    guard let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
        throw WorkerError("no_desktop", "There is no interactive macOS desktop. Unlock the local desktop and retry.")
    }
    return rows
}

func infoBounds(_ row: [String: Any]) -> CGRect? {
    guard let raw = row[kCGWindowBounds as String] as? [String: Any] else { return nil }
    return CGRect(dictionaryRepresentation: raw as CFDictionary)
}

func clipped(_ value: String?, limit: Int = 160) -> String {
    String(decoding: (value ?? "").utf16.prefix(limit), as: UTF16.self)
}

private func desktopWindows(_ rows: [[String: Any]]) -> [DesktopWindow] {
    rows.compactMap { row in
        guard let layer = row[kCGWindowLayer as String] as? Int, layer == 0 || layer == modalLayer,
              let number = row[kCGWindowNumber as String] as? CGWindowID, number != kCGNullWindowID,
              let pid = row[kCGWindowOwnerPID as String] as? pid_t, pid > 0,
              let bounds = infoBounds(row), bounds.width > 0, bounds.height > 0,
              let app = row[kCGWindowOwnerName as String] as? String, !app.isEmpty else { return nil }
        return DesktopWindow(number: number, pid: pid, bounds: bounds,
                             title: clipped(row[kCGWindowName as String] as? String, limit: 300),
                             app: clipped(app, limit: 200), layer: layer)
    }
}

func visibleWindows() throws -> [DesktopWindow] { desktopWindows(try windowInfo()) }

/// Windows in the Dock. Quartz still knows them; only Accessibility says which of the hidden windows they are.
private func minimizedWindows(besides visible: [DesktopWindow]) -> [DesktopWindow] {
    guard AXIsProcessTrusted(),
          let rows = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return [] }
    let shown = Set(visible.map { $0.number })
    var titles = [pid_t: Set<String>]()
    return desktopWindows(rows).filter { window in
        guard !shown.contains(window.number), !window.title.isEmpty, window.bounds.width > 60, window.bounds.height > 40 else { return false }
        if titles[window.pid] == nil {
            let app = AXUIElementCreateApplication(window.pid)
            AXUIElementSetMessagingTimeout(app, 0.2)
            let windows = attribute(app, kAXWindowsAttribute) as? [AXUIElement] ?? []
            titles[window.pid] = Set(windows.filter { attribute($0, kAXMinimizedAttribute) as? Bool == true }
                .map { clipped(attribute($0, kAXTitleAttribute) as? String, limit: 300) })
        }
        return titles[window.pid]?.contains(window.title) == true
    }
}

func targetWindow(_ id: String?) throws -> DesktopWindow {
    guard let id, !id.isEmpty else { throw WorkerError("invalid_request", "A windowId from os_windows is required.") }
    guard let window = try visibleWindows().first(where: { $0.id == id }) else { throw windowChanged }
    return window
}

/// The dialog that takes all input of the window's app until it is answered.
func dialogOver(_ window: DesktopWindow) -> DesktopWindow? {
    guard window.layer == 0, let dialog = (try? visibleWindows())?.first(where: { $0.pid == window.pid && $0.layer == modalLayer }),
          let found = try? accessibilityWindow(dialog), attribute(found.window, kAXModalAttribute) as? Bool == true else { return nil }
    return dialog
}

func listWindows(includeMinimized: Bool = false) throws -> [[String: Any]] {
    let windows = try visibleWindows()
    let front = NSWorkspace.shared.frontmostApplication?.processIdentifier
    let focused = windows.first { $0.pid == front }?.id
    // Return one extra row so the tool can signal truncation.
    let hidden = includeMinimized ? minimizedWindows(besides: windows).map { $0.row(focused: false).merging(["minimized": true]) { _, new in new } } : []
    return Array((windows.map { $0.row(focused: $0.id == focused) } + hidden).prefix(65))
}

func requireAccessibility() throws {
    guard AXIsProcessTrusted() else {
        throw WorkerError("accessibility_permission", "Enable Accessibility for Xueness in macOS Privacy & Security and reopen Xueness if macOS requests it.")
    }
}

/// Asked of the app itself: NSWorkspace only knows what the run loop has told it so far, and this process lives on.
func isFrontmost(_ app: AXUIElement, pid: pid_t) -> Bool {
    attribute(app, kAXFrontmostAttribute) as? Bool ?? (NSWorkspace.shared.frontmostApplication?.processIdentifier == pid)
}

func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
    return value
}

func axElement(_ value: CFTypeRef?) -> AXUIElement? {
    guard let value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    return (value as! AXUIElement)
}

func axValue(_ element: AXUIElement, _ name: String) -> AXValue? {
    guard let value = attribute(element, name), CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
    return (value as! AXValue)
}

func axBounds(_ element: AXUIElement) -> CGRect? {
    guard let position = axValue(element, kAXPositionAttribute), let size = axValue(element, kAXSizeAttribute) else { return nil }
    var point = CGPoint.zero
    var extent = CGSize.zero
    guard AXValueGetValue(position, .cgPoint, &point), AXValueGetValue(size, .cgSize, &extent) else { return nil }
    return CGRect(origin: point, size: extent)
}

func accessibilityWindow(_ window: DesktopWindow) throws -> (app: AXUIElement, window: AXUIElement) {
    let app = AXUIElementCreateApplication(window.pid)
    AXUIElementSetMessagingTimeout(app, 0.25)
    let windows = attribute(app, kAXWindowsAttribute) as? [AXUIElement] ?? []
    let candidates = windows.filter { element in
        guard let bounds = axBounds(element) else { return false }
        return sameRect(bounds, window.bounds)
    }
    if candidates.count == 1, let match = candidates.first { return (app, match) }
    let titled = candidates.filter { attribute($0, kAXTitleAttribute) as? String == window.title }
    if !window.title.isEmpty, titled.count == 1, let match = titled.first { return (app, match) }
    throw WorkerError("window_unresolved", "Accessibility could not identify the exact window. Try another visible window.")
}

private func children(_ element: AXUIElement, limit: Int, truncated: inout Bool) -> [AXUIElement] {
    var count: CFIndex = 0
    let name = kAXChildrenAttribute as CFString
    guard AXUIElementGetAttributeValueCount(element, name, &count) == .success, count > 0 else { return [] }
    truncated = truncated || count > limit
    guard limit > 0 else { return [] }
    var values: CFArray?
    guard AXUIElementCopyAttributeValues(element, name, 0, min(count, limit), &values) == .success else { return [] }
    return values as? [AXUIElement] ?? []
}

/// Several attributes in one round trip; what an element does not have is left out.
private func attributes(_ element: AXUIElement, _ names: [String]) -> [String: AnyObject] {
    var values: CFArray?
    guard AXUIElementCopyMultipleAttributeValues(element, names as CFArray, AXCopyMultipleAttributeOptions(), &values) == .success,
          let list = values as? [AnyObject], list.count == names.count else { return [:] }
    var found = [String: AnyObject]()
    for (name, value) in zip(names, list) {
        if CFGetTypeID(value) == CFNullGetTypeID() { continue }
        if CFGetTypeID(value) == AXValueGetTypeID(), AXValueGetType(value as! AXValue) == .axError { continue }
        found[name] = value
    }
    return found
}

/// WebKit answers "not expanded" for everything; only what lists the attribute can be opened.
func hasAttribute(_ element: AXUIElement, _ name: String) -> Bool {
    var names: CFArray?
    return AXUIElementCopyAttributeNames(element, &names) == .success && (names as? [String] ?? []).contains(name)
}

private func frame(_ found: [String: AnyObject]) -> CGRect? {
    guard let position = found[kAXPositionAttribute], CFGetTypeID(position) == AXValueGetTypeID(),
          let size = found[kAXSizeAttribute], CFGetTypeID(size) == AXValueGetTypeID() else { return nil }
    var point = CGPoint.zero
    var extent = CGSize.zero
    guard AXValueGetValue(position as! AXValue, .cgPoint, &point), AXValueGetValue(size as! AXValue, .cgSize, &extent) else { return nil }
    return CGRect(origin: point, size: extent)
}

private let chromiumBundleIds = ["com.google.chrome", "com.microsoft.edgemac", "com.brave.browser", "com.vivaldi.vivaldi", "com.operasoftware.opera", "org.chromium.chromium", "company.thebrowser.browser"]

/// Chromium builds the tree of its pages only when somebody asks for it, and Electron apps have a switch of their own.
func wakeAccessibility(_ app: AXUIElement, pid: pid_t) {
    let bundle = NSRunningApplication(processIdentifier: pid)?.bundleIdentifier?.lowercased() ?? ""
    let name = chromiumBundleIds.contains(where: { bundle.hasPrefix($0) }) ? "AXEnhancedUserInterface" : "AXManualAccessibility"
    if attribute(app, name) as? Bool == true { return }
    if AXUIElementSetAttributeValue(app, name as CFString, kCFBooleanTrue) == .success { Thread.sleep(forTimeInterval: 0.4) }
}

private let nodeAttributes = [kAXRoleAttribute, kAXSubroleAttribute, kAXEnabledAttribute, kAXSelectedAttribute, kAXTitleAttribute, kAXDescriptionAttribute,
                              "AXPlaceholderValue", kAXPositionAttribute, kAXSizeAttribute, kAXExpandedAttribute, kAXDisclosingAttribute]
/// They only hold other things; without a name they tell a reader nothing.
private let frames: Set<String> = ["AXGroup", "AXUnknown", "AXScrollArea", "AXSplitGroup", "AXSplitter", "AXLayoutArea", "AXLayoutItem", "AXScrollBar",
                                   "AXValueIndicator", "AXRow", "AXColumn", "AXCell", "AXList", "AXOutline", "AXTable", "AXGrowArea", "AXMatte"]

struct SnapshotOptions {
    /// Leaves out frames without a name and what is scrolled out of the window.
    var interactive = false
    /// Frames of the elements, for a caller that has to know what lies at a point.
    var boxes = false
    var maxNodes: Int?
}

@MainActor
func snapshot(windowId: String?, options: SnapshotOptions = SnapshotOptions()) throws -> [String: Any] {
    try requireAccessibility()
    let target = try targetWindow(windowId)
    let (app, root) = try accessibilityWindow(target)
    wakeAccessibility(app, pid: target.pid)
    let focused = isFrontmost(app, pid: target.pid)
        && axElement(attribute(app, kAXFocusedWindowAttribute)).map { CFEqual(root, $0) } == true
    let keyboard = focused ? axElement(attribute(app, kAXFocusedUIElementAttribute)) : nil
    // `clip`: the part of the window its scroll areas leave to an element.
    var pending = [(element: root, depth: 0, clip: target.bounds)]
    var nodes = [[String: Any]]()
    var truncated = false
    var read = 0
    let limit = min(max(options.maxNodes ?? 160, 20), 400)
    let deadline = ProcessInfo.processInfo.systemUptime + 4
    Elements.beginRound()

    while let next = pending.popLast() {
        guard nodes.count < limit, read < 6000, ProcessInfo.processInfo.systemUptime < deadline else { truncated = true; break }
        read += 1
        let element = next.element
        let found = attributes(element, nodeAttributes)
        let role = clipped(found[kAXRoleAttribute] as? String)
        // Said out loud: whoever decides about typing has to know, whatever the field is called.
        let secure = role == "AXSecureTextField" || found[kAXSubroleAttribute] as? String == kAXSecureTextFieldSubrole
        var node: [String: Any] = ["depth": next.depth, "role": role.isEmpty ? "AXUnknown" : role]
        if secure { node["password"] = true }
        if let enabled = found[kAXEnabledAttribute] as? Bool { node["enabled"] = enabled }
        if found[kAXSelectedAttribute] as? Bool == true { node["selected"] = true }
        let hasKeyboard = keyboard.map { CFEqual(element, $0) } == true
        if hasKeyboard { node["focused"] = true }
        // Names, and the words of plain text. What stands in a field, a password above all, is never read.
        for key in [kAXTitleAttribute, kAXDescriptionAttribute, "AXPlaceholderValue"] {
            let value = clipped(found[key] as? String)
            if !value.isEmpty { node["label"] = value; break }
        }
        if node["label"] == nil, role == kAXStaticTextRole {
            let value = clipped(attribute(element, kAXValueAttribute) as? String)
            if !value.isEmpty { node["label"] = value }
        }
        var visible = false, clip = next.clip
        if let bounds = frame(found) {
            let shown = bounds.intersection(next.clip)
            if role == "AXScrollArea" { clip = shown }
            if !shown.isEmpty {
                visible = true
                let x = shown.minX - target.bounds.minX, y = shown.minY - target.bounds.minY
                node["point"] = ["x": Int(x + shown.width / 2), "y": Int(y + shown.height / 2)]
                if options.boxes { node["box"] = ["x": Int(x), "y": Int(y), "w": Int(shown.width.rounded(.up)), "h": Int(shown.height.rounded(.up))] }
            }
        }
        let telling = !frames.contains(role) || node["label"] != nil || hasKeyboard
        if !options.interactive || secure || next.depth == 0 || (telling && visible) {
            node["rid"] = Elements.id(of: element, role: node["role"] as? String ?? role, in: target)
            let expandable = role == "AXDisclosureTriangle" || found[kAXDisclosingAttribute] is Bool || (found[kAXExpandedAttribute] is Bool && hasAttribute(element, kAXExpandedAttribute))
            node.merge(stateOf(element, role: role, expandable: expandable)) { old, _ in old }
            let actions = node["enabled"] as? Bool == false ? [] : offered(by: element, role: role, secure: secure, expandable: expandable)
            if !actions.isEmpty { node["actions"] = actions }
            nodes.append(node)
        }
        if !secure && next.depth < 80 {
            let childNodes = children(element, limit: 500, truncated: &truncated)
            pending.append(contentsOf: childNodes.reversed().map { ($0, next.depth + 1, clip) })
        }
    }
    var result: [String: Any] = ["window": target.row(focused: focused), "nodes": nodes, "truncated": truncated]
    if let dialog = dialogOver(target) { result["dialog"] = dialog.row(focused: isFrontmost(app, pid: target.pid)) }
    return result
}
