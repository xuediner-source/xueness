import AppKit

/// Hands the text over when the app asks for it, so that we know whether and when it did.
private final class Offer: NSObject, NSPasteboardItemDataProvider {
    let html: String
    let plain: String
    private(set) var taken: Date?

    init(html: String, plain: String) { self.html = html; self.plain = plain }

    func pasteboard(_ pasteboard: NSPasteboard?, item: NSPasteboardItem, provideDataForType type: NSPasteboard.PasteboardType) {
        taken = Date()
        // Without the charset some apps read Chinese as Latin letters.
        item.setString(type == .html ? "<meta charset=\"utf-8\">" + html : plain, forType: type)
    }
}

/// The clipboard while a formatted text passes through it. What the person had there goes back afterwards, also when the
/// helper is told to stop in between, and never over something they copied meanwhile.
final class BorrowedClipboard: @unchecked Sendable {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var current: BorrowedClipboard?
    private let kept: [NSPasteboardItem]
    private let count: Int
    private let offer: Offer

    var taken: Date? { offer.taken }

    private init(kept: [NSPasteboardItem], count: Int, offer: Offer) { self.kept = kept; self.count = count; self.offer = offer }

    static func lend(html: String, plain: String) throws -> BorrowedClipboard {
        lock.lock()
        defer { lock.unlock() }
        let board = NSPasteboard.general
        var kept = [NSPasteboardItem](), held = 0
        for item in board.pasteboardItems ?? [] {
            let copy = NSPasteboardItem()
            held += item.types.count
            for type in item.types { if let data = item.data(forType: type) { copy.setData(data, forType: type) } }
            if !copy.types.isEmpty { kept.append(copy) }
        }
        guard held == 0 || !kept.isEmpty else {
            throw WorkerError("clipboard_unreadable", "macOS does not let Xueness read the clipboard, so it could not be put back afterwards. Nothing was pasted. Type the text instead.")
        }
        // Not for the person's other devices, and nothing a clipboard manager should keep.
        board.prepareForNewContents(with: .currentHostOnly)
        let offer = Offer(html: html, plain: plain), item = NSPasteboardItem()
        item.setDataProvider(offer, forTypes: [.html, .string])
        item.setData(Data(), forType: NSPasteboard.PasteboardType("org.nspasteboard.TransientType"))
        let written = board.writeObjects([item])
        let lent = BorrowedClipboard(kept: kept, count: board.changeCount, offer: offer)
        current = lent
        guard written else { giveBackLocked(); throw WorkerError("clipboard_unreadable", "macOS did not take the text into the clipboard. Nothing was pasted.") }
        return lent
    }

    static func giveBack() {
        lock.lock()
        defer { lock.unlock() }
        giveBackLocked()
    }

    private static func giveBackLocked() {
        guard let lent = current else { return }
        current = nil
        let board = NSPasteboard.general
        guard board.changeCount == lent.count else { return }
        board.clearContents()
        if !lent.kept.isEmpty { board.writeObjects(lent.kept) }
    }
}

/// Pastes with Command+V. False: the app never asked for the text.
@MainActor
func pasteFormatted(html: String, plain: String, send: () async throws -> Void) async throws -> Bool {
    let lent = try BorrowedClipboard.lend(html: html, plain: plain)
    defer { BorrowedClipboard.giveBack() }
    try await send()
    let start = Date()
    while Date().timeIntervalSince(start) < 2 {
        try await Task.sleep(for: .milliseconds(40))
        // Some apps read one format after the other: wait until they have been quiet for a moment.
        if let taken = lent.taken, Date().timeIntervalSince(taken) > 0.35 { return true }
    }
    return lent.taken != nil
}
