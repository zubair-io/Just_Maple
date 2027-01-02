#if os(macOS)
import CryptoKit
import Foundation
import Security

private extension Data {
    var urlSafe: String {
        base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
}

struct AgentIdentity: Codable {
    let device: String
    let key: Data
}

@MainActor final class MacAgentDevice {
    private static let service = (Bundle.main.bundleIdentifier ?? "app.justmaple.blackmaple") + ".agent-device"
    private let home: URL
    private var identity: AgentIdentity?
    private(set) var keyUnavailable = false
    private var polling: Task<Void, Never>?

    init(home: URL) {
        self.home = home
        let stored = Self.read(home: home)
        identity = stored.identity
        keyUnavailable = stored.unavailable
    }

    private static func query(home: URL) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrAccount as String: home.absoluteString]
    }

    private static func read(home: URL) -> (identity: AgentIdentity?, unavailable: Bool) {
        var query = query(home: home)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound { return (nil, false) }
        guard status == errSecSuccess, let data = item as? Data,
              let value = try? JSONDecoder().decode(AgentIdentity.self, from: data)
        else { return (nil, true) }
        return (value, false)
    }

    private func save(_ value: AgentIdentity) throws {
        guard identity == nil && !keyUnavailable else { throw URLError(.cannotWriteToFile) }
        let data = try JSONEncoder().encode(value)
        var query = Self.query(home: home)
        query[kSecValueData as String] = data
        query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(query as CFDictionary, nil)
        guard status == errSecSuccess else { throw URLError(.cannotWriteToFile) }
        identity = value
    }

    private func clear() {
        let status = SecItemDelete(Self.query(home: home) as CFDictionary)
        if status == errSecSuccess || status == errSecItemNotFound { identity = nil }
        else { keyUnavailable = true }
    }

    var connected: Bool { identity != nil || keyUnavailable }

    struct Candidate {
        let home: URL
        let key = P256.Signing.PrivateKey()
        let state = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0).urlSafe }

        func start() throws -> URL {
            var parts = URLComponents(url: home, resolvingAgainstBaseURL: false)
            let fields = ["home": home.absoluteString,
                          "callback": NativeExchange.scheme + ":/device",
                          "state": state,
                          "publicKey": key.publicKey.derRepresentation.urlSafe,
                          "label": "This Mac"]
            parts?.fragment = "agent=" + (try JSONEncoder().encode(fields)).urlSafe
            guard let url = parts?.url else { throw URLError(.badURL) }
            return url
        }

        func finish(_ callback: URL) throws -> AgentIdentity {
            guard let parts = URLComponents(url: callback, resolvingAgainstBaseURL: false),
                  callback.absoluteString.split(separator: "?").first ==
                    Substring(NativeExchange.scheme + ":/device"),
                  parts.fragment == nil, let items = parts.queryItems, items.count == 2,
                  items.first(where: { $0.name == "state" })?.value == state,
                  let device = items.first(where: { $0.name == "device" })?.value,
                  UUID(uuidString: device) != nil else { throw URLError(.userAuthenticationRequired) }
            return AgentIdentity(device: device, key: key.rawRepresentation)
        }
    }

    func complete(_ callback: URL, candidate: Candidate) async throws {
        let value = try candidate.finish(callback)
        try save(value)
        do { try await pulse() }
        catch {
            // A lost first reply leaves a registered, retryable key on this Mac.
            throw error
        }
    }

    private func pulse() async throws {
        guard let identity else { return }
        let key = try P256.Signing.PrivateKey(rawRepresentation: identity.key)
        let time = String(Int64(Date().timeIntervalSince1970 * 1000))
        let nonce = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0).urlSafe }
        let digest = SHA256.hash(data: Data()).map { String(format: "%02x", $0) }.joined()
        let message = "JM-device-v1\n\(home.absoluteString)\nPOST\n/device/pulse\n\(time)\n\(nonce)\n\(digest)"
        let signature = try key.signature(for: Data(message.utf8)).derRepresentation.urlSafe
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = 12
        let session = URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        var request = URLRequest(url: home.appendingPathComponent("device/pulse"))
        request.httpMethod = "POST"
        request.setValue(identity.device, forHTTPHeaderField: "X-JM-Device")
        request.setValue(time, forHTTPHeaderField: "X-JM-Time")
        request.setValue(nonce, forHTTPHeaderField: "X-JM-Nonce")
        request.setValue(signature, forHTTPHeaderField: "X-JM-Signature")
        let (_, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse, http.url == request.url else {
            throw URLError(.badServerResponse)
        }
        if http.statusCode == 401 { clear(); throw URLError(.userAuthenticationRequired) }
        guard http.statusCode == 200 else { throw URLError(.badServerResponse) }
    }

    func start() {
        guard polling == nil else { return }
        polling = Task { [weak self] in
            while !Task.isCancelled {
                do { try await self?.pulse() } catch { /* Retry while the Mac is available. */ }
                do { try await Task.sleep(for: .seconds(20)) } catch { break }
            }
        }
    }

    func stop() {
        polling?.cancel()
        polling = nil
    }
}
#endif
