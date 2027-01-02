#if os(macOS)
import Foundation
import Darwin

enum MacCodeSource {
    nonisolated private static func gitValue(_ folder: String, _ arguments: [String]) -> String? {
        let command = Process()
        command.executableURL = URL(fileURLWithPath: "/usr/bin/git")
        command.arguments = ["-C", folder] + arguments
        command.environment = ["HOME": "/tmp", "PATH": "/usr/bin:/bin",
                               "GIT_CONFIG_NOSYSTEM": "1",
                               "GIT_CONFIG_GLOBAL": "/dev/null",
                               "GIT_TERMINAL_PROMPT": "0"]
        let output = Pipe()
        command.standardOutput = output
        command.standardError = FileHandle.nullDevice
        do {
            try command.run()
            var data = Data()
            while true {
                let part = output.fileHandleForReading.readData(ofLength: 2049 - data.count)
                if part.isEmpty { break }
                data.append(part)
                if data.count > 2048 { command.terminate(); command.waitUntilExit(); return nil }
            }
            command.waitUntilExit()
            guard command.terminationStatus == 0 else { return nil }
            return String(data: data, encoding: .utf8)?
                .trimmingCharacters(in: .whitespacesAndNewlines)
        } catch { return nil }
    }

    nonisolated static func githubRepository(_ remote: String) -> String? {
        let prefixes = ["https://github.com/", "git@github.com:", "ssh://git@github.com/"]
        guard let prefix = prefixes.first(where: remote.hasPrefix) else { return nil }
        var name = String(remote.dropFirst(prefix.count))
        if name.hasSuffix(".git") { name.removeLast(4) }
        let parts = name.split(separator: "/", omittingEmptySubsequences: false)
        guard parts.count == 2,
              parts[0].range(of: #"^[a-zA-Z0-9][a-zA-Z0-9-]*$"#,
                             options: .regularExpression) != nil,
              parts[1].range(of: #"^[a-zA-Z0-9_.-]+$"#,
                             options: .regularExpression) != nil,
              parts[1] != ".", parts[1] != ".." else { return nil }
        return name
    }

    nonisolated static func inspect(_ chosen: URL) -> (root: String, repository: String)? {
        guard let pointer = realpath(chosen.path, nil) else { return nil }
        let root = String(cString: pointer)
        free(pointer)
        guard gitValue(root, ["rev-parse", "--show-toplevel"]) == root,
              let remote = gitValue(root, ["config", "--get", "remote.origin.url"]),
              let repository = githubRepository(remote) else { return nil }
        return (root, repository)
    }

    nonisolated static func head(_ root: String) -> String? {
        guard let value = gitValue(root, ["rev-parse", "--verify", "HEAD"]),
              value.range(of: #"^[0-9a-f]{40}$"#, options: .regularExpression) != nil
        else { return nil }
        return value
    }
}
#endif
