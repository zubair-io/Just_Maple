#if os(macOS)
import Foundation
import Security

@main struct HostedCodingTrial {
    static func main() async throws {
        if CommandLine.arguments.count == 2 && CommandLine.arguments[1] == "--bundle-check" {
            guard let identifier = Bundle.main.bundleIdentifier,
                  identifier.hasPrefix("app.justmaple.hostedcodingtrial.") else {
                throw URLError(.userAuthenticationRequired)
            }
            print(identifier)
            return
        }
        guard CommandLine.arguments.count == 8,
              let home = URL(string: CommandLine.arguments[1]),
              let epoch = Int(CommandLine.arguments[7]),
              Bundle.main.bundleIdentifier?.hasPrefix("app.justmaple.hostedcodingtrial.") == true
        else { throw URLError(.badURL) }
        let identity = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[2]))
        let marker = CommandLine.arguments[3]
        let service = Bundle.main.bundleIdentifier! + ".agent-device"
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                    kSecAttrService as String: service,
                                    kSecAttrAccount as String: home.absoluteString]
        var insert = query
        insert[kSecValueData as String] = identity
        insert[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        guard SecItemAdd(insert as CFDictionary, nil) == errSecSuccess else {
            throw URLError(.cannotWriteToFile)
        }
        defer { SecItemDelete(query as CFDictionary) }
        let agent = MacAgentDevice(home: home)
        guard agent.connected && !agent.keyUnavailable else {
            throw URLError(.userAuthenticationRequired)
        }
        let autoCode = ProcessInfo.processInfo.environment["JM_TEST_AUTOCODE"] == "1"
        let localModelSetting = "local-model-" + home.absoluteString
        if autoCode {
            UserDefaults.standard.set("http://127.0.0.1:11434/v1", forKey: localModelSetting)
        }
        defer { if autoCode { UserDefaults.standard.removeObject(forKey: localModelSetting) } }
        agent.start()
        defer { agent.stop() }
        var offerEpoch = epoch
        if autoCode {
            let offerFile = marker + ".offer"
            let waitUntil = Date().addingTimeInterval(120)
            while !FileManager.default.fileExists(atPath: offerFile) && Date() < waitUntil {
                try await Task.sleep(for: .milliseconds(250))
            }
            let offered = try String(contentsOfFile: offerFile, encoding: .utf8)
            guard let current = Int(offered) else { throw URLError(.badServerResponse) }
            offerEpoch = current
        }
        try await agent.offerRepository(root: CommandLine.arguments[4],
            repository: CommandLine.arguments[5], space: CommandLine.arguments[6], epoch: offerEpoch)
        let deadline = Date().addingTimeInterval(autoCode ? 900 : 300)
        while Date() < deadline {
            if FileManager.default.fileExists(atPath: marker) {
                print("Production Mac coding device loop completed")
                return
            }
            try await Task.sleep(for: .milliseconds(250))
        }
        throw URLError(.timedOut)
    }
}
#endif
