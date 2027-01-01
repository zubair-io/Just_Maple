import Foundation
import WebKit
import AppKit

// No session material leaves this process. The browser receives only the launch URL.
@main struct NativeTrial {
    @MainActor static func main() async throws {
        let home = URL(string: CommandLine.arguments[1])!
        let exchange = try NativeExchange(home: home)
        print(try exchange.start().absoluteString)
        fflush(stdout)
        guard let line = readLine(), let callback = URL(string: line) else { exit(2) }
        let cookie = try await exchange.redeem(callback)
        do {
            _ = try await exchange.redeem(callback)
            exit(3)
        } catch {}
        _ = NSApplication.shared
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.applicationNameForUserAgent = "JustMapleNative"
        let view = WKWebView(frame: NSRect(x: 0, y: 0, width: 1000, height: 800), configuration: config)
        await config.websiteDataStore.httpCookieStore.setCookie(cookie)
        func check(_ signedIn: Bool) async throws {
            let target = signedIn ? "Zubair’s Space" : "Sign in with a passkey"
            for _ in 0..<100 {
                try await Task.sleep(for: .milliseconds(150))
                let text = try? await view.evaluateJavaScript("document.body.innerText") as? String
                if text?.contains(target) == true {
                    let visible = try await view.evaluateJavaScript("document.cookie") as? String
                    guard visible == "" else { exit(5) }
                    print(signedIn ? "signed in" : "revoked")
                    fflush(stdout)
                    return
                }
            }
            exit(6)
        }
        view.load(URLRequest(url: home))
        try await check(true)
        guard readLine() == "check" else { exit(4) }
        view.reload()
        try await check(false)
    }
}
