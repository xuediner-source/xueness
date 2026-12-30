// Writes down one piece of speech on this Mac, with the recogniser macOS brings along and never over the network. One request
// on standard input, one answer on standard output, and the process is gone. The sound is not stored anywhere.
import AVFoundation
import Foundation
@preconcurrency import Speech

private struct Request: Decodable {
    let command: String
    /// 16-bit mono PCM at `rate` samples a second, base64.
    let audio: String?
    let rate: Double?
    /// A language such as "zh", or nothing for the one the person uses this Mac in.
    let language: String?
}

private struct Refusal: Error {
    let code: String
    let message: String
    init(_ code: String, _ message: String) { self.code = "speech_" + code; self.message = message }
}

/// The recogniser's own names for what the settings call a language.
private let regions = ["zh": "zh-CN", "yue": "zh-HK", "en": "en-US", "ja": "ja-JP", "ko": "ko-KR", "fr": "fr-FR", "de": "de-DE", "es": "es-ES", "pt": "pt-BR", "ru": "ru-RU", "id": "id-ID", "th": "th-TH", "vi": "vi-VN", "ms": "ms-MY"]

/// "zh-Hans-SG" is zh-CN to the recogniser, "zh-Hant-HK" zh-HK and "en-SG" itself, or else en-US.
private func candidates(for tag: String) -> [String] {
    let locale = Locale(identifier: tag), code = locale.language.languageCode?.identifier ?? tag, region = locale.region?.identifier ?? ""
    if code == "zh" { return locale.language.script?.identifier == "Hant" ? (region == "HK" || region == "MO" ? ["zh-HK", "zh-TW"] : ["zh-TW", "zh-HK"]) : ["zh-CN"] }
    return ["\(code)-\(region)", regions[code] ?? code]
}

private func recognizer(for language: String?) throws -> SFSpeechRecognizer {
    let tags = language.map { [$0] } ?? Locale.preferredLanguages
    var known = false
    for tag in tags.prefix(4) {
        for name in language.flatMap({ regions[$0] }).map({ [$0] }) ?? candidates(for: tag) {
            guard let found = SFSpeechRecognizer(locale: Locale(identifier: name)) else { continue }
            known = true
            if found.supportsOnDeviceRecognition { return found }
        }
        // The language the person asked for, or their first one, counts; a later one would write down something else.
        if known { break }
    }
    throw known ? Refusal("not_ready", "macOS has not downloaded speech recognition for this language yet. Switch on Dictation for it in System Settings > Keyboard.")
        : Refusal("language", "macOS does not recognise this language on the Mac itself.")
}

private func permission(asking: Bool) async -> SFSpeechRecognizerAuthorizationStatus {
    let now = SFSpeechRecognizer.authorizationStatus()
    guard asking, now == .notDetermined else { return now }
    return await withCheckedContinuation { done in SFSpeechRecognizer.requestAuthorization { done.resume(returning: $0) } }
}

private func sound(_ request: Request) throws -> AVAudioPCMBuffer {
    guard let text = request.audio, let data = Data(base64Encoded: text), data.count >= 2, let rate = request.rate, (8000...48000).contains(rate),
          let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: rate, channels: 1, interleaved: false),
          let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(data.count / 2)), let samples = buffer.floatChannelData?[0] else {
        throw Refusal("invalid", "No usable sound arrived.")
    }
    data.withUnsafeBytes { raw in for at in 0..<(data.count / 2) { samples[at] = Float(Int16(littleEndian: raw.loadUnaligned(fromByteOffset: at * 2, as: Int16.self))) / 32768 } }
    buffer.frameLength = AVAudioFrameCount(data.count / 2)
    return buffer
}

/// One answer, however often the recogniser calls back.
private final class Once: @unchecked Sendable {
    private let lock = NSLock()
    private var done: CheckedContinuation<String, Error>?
    init(_ done: CheckedContinuation<String, Error>) { self.done = done }
    func settle(_ result: Result<String, Error>) { lock.lock(); let one = done; done = nil; lock.unlock(); one?.resume(with: result) }
}

private func listen(_ request: Request) async throws -> String {
    let buffer = try sound(request)
    switch await permission(asking: true) {
    case .authorized: break
    case .restricted: throw Refusal("restricted", "Speech recognition is not allowed on this Mac.")
    default: throw Refusal("denied", "Allow Speech Recognition for Xueness in System Settings > Privacy & Security.")
    }
    let recognizer = try recognizer(for: request.language)
    let asked = SFSpeechAudioBufferRecognitionRequest()
    asked.requiresOnDeviceRecognition = true
    asked.shouldReportPartialResults = false
    asked.addsPunctuation = true
    asked.taskHint = .dictation
    asked.append(buffer)
    asked.endAudio()
    return try await withCheckedThrowingContinuation { continuation in
        let once = Once(continuation)
        let task = recognizer.recognitionTask(with: asked) { result, error in
            if let result, result.isFinal { once.settle(.success(result.bestTranscription.formattedString)); return }
            guard let error = error as NSError? else { return }
            // Nothing was said, only noise.
            if error.domain == "kAFAssistantErrorDomain", [203, 1110].contains(error.code) { once.settle(.success("")); return }
            if error.domain == "kLSRErrorDomain", error.code == 201 { once.settle(.failure(Refusal("dictation_off", "Dictation is off on this Mac. Switch it on in System Settings > Keyboard > Dictation."))); return }
            once.settle(.failure(Refusal("failed", "macOS could not recognise this: \(error.localizedDescription) (\(error.domain) \(error.code))")))
        }
        DispatchQueue.global().asyncAfter(deadline: .now() + 20) { task.cancel(); once.settle(.failure(Refusal("timeout", "macOS did not finish recognising in time."))) }
    }
}

private func state() async -> [String: Any] {
    let status = await permission(asking: false)
    let ready = SFSpeechRecognizer.supportedLocales().compactMap { locale in SFSpeechRecognizer(locale: locale)?.supportsOnDeviceRecognition == true ? locale.identifier(.bcp47) : nil }.sorted()
    return ["permission": status == .authorized ? "granted" : status == .notDetermined ? "unknown" : "denied", "languages": ready, "own": Array(Locale.preferredLanguages.prefix(4))]
}

@main struct Speech {
    static func main() async {
        var answer: [String: Any]
        do {
            var data = Data()
            while let chunk = try FileHandle.standardInput.read(upToCount: 65536), !chunk.isEmpty {
                data.append(chunk)
                if data.count > 4_000_000 { throw Refusal("invalid", "The sound is too long.") }
            }
            let request = try JSONDecoder().decode(Request.self, from: data)
            switch request.command {
            case "state": answer = ["ok": true, "value": await state()]
            case "listen": answer = ["ok": true, "value": ["text": try await listen(request)]]
            default: throw Refusal("invalid", "Unknown command.")
            }
        } catch let refusal as Refusal { answer = ["ok": false, "code": refusal.code, "message": refusal.message]
        } catch { answer = ["ok": false, "code": "speech_failed", "message": error.localizedDescription] }
        guard let reply = try? JSONSerialization.data(withJSONObject: answer), (try? FileHandle.standardOutput.write(contentsOf: reply)) != nil else { exit(1) }
        exit(0)
    }
}
