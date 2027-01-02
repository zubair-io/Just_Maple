#if os(macOS)
import Foundation

@main struct MacCodeSourceTrial {
    static func main() throws {
        func check(_ value: Bool, _ message: String) {
            if !value { fatalError(message) }
        }
        check(MacCodeSource.githubRepository("https://github.com/zubair-io/Maple.git") == "zubair-io/Maple",
              "HTTPS remote")
        check(MacCodeSource.githubRepository("git@github.com:zubair-io/Maple.git") == "zubair-io/Maple",
              "SSH remote")
        check(MacCodeSource.githubRepository("ssh://git@github.com/zubair-io/Maple") == "zubair-io/Maple",
              "SSH URL")
        for remote in ["https://token@github.com/zubair-io/Maple.git",
                       "https://github.com.evil.test/zubair-io/Maple",
                       "https://github.com/zubair-io/..",
                       "https://github.com/zubair-io/../Maple",
                       "https://github.com/zubair-io/Maple/other"] {
            check(MacCodeSource.githubRepository(remote) == nil, "Rejected unsafe remote")
        }
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        func git(_ arguments: [String]) throws {
            let command = Process()
            command.executableURL = URL(fileURLWithPath: "/usr/bin/git")
            command.arguments = ["-C", folder.path] + arguments
            command.standardOutput = FileHandle.nullDevice
            command.standardError = FileHandle.nullDevice
            try command.run()
            command.waitUntilExit()
            check(command.terminationStatus == 0, "Git setup")
        }
        try git(["init", "-q"])
        try git(["remote", "add", "origin", "https://github.com/zubair-io/Maple.git"])
        check(MacCodeSource.inspect(folder)?.repository == "zubair-io/Maple", "Exact root")
        let child = folder.appendingPathComponent("subfolder")
        try FileManager.default.createDirectory(at: child, withIntermediateDirectories: true)
        check(MacCodeSource.inspect(child) == nil, "Subfolder cannot widen to repository root")
        try git(["remote", "set-url", "origin", "https://token@github.com/zubair-io/Maple.git"])
        check(MacCodeSource.inspect(folder) == nil, "Credential-bearing remote is rejected")
        print("Mac folder and GitHub remote checks passed")
    }
}
#endif
