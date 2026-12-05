import UIKit
import ImageIO
import UniformTypeIdentifiers

// Share > HerNest, from Photos, Mail, Safari, Messages or Files.
//
// This does one small job: copy what was shared into the folder HerNest and
// this extension both can see (the App Group), then open HerNest. No
// network, no sign-in, no Firebase. The app reads the folder when it opens
// (ios/App/App/SharedInboxPlugin.swift) and files each item from there.
//
// What lands in the folder (shared/inbox):
//   <time>-<n>.jpg   a photo, no longer than 2000px on its long side
//   <time>-<n>.pdf   a PDF, copied as it is (the app reads the first page)
//   <time>-<n>.txt   text, or a link
final class ShareViewController: UIViewController {

    private static let appGroup = "group.com.hernest.app"
    private static let maxImages = 5
    private static let maxPDFs = 1
    private static let maxPDFBytes = 25 * 1024 * 1024
    private static let maxTextLength = 20_000
    private static let imageLongSide = 2000

    private let card = UIView()
    private let titleLabel = UILabel()
    private let detailLabel = UILabel()
    private let spinner = UIActivityIndicatorView(style: .medium)
    private let doneButton = UIButton(type: .system)
    private var started = false

    // MARK: - A small card at the bottom of the screen

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor.black.withAlphaComponent(0.25)

        card.backgroundColor = .systemBackground
        card.layer.cornerRadius = 22
        card.layer.cornerCurve = .continuous
        card.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(card)

        titleLabel.font = .preferredFont(forTextStyle: .headline)
        titleLabel.adjustsFontForContentSizeCategory = true
        titleLabel.textAlignment = .center
        titleLabel.numberOfLines = 0
        titleLabel.text = "Sending to HerNest"

        detailLabel.font = .preferredFont(forTextStyle: .subheadline)
        detailLabel.adjustsFontForContentSizeCategory = true
        detailLabel.textColor = .secondaryLabel
        detailLabel.textAlignment = .center
        detailLabel.numberOfLines = 0
        detailLabel.isHidden = true

        spinner.startAnimating()

        doneButton.setTitle("Done", for: .normal)
        doneButton.titleLabel?.font = .preferredFont(forTextStyle: .headline)
        doneButton.titleLabel?.adjustsFontForContentSizeCategory = true
        doneButton.addTarget(self, action: #selector(finish), for: .touchUpInside)
        doneButton.isHidden = true

        let stack = UIStackView(arrangedSubviews: [spinner, titleLabel, detailLabel, doneButton])
        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = 10
        stack.translatesAutoresizingMaskIntoConstraints = false
        card.addSubview(stack)

        let guide = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            card.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 16),
            card.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -16),
            card.bottomAnchor.constraint(equalTo: guide.bottomAnchor, constant: -16),
            stack.topAnchor.constraint(equalTo: card.topAnchor, constant: 24),
            stack.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -20),
            stack.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 20),
            stack.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -20),
        ])
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard !started else { return }
        started = true
        save()
    }

    private func show(title: String, detail: String) {
        spinner.stopAnimating()
        spinner.isHidden = true
        titleLabel.text = title
        detailLabel.text = detail
        detailLabel.isHidden = false
        doneButton.isHidden = false
        UIAccessibility.post(notification: .screenChanged, argument: titleLabel)
    }

    @objc private func finish() {
        extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
    }

    // MARK: - Copy what was shared into the folder HerNest reads

    private func inbox() -> URL? {
        guard let root = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: Self.appGroup) else { return nil }
        let dir = root.appendingPathComponent("shared/inbox", isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            return dir
        } catch {
            return nil
        }
    }

    private func save() {
        guard let inbox = inbox() else {
            show(title: "That didn't send", detail: "Please open HerNest and add it from there.")
            return
        }
        let providers = (extensionContext?.inputItems as? [NSExtensionItem] ?? []).flatMap { $0.attachments ?? [] }
        let batch = Int(Date().timeIntervalSince1970 * 1000)
        let lock = NSLock()
        var saved = 0
        var texts: [String] = []
        var images = 0
        var pdfs = 0
        let group = DispatchGroup()

        // Each file is written under a hidden name and then renamed, so the
        // app never picks up half a photo.
        func write(_ data: Data, index: Int, ext: String) {
            let name = "\(batch)-\(String(format: "%02d", index)).\(ext)"
            let tmp = inbox.appendingPathComponent(".\(name).part")
            do {
                try data.write(to: tmp, options: .atomic)
                try FileManager.default.moveItem(at: tmp, to: inbox.appendingPathComponent(name))
                lock.lock(); saved += 1; lock.unlock()
            } catch {
                try? FileManager.default.removeItem(at: tmp)
            }
        }
        func addText(_ value: String) {
            let t = value.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !t.isEmpty else { return }
            lock.lock()
            if !texts.contains(t) { texts.append(t) }
            lock.unlock()
        }

        for (index, provider) in providers.enumerated() {
            if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
                guard images < Self.maxImages else { continue }
                images += 1
                group.enter()
                loadData(provider, type: UTType.image) { data in
                    if let data = data, let jpeg = Self.jpeg(from: data) { write(jpeg, index: index, ext: "jpg") }
                    group.leave()
                }
            } else if provider.hasItemConformingToTypeIdentifier(UTType.pdf.identifier) {
                guard pdfs < Self.maxPDFs else { continue }
                pdfs += 1
                group.enter()
                loadData(provider, type: UTType.pdf) { data in
                    if let data = data, data.count <= Self.maxPDFBytes { write(data, index: index, ext: "pdf") }
                    group.leave()
                }
            } else if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
                // Some other kind of file (a zip, a spreadsheet): not something
                // Cleo can read yet.
                continue
            } else if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
                group.enter()
                provider.loadItem(forTypeIdentifier: UTType.url.identifier, options: nil) { item, _ in
                    if let url = item as? URL, !url.isFileURL { addText(url.absoluteString) }
                    else if let s = item as? String { addText(s) }
                    group.leave()
                }
            } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
                group.enter()
                provider.loadItem(forTypeIdentifier: UTType.plainText.identifier, options: nil) { item, _ in
                    if let s = item as? String { addText(s) }
                    else if let d = item as? Data, let s = String(data: d, encoding: .utf8) { addText(s) }
                    group.leave()
                }
            }
        }

        group.notify(queue: .main) { [weak self] in
            guard let self = self else { return }
            if !texts.isEmpty {
                let joined = String(texts.joined(separator: "\n\n").prefix(Self.maxTextLength))
                if let data = joined.data(using: .utf8) { write(data, index: providers.count, ext: "txt") }
            }
            guard saved > 0 else {
                self.show(title: "HerNest can't read this one", detail: "Try a photo, a PDF, a link or some text.")
                return
            }
            self.openHerNest { opened in
                if opened {
                    self.finish()
                } else {
                    self.show(title: "Sent to HerNest", detail: "Open HerNest to file it.")
                }
            }
        }
    }

    // The bytes of a shared item. Photos hands over a file; a screenshot
    // being marked up hands over the picture itself, so try both.
    private func loadData(_ provider: NSItemProvider, type: UTType, done: @escaping (Data?) -> Void) {
        provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, _ in
            if let url = url, let data = try? Data(contentsOf: url, options: .mappedIfSafe) {
                done(data)
                return
            }
            provider.loadDataRepresentation(forTypeIdentifier: type.identifier) { data, _ in done(data) }
        }
    }

    // A smaller JPEG, turned the right way up. ImageIO does this without
    // opening the whole photo in memory (extensions get very little).
    private static func jpeg(from data: Data) -> Data? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: imageLongSide,
        ]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        return UIImage(cgImage: image).jpegData(compressionQuality: 0.85)
    }

    // MARK: - Open HerNest
    //
    // An extension has no direct way to open its own app, so this walks up
    // to the application object and asks it. If iOS says no (it can, and
    // Apple may change this), the card says "Open HerNest to file it." and
    // the app picks the items up the next time it is opened. Either way
    // nothing is lost.
    private func openHerNest(done: @escaping (Bool) -> Void) {
        guard let url = URL(string: "hernest://capture?shared=1") else { done(false); return }
        var responder: UIResponder? = self
        while let r = responder {
            if let application = r as? UIApplication {
                application.open(url, options: [:]) { ok in
                    DispatchQueue.main.async { done(ok) }
                }
                return
            }
            responder = r.next
        }
        done(false)
    }
}
