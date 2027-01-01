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
                    if signedIn && ProcessInfo.processInfo.environment["JM_NATIVE_PROVIDER"] == "1" {
                        guard CommandLine.arguments.count > 2 else { exit(21) }
                        try await exerciseProvider(view, CommandLine.arguments[2])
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

    @MainActor static func exerciseProvider(_ view: WKWebView, _ base: String) async throws {
        func wait(_ expression: String) async throws {
            for _ in 0..<100 {
                if try await view.evaluateJavaScript(expression) as? Bool == true { return }
                try await Task.sleep(for: .milliseconds(150))
            }
            FileHandle.standardError.write(Data("WebView did not reach: \(expression)\n".utf8))
            exit(22)
        }
        func quoted(_ text: String) throws -> String {
            String(data: try JSONEncoder().encode(text), encoding: .utf8)!
        }
        try await wait("!!document.querySelector('button[aria-label=Options]')")
        _ = try await view.evaluateJavaScript("document.querySelector('button[aria-label=Options]').click()")
        try await wait("!!Array.from(document.querySelectorAll('button')).find(b=>b.innerText.trim()==='Models')")
        _ = try await view.evaluateJavaScript("Array.from(document.querySelectorAll('button')).find(b=>b.innerText.trim()==='Models').click()")
        try await wait("!!document.querySelector('jm-provider form')")

        func submit(_ endpoint: String, _ key: String, testing: Bool) async throws {
            let address = try quoted(endpoint), credential = try quoted(key)
            guard try await view.evaluateJavaScript("""
              (() => {
                const form = document.querySelector('jm-provider form')
                const set = (name, value) => {
                  const input = form.querySelector(`input[name=${name}]`)
                  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value)
                  input.dispatchEvent(new Event('input', {bubbles:true}))
                }
                set('endpoint', \(address)); set('credential', \(credential))
                return true
              })()
            """) as? Bool == true else { exit(24) }
            try await wait("!document.querySelector('jm-provider form button').disabled")
            _ = try await view.evaluateJavaScript("document.querySelector('jm-provider form button').click()")
            if testing {
                try await wait("document.querySelector('jm-provider form button').innerText.includes('Testing')")
            }
        }

        try await submit(base + "/stall", "native-stalled", testing: true)
        try await wait("document.body.innerText.includes('Model provider took too long to respond')")
        try await wait("!document.querySelector('jm-provider form button').disabled")
        try await submit(base + "/v1", "native-rejected", testing: false)
        try await wait("document.body.innerText.includes('Provider rejected the API key')")
        try await wait("!document.querySelector('jm-provider form button').disabled")
        try await submit(base + "/v1", "native-valid", testing: false)
        try await wait("document.body.innerText.includes('native-test-model')")
        print("WebKit provider timeout, rejected key and retry recovered")
        fflush(stdout)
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
