# Share to HerNest: plan

Sharing a photo, PDF or text from Photos, Mail or Safari straight onto the Fridge Door.

**Status: not built.** The home-screen quick action ("Snap a flyer") and the `hernest://capture` link are built and working. The share sheet is not, because it needs things that can't be done or checked from the command line:

- a new App ID and an App Group registered in the Apple Developer account,
- provisioning profiles for the new target (the simulator build runs with signing off, so it would pass while a real archive fails),
- a real device to test on (the share sheet barely works in the simulator).

Adding the target by hand-editing `project.pbxproj` without being able to sign or run it risked breaking the TestFlight archive, so it was left for Xcode. Everything on the web side is ready for it.

## What is already in place

| Piece | Where |
| --- | --- |
| Capture flow that takes a photo and files it | `src/modules/capture/` (`openFridge({ photo, source: "share" })`) |
| `"share"` as a capture source | `src/modules/capture/captureTypes.ts` |
| `hernest://` URL scheme | `ios/App/App/Info.plist` (`CFBundleURLTypes`) |
| Native to web hand-off | `AppDelegate.openCapture()` sets `window.__hnQuickAction` and fires `hernest:quickaction`; `listenForNativeCapture()` in `openFridge.ts` picks it up |

## Steps in Xcode (about an hour)

### 1. App Group

1. developer.apple.com > Identifiers > App Groups > add **`group.com.hernest.app`**.
2. Open `ios/App/App.xcodeproj`. Target **App** > Signing & Capabilities > **+ Capability** > App Groups > tick `group.com.hernest.app`.
   This adds to `ios/App/App/App.entitlements`:

   ```xml
   <key>com.apple.security.application-groups</key>
   <array>
       <string>group.com.hernest.app</string>
   </array>
   ```

### 2. The extension target

1. File > New > Target > **Share Extension**. Product name **`HerNestShare`**, language Swift, team `LD57RKFBH5`, embed in **App**.
   Bundle id becomes **`com.hernest.app.HerNestShare`**. Deployment target iOS 15.0 (same as the app).
2. Target **HerNestShare** > Signing & Capabilities > add **App Groups** with the same `group.com.hernest.app`. Xcode creates `HerNestShare/HerNestShare.entitlements` with the same key as above.
3. Set the extension's `MARKETING_VERSION` and `CURRENT_PROJECT_VERSION` to match the app (App Store Connect rejects a mismatch).
4. In `HerNestShare/Info.plist`, replace the activation rule so HerNest only shows for things it can read:

   ```xml
   <key>NSExtensionAttributes</key>
   <dict>
       <key>NSExtensionActivationRule</key>
       <dict>
           <key>NSExtensionActivationSupportsImageWithMaxCount</key>
           <integer>1</integer>
           <key>NSExtensionActivationSupportsFileWithMaxCount</key>
           <integer>1</integer>
           <key>NSExtensionActivationSupportsText</key>
           <true/>
           <key>NSExtensionActivationSupportsWebURLWithMaxCount</key>
           <integer>1</integer>
       </dict>
   </dict>
   ```

   Set `CFBundleDisplayName` to `HerNest` (the name under the icon in the share sheet).

### 3. Extension code (`ShareViewController.swift`)

Keep it tiny: no UI of its own, no network, no Firebase.

1. Take the first attachment from `extensionContext.inputItems`.
   - Image (`UTType.image`): load it, scale to 1600px on the long side, write a JPEG (quality 0.8) to
     `FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: "group.com.hernest.app")!/shared/incoming.jpg`.
   - PDF (`UTType.pdf`): render page 1 with `PDFKit` to an image and save it the same way (v1 reads the first page only).
   - Text or URL: write it to `shared/incoming.txt`.
2. Open the app: walk the responder chain to call `open(URL(string: "hernest://capture?shared=1")!)` (extensions can't call `UIApplication.shared.open` directly; this is the usual workaround), then `extensionContext.completeRequest(returningItems: nil)`.

### 4. App side (small)

1. `AppDelegate.application(_:open:options:)` already catches `hernest://capture`. When the URL has `shared=1`:
   - read `shared/incoming.jpg` from the App Group container, base64 it, delete the file;
   - pass it to the web app the same way the quick action does, with the photo attached:
     `window.__hnQuickAction = { type: 'capture', at: <ms>, photo: 'data:image/jpeg;base64,...' }`.
     (For a large image, prefer writing it under the web view's own storage and passing a `capacitor://localhost/_capacitor_file_/...` URL via `bridge.portablePath(fromLocalURL:)`.)
2. `nativeIntent()` in `src/modules/capture/openFridge.ts`: when the note carries `photo`, return `{ photo, source: "share" }`. The Fridge Door then starts reading at once, exactly as it does for Cleo's camera button. Add the case to `openFridge.test.ts`.
3. Shared text: send it to Cleo's chat instead (`openCleo(text)` in `src/shared/utils/openCleo.ts`), since there is no photo to keep.

### 5. Check before shipping

- Photos > Share > HerNest: the app opens on the Fridge Door, reading the photo.
- Same with the app fully closed (cold start), and while signed out (nothing should happen until sign-in; the note expires after 2 minutes).
- Mail attachment (PDF) and Safari (URL).
- `Product > Archive` succeeds and the upload validates (both bundle ids, both profiles, matching versions).
- App Store review notes: mention the share extension and what it sends (the photo goes to the user's own HerNest account, read by Cleo, kept on their Fridge Door).

## Privacy notes

- The extension never talks to the network. The photo only leaves the phone once the main app has it and the person is signed in.
- The file in the App Group container is deleted as soon as the app reads it.
- Nothing is added to the calendar, Plan or Bills from a shared photo without a tap, same as any other capture.
