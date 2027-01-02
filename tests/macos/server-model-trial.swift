#if os(macOS)
import Foundation
import Security

@main struct ServerModelTrial {
    static func main() async throws {
        #if JM_HOSTED_TRIAL
        if CommandLine.arguments.count == 2 && CommandLine.arguments[1] == "--bundle-check" {
            guard let identifier = Bundle.main.bundleIdentifier,
                  identifier.hasPrefix("app.justmaple.hostedmodeltrial.") else {
                throw URLError(.userAuthenticationRequired)
            }
            print(identifier)
            return
        }
        #endif
        guard CommandLine.arguments.count == 5,
              let home = URL(string: CommandLine.arguments[1]),
              let endpoint = URL(string: CommandLine.arguments[2]) else {
            throw URLError(.badURL)
        }
        #if JM_HOSTED_TRIAL
        guard Bundle.main.bundleIdentifier?.hasPrefix("app.justmaple.hostedmodeltrial.") == true else {
            throw URLError(.userAuthenticationRequired)
        }
        #endif
        let identity = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[3]))
        let marker = CommandLine.arguments[4]
        let service = (Bundle.main.bundleIdentifier ?? "app.justmaple.blackmaple") + ".agent-device"
        let account = home.absoluteString
        let setting = "local-model-" + account
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                    kSecAttrService as String: service,
                                    kSecAttrAccount as String: account]
        var insert = query
        insert[kSecValueData as String] = identity
        insert[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        guard SecItemAdd(insert as CFDictionary, nil) == errSecSuccess else {
            throw URLError(.cannotWriteToFile)
        }
        defer {
            SecItemDelete(query as CFDictionary)
            UserDefaults.standard.removeObject(forKey: setting)
        }
        let agent = MacAgentDevice(home: home)
        guard agent.connected && !agent.keyUnavailable else {
            throw URLError(.userAuthenticationRequired)
        }
        try await agent.configureModel(endpoint.absoluteString)
        agent.start()
        defer { agent.stop() }
        let deadline = Date().addingTimeInterval(120)
        while Date() < deadline {
            if FileManager.default.fileExists(atPath: marker) {
                print("Production Mac device loop completed")
                return
            }
            try await Task.sleep(for: .milliseconds(250))
        }
        throw URLError(.timedOut)
    }
}
#endif
