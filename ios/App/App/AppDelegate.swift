import UIKit
import Capacitor
import FirebaseCore
import WebKit

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Configure Firebase natively BEFORE Capacitor loads plugins. The Firebase
        // auth plugin adds an auth-state listener in its load(); if the default
        // FirebaseApp isn't configured first, that throws and takes down the
        // webview (seen on device as sign-in hanging then reloading to login).
        if FirebaseApp.app() == nil {
            FirebaseApp.configure()
        }
        return true
    }

    func applicationWillResignActive(_ application: UIApplication) {
        // Sent when the application is about to move from active to inactive state. This can occur for certain types of temporary interruptions (such as an incoming phone call or SMS message) or when the user quits the application and it begins the transition to the background state.
        // Use this method to pause ongoing tasks, disable timers, and invalidate graphics rendering callbacks. Games should use this method to pause the game.
    }

    func applicationDidEnterBackground(_ application: UIApplication) {
        // Use this method to release shared resources, save user data, invalidate timers, and store enough application state information to restore your application to its current state in case it is terminated later.
        // If your application supports background execution, this method is called instead of applicationWillTerminate: when the user quits.
    }

    func applicationWillEnterForeground(_ application: UIApplication) {
        // Called as part of the transition from the background to the active state; here you can undo many of the changes made on entering the background.
    }

    func applicationDidBecomeActive(_ application: UIApplication) {
        // Something sent with Share > HerNest may be waiting (the share sheet
        // can't always open the app itself). Tell the web app to pick it up.
        if SharedInbox.hasPending() { announceShared() }
    }

    func applicationWillTerminate(_ application: UIApplication) {
        // Called when the application is about to terminate. Save data if appropriate. See also applicationDidEnterBackground:.
    }

    // MARK: - Capture from anywhere (the Fridge Door)
    //
    // Long-press the app icon > "Snap a flyer" (UIApplicationShortcutItems in
    // Info.plist), or open hernest://capture. Both tell the web app to open
    // the Fridge Door's capture screen. iOS calls this for a cold launch too
    // (after didFinishLaunching), so one handler covers both.
    func application(_ application: UIApplication, performActionFor shortcutItem: UIApplicationShortcutItem, completionHandler: @escaping (Bool) -> Void) {
        let isCapture = shortcutItem.type.hasSuffix(".capture")
        if isCapture { openCapture() }
        completionHandler(isCapture)
    }

    // Leaves a note on `window` (read by the web app when it has loaded, see
    // src/modules/capture/openFridge.ts) and fires an event (for when it is
    // already open). On a cold launch the page isn't there yet, so this waits
    // for it, checking a few times a second for up to about 15 seconds.
    private func openCapture(askedAt: Date = Date(), attempt: Int = 0) {
        guard let bridgeVC = window?.rootViewController as? CAPBridgeViewController,
              let webView = bridgeVC.webView,
              !webView.isLoading,
              webView.url != nil else {
            if attempt < 50 {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in
                    self?.openCapture(askedAt: askedAt, attempt: attempt + 1)
                }
            }
            return
        }
        let at = Int(askedAt.timeIntervalSince1970 * 1000)
        let js = "window.__hnQuickAction={type:'capture',at:\(at)};window.dispatchEvent(new Event('hernest:quickaction'));"
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    // MARK: - Share > HerNest
    //
    // The share extension (HerNestShare) leaves what was shared in a folder
    // and opens hernest://capture?shared=1. The web app collects the items
    // through SharedInboxPlugin; this only tells it to look. If the page
    // isn't loaded yet there is nothing to do: it looks by itself when it
    // starts (src/modules/capture/sharedInbox.ts).
    private func announceShared() {
        guard let bridgeVC = window?.rootViewController as? CAPBridgeViewController,
              let webView = bridgeVC.webView,
              !webView.isLoading,
              webView.url != nil else { return }
        webView.evaluateJavaScript("window.dispatchEvent(new Event('hernest:shared'));", completionHandler: nil)
    }

    func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
        if url.scheme == "hernest", url.host == "capture" {
            let shared = URLComponents(url: url, resolvingAgainstBaseURL: false)?
                .queryItems?.contains { $0.name == "shared" && $0.value == "1" } ?? false
            if shared { announceShared() } else { openCapture() }
            return true
        }
        // Called when the app was launched with a url. Feel free to add additional processing here,
        // but if you want the App API to support tracking app url opens, make sure to keep this call
        return ApplicationDelegateProxy.shared.application(app, open: url, options: options)
    }

    func application(_ application: UIApplication, continue userActivity: NSUserActivity, restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void) -> Bool {
        // Called when the app was launched with an activity, including Universal Links.
        // Feel free to add additional processing here, but if you want the App API to support
        // tracking app url opens, make sure to keep this call
        return ApplicationDelegateProxy.shared.application(application, continue: userActivity, restorationHandler: restorationHandler)
    }

}
