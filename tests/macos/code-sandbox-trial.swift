#if os(macOS)
import Foundation

@main struct CodingSandboxTrial {
    static func git(_ root: URL, _ arguments: [String]) throws -> String {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/git")
        process.arguments = ["-C", root.path] + arguments
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = pipe
        try process.run()
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else {
            throw NSError(domain: "CodingSandboxTrial", code: 1)
        }
        return String(data: data, encoding: .utf8)!.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    static func main() throws {
        let home = FileManager.default.temporaryDirectory
            .appendingPathComponent("jm-code-trial-\(UUID().uuidString)", isDirectory: true)
        let source = home.appendingPathComponent("source", isDirectory: true)
        let base = home.appendingPathComponent("jobs", isDirectory: true)
        try FileManager.default.createDirectory(at: source, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: home) }
        _ = try git(source, ["init", "-q"])
        _ = try git(source, ["config", "user.name", "Fixture"])
        _ = try git(source, ["config", "user.email", "fixture@example.invalid"])
        let original = "The original checkout stays unchanged.\n"
        try original.write(to: source.appendingPathComponent("README.md"),
                           atomically: true, encoding: .utf8)
        _ = try git(source, ["add", "README.md"])
        _ = try git(source, ["commit", "-q", "-m", "Fixture"])
        _ = try git(source, ["remote", "add", "origin",
                             "https://github.com/zubair-io/Maple.git"])
        guard let canonical = MacCodeSource.inspect(source) else {
            throw NSError(domain: "CodingSandboxTrial", code: 5)
        }
        let job = UUID().uuidString
        let first = try MacCodeSandbox.prepare(root: canonical.root,
            repository: "zubair-io/Maple", job: job, generation: 2, base: base)
        let second = try MacCodeSandbox.prepare(root: canonical.root,
            repository: "zubair-io/Maple", job: job, generation: 2, base: base)
        guard first == second,
              try String(contentsOf: source.appendingPathComponent("README.md"),
                         encoding: .utf8) == original,
              try git(source, ["status", "--porcelain"]).isEmpty else {
            throw NSError(domain: "CodingSandboxTrial", code: 2)
        }
        do {
            _ = try MacCodeSandbox.prepare(root: canonical.root,
                repository: "another/Maple", job: UUID().uuidString,
                generation: 2, base: base)
            throw NSError(domain: "CodingSandboxTrial", code: 3)
        } catch MacCodeSandbox.Failure.source { }
        _ = try git(source, ["remote", "set-url", "origin",
                             "https://github.com/another/Maple.git"])
        do {
            _ = try MacCodeSandbox.prepare(root: canonical.root,
                repository: "zubair-io/Maple", job: UUID().uuidString,
                generation: 2, base: base)
            throw NSError(domain: "CodingSandboxTrial", code: 7)
        } catch MacCodeSandbox.Failure.source { }
        _ = try git(source, ["remote", "set-url", "origin",
                             "https://github.com/zubair-io/Maple.git"])
        do {
            _ = try MacCodeSandbox.prepare(root: canonical.root,
                repository: "zubair-io/Maple", job: UUID().uuidString,
                generation: 2, base: base, expectedImageID: "wrong")
            throw NSError(domain: "CodingSandboxTrial", code: 4)
        } catch MacCodeSandbox.Failure.image { }
        do {
            _ = try MacCodeSandbox.prepare(root: canonical.root,
                repository: "zubair-io/Maple", job: UUID().uuidString,
                generation: 2, base: base, imageName: "jm-unavailable-image:local")
            throw NSError(domain: "CodingSandboxTrial", code: 6)
        } catch MacCodeSandbox.Failure.image { }
        print("Mac sandbox prepared and reused one isolated worktree; source unchanged; wrong origin and image refused")
    }
}
#endif
