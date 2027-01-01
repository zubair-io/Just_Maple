import SwiftUI
import WebKit
import AuthenticationServices

struct ContentView: View {
    @State private var unavailable = false
    @State private var attempt = 0
    @State private var signInFailed = false

    var body: some View {
        ZStack {
            MapleWebView(unavailable: $unavailable, signInFailed: $signInFailed)
                .id(attempt)
            if unavailable {
                ContentUnavailableView {
                    Label("Just Maple is offline", systemImage: "network.slash")
                } description: {
                    Text("Start your Just Maple server and check the connection.")
                } actions: {
                    Button("Try again") {
                        unavailable = false
                        attempt += 1
                    }
                }
            }
        }
        .alert("Couldn’t sign in", isPresented: $signInFailed) {
            Button("OK", role: .cancel) {}
        } message: {
            Text("Check your home address and start a new passkey sign-in.")
        }
        #if os(macOS)
        .frame(minWidth: 640, minHeight: 480)
        #endif
    }
}

@MainActor private struct MapleWebView {
    @Binding var unavailable: Bool
    @Binding var signInFailed: Bool

    func makeCoordinator() -> Coordinator {
        Coordinator(unavailable: $unavailable, signInFailed: $signInFailed)
    }

    @MainActor
    func makeWebView(_ coordinator: Coordinator) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.applicationNameForUserAgent = "JustMapleNative"
        configuration.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = coordinator
        if let home = coordinator.home {
            view.load(URLRequest(url: home))
        } else {
            Task { @MainActor in unavailable = true }
        }
        return view
    }

    @MainActor final class Coordinator: NSObject, WKNavigationDelegate {
        private var browser: ASWebAuthenticationSession?
        private var timer: Task<Void, Never>?
        private final class Presenter: NSObject, ASWebAuthenticationPresentationContextProviding {
            let anchor: ASPresentationAnchor
            init(_ anchor: ASPresentationAnchor) { self.anchor = anchor }
            func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
                anchor
            }
        }
        private var presenter: Presenter?
        let signInFailed: Binding<Bool>

        private func signIn(_ view: WKWebView, home: URL) {
            guard browser == nil, let window = view.window else { return }
            presenter = Presenter(window)
            do {
                let exchange = try NativeExchange(home: home)
                let session = ASWebAuthenticationSession(url: try exchange.start(),
                    callbackURLScheme: NativeExchange.scheme) { [weak self, weak view] callback, error in
                    Task { @MainActor in
                        guard let self, let view else { return }
                        self.timer?.cancel()
                        defer { self.browser = nil; self.presenter = nil }
                        guard let callback, error == nil else { return }
                        do {
                            let cookie = try await exchange.redeem(callback)
                            await view.configuration.websiteDataStore.httpCookieStore.setCookie(cookie)
                            view.load(URLRequest(url: home))
                        } catch { self.signInFailed.wrappedValue = true }
                    }
                }
                browser = session
                session.presentationContextProvider = presenter
                session.prefersEphemeralWebBrowserSession = true
                guard session.start() else { throw URLError(.cannotConnectToHost) }
                timer = Task { [weak session] in
                    do { try await Task.sleep(for: .seconds(300)) } catch { return }
                    session?.cancel()
                }
            } catch {
                browser = nil
                presenter = nil
                signInFailed.wrappedValue = true
            }
        }

        let home: URL?
        let unavailable: Binding<Bool>

        init(unavailable: Binding<Bool>, signInFailed: Binding<Bool>) {
            self.signInFailed = signInFailed
            self.unavailable = unavailable
            #if DEBUG
            let fallback = "http://localhost:4381"
            #else
            let fallback = Bundle.main.object(forInfoDictionaryKey: "JMHome") as? String ?? ""
            #endif
            let address = ProcessInfo.processInfo.environment["JM_ORIGIN"] ?? fallback
            let url = URL(string: address)
            home = url.flatMap { try? NativeExchange(home: $0).home }
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard let url = action.request.url, let home, url.host == home.host,
                  url.scheme == home.scheme, url.port == home.port, url.user == nil, url.password == nil else {
                decisionHandler(.cancel)
                return
            }
            if url.path == "/native-signin" {
                decisionHandler(.cancel)
                if action.navigationType == .linkActivated && action.sourceFrame.isMainFrame {
                    signIn(webView, home: home)
                }
                return
            }
            decisionHandler(.allow)
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
                     withError error: Error) {
            if (error as NSError).code != NSURLErrorCancelled { unavailable.wrappedValue = true }
        }
    }
}

#if os(macOS)
extension MapleWebView: NSViewRepresentable {
    func makeNSView(context: Context) -> WKWebView { makeWebView(context.coordinator) }
    func updateNSView(_ view: WKWebView, context: Context) {}
}
#else
extension MapleWebView: UIViewRepresentable {
    func makeUIView(context: Context) -> WKWebView { makeWebView(context.coordinator) }
    func updateUIView(_ view: WKWebView, context: Context) {}
}
#endif
