import UIKit
import Capacitor

// The app's one screen (the web view), plus HerNest's own small native
// plugins. Main.storyboard points here.
class MainViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(SharedInboxPlugin())
    }
}
