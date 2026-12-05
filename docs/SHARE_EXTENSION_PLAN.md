# Share to HerNest

In Photos, Mail, Safari, Messages or Files: tap Share, then HerNest. A photo or PDF lands on the Fridge Door and Cleo reads it. Text or a link opens Cleo with the message ready to send.

**Status: built (2026-12-05).** Simulator build and a signed Release archive both pass. Not yet tried on a real phone (see the checklist at the end).

## How it works

1. **The share extension** (`ios/App/HerNestShare/`, target `HerNestShare`, bundle id `com.hernest.app.share`) is small and native. It has no network, no sign-in and no Firebase. It copies what was shared into a folder that it and the app can both see (App Group `group.com.hernest.app`, folder `shared/inbox`):
   - a photo becomes `<time>-<n>.jpg`, no longer than 2000px on its long side
   - a PDF is copied as it is, `<time>-<n>.pdf` (25 MB at most)
   - text and links are joined into one `<time>-<n>.txt`
2. **It then opens HerNest** with `hernest://capture?shared=1`. An extension has no official way to open its own app, so it walks up to the application object and asks it to open the link (the usual approach, and it worked in the iOS 26.4 simulator). If iOS says no, the card reads "Sent to HerNest. Open HerNest to file it." and nothing is lost: the items wait in the folder.
3. **The app picks the items up** whenever it starts, comes back to the front with something waiting, or gets the link. `SharedInboxPlugin` (`ios/App/App/SharedInboxPlugin.swift`, a small Capacitor plugin registered in `MainViewController.swift`) hands them to the web app and deletes each file as it does. A PDF is turned into a picture of its first page here. Anything older than 7 days is dropped.
4. **The web app** (`src/modules/capture/sharedInbox.ts`) decides where things go:
   - photos (and the PDF page) open the Fridge Door through `openFridge({ photos, source: "share" })`, the same path as Cleo's camera button: shrink, save, read, cards to approve. Several photos each become their own capture and are read one after another.
   - text or a link, when there is no photo, opens Cleo with the message in her box (not sent).
   - a photo that came with a caption or a link is filed as the photo; the caption is left out.

Items are only collected once someone is signed in (the pick-up lives in `AppShell`), so a share made while signed out waits until sign-in.

## What shows HerNest in the share sheet

`ios/App/HerNestShare/Info.plist`, `NSExtensionActivationRule`: up to 5 images, 1 file, text, 1 web link. iOS has no simple "PDF only" switch, so "1 file" also lets other single files through; the extension then says "HerNest can't read this one. Try a photo, a PDF, a link or some text."

## Files

| Piece | Where |
| --- | --- |
| Extension code, Info.plist, entitlements | `ios/App/HerNestShare/` |
| App Group on the app | `ios/App/App/App.entitlements` |
| Plugin that reads the shared folder | `ios/App/App/SharedInboxPlugin.swift` |
| Plugin registration (the storyboard points here) | `ios/App/App/MainViewController.swift`, `Base.lproj/Main.storyboard` |
| "Something was shared" signal, `shared=1` link | `ios/App/App/AppDelegate.swift` |
| Target, embed phase, signing settings | `ios/App/App.xcodeproj/project.pbxproj` |
| Web side and its tests | `src/modules/capture/sharedInbox.ts`, `sharedInbox.test.ts` |
| Several photos in one go | `openFridge.ts` (`photos`), `FridgeDoorScreen.tsx` (`startMany`) |
| Cleo's box filled while Cleo is already open | `src/shared/utils/openCleo.ts`, `CleoScreen.tsx` |

## Each release

- The extension's `MARKETING_VERSION` and `CURRENT_PROJECT_VERSION` must match the app's (App Store Connect rejects a mismatch). Both are set in `project.pbxproj`; change all four places together.
- Signing is automatic for both targets (team `LD57RKFBH5`). Xcode registered the `com.hernest.app.share` identifier and the App Group by itself during the first archive.
- App Store review notes: mention the share extension and what it does (the item goes to the person's own HerNest account, is read by Cleo and kept on their Fridge Door).

## Checked

- Simulator (iPhone 17 Pro, iOS 26.4): Photos > Share shows HerNest with its icon; tapping it saved a 2000x1335 JPEG to the shared folder and opened HerNest.
- Simulator: with a JPEG, a PDF and a text file waiting, the plugin returned a photo, a first-page picture and the text, and emptied the folder.
- `xcodebuild archive` (Release, signed): passes, with the App Group in both the app's and the extension's entitlements.

## Still to check on a real phone

- Photos > Share > HerNest while signed in: the app opens on the Fridge Door reading the photo. Same with HerNest fully closed.
- Three photos at once: three captures appear, read one after another.
- A PDF attachment from Mail and from Files; a long PDF shows "Cleo is reading the first page of that PDF."
- Selected text from Mail or Messages, and a page from Safari: Cleo opens with the message in her box.
- If the app does not open by itself, the card says "Sent to HerNest" and the item is there the next time HerNest is opened.
- A very large photo (48MP, ProRAW) does not crash the extension (extensions get little memory).
- TestFlight upload validates with both bundle ids.

## Privacy

- The extension never talks to the network. Nothing leaves the phone until the main app has the item and the person is signed in.
- Files in the shared folder are deleted as soon as the app reads them, or after 7 days.
- Nothing is added to the calendar, Plan or Bills from a shared item without a tap, the same as any other capture.
