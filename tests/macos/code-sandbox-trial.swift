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
        let historical = source.appendingPathComponent("older-private-note.txt")
        try "Only in earlier history\n".write(to: historical,
            atomically: true, encoding: .utf8)
        _ = try git(source, ["add", "older-private-note.txt"])
        _ = try git(source, ["commit", "-q", "-m", "Earlier history"])
        try FileManager.default.removeItem(at: historical)
        let original = "The original checkout stays unchanged.\n"
        try original.write(to: source.appendingPathComponent("README.md"),
                           atomically: true, encoding: .utf8)
        try #"{"name":"fixture","version":"1.0.0"}"#.write(
            to: source.appendingPathComponent("package.json"),
            atomically: true, encoding: .utf8)
        try #"{"name":"fixture","version":"1.0.0","lockfileVersion":3,"packages":{"":{"name":"fixture","version":"1.0.0"}}}"#.write(
            to: source.appendingPathComponent("package-lock.json"),
            atomically: true, encoding: .utf8)
        try "plugins/ignored/\n".write(to: source.appendingPathComponent(".gitignore"),
            atomically: true, encoding: .utf8)
        try FileManager.default.createDirectory(at: source.appendingPathComponent("src"),
            withIntermediateDirectories: true)
        try "export const ready = true\n".write(
            to: source.appendingPathComponent("src/view.ts"), atomically: true, encoding: .utf8)
        for index in 0..<52 {
            try "export const item = \(index)\n".write(
                to: source.appendingPathComponent(String(format: "src/file-%02d.ts", index)),
                atomically: true, encoding: .utf8)
        }
        try "synthetic secret fixture\n".write(
            to: source.appendingPathComponent(".env.local"), atomically: true, encoding: .utf8)
        try FileManager.default.createSymbolicLink(
            atPath: source.appendingPathComponent("src/linked.txt").path,
            withDestinationPath: "../README.md")
        let fixture = """
        import { test, expect } from 'bun:test'
        import { existsSync, readFileSync } from 'node:fs'
        test('isolated edit has the expected content', () => {
          expect(readFileSync('README.md', 'utf8')).toBe('An isolated edit stays in the worktree.')
        })
        test('a new plugin manifest is included in the isolated worktree', () => {
          expect(JSON.parse(readFileSync('plugins/demo/manifest.json', 'utf8')).id).toBe('demo')
        })
        test('tests cannot read untracked files from the original checkout', () => {
          expect(existsSync('/source/.env.local')).toBe(false)
        })
        test('the offline dependency mount is read only', () => {
          expect(existsSync('node_modules')).toBe(true)
          expect(() => require('node:fs').writeFileSync('node_modules/escape', 'unsafe')).toThrow()
        })
        """
        try fixture.write(to: source.appendingPathComponent("README.test.ts"),
                          atomically: true, encoding: .utf8)
        _ = try git(source, ["add", "README.md", "README.test.ts", "src", ".env.local",
                              ".gitignore", "package.json", "package-lock.json"])
        _ = try git(source, ["add", "-u"])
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
        let isolatedGit = base.appendingPathComponent("\(job.lowercased())-2/source.git")
        guard try git(source, ["rev-list", "--count", "--all"]) == "2",
              try git(isolatedGit, ["rev-list", "--count", "--all"]) == "1" else {
            throw NSError(domain: "CodingSandboxTrial", code: 31)
        }
        let rootListing = try MacCodeSandbox.listFiles(root: canonical.root,
            repository: "zubair-io/Maple", job: job, generation: 2, base: base)
        let searched = try MacCodeSandbox.searchFiles(root: canonical.root,
            repository: "zubair-io/Maple", job: job, generation: 2,
            query: "ready = true", base: base)
        let searchPaths = (try JSONSerialization.jsonObject(with: Data(searched.utf8))
            as? [String: Any])?["paths"] as? [String]
        guard searchPaths == ["src/view.ts"] else {
            throw NSError(domain: "CodingSandboxTrial", code: 32)
        }
        let rootItems = (try JSONSerialization.jsonObject(with: Data(rootListing.utf8))
            as? [String: Any])?["entries"] as? [[String: String]] ?? []
        guard Set(rootItems.compactMap { $0["name"] }) ==
                Set([".gitignore", "README.md", "README.test.ts", "src",
                     "package.json", "package-lock.json"]) else {
            throw NSError(domain: "CodingSandboxTrial", code: 18)
        }
        let sourceListing = try MacCodeSandbox.listFiles(root: canonical.root,
            repository: "zubair-io/Maple", job: job, generation: 2,
            path: "src", base: base)
        let sourceItems = (try JSONSerialization.jsonObject(with: Data(sourceListing.utf8))
            as? [String: Any])?["entries"] as? [[String: String]] ?? []
        let firstPage = try JSONSerialization.jsonObject(with: Data(sourceListing.utf8))
            as? [String: Any]
        guard sourceItems.count == 50,
              sourceItems.first?["name"] == "file-00.ts",
              sourceItems.last?["name"] == "file-49.ts",
              firstPage?["truncated"] as? Bool == true else {
            throw NSError(domain: "CodingSandboxTrial", code: 19)
        }
        let nextListing = try MacCodeSandbox.listFiles(root: canonical.root,
            repository: "zubair-io/Maple", job: job, generation: 2,
            path: "src", after: "file-49.ts", base: base)
        let nextPage = try JSONSerialization.jsonObject(with: Data(nextListing.utf8))
            as? [String: Any]
        let nextItems = nextPage?["entries"] as? [[String: String]] ?? []
        guard nextItems.compactMap({ $0["name"] }) ==
                ["file-50.ts", "file-51.ts", "view.ts"],
              nextPage?["truncated"] as? Bool == false else {
            throw NSError(domain: "CodingSandboxTrial", code: 21)
        }
        do {
            _ = try MacCodeSandbox.listFiles(root: canonical.root,
                repository: "zubair-io/Maple", job: job, generation: 2,
                path: "src/../", base: base)
            throw NSError(domain: "CodingSandboxTrial", code: 20)
        } catch MacCodeSandbox.Failure.command { }
        let unchanged = try MacCodeSandbox.verify(root: canonical.root,
            repository: "zubair-io/Maple", job: job, generation: 2, base: base)
        guard unchanged.contains("\"check\": \"failed\"") else {
            throw NSError(domain: "CodingSandboxTrial", code: 13)
        }
        let read = try MacCodeSandbox.fileOperation(root: canonical.root,
            repository: "zubair-io/Maple", job: job, generation: 2,
            command: "read", path: "README.md", base: base)
        guard read.contains("The original checkout stays unchanged") else {
            throw NSError(domain: "CodingSandboxTrial", code: 8)
        }
        let replacement = "An isolated edit stays in the worktree."
        _ = try MacCodeSandbox.fileOperation(root: canonical.root,
            repository: "zubair-io/Maple", job: job, generation: 2,
            command: "replace", path: "README.md", old: original,
            replacement: replacement, base: base)
        let worktree = base.appendingPathComponent("\(job.lowercased())-2/job/README.md")
        guard try String(contentsOf: worktree, encoding: .utf8) == replacement else {
            throw NSError(domain: "CodingSandboxTrial", code: 9)
        }
        let manifest = #"{"id":"demo","version":1,"resources":["note"],"commands":[{"name":"read","resource":"note","role":"viewer","mutates":false}]}"#
        let created = try MacCodeSandbox.fileOperation(root: canonical.root,
            repository: "zubair-io/Maple", job: job, generation: 2,
            command: "create", path: "plugins/demo/manifest.json", text: manifest, base: base)
        let repeated = try MacCodeSandbox.fileOperation(root: canonical.root,
            repository: "zubair-io/Maple", job: job, generation: 2,
            command: "create", path: "plugins/demo/manifest.json", text: manifest, base: base)
        guard created == repeated else { throw NSError(domain: "CodingSandboxTrial", code: 22) }
        do {
            _ = try MacCodeSandbox.fileOperation(root: canonical.root,
                repository: "zubair-io/Maple", job: job, generation: 2,
                command: "create", path: "plugins/demo/manifest.json", text: "changed", base: base)
            throw NSError(domain: "CodingSandboxTrial", code: 23)
        } catch MacCodeSandbox.Failure.command { }
        do {
            _ = try MacCodeSandbox.fileOperation(root: canonical.root,
                repository: "zubair-io/Maple", job: job, generation: 2,
                command: "create", path: "plugins/ignored/key.ts", text: "unsafe", base: base)
            throw NSError(domain: "CodingSandboxTrial", code: 27)
        } catch MacCodeSandbox.Failure.command { }
        do {
            _ = try MacCodeSandbox.fileOperation(root: canonical.root,
                repository: "zubair-io/Maple", job: job, generation: 2,
                command: "create", path: ".env.local", text: "secret", base: base)
            throw NSError(domain: "CodingSandboxTrial", code: 24)
        } catch MacCodeSandbox.Failure.command { }
        do {
            _ = try MacCodeSandbox.fileOperation(root: canonical.root,
                repository: "zubair-io/Maple", job: job, generation: 2,
                command: "create", path: "README.md", text: original, base: base)
            throw NSError(domain: "CodingSandboxTrial", code: 25)
        } catch MacCodeSandbox.Failure.command { }
        let testRun = try MacCodeSandbox.runTests(root: canonical.root,
            repository: "zubair-io/Maple", job: job, generation: 2, base: base)
        guard let testProof = try JSONSerialization.jsonObject(with: Data(testRun.utf8))
                as? [String: Any], testProof["check"] as? String == "passed",
              testProof["runner"] as? String == "bun test",
              testProof["exit"] as? Int == 0,
              (testProof["diff_sha256"] as? String)?.count == 64 else {
            throw NSError(domain: "CodingSandboxTrial", code: 16)
        }
        let verified = try MacCodeSandbox.verify(root: canonical.root,
            repository: "zubair-io/Maple", job: job, generation: 2, base: base)
        guard let proof = try JSONSerialization.jsonObject(with: Data(verified.utf8))
                as? [String: Any],
              proof["check"] as? String == "passed",
              proof["base"] as? String == (try git(source, ["rev-parse", "HEAD"])),
              proof["files"] as? [String] == ["README.md", "plugins/demo/manifest.json"],
              proof["diff_sha256"] as? String == testProof["diff_sha256"] as? String else {
            throw NSError(domain: "CodingSandboxTrial", code: 14)
        }
        _ = try MacCodeSandbox.fileOperation(root: canonical.root,
            repository: "zubair-io/Maple", job: job, generation: 2,
            command: "replace", path: "README.md", old: replacement,
            replacement: "A line with trailing space.  \n", base: base)
        let failedTest = try MacCodeSandbox.runTests(root: canonical.root,
            repository: "zubair-io/Maple", job: job, generation: 2, base: base)
        guard let failedProof = try JSONSerialization.jsonObject(with: Data(failedTest.utf8))
                as? [String: Any], failedProof["check"] as? String == "failed",
              failedProof["exit"] as? Int != 0 else {
            throw NSError(domain: "CodingSandboxTrial", code: 17)
        }
        let failed = try MacCodeSandbox.verify(root: canonical.root,
            repository: "zubair-io/Maple", job: job, generation: 2, base: base)
        guard failed.contains("\"check\": \"failed\"") else {
            throw NSError(domain: "CodingSandboxTrial", code: 15)
        }
        _ = try MacCodeSandbox.fileOperation(root: canonical.root,
            repository: "zubair-io/Maple", job: job, generation: 2,
            command: "replace", path: "README.md", old: "A line with trailing space.  \n",
            replacement: replacement, base: base)
        do {
            _ = try MacCodeSandbox.fileOperation(root: canonical.root,
                repository: "zubair-io/Maple", job: job, generation: 2,
                command: "replace", path: "README.md", old: original,
                replacement: replacement, base: base)
            throw NSError(domain: "CodingSandboxTrial", code: 10)
        } catch MacCodeSandbox.Failure.command { }
        do {
            _ = try MacCodeSandbox.fileOperation(root: canonical.root,
                repository: "zubair-io/Maple", job: job, generation: 2,
                command: "read", path: "../source.git/config", base: base)
            throw NSError(domain: "CodingSandboxTrial", code: 11)
        } catch MacCodeSandbox.Failure.command { }
        let link = worktree.deletingLastPathComponent().appendingPathComponent("linked.txt")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: source
            .appendingPathComponent("README.md"))
        do {
            _ = try MacCodeSandbox.fileOperation(root: canonical.root,
                repository: "zubair-io/Maple", job: job, generation: 2,
                command: "read", path: "linked.txt", base: base)
            throw NSError(domain: "CodingSandboxTrial", code: 12)
        } catch MacCodeSandbox.Failure.command { }
        do {
            _ = try MacCodeSandbox.fileOperation(root: canonical.root,
                repository: "zubair-io/Maple", job: job, generation: 2,
                command: "create", path: "linked.txt/new.ts", text: "unsafe", base: base)
            throw NSError(domain: "CodingSandboxTrial", code: 26)
        } catch MacCodeSandbox.Failure.command { }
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
        try FileManager.default.removeItem(at: link)
        let snapshot = MacCodePublisher.Snapshot(repository: "zubair-io/Maple",
            base: proof["base"] as! String,
            diff_sha256: proof["diff_sha256"] as! String,
            files: proof["files"] as! [String])
        let approval = MacCodePublisher.Approval(digest: "reviewed-fixture",
            base: "main", head: "just-maple/" + job,
            title: "test(coding): publish isolated fixture", issue: "209")
        let claim = MacCodePublisher.Claim(job: job, generation: 2,
            lease: UUID().uuidString, root: canonical.root,
            snapshot: snapshot, approval: approval)
        guard MacCodePublisher.pullBody(claim).contains("\nCloses #209\n") else {
            throw NSError(domain: "CodingSandboxTrial", code: 33)
        }
        let publishedCommit = try MacCodePublisher.prepareCommit(claim, support: base)
        guard publishedCommit.count == 40,
              publishedCommit == (try MacCodePublisher.prepareCommit(claim, support: base)),
              try String(contentsOf: source.appendingPathComponent("README.md"),
                         encoding: .utf8) == original,
              try git(source, ["status", "--porcelain"]).isEmpty else {
            throw NSError(domain: "CodingSandboxTrial", code: 29)
        }
        let changed = MacCodePublisher.Claim(job: job, generation: 2,
            lease: UUID().uuidString, root: canonical.root,
            snapshot: MacCodePublisher.Snapshot(repository: "zubair-io/Maple",
                base: snapshot.base, diff_sha256: String(repeating: "0", count: 64),
                files: snapshot.files), approval: approval)
        do {
            _ = try MacCodePublisher.prepareCommit(changed, support: base)
            throw NSError(domain: "CodingSandboxTrial", code: 30)
        } catch MacCodePublisher.Failure.evidence { }
        print("Mac sandbox withheld the original checkout from tests, verified the isolated diff, committed once across retry, preserved source, and refused changed evidence and unsafe paths")
    }
}
#endif
