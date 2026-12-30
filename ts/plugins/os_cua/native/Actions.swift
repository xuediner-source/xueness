import AppKit
import ApplicationServices

/// The window an element action works in.
struct Workplace {
    let target: DesktopWindow
    let app: AXUIElement
    let window: AXUIElement
    let source: CGEventSource
}

/// What became of an action. `pending`: the app still has its hands full with it, with a dialog it opened, say.
struct Outcome {
    var path = "ui_automation"
    var pending = false
    var confirmed: Bool?
}

private let unavailable = WorkerError("action_unavailable", "That element does not support this action.")
private let notSelectable = WorkerError("select_unsupported", "That item cannot be selected through Accessibility. Click it instead.")

/// True when the app was done with it in time; false while it is still at it.
private func settled(_ error: AXError) throws -> Bool {
    switch error {
    case .success: return true
    case .cannotComplete: return false
    case .invalidUIElement: throw staleElement
    case .actionUnsupported, .attributeUnsupported, .notImplemented, .noValue: throw unavailable
    default: throw WorkerError("action_failed", "The application did not complete that action.")
    }
}

private func press(_ element: AXUIElement) throws -> Bool { try settled(AXUIElementPerformAction(element, kAXPressAction as CFString)) }
private func put(_ element: AXUIElement, _ name: String, _ value: CFTypeRef) throws -> Bool { try settled(AXUIElementSetAttributeValue(element, name as CFString, value)) }

private func flag(_ on: Bool) -> CFBoolean { on ? kCFBooleanTrue : kCFBooleanFalse }

private func requireEnabled(_ element: AXUIElement) throws {
    if attribute(element, kAXEnabledAttribute) as? Bool == false { throw WorkerError("element_disabled", "That element is disabled.") }
}

@MainActor
private func pause(_ milliseconds: Int) async throws { try await Task.sleep(for: .milliseconds(milliseconds)) }

/// Asks a few times whether something has come about.
@MainActor
private func eventually(_ milliseconds: Int, _ done: () -> Bool) async throws -> Bool {
    for _ in 0..<max(1, milliseconds / 50) {
        if done() { return true }
        try await pause(50)
    }
    return done()
}

@MainActor
func act(_ action: InputAction, on element: AXUIElement, at place: Workplace) async throws -> Outcome {
    let role = roleOf(element)
    switch action.type {
    case "click":
        try requireEnabled(element)
        return Outcome(pending: !(try press(element)))
    case "set_value": return try await setValue(element, role: role, text: action.text ?? "", typing: action.strategy != "a11y", at: place)
    case "select":
        guard let option = action.option?.trimmingCharacters(in: .whitespacesAndNewlines), !option.isEmpty else { throw WorkerError("invalid_request", "An option name is required.") }
        return try await choose(option, in: element, role: role, at: place)
    case "select_text": return try await selectText(element, action)
    case "perform_action": return try await performNamed(action.action ?? "", element, role: role, at: place)
    default: throw invalidInput
    }
}

@MainActor
private func performNamed(_ name: String, _ element: AXUIElement, role: String, at place: Workplace) async throws -> Outcome {
    if name == "focus" {
        try await focus(place.target, app: place.app, window: place.window)
        try await focusElement(element, at: place, clicking: false)
        return Outcome()
    }
    if name == "scroll_into_view" { return Outcome(pending: !(try settled(AXUIElementPerformAction(element, scrollToVisible as CFString)))) }
    try requireEnabled(element)
    switch name {
    case "invoke": return Outcome(pending: !(try press(element)))
    case "toggle":
        guard toggles.contains(role) else { throw unavailable }
        return Outcome(pending: !(try press(element)))
    case "select": return try await pick(element, .only)
    case "add_to_selection": return try await pick(element, .add)
    case "remove_from_selection": return try await pick(element, .remove)
    case "expand", "collapse":
        let open = name == "expand"
        guard let now = isExpanded(element, role: role) else { throw unavailable }
        if now == open { return Outcome(confirmed: true) }
        let finished: Bool
        // What a page draws as a button is opened as a person would: setting it from outside does not reach the page.
        if ["AXDisclosureTriangle", "AXButton", "AXLink", "AXPopUpButton", "AXMenuButton"].contains(role) { finished = try press(element) }
        else if isSettable(element, kAXExpandedAttribute) { finished = try put(element, kAXExpandedAttribute, flag(open)) }
        else if isSettable(element, kAXDisclosingAttribute) { finished = try put(element, kAXDisclosingAttribute, flag(open)) }
        else { finished = try press(element) }
        return Outcome(pending: !finished, confirmed: try await eventually(500) { isExpanded(element, role: role) == open })
    default: throw unavailable
    }
}

// MARK: - Keyboard focus

private func hasKeyboard(_ element: AXUIElement, app: AXUIElement) -> Bool { keyboardElement(app: app).map { isWithin($0, element) } == true }

/// Gives a field the keyboard; `clicking`: with a click where Accessibility alone does not do it.
@MainActor
func focusElement(_ element: AXUIElement, at place: Workplace, clicking: Bool) async throws {
    if hasKeyboard(element, app: place.app) { return }
    AXUIElementSetAttributeValue(element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    if try await eventually(300, { hasKeyboard(element, app: place.app) }) { return }
    if clicking {
        let point = try pointOf(element, in: place.target)
        try await click(CGPoint(x: place.target.bounds.minX + point.x, y: place.target.bounds.minY + point.y), on: element, at: place)
        if try await eventually(500, { hasKeyboard(element, app: place.app) }) { return }
    }
    throw WorkerError("element_unfocusable", "That element did not take the keyboard. Click it, then send this without a ref.")
}

// MARK: - Values

/// As fields give it back: line ends in one form, and no blanks at the ends.
private func plain(_ text: String?) -> String {
    (text ?? "").replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
}

@MainActor
private func setValue(_ element: AXUIElement, role: String, text: String, typing: Bool, at place: Workplace) async throws -> Outcome {
    try requireEnabled(element)
    if numberControls.contains(role) { return try await setNumber(element, text) }
    guard textFields.contains(role) else {
        throw WorkerError("value_unsupported", "That element has no settable value. Use select for a menu or a check box, or click it and use the keyboard.")
    }
    let settable = isSettable(element, kAXValueAttribute)
    guard settable || isSettable(element, kAXFocusedAttribute) else { throw WorkerError("value_readonly", "That field is read-only.") }
    let matches = { plain(attribute(element, kAXValueAttribute) as? String) == plain(text) }
    if settable {
        // As a person would leave it: the field is the one being worked in.
        AXUIElementSetAttributeValue(element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        let finished = try put(element, kAXValueAttribute, text as CFString)
        if !finished { return Outcome(pending: true) }
        if try await eventually(400, matches) { return Outcome(confirmed: true) }
    }
    guard typing else { return Outcome(confirmed: false) }
    // The field does not take a value from outside: everything in it is selected and typed over.
    try await focus(place.target, app: place.app, window: place.window)
    try await focusElement(element, at: place, clicking: true)
    let everything = try keyEvents("a", modifiers: ["cmd"], source: place.source)
    try await post(everything, to: place.target.pid)
    try await pause(80)
    guard hasKeyboard(element, app: place.app) else { throw WorkerError("window_not_focused", "The field lost the keyboard before the text was typed. Observe the window again.") }
    try await post(try text.isEmpty ? keyEvents("backspace", modifiers: [], source: place.source) : textEvents(text, source: place.source), to: place.target.pid)
    return Outcome(path: "input", confirmed: try await eventually(800, matches))
}

@MainActor
private func setNumber(_ element: AXUIElement, _ text: String) async throws -> Outcome {
    guard let wanted = Double(text.trimmingCharacters(in: .whitespacesAndNewlines)), wanted.isFinite else { throw WorkerError("invalid_request", "This control takes a number.") }
    guard isSettable(element, kAXValueAttribute) else { throw WorkerError("value_readonly", "That control cannot be set. Focus it and use the arrow keys, or drag it.") }
    let low = (attribute(element, kAXMinValueAttribute) as? NSNumber)?.doubleValue, high = (attribute(element, kAXMaxValueAttribute) as? NSNumber)?.doubleValue
    if let low, let high, low < high, !(low...high).contains(wanted) { throw WorkerError("invalid_request", "The number must be from \(low) to \(high).") }
    let finished = try put(element, kAXValueAttribute, NSNumber(value: wanted))
    let reached = try await eventually(400) { (attribute(element, kAXValueAttribute) as? NSNumber).map { abs($0.doubleValue - wanted) < 1e-6 } == true }
    return Outcome(pending: !finished, confirmed: reached)
}

// MARK: - Text selection

@MainActor
private func selectText(_ element: AXUIElement, _ action: InputAction) async throws -> Outcome {
    guard let query = action.text, !query.isEmpty else { throw WorkerError("invalid_request", "select_text requires non-empty text.") }
    guard let text = attribute(element, kAXValueAttribute) as? String, isSettable(element, kAXSelectedTextRangeAttribute) else {
        throw WorkerError("not_selectable", "This element does not expose text for selection.")
    }
    // Accessibility counts in UTF-16 units, as NSString does.
    let whole = text as NSString, prefix = (action.prefix ?? "") as NSString
    let needle = (action.prefix ?? "") + query + (action.suffix ?? "")
    var hits = [Int](), from = 0
    while from < whole.length {
        let found = whole.range(of: needle, options: .literal, range: NSRange(location: from, length: whole.length - from))
        if found.location == NSNotFound { break }
        hits.append(found.location)
        from = found.location + 1
    }
    guard let first = hits.first else { throw WorkerError("not_selectable", "The requested text was not found in this element.") }
    guard hits.count == 1 else { throw WorkerError("not_selectable", "The requested text appears \(hits.count) times here; supply prefix or suffix to identify one match.") }
    let start = first + prefix.length, length = (query as NSString).length
    var range: CFRange
    switch action.selectionType ?? "text" {
    case "cursor_before": range = CFRange(location: start, length: 0)
    case "cursor_after": range = CFRange(location: start + length, length: 0)
    default: range = CFRange(location: start, length: length)
    }
    AXUIElementSetAttributeValue(element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    guard let value = AXValueCreate(.cfRange, &range) else { throw invalidInput }
    let finished = try put(element, kAXSelectedTextRangeAttribute, value)
    let wanted = range
    let reached = try await eventually(400) {
        guard let now = selectedRange(element) else { return false }
        return now.location == wanted.location && now.length == wanted.length
    }
    guard reached || !finished else { throw WorkerError("not_selectable", "This control refused programmatic text selection.") }
    // The person should see it too.
    if isSettable(element, kAXVisibleCharacterRangeAttribute), let seen = axRange(element, kAXVisibleCharacterRangeAttribute),
       range.location < seen.location || range.location + range.length > seen.location + seen.length {
        AXUIElementSetAttributeValue(element, kAXVisibleCharacterRangeAttribute as CFString, value)
    }
    return Outcome(pending: !finished, confirmed: reached)
}

private func axRange(_ element: AXUIElement, _ name: String) -> CFRange? {
    guard let value = axValue(element, name) else { return nil }
    var range = CFRange()
    return AXValueGetValue(value, .cfRange, &range) ? range : nil
}
private func selectedRange(_ element: AXUIElement) -> CFRange? { axRange(element, kAXSelectedTextRangeAttribute) }

// MARK: - Choosing an item

private enum Joining { case only, add, remove }

/// The element itself or what it stands in that can be selected: the row a word belongs to.
private func selectableAround(_ element: AXUIElement) -> AXUIElement? {
    var around = [AXUIElement](), current: AXUIElement? = element
    for _ in 0..<6 { if let here = current { around.append(here); current = parentOf(here) } }
    if let row = around.first(where: { ["AXRow", "AXRadioButton", kAXMenuItemRole].contains(roleOf($0)) }) { return row }
    return around.first { isSettable($0, kAXSelectedAttribute) }
}

@MainActor
private func pick(_ element: AXUIElement, _ joining: Joining) async throws -> Outcome {
    guard let item = selectableAround(element) else { throw notSelectable }
    let role = roleOf(item)
    if role == "AXRadioButton" || role == kAXMenuItemRole {
        guard joining == .only else { throw unavailable }
        try requireEnabled(item)
        let finished = try press(item)
        if role == kAXMenuItemRole { return Outcome(pending: !finished) }
        return Outcome(pending: !finished, confirmed: try await eventually(400) { (attribute(item, kAXValueAttribute) as? NSNumber)?.intValue == 1 })
    }
    AXUIElementPerformAction(item, scrollToVisible as CFString)
    var holder = parentOf(item)
    for _ in 0..<6 { if let here = holder, !isSettable(here, kAXSelectedRowsAttribute) { holder = parentOf(here) } }
    let finished: Bool
    if role == "AXRow", let holder, isSettable(holder, kAXSelectedRowsAttribute) {
        let others = (attribute(holder, kAXSelectedRowsAttribute) as? [AXUIElement] ?? []).filter { !CFEqual($0, item) }
        finished = try put(holder, kAXSelectedRowsAttribute, (joining == .only ? [item] : joining == .add ? others + [item] : others) as CFArray)
    } else {
        guard isSettable(item, kAXSelectedAttribute) else { throw notSelectable }
        finished = try put(item, kAXSelectedAttribute, flag(joining != .remove))
    }
    return Outcome(pending: !finished, confirmed: try await eventually(400) { (attribute(item, kAXSelectedAttribute) as? Bool == true) == (joining != .remove) })
}

private let itemRoles: Set<String> = [kAXMenuItemRole, kAXStaticTextRole, kAXTextFieldRole, "AXRadioButton", "AXRow", "AXCell"]

/// The one item of that name: the whole name in any case, or else the only one that contains it.
private func item(named option: String, in holder: AXUIElement) -> AXUIElement? {
    let wanted = option.lowercased(), deadline = Date().addingTimeInterval(3)
    var pending = [holder], partial = [AXUIElement](), read = 0
    while !pending.isEmpty, read < 3000, Date() < deadline {
        let element = pending.removeFirst(), role = roleOf(element)
        read += 1
        if read > 1, itemRoles.contains(role) {
            var name = nameOf(element, role: role)
            if name.isEmpty, role == kAXTextFieldRole, !isSecureElement(element) { name = attribute(element, kAXValueAttribute) as? String ?? "" }
            name = name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            if name == wanted { return element }
            if name.contains(wanted) { partial.append(element) }
        }
        pending += attribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? []
    }
    let items = partial.compactMap(selectableAround).reduce(into: [AXUIElement]()) { found, one in if !found.contains(where: { CFEqual($0, one) }) { found.append(one) } }
    return items.count == 1 ? items.first : nil
}

private let optionNotFound = WorkerError("option_not_found", "No single item with that name is in this list. Check the names in os_snapshot.")

@MainActor
private func choose(_ option: String, in element: AXUIElement, role: String, at place: Workplace) async throws -> Outcome {
    try requireEnabled(element)
    if toggles.contains(role) {
        let word = option.lowercased(), on = ["true", "on", "checked", "yes"].contains(word)
        guard on || ["false", "off", "unchecked", "no"].contains(word) else { throw WorkerError("invalid_request", "For a check box, select \"true\" or \"false\".") }
        let isOn = { (attribute(element, kAXValueAttribute) as? NSNumber)?.intValue == (on ? 1 : 0) }
        // A box with a middle state may need two presses.
        for _ in 0..<3 where !isOn() { if !(try press(element)) { return Outcome(pending: true) }; try await pause(120) }
        return Outcome(confirmed: isOn())
    }
    if menuButtons.contains(role) { return try await chooseFromMenu(option, button: element, role: role, at: place) }
    if role == kAXComboBoxRole { return try await chooseFromCombo(option, element) }
    // The ref may be the item itself rather than its list.
    if nameOf(element, role: role).lowercased().contains(option.lowercased()), selectableAround(element) != nil { return try await pick(element, .only) }
    guard let found = item(named: option, in: element) else { throw optionNotFound }
    return try await pick(found, .only)
}

private func menuAmong(_ holder: AXUIElement) -> AXUIElement? { (attribute(holder, kAXChildrenAttribute) as? [AXUIElement])?.first { roleOf($0) == kAXMenuRole } }
/// The menu of a button, open or not. That of a page's drop-down hangs on nothing: only the point where it is drawn knows it.
private func openMenu(of button: AXUIElement, pid: pid_t? = nil) -> AXUIElement? {
    if let own = menuAmong(button) { return own }
    guard let pid, let rows = try? windowInfo(), let frame = rows.first(where: {
        $0[kCGWindowOwnerPID as String] as? pid_t == pid && $0[kCGWindowLayer as String] as? Int == Int(CGWindowLevelForKey(.popUpMenuWindow))
    }).flatMap(infoBounds) else { return nil }
    var hit: AXUIElement?
    guard AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(frame.midX), Float(frame.midY), &hit) == .success else { return nil }
    var current = hit
    for _ in 0..<4 { if let here = current { if roleOf(here) == kAXMenuRole { return here }; current = parentOf(here) } }
    return nil
}

@MainActor
private func chooseFromMenu(_ option: String, button: AXUIElement, role: String, at place: Workplace) async throws -> Outcome {
    try await focus(place.target, app: place.app, window: place.window)
    // A menu that was open before is still known and takes the choice without being shown again.
    var found = openMenu(of: button).flatMap { item(named: option, in: $0) }
    if found == nil {
        // The app may stay in the menu it opens and answer late: that is no failure here.
        _ = try press(button)
        let known = try await eventually(2000) { openMenu(of: button, pid: place.target.pid) != nil }
        // Some menus are filled only once they are open.
        _ = try await eventually(500) { found = openMenu(of: button, pid: place.target.pid).flatMap { item(named: option, in: $0) }; return found != nil }
        if found == nil {
            // An open menu takes its keys from the keyboard and not from what is sent to the app.
            if openMenu(of: button, pid: place.target.pid).map({ AXUIElementPerformAction($0, kAXCancelAction as CFString) }) != .success { try await post(try keyEvents("escape", modifiers: [], source: place.source)) }
            throw known ? optionNotFound : WorkerError("select_unsupported", "Its menu did not open. Click the element, then click the item.")
        }
    }
    guard let found, attribute(found, kAXEnabledAttribute) as? Bool != false else { throw WorkerError("element_disabled", "That item is disabled.") }
    let name = nameOf(found, role: kAXMenuItemRole)
    let finished = try press(found)
    guard role == "AXPopUpButton" else { return Outcome(pending: !finished) }
    return Outcome(confirmed: try await eventually(1000) { attribute(button, kAXValueAttribute) as? String == name })
}

@MainActor
private func chooseFromCombo(_ option: String, _ element: AXUIElement) async throws -> Outcome {
    let expandable = isSettable(element, kAXExpandedAttribute)
    if expandable { _ = try put(element, kAXExpandedAttribute, kCFBooleanTrue); try await pause(250) }
    defer { if expandable { AXUIElementSetAttributeValue(element, kAXExpandedAttribute as CFString, kCFBooleanFalse) } }
    guard let found = item(named: option, in: element) else { throw optionNotFound }
    var name = nameOf(found, role: roleOf(found))
    if name.isEmpty { name = attribute(found, kAXValueAttribute) as? String ?? "" }
    // Chosen in the list, the app hears of it; a text put into the field alone it may not notice.
    if selectableAround(found) != nil, let chosen = try? await pick(found, .only), !chosen.pending,
       try await eventually(400, { attribute(element, kAXValueAttribute) as? String == name }) { return Outcome(confirmed: true) }
    guard isSettable(element, kAXValueAttribute) else { throw notSelectable }
    let finished = try put(element, kAXValueAttribute, name as CFString)
    return Outcome(pending: !finished, confirmed: try await eventually(400) { attribute(element, kAXValueAttribute) as? String == name })
}
