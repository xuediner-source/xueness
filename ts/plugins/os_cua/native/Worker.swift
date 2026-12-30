import ApplicationServices
import Foundation

struct WorkerError: Error {
    let code: String
    let message: String

    init(_ code: String, _ message: String) {
        self.code = "os_cua_" + code
        self.message = message
    }
}

struct Request: Decodable {
    let command: String
    let windowId: String?
    let displayId: String?
    let region: CaptureRegion?
    let includeMinimized: Bool?
    let filter: String?
    let boxes: Bool?
    let maxNodes: Int?
    let name: String?
    let action: InputAction?
    let browsers: Bool?
}

private let largestRequest = 262_144

/// The lines of standard input, read on a thread of their own: the main run loop stays free for the clipboard and for
/// what macOS tells this process in between.
private func requests() -> AsyncStream<Data> {
    AsyncStream { stream in
        Thread.detachNewThread {
            var buffer = Data()
            while true {
                let chunk = FileHandle.standardInput.availableData
                if chunk.isEmpty { break }
                buffer.append(chunk)
                while let end = buffer.firstIndex(of: 0x0A) {
                    let line = Data(buffer[buffer.startIndex..<end])
                    buffer = Data(buffer[buffer.index(after: end)...])
                    if !line.isEmpty { stream.yield(line) }
                }
                if buffer.count > largestRequest { break }
            }
            stream.finish()
        }
    }
}

@main struct Worker {
    @MainActor
    static func main() async {
        // One slow app must not hold everything up; for all elements of this process.
        AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 1.5)
        if CommandLine.arguments.contains("--serve") { await serve() } else { await answerOnce() }
    }

    /// One request, one answer, and the process is gone.
    @MainActor
    private static func answerOnce() async {
        var data = Data()
        while let chunk = try? FileHandle.standardInput.read(upToCount: 8192), !chunk.isEmpty, data.count <= largestRequest { data.append(chunk) }
        guard write(await answer(data)) else { exit(1) }
    }

    /// One request a line until the input ends. The elements of a snapshot stay known in between.
    @MainActor
    private static func serve() async {
        signal(SIGTERM, SIG_IGN)
        let stopped = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .global())
        stopped.setEventHandler { BorrowedClipboard.giveBack(); exit(0) }
        stopped.resume()
        guard write(Data("{\"ready\":true}\n".utf8)) else { exit(1) }
        for await line in requests() {
            guard write(await answer(line) + Data([0x0A])) else { break }
        }
        BorrowedClipboard.giveBack()
        exit(0)
    }

    private static func write(_ data: Data) -> Bool { (try? FileHandle.standardOutput.write(contentsOf: data)) != nil }

    @MainActor
    private static func answer(_ data: Data) async -> Data {
        let response: [String: Any]
        do {
            if data.count > largestRequest { throw WorkerError("invalid_request", "Request is too large.") }
            response = ["ok": true, "value": try await run(try JSONDecoder().decode(Request.self, from: data))]
        } catch let error as WorkerError {
            response = ["ok": false, "code": error.code, "message": error.message]
        } catch {
            response = ["ok": false, "code": "os_cua_execution_failed", "message": "macOS did not complete the requested desktop action."]
        }
        return (try? JSONSerialization.data(withJSONObject: response)) ?? Data("{\"ok\":false,\"code\":\"os_cua_execution_failed\",\"message\":\"The answer could not be written.\"}".utf8)
    }

    @MainActor
    private static func run(_ request: Request) async throws -> Any {
        switch request.command {
        case "windows": return try listWindows(includeMinimized: request.includeMinimized == true)
        case "screenshot": return try await capture(windowId: request.windowId, displayId: request.displayId, region: request.region)
        case "snapshot":
            return try snapshot(windowId: request.windowId, options: SnapshotOptions(interactive: request.filter == "interactive", boxes: request.boxes == true, maxNodes: request.maxNodes))
        case "input":
            guard let action = request.action else { throw WorkerError("invalid_request", "An input action is required.") }
            return try await perform(action, browsers: request.browsers == true)
        case "apps": return listApps()
        case "running_apps": return listRunningApps()
        case "open_app": return try await openApp(request.name)
        case "displays": return listDisplays()
        case "cursor": return cursorPosition()
        case "access": return accessStatus()
        default: throw WorkerError("invalid_request", "Unknown macOS computer-use command.")
        }
    }
}
