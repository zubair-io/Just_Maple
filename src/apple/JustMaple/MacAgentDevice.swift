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
    private var workPolling: Task<Void, Never>?
    private var codePolling: Task<Void, Never>?
    private var modelReady = false
    private var modelURL: URL? {
        guard let raw = UserDefaults.standard.string(forKey: modelSetting) else { return nil }
        return Self.localModelURL(raw)
    }
    private var modelSetting: String { "local-model-" + home.absoluteString }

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

    private static func localHost(_ host: String) -> Bool {
        if host == "localhost" || host == "::1" || host == "[::1]" { return true }
        let pieces = host.split(separator: ".")
        guard pieces.count == 4 else { return false }
        let octets = pieces.compactMap { UInt8($0) }
        guard octets.count == 4, octets.map(String.init).joined(separator: ".") == host else { return false }
        return octets[0] == 10 || octets[0] == 127 ||
            (octets[0] == 172 && (16...31).contains(octets[1])) ||
            (octets[0] == 192 && octets[1] == 168) ||
            (octets[0] == 169 && octets[1] == 254)
    }

    static func localModelURL(_ raw: String) -> URL? {
        guard let url = URL(string: raw), url.scheme == "http",
              localHost(url.host ?? ""),
              url.port != nil, url.path == "/v1", url.user == nil,
              url.password == nil, url.query == nil, url.fragment == nil else { return nil }
        return url
    }

    var configuredModel: String {
        UserDefaults.standard.string(forKey: modelSetting) ?? "http://127.0.0.1:11434/v1"
    }

    func configureModel(_ address: String) async throws {
        guard let url = Self.localModelURL(address.trimmingCharacters(in: .whitespacesAndNewlines)) else {
            throw URLError(.badURL)
        }
        _ = try await localModels(at: url)
        UserDefaults.standard.set(url.absoluteString, forKey: modelSetting)
        modelReady = true
        try await pulse()
    }

    private func request(_ path: String, body: Data = Data()) async throws -> Data {
        guard let identity else { throw URLError(.userAuthenticationRequired) }
        let key = try P256.Signing.PrivateKey(rawRepresentation: identity.key)
        let time = String(Int64(Date().timeIntervalSince1970 * 1000))
        let nonce = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0).urlSafe }
        let digest = SHA256.hash(data: body).map { String(format: "%02x", $0) }.joined()
        let message = "JM-device-v1\n\(home.absoluteString)\nPOST\n\(path)\n\(time)\n\(nonce)\n\(digest)"
        let signature = try key.signature(for: Data(message.utf8)).derRepresentation.urlSafe
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = 12
        let session = URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        var request = URLRequest(url: home.appendingPathComponent(String(path.dropFirst())))
        request.httpMethod = "POST"
        request.httpBody = body
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(identity.device, forHTTPHeaderField: "X-JM-Device")
        request.setValue(time, forHTTPHeaderField: "X-JM-Time")
        request.setValue(nonce, forHTTPHeaderField: "X-JM-Nonce")
        request.setValue(signature, forHTTPHeaderField: "X-JM-Signature")
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse, http.url == request.url else {
            throw URLError(.badServerResponse)
        }
        if http.statusCode == 401 { clear(); throw URLError(.userAuthenticationRequired) }
        guard http.statusCode == 200 else { throw URLError(.badServerResponse) }
        guard data.count <= 1_048_576 else { throw URLError(.dataLengthExceedsMaximum) }
        return data
    }

    private func pulse() async throws {
        guard identity != nil else { return }
        let status = try JSONSerialization.data(withJSONObject: ["modelReady": modelReady])
        _ = try await request("/device/pulse", body: status)
    }

    private func local(_ path: String, at endpoint: URL, body: Data? = nil) async throws -> [String: Any] {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = body == nil ? 8 : 120
        let session = URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        var request = URLRequest(url: endpoint.appendingPathComponent(path))
        if let body {
            request.httpMethod = "POST"
            request.httpBody = body
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse, http.url == request.url,
              http.statusCode == 200, data.count <= 900_000,
              let result = try JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { throw URLError(.badServerResponse) }
        return result
    }

    private func localModels(at endpoint: URL) async throws -> [String: Any] {
        let result = try await local("models", at: endpoint)
        guard let entries = result["data"] as? [[String: Any]], !entries.isEmpty,
              entries.allSatisfy({ ($0["id"] as? String)?.isEmpty == false })
        else { throw URLError(.badServerResponse) }
        return result
    }

    private func workActive(_ body: Data) async throws -> Bool {
        let data = try await request("/device/check", body: body)
        guard let status = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let active = status["active"] as? Bool else { throw URLError(.badServerResponse) }
        return active
    }

    private func localStream(at endpoint: URL, body: Data, id: String,
                             lease: String) async throws -> [String: Any] {
        guard var payload = try JSONSerialization.jsonObject(with: body) as? [String: Any] else {
            throw URLError(.badServerResponse)
        }
        payload["stream"] = true
        payload["stream_options"] = ["include_usage": true]
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = 120
        let session = URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        var request = URLRequest(url: endpoint.appendingPathComponent("chat/completions"))
        request.httpMethod = "POST"
        request.httpBody = try JSONSerialization.data(withJSONObject: payload)
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let (bytes, response) = try await session.bytes(for: request)
        guard let http = response as? HTTPURLResponse, http.url == request.url,
              http.statusCode == 200 else { throw URLError(.badServerResponse) }
        var answer = ""
        var pending = ""
        var sequence = 0
        var finish: String?
        var usage: [String: Any] = [:]
        func flush(_ force: Bool) async throws {
            while pending.utf8.count >= 1024 || (force && !pending.isEmpty) {
                var chunk = ""
                for character in pending {
                    if chunk.utf8.count + String(character).utf8.count > 1024 { break }
                    chunk.append(character)
                }
                guard !chunk.isEmpty else { throw URLError(.dataLengthExceedsMaximum) }
                pending.removeFirst(chunk.count)
                let packet = try JSONSerialization.data(withJSONObject: [
                    "id": id, "lease": lease, "sequence": sequence, "text": chunk])
                _ = try await self.request("/device/chunk", body: packet)
                sequence += 1
            }
        }
        for try await line in bytes.lines {
            try Task.checkCancellation()
            guard line.hasPrefix("data:") else { continue }
            let data = line.dropFirst(5).trimmingCharacters(in: .whitespaces)
            if data == "[DONE]" { break }
            guard let message = try JSONSerialization.jsonObject(with: Data(data.utf8))
                    as? [String: Any], message["error"] == nil else {
                throw URLError(.badServerResponse)
            }
            if let value = message["usage"] as? [String: Any] { usage = value }
            guard let choice = (message["choices"] as? [[String: Any]])?.first else { continue }
            if let reason = choice["finish_reason"] as? String { finish = reason }
            if let delta = choice["delta"] as? [String: Any],
               let content = delta["content"] as? String {
                guard answer.utf8.count + content.utf8.count <= 65536 else {
                    throw URLError(.dataLengthExceedsMaximum)
                }
                answer += content
                pending += content
                try await flush(false)
            }
        }
        try await flush(true)
        guard finish == "stop", !answer.isEmpty else { throw URLError(.badServerResponse) }
        return ["choices": [["message": ["content": answer], "finish_reason": finish!]],
                "usage": usage]
    }

    private func checkedLocal(_ purpose: String, at endpoint: URL, body: Data?,
                              id: String, lease: String) async throws -> [String: Any] {
        let check = try JSONSerialization.data(withJSONObject: ["id": id, "lease": lease])
        guard try await workActive(check) else { throw URLError(.cancelled) }
        return try await withThrowingTaskGroup(of: [String: Any].self) { group in
            group.addTask {
                if purpose == "models" { return try await self.localModels(at: endpoint) }
                guard let body else { throw URLError(.badServerResponse) }
                return try await self.localStream(at: endpoint, body: body, id: id, lease: lease)
            }
            group.addTask {
                while true {
                    try await Task.sleep(for: .seconds(2))
                    guard await self.modelURL == endpoint else { throw URLError(.cancelled) }
                    guard try await self.workActive(check) else { throw URLError(.cancelled) }
                }
            }
            defer { group.cancelAll() }
            guard let result = try await group.next() else { throw URLError(.badServerResponse) }
            return result
        }
    }

    private func receiveWork() async throws {
        guard let endpoint = modelURL, modelReady else { return }
        let data = try await request("/device/next")
        guard let response = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let work = response["request"] as? [String: Any] else { return }
        guard let id = work["id"] as? String, let lease = work["lease"] as? String,
              let purpose = work["purpose"] as? String, let deadline = work["deadline"] as? Double,
              deadline > Date().timeIntervalSince1970 * 1000 else { return }
        var receipt: [String: Any] = ["id": id, "lease": lease]
        do {
            guard modelURL == endpoint else { throw URLError(.cancelled) }
            if purpose == "models" {
                receipt["result"] = try await checkedLocal(purpose, at: endpoint,
                    body: nil, id: id, lease: lease)
            } else if (purpose == "chat" || purpose == "code" || purpose == "code-review"),
                      let payload = work["payload"] as? String,
                      let model = work["model"] as? String,
                      let body = payload.data(using: .utf8), body.count <= 65_536,
                      let parsed = try JSONSerialization.jsonObject(with: body) as? [String: Any],
                      parsed["model"] as? String == model {
                receipt["result"] = try await checkedLocal(purpose, at: endpoint,
                    body: body, id: id, lease: lease)
            } else { throw URLError(.badServerResponse) }
            guard modelURL == endpoint else { throw URLError(.cancelled) }
        } catch {
            receipt["error"] = Date().timeIntervalSince1970 * 1000 >= deadline
                ? "Model request expired" : "Local model unavailable"
        }
        let body = try JSONSerialization.data(withJSONObject: receipt)
        _ = try await request("/device/receipt", body: body)
    }

    private func receiveCodingWork() async throws {
        guard identity != nil else { return }
        let data = try await request("/device/code-next")
        guard let response = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let job = response["request"] as? [String: Any] else {
            try await receiveCodingTool()
            return
        }
        guard let id = job["id"] as? String, let lease = job["lease"] as? String,
              let generation = job["generation"] as? Int,
              let root = job["root"] as? String,
              let repository = job["repository"] as? String,
              let deadline = job["deadline"] as? Double else {
            throw URLError(.badServerResponse)
        }
        let claim: [String: Any] = ["id": id, "generation": generation, "lease": lease]
        let check = try await request("/device/code-check",
                                      body: JSONSerialization.data(withJSONObject: claim))
        guard let status = try JSONSerialization.jsonObject(with: check) as? [String: Any],
              status["active"] as? Bool == true else { return }
        var receipt = claim
        do {
            guard deadline > Date().timeIntervalSince1970 * 1000 else {
                throw URLError(.timedOut)
            }
            let detail = try await Task.detached(priority: .utility) {
                try MacCodeSandbox.prepare(root: root, repository: repository,
                                           job: id, generation: generation)
            }.value
            receipt["outcome"] = "prepared"
            receipt["detail"] = detail
        } catch {
            receipt["outcome"] = "blocked"
            receipt["detail"] = (error as? MacCodeDependencies.Failure)?.errorDescription ??
                (error as? MacCodeSandbox.Failure)?.errorDescription ??
                "Isolated Mac preparation could not finish"
        }
        _ = try await request("/device/code-receipt",
                              body: JSONSerialization.data(withJSONObject: receipt))
    }

    private func receiveCodingTool() async throws {
        let data = try await request("/device/code-tool-next")
        guard let response = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let tool = response["request"] as? [String: Any] else { return }
        guard let id = tool["id"] as? String, let job = tool["job"] as? String,
              let generation = tool["generation"] as? Int,
              let lease = tool["lease"] as? String,
              let command = tool["command"] as? String,
              let root = tool["root"] as? String,
              let repository = tool["repository"] as? String,
              let input = tool["input"] as? [String: Any],
              let deadline = tool["deadline"] as? Double else {
            throw URLError(.badServerResponse)
        }
        let claim: [String: Any] = ["id": id, "generation": generation, "lease": lease]
        let check = try await request("/device/code-tool-check",
                                      body: JSONSerialization.data(withJSONObject: claim))
        guard let status = try JSONSerialization.jsonObject(with: check) as? [String: Any],
              status["active"] as? Bool == true else { return }
        var receipt = claim
        do {
            guard deadline > Date().timeIntervalSince1970 * 1000 else {
                throw URLError(.timedOut)
            }
            let detail: String
            if command == "list" {
                let path = input["path"] as? String ?? ""
                let after = input["after"] as? String ?? ""
                detail = try await Task.detached(priority: .utility) {
                    try MacCodeSandbox.listFiles(root: root, repository: repository,
                        job: job, generation: generation, path: path, after: after)
                }.value
                receipt["outcome"] = "success"
            } else if command == "search" {
                guard let query = input["query"] as? String else {
                    throw URLError(.badServerResponse)
                }
                detail = try await Task.detached(priority: .utility) {
                    try MacCodeSandbox.searchFiles(root: root, repository: repository,
                        job: job, generation: generation, query: query)
                }.value
                receipt["outcome"] = "success"
            } else if command == "verify" || command == "test" {
                detail = try await Task.detached(priority: .utility) {
                    try command == "test"
                        ? MacCodeSandbox.runTests(root: root, repository: repository,
                                                  job: job, generation: generation)
                        : MacCodeSandbox.verify(root: root, repository: repository,
                                                job: job, generation: generation)
                }.value
                let verified = detail.data(using: .utf8).flatMap {
                    try? JSONSerialization.jsonObject(with: $0) as? [String: Any]
                }
                receipt["outcome"] = verified?["check"] as? String == "passed"
                    ? "success" : "blocked"
            } else {
                guard let path = input["path"] as? String else {
                    throw URLError(.badServerResponse)
                }
                let old = input["old"] as? String
                let replacement = input["replacement"] as? String
                let text = input["text"] as? String
                detail = try await Task.detached(priority: .utility) {
                    try MacCodeSandbox.fileOperation(root: root, repository: repository,
                        job: job, generation: generation, command: command, path: path,
                        old: old, replacement: replacement, text: text)
                }.value
                receipt["outcome"] = "success"
            }
            receipt["detail"] = detail
        } catch {
            receipt["outcome"] = "blocked"
            receipt["detail"] = "Isolated coding check or file operation could not finish"
        }
        _ = try await request("/device/code-tool-receipt",
                              body: JSONSerialization.data(withJSONObject: receipt))
    }

    private func publicationActive(_ claim: [String: Any]) async throws -> Bool {
        let data = try await request("/device/code-publication-check",
            body: JSONSerialization.data(withJSONObject: claim))
        guard let status = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let active = status["active"] as? Bool else { throw URLError(.badServerResponse) }
        return active
    }

    private func receiveCodingPublication() async throws {
        guard identity != nil else { return }
        let data = try await request("/device/code-publication-next")
        guard let response = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let raw = response["request"], !(raw is NSNull) else { return }
        let encoded = try JSONSerialization.data(withJSONObject: raw)
        let publication = try JSONDecoder().decode(MacCodePublisher.Claim.self, from: encoded)
        let claim: [String: Any] = ["job": publication.job,
                                    "generation": publication.generation,
                                    "lease": publication.lease]
        guard try await publicationActive(claim) else { return }
        var receipt = claim
        do {
            let commit = try await Task.detached(priority: .utility) {
                try MacCodePublisher.prepareCommit(publication)
            }.value
            guard try await publicationActive(claim) else { return }
            try await Task.detached(priority: .utility) {
                try MacCodePublisher.push(publication, commit: commit)
            }.value
            guard try await publicationActive(claim) else { return }
            let url = try await Task.detached(priority: .utility) {
                try MacCodePublisher.createPull(publication, commit: commit)
            }.value
            guard try await publicationActive(claim) else { return }
            receipt["outcome"] = "published"
            receipt["url"] = url
            receipt["commit"] = commit
            receipt["diff_sha256"] = publication.snapshot.diff_sha256
            receipt["head"] = publication.approval.head
            receipt["base"] = publication.approval.base
        } catch {
            receipt["outcome"] = "blocked"
            receipt["detail"] = (error as? MacCodePublisher.Failure)?.errorDescription ??
                "PR publication could not finish on this Mac"
        }
        _ = try await request("/device/code-publication-receipt",
                              body: JSONSerialization.data(withJSONObject: receipt))
    }

    func offerRepository(root: String, repository: String, space: String,
                         epoch: Int) async throws {
        let body = try JSONSerialization.data(withJSONObject: [
            "key": UUID().uuidString.lowercased(), "space": space, "epoch": epoch,
            "root": root, "repository": repository])
        let result = try await request("/device/code-source", body: body)
        guard let receipt = try JSONSerialization.jsonObject(with: result) as? [String: Any],
              UUID(uuidString: receipt["id"] as? String ?? "") != nil,
              receipt["repository"] as? String == repository else {
            throw URLError(.badServerResponse)
        }
    }

    func start() {
        guard polling == nil else { return }
        polling = Task { [weak self] in
            while !Task.isCancelled {
                if let self, let endpoint = self.modelURL {
                    self.modelReady = (try? await self.localModels(at: endpoint)) != nil
                } else { self?.modelReady = false }
                do { try await self?.pulse() } catch { /* Retry while the Mac is available. */ }
                do { try await Task.sleep(for: .seconds(20)) } catch { break }
            }
        }
        workPolling = Task { [weak self] in
            while !Task.isCancelled {
                do { try await self?.receiveWork() } catch { /* Retry while connected. */ }
                do { try await Task.sleep(for: .seconds(1)) } catch { break }
            }
        }
        codePolling = Task { [weak self] in
            while !Task.isCancelled {
                do { try await self?.receiveCodingWork() }
                catch { /* The server owns the visible job state and retries. */ }
                do { try await self?.receiveCodingPublication() }
                catch { /* Publication remains visible and can be reclaimed. */ }
                do { try await Task.sleep(for: .seconds(2)) } catch { break }
            }
        }
    }

    func stop() {
        polling?.cancel()
        polling = nil
        workPolling?.cancel()
        workPolling = nil
        codePolling?.cancel()
        codePolling = nil
    }
}
#endif
