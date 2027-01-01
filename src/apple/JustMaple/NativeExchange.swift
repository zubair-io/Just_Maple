import CryptoKit
import Foundation

private extension Data {
    var web: String {
        base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    nonisolated func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

// The verifier and signing key live only in this native attempt. Nothing is
// persisted to WebKit storage except the HttpOnly cookie on success.
final class NativeExchange {
    #if JM_PREVIEW
    static let scheme = "app.justmaple.blackmaple.preview"
    #else
    static let scheme = "app.justmaple.blackmaple"
    #endif

    static func configuredHome(bundle: String?, environment: String?) -> URL? {
        #if DEBUG
        let address = environment ?? (bundle?.isEmpty == false ? bundle : "http://localhost:4381")
        #else
        let address = bundle
        #endif
        guard let address, let url = URL(string: address), url.absoluteString == address else { return nil }
        return try? NativeExchange(home: url).home
    }

    static func permits(_ url: URL, home: URL) -> Bool {
        url.scheme == home.scheme && url.host == home.host && url.port == home.port &&
            url.user == nil && url.password == nil
    }

    static let callback = scheme + ":/session"
    private let key = P256.Signing.PrivateKey()
    private let verifier = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0).web }
    private let state = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0).web }
    let home: URL
    init(home: URL) throws {
        guard let host = home.host, !host.isEmpty, host == host.lowercased(),
              let scheme = home.scheme, home.user == nil, home.password == nil,
              home.query == nil, home.fragment == nil, home.path.isEmpty else { throw URLError(.badURL) }
        if let port = home.port {
            guard (1...65535).contains(port), port != (scheme == "https" ? 443 : 80) else {
                throw URLError(.badURL)
            }
        }
        let canonical = scheme + "://" + host + (home.port.map { ":\($0)" } ?? "")
        guard home.absoluteString == canonical else { throw URLError(.badURL) }
        #if DEBUG
        let local = home.scheme == "http" && home.host == "localhost"
        #else
        let local = false
        #endif
        guard local || home.scheme == "https" else { throw URLError(.badURL) }
        self.home = home
    }
    func start() throws -> URL {
        var url = URLComponents(url: home, resolvingAgainstBaseURL: false)
        let fields = [
            "state": state, "method": "S256", "key": key.publicKey.derRepresentation.web,
            "challenge": Data(SHA256.hash(data: Data(verifier.utf8))).web,
            "home": home.absoluteString, "callback": Self.callback
        ]
        url?.fragment = "native=" + (try JSONEncoder().encode(fields)).web
        guard let target = url?.url else { throw URLError(.badURL) }
        return target
    }
    func redeem(_ url: URL) async throws -> HTTPCookie {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              url.absoluteString.split(separator: "?").first == Substring(Self.callback),
              parts.fragment == nil, let items = parts.queryItems, items.count == 2,
              items.first(where: { $0.name == "state" })?.value == state,
              let code = items.first(where: { $0.name == "code" })?.value, code.count == 43
        else { throw URLError(.userAuthenticationRequired) }
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = 15
        let session = URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        func post(_ path: String, _ extra: [String: String]) async throws -> (Data, HTTPURLResponse) {
            try Task.checkCancellation()
            var request = URLRequest(url: home.appendingPathComponent("auth/" + path))
            request.httpMethod = "POST"
            request.setValue(home.absoluteString, forHTTPHeaderField: "Origin")
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(extra.merging(["code": code, "state": state]) { _, b in b })
            let (data, response) = try await session.data(for: request)
            guard let http = response as? HTTPURLResponse, http.statusCode == 200, http.url == request.url
            else { throw URLError(.badServerResponse) }
            return (data, http)
        }
        let (data, _) = try await post("nonce", [:])
        struct Challenge: Decodable { let nonce: String }
        let nonce = try JSONDecoder().decode(Challenge.self, from: data).nonce
        let signature = try key.signature(for: Data(nonce.utf8)).derRepresentation.web
        let (_, response) = try await post("redeem", ["signature": signature, "verifier": verifier])
        guard let header = response.value(forHTTPHeaderField: "Set-Cookie"),
              let cookie = HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": header], for: home).first,
              cookie.name == "jm", cookie.isHTTPOnly, cookie.path == "/", cookie.domain == home.host,
              cookie.isSecure || home.scheme == "http" else { throw URLError(.badServerResponse) }
        return cookie
    }
}
