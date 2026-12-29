import CoreGraphics
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

/// A part of the window or the display, in its own points.
struct CaptureRegion: Decodable {
    let x: Double
    let y: Double
    let width: Double
    let height: Double
}

@MainActor
func capture(windowId: String?, displayId: String? = nil, region: CaptureRegion? = nil) async throws -> [String: Any] {
    guard CGPreflightScreenCaptureAccess() else {
        throw WorkerError("screen_permission", "Enable Screen & System Audio Recording for Xueness in macOS Privacy & Security, then reopen Xueness. If it is switched on already, remove Xueness from the list and add it again: after an update macOS takes it for another program.")
    }
    let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
    let filter: SCContentFilter
    var bounds: CGRect
    if let windowId {
        let target = try targetWindow(windowId)
        guard let window = content.windows.first(where: {
            $0.windowID == target.number && $0.owningApplication?.processID == target.pid && sameRect($0.frame, target.bounds)
        }) else { throw windowChanged }
        filter = SCContentFilter(desktopIndependentWindow: window)
        bounds = window.frame
    } else {
        guard let display = content.displays.first(where: { item in displayId == nil ? item.displayID == CGMainDisplayID() : String(item.displayID) == displayId }) else {
            throw displayId == nil ? WorkerError("no_desktop", "The main display is unavailable. Unlock the local desktop and retry.")
                : WorkerError("invalid_request", "There is no display with that id. List the displays again.")
        }
        filter = SCContentFilter(display: display, excludingApplications: [], exceptingWindows: [])
        bounds = display.frame
    }

    // A part is taken from a sharper picture of the whole.
    let scale = region == nil ? min(1, 1536 / max(bounds.width, bounds.height)) : min(2, 4096 / max(bounds.width, bounds.height))
    let config = SCStreamConfiguration()
    config.width = max(1, Int((bounds.width * scale).rounded()))
    config.height = max(1, Int((bounds.height * scale).rounded()))
    config.ignoreShadowsSingleWindow = true
    config.showsCursor = false
    var image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
    if let windowId {
        let current = try targetWindow(windowId)
        guard sameRect(bounds, current.bounds) else { throw windowChanged }
    }
    if let region {
        let part = CGRect(x: region.x, y: region.y, width: region.width, height: region.height).intersection(CGRect(origin: .zero, size: bounds.size))
        let zoomX = CGFloat(image.width) / bounds.width, zoomY = CGFloat(image.height) / bounds.height
        guard part.width >= 1, part.height >= 1,
              let cut = image.cropping(to: CGRect(x: part.minX * zoomX, y: part.minY * zoomY, width: part.width * zoomX, height: part.height * zoomY).integral) else {
            throw WorkerError("invalid_request", "The region lies outside the picture.")
        }
        image = cut
        bounds = part.offsetBy(dx: bounds.minX, dy: bounds.minY)
    }
    let fit = min(1, 1536 / Double(max(image.width, image.height)))
    for scale in [1.0, 0.75, 0.56, 0.42, 0.30].map({ $0 * fit }) {
        guard let resized = scaledImage(image, by: scale), let png = encodePNG(resized) else { continue }
        if png.count <= 1_125_000 {
            return ["pngBase64": png.base64EncodedString(), "width": resized.width, "height": resized.height, "bounds": rectRow(bounds)]
        }
    }
    throw WorkerError("result_limit", "The screenshot exceeded its byte limit. Try capturing a smaller window.")
}

private func scaledImage(_ image: CGImage, by scale: Double) -> CGImage? {
    if scale == 1 { return image }
    let width = max(1, Int(Double(image.width) * scale))
    let height = max(1, Int(Double(image.height) * scale))
    guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                                  space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
    context.interpolationQuality = .high
    context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    return context.makeImage()
}

private func encodePNG(_ image: CGImage) -> Data? {
    let data = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil) else { return nil }
    CGImageDestinationAddImage(destination, image, nil)
    return CGImageDestinationFinalize(destination) ? data as Data : nil
}
