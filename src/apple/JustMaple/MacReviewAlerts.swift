#if os(macOS)
import AppKit
import UserNotifications
import WebKit

@MainActor protocol ReviewNotices: AnyObject {
    func permitted(request: Bool) async -> Bool
    func show(_ identifier: String) async throws
    func remove(_ identifiers: [String])
}

@MainActor final class MacNotices: NSObject, ReviewNotices, UNUserNotificationCenterDelegate {
    static let shared = MacNotices()
    private let center = UNUserNotificationCenter.current()
    private let owners = NSMapTable<NSString, MacReviewAlerts>.strongToWeakObjects()

    func permitted(request: Bool) async -> Bool {
        if request { return (try? await center.requestAuthorization(options: [.alert])) == true }
        return await center.notificationSettings().authorizationStatus == .authorized
    }

    static func notice(_ identifier: String) -> UNNotificationRequest {
        let content = UNMutableNotificationContent()
        content.title = "Just Maple needs your attention"
        return UNNotificationRequest(identifier: identifier, content: content, trigger: nil)
    }

    func show(_ identifier: String) async throws { try await center.add(Self.notice(identifier)) }

    func remove(_ identifiers: [String]) {
        guard !identifiers.isEmpty else { return }
        identifiers.forEach { owners.removeObject(forKey: $0 as NSString) }
        center.removeDeliveredNotifications(withIdentifiers: identifiers)
    }

    func route(_ identifier: String, to owner: MacReviewAlerts) {
        owners.setObject(owner, forKey: identifier as NSString)
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
        willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .list]
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse) async {
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier else { return }
        let token = response.notification.request.identifier
        await open(token)
    }

    private func open(_ token: String) async {
        await owners.object(forKey: token as NSString)?.open(token)
    }
}

@MainActor final class MacReviewAlerts {
    private struct Result: Decodable {
        let enabled: Bool
        let active: [String]
        let due: [String]
    }
    private weak var view: WKWebView?
    private let home: URL
    private let notices: ReviewNotices
    private var timer: Task<Void, Never>?
    private var delivered = Set<String>()
    private var version = 0
    private(set) var enabled = false
    private var busy = false

    init(view: WKWebView, home: URL, notices: ReviewNotices) {
        self.view = view
        self.home = home
        self.notices = notices
    }

    // Only the current WebView's HttpOnly cookie can authorize this request.
    // Never pass it through JavaScript, shared cookie storage or a redirect.
    private func post(_ action: String, token: String? = nil) async throws -> Result {
        guard let view, let address = view.url, NativeExchange.permits(address, home: home)
        else { throw URLError(.userAuthenticationRequired) }
        let cookies = await view.configuration.websiteDataStore.httpCookieStore.allCookies()
        guard let cookie = cookies.first(where: {
            $0.name == "jm" && $0.domain == home.host && $0.path == "/" && $0.isHTTPOnly &&
                ($0.isSecure || home.scheme == "http")
        }) else { throw URLError(.userAuthenticationRequired) }
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = 10
        let session = URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        var request = URLRequest(url: home.appendingPathComponent("mac-alerts"))
        request.httpMethod = "POST"
        request.setValue(home.absoluteString, forHTTPHeaderField: "Origin")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("jm=" + cookie.value, forHTTPHeaderField: "Cookie")
        request.httpBody = try JSONEncoder().encode(["action": action, "token": token])
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse, http.url == request.url else { throw URLError(.badServerResponse) }
        if [401,403].contains(http.statusCode) { throw URLError(.userAuthenticationRequired) }
        guard http.statusCode == 200 else { throw URLError(.badServerResponse) }
        return try JSONDecoder().decode(Result.self, from: data)
    }

    func stop() {
        version += 1
        timer?.cancel()
        timer = nil
        enabled = false
        notices.remove(Array(delivered))
        delivered.removeAll()
    }

    func enable() async throws -> Bool {
        let start = version
        guard await notices.permitted(request: true), version == start else { return false }
        let reply = try await post("enable")
        guard reply.enabled, start == version else { return false }
        enabled = true
        return true
    }

    func disable() async {
        stop()
        _ = try? await post("disable")
    }

    func poll() async {
        guard enabled else { return }
        let start = version
        guard await notices.permitted(request: false) else { await disable(); return }
        do {
            let reply = try await post("poll")
            guard enabled, start == version else { return }
            guard reply.enabled else { stop(); return }
            let stale = delivered.subtracting(reply.active)
            notices.remove(Array(stale))
            delivered.subtract(stale)
            for token in reply.due where UUID(uuidString: token) != nil {
                guard enabled, start == version else { return }
                do { try await notices.show(token) } catch { continue }
                guard enabled, start == version else { notices.remove([token]); return }
                delivered.insert(token)
                (notices as? MacNotices)?.route(token, to: self)
            }
        } catch let error as URLError where error.code == .userAuthenticationRequired {
            if start == version { stop() }
        } catch {
            // The in-app decision remains authoritative during a disconnect.
        }
    }

    @discardableResult func open(_ token: String) async -> Bool {
        guard enabled, delivered.contains(token), let view,
              let status = try? await post("check", token: token), status.active.contains(token),
              enabled, delivered.contains(token), let address = view.url, NativeExchange.permits(address, home: home)
        else { return false }
        NSApp.activate(ignoringOtherApps: true)
        view.window?.makeKeyAndOrderFront(nil)
        // Only a navigation hint crosses this boundary. Angular refreshes
        // authoritative state and preserves local drafts before opening Work.
        return (try? await view.evaluateJavaScript("window.dispatchEvent(new Event('maple-review'))")) as? Bool == true
    }

    func configure() async {
        guard !busy, let window = view?.window else { return }
        busy = true
        defer { busy = false }
        let dialog = NSAlert()
        dialog.messageText = enabled ? "Turn off review alerts?" : "Turn on review alerts?"
        dialog.informativeText = "While this window is signed in, Just Maple can alert you when a review is ready and once in its final hour. The notification shows no review details."
        dialog.addButton(withTitle: enabled ? "Turn off" : "Turn on")
        dialog.addButton(withTitle: "Cancel")
        let previous = version
        guard await dialog.beginSheetModal(for: window) == .alertFirstButtonReturn, previous == version else { return }
        if enabled { await disable(); return }
        do {
            guard try await enable() else { throw URLError(.noPermissionsToReadFile) }
            timer = Task { [weak self] in
                while !Task.isCancelled && self != nil {
                    await self?.poll()
                    do { try await Task.sleep(for: .seconds(15)) } catch { return }
                }
            }
        } catch {
            let notice = NSAlert()
            notice.messageText = "Review alerts are off"
            notice.informativeText = "Check your connection and notification settings. Deadlines remain in Work."
            _ = await notice.beginSheetModal(for: window)
        }
    }
}
#endif
