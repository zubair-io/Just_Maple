import Foundation
import WebKit
import AppKit
import UserNotifications

@MainActor final class TrialNotices: ReviewNotices {
    var allowed = false
    var shown = [String]()
    var removed = [String]()
    func permitted(request: Bool) async -> Bool { allowed }
    func show(_ identifier: String) async throws {
        let notice = MacNotices.notice(identifier)
        let c = notice.content
        guard c.title == "Just Maple needs your attention", c.body.isEmpty, c.subtitle.isEmpty,
              c.userInfo.isEmpty, c.attachments.isEmpty, notice.trigger == nil,
              UUID(uuidString: notice.identifier) != nil else { exit(15) }
        shown.append(identifier)
    }
    func remove(_ ids: [String]) { removed.append(contentsOf: ids) }
}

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
        config.applicationNameForUserAgent = "JustMapleNative JustMapleMac"
        let view = WKWebView(frame: NSRect(x: 0, y: 0, width: 1000, height: 800), configuration: config)
        await config.websiteDataStore.httpCookieStore.setCookie(cookie)
        let exerciseAlerts = ProcessInfo.processInfo.environment["JM_MAC_ALERTS"] == "1"
        let notices = TrialNotices()
        let alerts = MacReviewAlerts(view: view, home: home, notices: notices)
        func check(_ signedIn: Bool) async throws {
            let target = signedIn ? "Zubair’s Space" :
                "Open this address in your browser to create an account or sign in with a passkey."
            for _ in 0..<100 {
                try await Task.sleep(for: .milliseconds(150))
                let text = try? await view.evaluateJavaScript("document.body.innerText") as? String
                if text?.contains(target) == true {
                    if !signedIn && text?.contains("Zubair’s Space") == true { exit(7) }
                    let visible = try await view.evaluateJavaScript("document.cookie") as? String
                    guard visible == "" else { exit(5) }
                    if exerciseAlerts && signedIn {
                        try await exercise(view, alerts, notices)
                    }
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
        if exerciseAlerts {
            guard !(await alerts.open(notices.shown[0])) else { exit(16) }
            await alerts.poll()
            guard !alerts.enabled, notices.removed == notices.shown else { exit(17) }
        }
        view.reload()
        try await check(false)
    }

    @MainActor static func exercise(_ view: WKWebView, _ alerts: MacReviewAlerts,
                                    _ notices: TrialNotices) async throws {
        _ = try await view.evaluateJavaScript("document.querySelector('button[aria-label=Options]').click()")
        try await Task.sleep(for: .milliseconds(300))
        _ = try await view.evaluateJavaScript("""
          Array.from(document.querySelectorAll("button")).find(b=>b.innerText.trim()==="Signed-in devices").click()
        """)
        try await Task.sleep(for: .milliseconds(500))
        guard try await view.evaluateJavaScript(#"!!document.querySelector('a[href="/native-alerts"]')"#) as? Bool == true
        else { exit(18) }
        // An offscreen WebView can pause the transition on its transparent first frame.
        _ = try await view.evaluateJavaScript("document.getAnimations().forEach(a=>a.finish())")
        try await Task.sleep(for: .milliseconds(300))
        guard try await view.evaluateJavaScript("""
          (() => {
            const a = document.querySelector('a[href="/native-alerts"]')
            return a.checkVisibility({opacityProperty:true}) && a.getBoundingClientRect().height >= 44
          })()
        """) as? Bool == true else { exit(20) }
        let image = try await view.takeSnapshot(configuration: nil)
        guard let data = image.tiffRepresentation,
              let png = NSBitmapImageRep(data: data)?.representation(using: .png, properties: [:]) else { exit(19) }
        try png.write(to: URL(fileURLWithPath: ".local/evidence/mac-alerts.png"))
        guard try await !alerts.enable(), !alerts.enabled else { exit(10) }
        await alerts.poll()
        guard notices.shown.isEmpty else { exit(11) }
        notices.allowed = true
        guard try await alerts.enable() else { exit(12) }
        await alerts.poll()
        await alerts.poll()
        guard notices.shown.count == 1, await alerts.open(notices.shown[0]) else { exit(13) }
        for _ in 0..<50 {
            try await Task.sleep(for: .milliseconds(100))
            if try await view.evaluateJavaScript("document.querySelectorAll('.decision').length") as? Int == 1 {
                return
            }
        }
        exit(14)
    }
}
