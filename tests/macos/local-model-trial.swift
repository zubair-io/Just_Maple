#if os(macOS)
import CryptoKit
import Foundation
import Security

@main struct LocalModelTrial {
    static func main() async throws {
        guard CommandLine.arguments.count == 3,
              let home = URL(string: CommandLine.arguments[1]),
              let endpoint = URL(string: CommandLine.arguments[2]) else { throw URLError(.badURL) }
        guard MacAgentDevice.localModelURL("http://192.168.0.21:11434/v1") != nil,
              MacAgentDevice.localModelURL("http://10.0.0.7:11434/v1") != nil,
              MacAgentDevice.localModelURL("http://8.8.8.8:11434/v1") == nil,
              MacAgentDevice.localModelURL("http://192.168.0.21:11434/anything") == nil,
              MacAgentDevice.localModelURL("http://user@127.0.0.1:11434/v1") == nil
        else { throw URLError(.badURL) }
        let key = P256.Signing.PrivateKey()
        let identity = AgentIdentity(device: UUID().uuidString.lowercased(), key: key.rawRepresentation)
        let service = (Bundle.main.bundleIdentifier ?? "app.justmaple.blackmaple") + ".agent-device"
        let account = home.absoluteString
        let setting = "local-model-" + account
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                    kSecAttrService as String: service,
                                    kSecAttrAccount as String: account]
        var insert = query
        insert[kSecValueData as String] = try JSONEncoder().encode(identity)
        insert[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        guard SecItemAdd(insert as CFDictionary, nil) == errSecSuccess else {
            throw URLError(.cannotWriteToFile)
        }
        UserDefaults.standard.set(endpoint.absoluteString, forKey: setting)
        defer {
            SecItemDelete(query as CFDictionary)
            UserDefaults.standard.removeObject(forKey: setting)
        }

        var registration = URLRequest(url: home.appendingPathComponent("trial/register"))
        registration.httpMethod = "POST"
        registration.setValue("application/json", forHTTPHeaderField: "Content-Type")
        registration.httpBody = try JSONSerialization.data(withJSONObject: [
            "device": identity.device,
            "publicKey": key.publicKey.derRepresentation.base64EncodedString(),
        ])
        let (_, response) = try await URLSession.shared.data(for: registration)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else {
            throw URLError(.badServerResponse)
        }

        let agent = MacAgentDevice(home: home)
        guard agent.connected && !agent.keyUnavailable else { throw URLError(.userAuthenticationRequired) }
        try await agent.configureModel(endpoint.absoluteString)
        agent.start()
        defer { agent.stop() }
        let deadline = Date().addingTimeInterval(100)
        while Date() < deadline {
            try await Task.sleep(for: .seconds(1))
            let (data, status) = try await URLSession.shared.data(from: home.appendingPathComponent("trial/status"))
            guard (status as? HTTPURLResponse)?.statusCode == 200 else {
                throw URLError(.badServerResponse)
            }
            guard let value = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                throw URLError(.badServerResponse)
            }
            if value["done"] as? Bool == true {
                print("Native Mac model claim and completion succeeded")
                return
            }
            if value["failed"] as? Bool == true { throw URLError(.badServerResponse) }
        }
        throw URLError(.timedOut)
    }
}
#endif
