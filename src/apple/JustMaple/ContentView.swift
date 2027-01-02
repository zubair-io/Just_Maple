import SwiftUI
import WebKit
import AuthenticationServices
#if os(macOS)
import AppKit
#endif

struct ContentView: View {
    @State private var unavailable = false
    @State private var attempt = 0
    @State private var signInFailed = false
    @State private var agentError = ""

    var body: some View {
        ZStack {
            MapleWebView(unavailable: $unavailable, signInFailed: $signInFailed,
                agentError: $agentError)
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
        .alert("Mac connection", isPresented: Binding(get: { !agentError.isEmpty },
            set: { if !$0 { agentError = "" } })) {
            Button("OK", role: .cancel) { agentError = "" }
        } message: {
            Text(agentError)
        }
        #if os(macOS)
        .frame(minWidth: 640, minHeight: 480)
        #endif
    }
}

@MainActor private struct MapleWebView {
    @Binding var unavailable: Bool
    @Binding var signInFailed: Bool
    @Binding var agentError: String

    func makeCoordinator() -> Coordinator {
        Coordinator(unavailable: $unavailable, signInFailed: $signInFailed, agentError: $agentError)
    }

    @MainActor
    func makeWebView(_ coordinator: Coordinator) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        #if os(macOS)
        configuration.applicationNameForUserAgent = "JustMapleNative JustMapleMac"
        #else
        configuration.applicationNameForUserAgent = "JustMapleNative"
        #endif
        configuration.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = coordinator
        if let home = coordinator.home {
            #if os(macOS)
            coordinator.alerts = MacReviewAlerts(view: view, home: home, notices: MacNotices.shared)
            coordinator.agent = MacAgentDevice(home: home)
            coordinator.agent?.start()
            #endif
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
        let agentError: Binding<String>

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

        #if os(macOS)
        var alerts: MacReviewAlerts?
        var agent: MacAgentDevice?

        private func connectAgent(_ view: WKWebView, home: URL) {
            guard browser == nil, let window = view.window else { return }
            guard agent?.connected == false else {
                agentError.wrappedValue = agent?.keyUnavailable == true
                    ? "Could not read this Mac’s saved device key. Unlock Keychain, then reopen the app."
                    : "This Mac already has a device key for this home. Disconnect it in Signed-in devices before connecting again."
                return
            }
            presenter = Presenter(window)
            do {
                let candidate = MacAgentDevice.Candidate(home: home)
                let session = ASWebAuthenticationSession(url: try candidate.start(),
                    callbackURLScheme: NativeExchange.scheme) { [weak self, weak view] callback, error in
                    Task { @MainActor in
                        guard let self, let view else { return }
                        self.timer?.cancel()
                        defer { self.browser = nil; self.presenter = nil }
                        guard let callback, error == nil else { return }
                        do {
                            try await self.agent?.complete(callback, candidate: candidate)
                            view.reload()
                        } catch {
                            self.agentError.wrappedValue = "Registration could not be verified. Check Connected agent devices in your browser."
                        }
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
                agentError.wrappedValue = "Could not start device registration. Try again."
            }
        }

        private func configureModel(_ view: WKWebView) {
            guard let agent else {
                agentError.wrappedValue = "The Mac model connection is unavailable. Reopen the app and try again."
                return
            }
            let prompt = NSAlert()
            prompt.messageText = "Use a model on this Mac"
            prompt.informativeText = "Enter a local OpenAI-compatible URL on this Mac or your private network. Just Maple sends authorized requests to this app while it is open."
            prompt.addButton(withTitle: "Test and use")
            prompt.addButton(withTitle: "Cancel")
            let field = NSTextField(string: agent.configuredModel)
            field.placeholderString = "http://127.0.0.1:11434/v1"
            field.frame = NSRect(x: 0, y: 0, width: 380, height: 28)
            prompt.accessoryView = field
            guard prompt.runModal() == .alertFirstButtonReturn else { return }
            let address = field.stringValue
            Task {
                do {
                    try await agent.configureModel(address)
                    view.reload()
                } catch {
                    agentError.wrappedValue = "Could not reach models at that local address. Check the model app and URL, then try again."
                }
            }
        }

        private func offerRepository(_ view: WKWebView, space: String, epoch: Int) {
            guard let agent, agent.connected, !agent.keyUnavailable else {
                agentError.wrappedValue = "Connect this Mac before offering a repository."
                return
            }
            let picker = NSOpenPanel()
            picker.message = "Choose the Git repository this Mac may use for this Space"
            picker.canChooseFiles = false
            picker.canChooseDirectories = true
            picker.allowsMultipleSelection = false
            guard picker.runModal() == .OK, let chosen = picker.url else { return }
            guard let source = MacCodeSource.inspect(chosen) else {
                agentError.wrappedValue = "Choose the root of a GitHub repository with an origin remote."
                return
            }
            let confirm = NSAlert()
            confirm.messageText = "Offer \(source.repository) to this Space?"
            confirm.informativeText = "Just Maple will record this exact folder and repository. No code runs from this step."
            confirm.addButton(withTitle: "Offer repository")
            confirm.addButton(withTitle: "Cancel")
            guard confirm.runModal() == .alertFirstButtonReturn else { return }
            Task {
                do {
                    try await agent.offerRepository(root: source.root, repository: source.repository,
                                                    space: space, epoch: epoch)
                    view.reload()
                } catch {
                    agentError.wrappedValue = "Could not offer this repository. Check Space coding access and device registration."
                }
            }
        }
        #endif
        let home: URL?
        let unavailable: Binding<Bool>

        init(unavailable: Binding<Bool>, signInFailed: Binding<Bool>, agentError: Binding<String>) {
            self.signInFailed = signInFailed
            self.agentError = agentError
            self.unavailable = unavailable
            home = NativeExchange.configuredHome(
                bundle: Bundle.main.object(forInfoDictionaryKey: "JMHome") as? String,
                environment: ProcessInfo.processInfo.environment["JM_ORIGIN"]
            )
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard let url = action.request.url, let home, NativeExchange.permits(url, home: home) else {
                decisionHandler(.cancel)
                return
            }
            #if os(macOS)
            if url.path == "/native-agent" {
                decisionHandler(.cancel)
                if action.navigationType == .linkActivated && action.sourceFrame.isMainFrame &&
                    action.targetFrame?.isMainFrame == true {
                    connectAgent(webView, home: home)
                }
                return
            }
            if url.path == "/native-model" {
                decisionHandler(.cancel)
                if action.navigationType == .linkActivated && action.sourceFrame.isMainFrame &&
                    action.targetFrame?.isMainFrame == true {
                    configureModel(webView)
                }
                return
            }
            if url.path == "/native-code" {
                decisionHandler(.cancel)
                let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems
                if action.navigationType == .linkActivated && action.sourceFrame.isMainFrame &&
                    action.targetFrame?.isMainFrame == true,
                   let space = query?.first(where: { $0.name == "space" })?.value,
                   UUID(uuidString: space) != nil,
                   let value = query?.first(where: { $0.name == "epoch" })?.value,
                   let epoch = Int(value), epoch > 0 {
                    offerRepository(webView, space: space, epoch: epoch)
                }
                return
            }
            if url.path == "/native-alerts" {
                decisionHandler(.cancel)
                if action.navigationType == .linkActivated && action.sourceFrame.isMainFrame &&
                    action.targetFrame?.isMainFrame == true {
                    Task { await alerts?.configure() }
                }
                return
            }
            #endif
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
    static func dismantleNSView(_ view: WKWebView, coordinator: Coordinator) {
        coordinator.alerts?.stop()
        coordinator.agent?.stop()
    }
    func updateNSView(_ view: WKWebView, context: Context) {}
}
#else
extension MapleWebView: UIViewRepresentable {
    func makeUIView(context: Context) -> WKWebView { makeWebView(context.coordinator) }
    func updateUIView(_ view: WKWebView, context: Context) {}
}
#endif
