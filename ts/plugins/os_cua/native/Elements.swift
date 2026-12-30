import AppKit
import ApplicationServices

let staleElement = WorkerError("element_stale", "That element is gone or has changed. Run os_snapshot again and use a fresh ref.")

private struct ElementKey: Hashable {
    let element: AXUIElement
    let window: CGWindowID
    static func == (left: ElementKey, right: ElementKey) -> Bool { left.window == right.window && CFEqual(left.element, right.element) }
    func hash(into hasher: inout Hasher) { hasher.combine(CFHash(element)); hasher.combine(window) }
}

/// The elements of earlier snapshots. The helper stays alive between requests, so an action finds the very element a snapshot
/// showed. The ids carry this run of the helper: one from an earlier run is unknown here, never another element.
@MainActor enum Elements {
    private struct Entry { let key: ElementKey; let pid: pid_t; var role: String; var seen: Int }
    private static let run = String(UInt32.random(in: .min ... .max), radix: 36)
    private static var entries = [String: Entry]()
    private static var ids = [ElementKey: String]()
    private static var round = 0
    private static var next = 0

    /// One more snapshot begins; what none of the last ones showed is forgotten.
    static func beginRound() {
        round += 1
        guard entries.count > 4000 else { return }
        for (id, entry) in entries where entry.seen < round - 8 { entries[id] = nil; ids[entry.key] = nil }
    }

    static func id(of element: AXUIElement, role: String, in window: DesktopWindow) -> String {
        let key = ElementKey(element: element, window: window.number)
        if let id = ids[key] { entries[id]?.role = role; entries[id]?.seen = round; return id }
        next += 1
        let id = "\(run).\(next)"
        ids[key] = id
        entries[id] = Entry(key: key, pid: window.pid, role: role, seen: round)
        return id
    }

    /// `label`: the name the caller judged the element by. It must still go by that name.
    static func find(_ id: String, in window: DesktopWindow, root: AXUIElement, label: String?) throws -> AXUIElement {
        guard let entry = entries[id], entry.key.window == window.number, entry.pid == window.pid else { throw staleElement }
        let element = entry.key.element
        var role: CFTypeRef?
        switch AXUIElementCopyAttributeValue(element, kAXRoleAttribute as CFString, &role) {
        case .success where role as? String == entry.role: break
        case .cannotComplete: throw WorkerError("window_unresolved", "The app does not answer at the moment. Read the window again shortly.")
        default: throw staleElement
        }
        // A control the app took out of the window may live on and still answer.
        guard isWithin(element, root) else { throw staleElement }
        if let label = label?.trimmingCharacters(in: .whitespacesAndNewlines), !label.isEmpty,
           nameOf(element, role: entry.role).trimmingCharacters(in: .whitespacesAndNewlines) != label {
            throw WorkerError("element_changed", "That element changed its name meanwhile. Read the window again.")
        }
        return element
    }
}

func parentOf(_ element: AXUIElement) -> AXUIElement? { axElement(attribute(element, kAXParentAttribute)) }

/// The element is the holder, or stands somewhere inside it.
func isWithin(_ element: AXUIElement, _ holder: AXUIElement) -> Bool {
    var current: AXUIElement? = element
    for _ in 0..<100 {
        guard let here = current else { return false }
        if CFEqual(here, holder) { return true }
        current = parentOf(here)
    }
    return false
}

func roleOf(_ element: AXUIElement) -> String { attribute(element, kAXRoleAttribute) as? String ?? "AXUnknown" }

/// Its name, or the words of plain text. What stands in a field is no name and is not read here.
func nameOf(_ element: AXUIElement, role: String) -> String {
    for key in [kAXTitleAttribute, kAXDescriptionAttribute, "AXPlaceholderValue"] {
        let value = clipped(attribute(element, key) as? String)
        if !value.isEmpty { return value }
    }
    return role == kAXStaticTextRole ? clipped(attribute(element, kAXValueAttribute) as? String) : ""
}

func isSettable(_ element: AXUIElement, _ name: String) -> Bool {
    var settable = DarwinBoolean(false)
    return AXUIElementIsAttributeSettable(element, name as CFString, &settable) == .success && settable.boolValue
}

func actionNames(_ element: AXUIElement) -> Set<String> {
    var names: CFArray?
    guard AXUIElementCopyActionNames(element, &names) == .success else { return [] }
    return Set(names as? [String] ?? [])
}

let scrollToVisible = "AXScrollToVisible"
let toggles: Set<String> = ["AXCheckBox", "AXSwitch"]
let textFields: Set<String> = ["AXTextField", "AXTextArea", "AXComboBox"]
let numberControls: Set<String> = ["AXSlider", "AXIncrementor"]
let menuButtons: Set<String> = ["AXPopUpButton", "AXMenuButton"]
private let rows: Set<String> = ["AXRow", "AXCell"]
private let holders: Set<String> = ["AXList", "AXTable", "AXOutline", "AXWebArea"]

private func number(_ value: Any?) -> String? {
    guard let number = value as? NSNumber else { return nil }
    return String(format: "%.3f", number.doubleValue).replacingOccurrences(of: "\\.?0+$", with: "", options: .regularExpression)
}

func isExpanded(_ element: AXUIElement, role: String) -> Bool? {
    if role == "AXDisclosureTriangle" { return (attribute(element, kAXValueAttribute) as? NSNumber).map { $0.intValue != 0 } }
    if let open = attribute(element, kAXDisclosingAttribute) as? Bool { return open }
    guard let open = attribute(element, kAXExpandedAttribute) as? Bool, hasAttribute(element, kAXExpandedAttribute) else { return nil }
    return open
}

/// What it is set to, for a reader who has no picture. The text of a field is not among it.
func stateOf(_ element: AXUIElement, role: String, expandable: Bool = true) -> [String: Any] {
    var state = [String: Any]()
    if toggles.contains(role) || role == "AXRadioButton", let value = attribute(element, kAXValueAttribute) as? Int { state["toggle"] = value == 0 ? "off" : value == 1 ? "on" : "mixed" }
    if role == "AXPopUpButton", let value = attribute(element, kAXValueAttribute) as? String, !value.isEmpty { state["value"] = clipped(value, limit: 120) }
    if numberControls.contains(role), let value = number(attribute(element, kAXValueAttribute)) {
        if let low = number(attribute(element, kAXMinValueAttribute)), let high = number(attribute(element, kAXMaxValueAttribute)) { state["value"] = "\(value) (range \(low) to \(high))" }
        else { state["value"] = value }
    }
    if expandable, let expanded = isExpanded(element, role: role) { state["expanded"] = expanded }
    return state
}

/// What perform_action and its neighbours can do with it, by the names the tools use.
func offered(by element: AXUIElement, role: String, secure: Bool, expandable: Bool) -> [String] {
    if role == kAXStaticTextRole || role == "AXWindow" { return [] }
    let names = actionNames(element)
    var actions = [String]()
    if names.contains(kAXPressAction), !textFields.contains(role) { actions.append(toggles.contains(role) ? "toggle" : role == "AXRadioButton" ? "select" : "invoke") }
    if rows.contains(role), isSettable(element, kAXSelectedAttribute) { actions += ["select", "add_to_selection", "remove_from_selection"] }
    if expandable { actions += ["expand", "collapse"] }
    if textFields.contains(role) {
        if !secure, isSettable(element, kAXValueAttribute) { actions.append("set_value") }
        if !secure, isSettable(element, kAXSelectedTextRangeAttribute) { actions.append("select_text") }
    } else if numberControls.contains(role), isSettable(element, kAXValueAttribute) { actions.append("set_value") }
    if names.contains(scrollToVisible) { actions.append("scroll_into_view") }
    if textFields.contains(role) || numberControls.contains(role) || holders.contains(role), isSettable(element, kAXFocusedAttribute) { actions.append("focus") }
    return actions
}

/// What the scroll areas around an element let one see of it.
private func clipOf(_ element: AXUIElement, in window: DesktopWindow) -> CGRect {
    var clip = window.bounds, current = parentOf(element)
    for _ in 0..<100 {
        guard let here = current else { break }
        if roleOf(here) == "AXScrollArea", let bounds = axBounds(here) { clip = clip.intersection(bounds) }
        current = parentOf(here)
    }
    return clip
}

/// Where the element stands now, as a point of its window. One that is scrolled away is brought into view first.
func pointOf(_ element: AXUIElement, in window: DesktopWindow) throws -> CGPoint {
    for attempt in 0..<2 {
        if let bounds = axBounds(element) {
            let shown = bounds.intersection(clipOf(element, in: window))
            if !shown.isEmpty { return CGPoint(x: shown.midX - window.bounds.minX, y: shown.midY - window.bounds.minY) }
        }
        guard attempt == 0, AXUIElementPerformAction(element, scrollToVisible as CFString) == .success else { break }
        Thread.sleep(forTimeInterval: 0.15)
    }
    throw WorkerError("element_offscreen", "That element is not on screen. Scroll it into view and run os_snapshot again.")
}

/// Whether a click at the point reaches the element: it answers there itself, or a part of it, or a mark drawn on top of it.
func reaches(_ hit: AXUIElement, _ element: AXUIElement) -> Bool {
    if isWithin(hit, element) || isWithin(element, hit) { return true }
    guard let over = axBounds(hit), let own = axBounds(element) else { return false }
    return own.insetBy(dx: -2, dy: -2).contains(over)
}
