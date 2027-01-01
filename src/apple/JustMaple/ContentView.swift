import SwiftUI
import WebKit

struct ContentView: View {
    @State private var unavailable = false
    @State private var attempt = 0

    var body: some View {
        ZStack {
            MapleWebView(unavailable: $unavailable)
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
        #if os(macOS)
        .frame(minWidth: 640, minHeight: 480)
        #endif
    }
}

private struct MapleWebView {
    @Binding var unavailable: Bool

    func makeCoordinator() -> Coordinator {
        Coordinator(unavailable: $unavailable)
    }

    @MainActor
    func makeWebView(_ coordinator: Coordinator) -> WKWebView {
        let configuration = WKWebViewConfiguration()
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
        let home: URL?
        let unavailable: Binding<Bool>

        init(unavailable: Binding<Bool>) {
            self.unavailable = unavailable
            let address = ProcessInfo.processInfo.environment["JM_ORIGIN"] ?? "http://localhost:4381"
            let url = URL(string: address)
            home = url?.scheme == "https" || address == "http://localhost:4381" ? url : nil
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard let url = action.request.url, let home, url.host == home.host,
                  url.scheme == home.scheme, url.port == home.port, url.user == nil, url.password == nil else {
                decisionHandler(.cancel)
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
