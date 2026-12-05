import Foundation
import UIKit
import PDFKit
import Capacitor

// What was sent with Share > HerNest (see HerNestShare/ShareViewController.swift).
// The share extension leaves files in a folder both it and the app can see;
// the web app asks for them here when it opens or comes back to the front
// (src/modules/capture/sharedInbox.ts). Each file is deleted as it is handed over.
enum SharedInbox {
    static let appGroup = "group.com.hernest.app"
    static let maxAge: TimeInterval = 7 * 24 * 60 * 60
    static let pdfLongSide: CGFloat = 1600

    static func folder() -> URL? {
        FileManager.default
            .containerURL(forSecurityApplicationGroupIdentifier: appGroup)?
            .appendingPathComponent("shared/inbox", isDirectory: true)
    }

    // Finished files, oldest first. Names starting with a dot are still
    // being written by the extension.
    static func files() -> [URL] {
        guard let dir = folder(),
              let all = try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.contentModificationDateKey]) else { return [] }
        return all
            .filter { !$0.lastPathComponent.hasPrefix(".") && ["jpg", "pdf", "txt"].contains($0.pathExtension.lowercased()) }
            .sorted { $0.lastPathComponent < $1.lastPathComponent }
    }

    static func hasPending() -> Bool { !files().isEmpty }

    // Reads every waiting file, deletes it, and returns what the web app needs.
    static func take() -> [[String: Any]] {
        var items: [[String: Any]] = []
        sweepUnfinished()
        for url in files() {
            defer { try? FileManager.default.removeItem(at: url) }
            let modified = (try? url.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate
            if let modified = modified, Date().timeIntervalSince(modified) > maxAge { continue }
            switch url.pathExtension.lowercased() {
            case "jpg":
                if let data = try? Data(contentsOf: url) {
                    items.append(["kind": "image", "dataUrl": "data:image/jpeg;base64," + data.base64EncodedString()])
                }
            case "pdf":
                if let doc = PDFDocument(url: url), let jpeg = firstPage(of: doc) {
                    items.append(["kind": "image", "from": "pdf", "pages": doc.pageCount,
                                  "dataUrl": "data:image/jpeg;base64," + jpeg.base64EncodedString()])
                } else {
                    items.append(["kind": "unreadable", "from": "pdf"])
                }
            case "txt":
                if let text = try? String(contentsOf: url, encoding: .utf8), !text.isEmpty {
                    items.append(["kind": "text", "text": text])
                }
            default:
                break
            }
        }
        return items
    }

    // A half-written file left behind if the extension was stopped midway.
    private static func sweepUnfinished() {
        guard let dir = folder(),
              let all = try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.contentModificationDateKey], options: []) else { return }
        for url in all where url.lastPathComponent.hasPrefix(".") {
            let modified = (try? url.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? .distantPast
            if Date().timeIntervalSince(modified) > 60 * 60 { try? FileManager.default.removeItem(at: url) }
        }
    }

    // Page one of a PDF as a picture, on white, so Cleo reads it the same
    // way she reads a photo.
    static func firstPage(of doc: PDFDocument) -> Data? {
        guard !doc.isLocked, let page = doc.page(at: 0) else { return nil }
        let bounds = page.bounds(for: .mediaBox)
        guard bounds.width > 0, bounds.height > 0 else { return nil }
        let scale = pdfLongSide / max(bounds.width, bounds.height)
        let size = CGSize(width: (bounds.width * scale).rounded(), height: (bounds.height * scale).rounded())
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let image = UIGraphicsImageRenderer(size: size, format: format).image { ctx in
            UIColor.white.setFill()
            ctx.fill(CGRect(origin: .zero, size: size))
            ctx.cgContext.translateBy(x: 0, y: size.height)
            ctx.cgContext.scaleBy(x: scale, y: -scale)
            ctx.cgContext.translateBy(x: -bounds.minX, y: -bounds.minY)
            page.draw(with: .mediaBox, to: ctx.cgContext)
        }
        return image.jpegData(compressionQuality: 0.85)
    }
}

@objc(SharedInboxPlugin)
public class SharedInboxPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "SharedInboxPlugin"
    public let jsName = "SharedInbox"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "takePending", returnType: CAPPluginReturnPromise)
    ]

    @objc func takePending(_ call: CAPPluginCall) {
        DispatchQueue.global(qos: .userInitiated).async {
            call.resolve(["items": SharedInbox.take()])
        }
    }
}
