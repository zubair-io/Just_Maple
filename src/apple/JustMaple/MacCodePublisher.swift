#if os(macOS)
import CryptoKit
import Foundation
import Darwin

enum MacCodePublisher {
    struct Snapshot: Decodable {
        let repository: String
        let base: String
        let diff_sha256: String
        let files: [String]
    }

    struct Approval: Decodable {
        let digest: String
        let base: String
        let head: String
        let title: String
        let issue: String?
    }

    struct Claim: Decodable {
        let job: String
        let generation: Int
        let lease: String
        let root: String
        let snapshot: Snapshot
        let approval: Approval
    }

    struct Pull: Decodable {
        let url: String
        let headRefName: String
        let headRefOid: String
        let baseRefName: String
        let state: String
    }

    enum Failure: LocalizedError {
        case authority, evidence, identity, command, pull
        var errorDescription: String? {
            switch self {
            case .authority: "Repository or publication authority changed"
            case .evidence: "Isolated diff or Bun tests no longer match approval"
            case .identity: "Set your human Git author name and email on this Mac"
            case .command: "Fixed Git or GitHub operation could not finish"
            case .pull: "GitHub PR does not match the approved branch and commit"
            }
        }
    }

    nonisolated private static let gitPath = "/usr/bin/git"
    nonisolated private static let ghPaths = ["/opt/homebrew/bin/gh", "/usr/local/bin/gh"]

    nonisolated private static func sha(_ bytes: Data) -> String {
        SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    }

    nonisolated private static func run(_ executable: String, _ arguments: [String],
                                       environment: [String: String]? = nil,
                                       limit: Int = 1_100_000,
                                       timeout: TimeInterval = 60) throws -> Data {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: executable)
        process.arguments = arguments
        if let environment { process.environment = environment }
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = FileHandle.nullDevice
        do { try process.run() } catch { throw Failure.command }
        let timer = DispatchWorkItem {
            if process.isRunning {
                process.terminate()
                DispatchQueue.global().asyncAfter(deadline: .now() + 3) {
                    if process.isRunning { kill(process.processIdentifier, SIGKILL) }
                }
            }
        }
        DispatchQueue.global().asyncAfter(deadline: .now() + timeout, execute: timer)
        var data = Data()
        while true {
            let part = pipe.fileHandleForReading.readData(ofLength: min(65_536, limit + 1 - data.count))
            if part.isEmpty { break }
            data.append(part)
            if data.count > limit {
                if process.isRunning { process.terminate() }
                process.waitUntilExit()
                timer.cancel()
                throw Failure.command
            }
        }
        process.waitUntilExit()
        timer.cancel()
        guard process.terminationStatus == 0 else { throw Failure.command }
        return data
    }

    nonisolated private static func text(_ data: Data) throws -> String {
        guard let value = String(data: data, encoding: .utf8) else { throw Failure.command }
        return value.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    nonisolated private static func safeEnvironment(_ identity: (String, String)? = nil) -> [String: String] {
        let host = ProcessInfo.processInfo.environment
        var environment = ["HOME": host["HOME"] ?? NSHomeDirectory(),
                           "PATH": "/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin",
                           "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null",
                           "GIT_TERMINAL_PROMPT": "0", "GH_PROMPT_DISABLED": "1"]
        if let socket = host["SSH_AUTH_SOCK"] { environment["SSH_AUTH_SOCK"] = socket }
        if let identity {
            environment["GIT_AUTHOR_NAME"] = identity.0
            environment["GIT_COMMITTER_NAME"] = identity.0
            environment["GIT_AUTHOR_EMAIL"] = identity.1
            environment["GIT_COMMITTER_EMAIL"] = identity.1
        }
        return environment
    }

    nonisolated private static func git(_ folder: String, _ arguments: [String],
                                        identity: (String, String)? = nil) throws -> Data {
        // The sandbox sees /work, so its worktree .git pointer cannot be used
        // by host Git. Bind the already validated worktree to its real Git dir.
        var environment = safeEnvironment(identity)
        let work = URL(fileURLWithPath: folder, isDirectory: true)
        let gitDirectory = work.deletingLastPathComponent()
            .appendingPathComponent("source.git/worktrees/job", isDirectory: true)
        environment["GIT_DIR"] = gitDirectory.path
        environment["GIT_WORK_TREE"] = folder
        return try run(gitPath, ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null",
                          "-C", folder] + arguments, environment: environment)
    }

    nonisolated private static func author(_ root: String) throws -> (String, String) {
        let name = try text(run(gitPath, ["-C", root, "config", "--get", "user.name"], limit: 512))
        let email = try text(run(gitPath, ["-C", root, "config", "--get", "user.email"], limit: 512))
        guard !name.isEmpty && name.utf8.count <= 100 &&
              !email.isEmpty && email.utf8.count <= 200 && email.contains("@") &&
              ![name, email].contains(where: { $0.unicodeScalars.contains(where:
                  CharacterSet.controlCharacters.contains) })
        else { throw Failure.identity }
        return (name, email)
    }

    nonisolated private static func workspace(_ claim: Claim, support: URL?) throws -> String {
        guard UUID(uuidString: claim.job) != nil && claim.generation > 0,
              UUID(uuidString: claim.lease) != nil,
              claim.approval.head == "just-maple/" + claim.job,
              !claim.approval.base.isEmpty && claim.approval.base.utf8.count <= 100 &&
              !claim.approval.base.contains("..") && !claim.approval.base.contains("//") &&
              claim.approval.base.range(of: "^[A-Za-z0-9][A-Za-z0-9._/-]*$",
                options: .regularExpression) != nil,
              !claim.approval.base.hasSuffix("/") &&
              !claim.approval.base.hasSuffix(".") &&
              !claim.approval.base.split(separator: "/").contains(where:
                { $0.hasPrefix(".") || $0.hasSuffix(".lock") }),
              !claim.approval.title.isEmpty && claim.approval.title.utf8.count <= 120 &&
              !claim.approval.title.unicodeScalars.contains(where:
                CharacterSet.controlCharacters.contains),
              claim.approval.issue == nil || (claim.approval.issue!.count <= 20 &&
                claim.approval.issue!.range(of: "^[1-9][0-9]*$",
                  options: .regularExpression) != nil),
              claim.snapshot.base.range(of: "^[0-9a-f]{40}$", options: .regularExpression) != nil,
              claim.snapshot.diff_sha256.range(of: "^[0-9a-f]{64}$",
                options: .regularExpression) != nil,
              !claim.snapshot.files.isEmpty && claim.snapshot.files.count <= 100,
              claim.snapshot.files.allSatisfy({ !$0.isEmpty && $0.utf8.count <= 200 &&
                !$0.hasPrefix("/") && !$0.contains("\\") &&
                !$0.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains) &&
                !$0.split(separator: "/", omittingEmptySubsequences: false)
                  .contains(where: { $0.isEmpty || $0 == ".." || $0 == "." ||
                    $0.lowercased() == ".git" || $0.lowercased() == ".ssh" ||
                    $0.lowercased().hasPrefix(".env") ||
                    $0.lowercased().hasSuffix(".pem") ||
                    $0.lowercased().hasSuffix(".key") }) }),
              let source = MacCodeSource.inspect(URL(fileURLWithPath: claim.root)),
              source.root == claim.root && source.repository == claim.snapshot.repository,
              MacCodeSource.head(claim.root) == claim.snapshot.base
        else { throw Failure.authority }
        let base = support ?? FileManager.default.urls(for: .applicationSupportDirectory,
                                                      in: .userDomainMask)[0]
            .appendingPathComponent("JustMaple/Coding", isDirectory: true)
        let folder = base.appendingPathComponent("\(claim.job.lowercased())-\(claim.generation)",
                                               isDirectory: true)
        let job = folder.appendingPathComponent("job", isDirectory: true)
        let values = try job.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
        guard values.isDirectory == true && values.isSymbolicLink != true else {
            throw Failure.authority
        }
        return job.path
    }

    // The only mutable target is the isolated worktree. A retry recognizes the
    // one existing commit by its parent and approved diff hash.
    nonisolated static func prepareCommit(_ claim: Claim, support: URL? = nil) throws -> String {
        let work = try workspace(claim, support: support)
        let head = try text(git(work, ["rev-parse", "--verify", "HEAD"]))
        if head != claim.snapshot.base {
            let parent = try text(git(work, ["rev-parse", "HEAD^1"]))
            let committed = try git(work, ["diff", "--no-ext-diff", "--binary",
                                           claim.snapshot.base, "HEAD"])
            guard parent == claim.snapshot.base && sha(committed) == claim.snapshot.diff_sha256
            else { throw Failure.evidence }
            return head
        }
        let verification = try MacCodeSandbox.verify(root: claim.root,
            repository: claim.snapshot.repository, job: claim.job,
            generation: claim.generation, base: support)
        let tests = try MacCodeSandbox.runTests(root: claim.root,
            repository: claim.snapshot.repository, job: claim.job,
            generation: claim.generation, base: support)
        guard let verified = try JSONSerialization.jsonObject(with: Data(verification.utf8))
                as? [String: Any],
              let tested = try JSONSerialization.jsonObject(with: Data(tests.utf8))
                as? [String: Any],
              verified["check"] as? String == "passed",
              tested["check"] as? String == "passed",
              verified["base"] as? String == claim.snapshot.base,
              tested["base"] as? String == claim.snapshot.base,
              verified["diff_sha256"] as? String == claim.snapshot.diff_sha256,
              tested["diff_sha256"] as? String == claim.snapshot.diff_sha256,
              verified["files"] as? [String] == claim.snapshot.files
        else { throw Failure.evidence }
        _ = try git(work, ["add", "--"] + claim.snapshot.files)
        let staged = try git(work, ["diff", "--no-ext-diff", "--binary", "--cached", "HEAD"])
        guard sha(staged) == claim.snapshot.diff_sha256 else { throw Failure.evidence }
        _ = try git(work, ["commit", "-m", claim.approval.title],
                    identity: author(claim.root))
        let commit = try text(git(work, ["rev-parse", "--verify", "HEAD"]))
        let committed = try git(work, ["diff", "--no-ext-diff", "--binary",
                                       claim.snapshot.base, "HEAD"])
        guard sha(committed) == claim.snapshot.diff_sha256 else { throw Failure.evidence }
        return commit
    }

    nonisolated static func push(_ claim: Claim, commit: String, support: URL? = nil) throws {
        let work = try workspace(claim, support: support)
        guard try text(git(work, ["rev-parse", "--verify", "HEAD"])) == commit else {
            throw Failure.evidence
        }
        let remote = try text(run(gitPath, ["-C", claim.root, "config", "--get",
                                            "remote.origin.url"], limit: 512))
        guard MacCodeSource.githubRepository(remote) == claim.snapshot.repository else {
            throw Failure.authority
        }
        _ = try git(work, ["push", "--porcelain", remote,
                           "HEAD:refs/heads/" + claim.approval.head])
    }

    nonisolated private static func gh(_ arguments: [String]) throws -> Data {
        guard let path = ghPaths.first(where: FileManager.default.fileExists(atPath:)) else {
            throw Failure.command
        }
        return try run(path, arguments, environment: safeEnvironment(), limit: 65_536)
    }

    nonisolated private static func pulls(_ claim: Claim) throws -> [Pull] {
        let data = try gh(["pr", "list", "--repo", claim.snapshot.repository,
                           "--state", "all", "--head", claim.approval.head,
                           "--limit", "100", "--json",
                           "url,headRefName,headRefOid,baseRefName,state"])
        return try JSONDecoder().decode([Pull].self, from: data)
    }

    nonisolated private static func match(_ claim: Claim, commit: String,
                                          candidates: [Pull]) throws -> String? {
        guard let pull = candidates.first else { return nil }
        guard candidates.count == 1, pull.state == "OPEN",
              pull.headRefName == claim.approval.head,
              pull.headRefOid == commit, pull.baseRefName == claim.approval.base,
              let url = URL(string: pull.url), url.scheme == "https",
              url.host == "github.com", url.path.hasPrefix("/" + claim.snapshot.repository + "/pull/")
        else { throw Failure.pull }
        return pull.url
    }

    nonisolated static func findPull(_ claim: Claim, commit: String) throws -> String? {
        try match(claim, commit: commit, candidates: pulls(claim))
    }

    nonisolated static func pullBody(_ claim: Claim) -> String {
        """
        ## Change

        \(claim.approval.title)
        \(claim.approval.issue.map { "\nCloses #\($0)\n" } ?? "")

        ## Verification

        Bun tests and isolated Git diff verification passed before publication.
        Base commit: `\(claim.snapshot.base)`
        Diff SHA-256: `\(claim.snapshot.diff_sha256)`
        Changed files: \(claim.snapshot.files.joined(separator: ", "))
        """
    }

    nonisolated static func createPull(_ claim: Claim, commit: String) throws -> String {
        if let existing = try findPull(claim, commit: commit) { return existing }
        let body = pullBody(claim)
        let folder = FileManager.default.temporaryDirectory
            .appendingPathComponent("jm-pr-\(claim.job)-\(claim.generation).md")
        try Data(body.utf8).write(to: folder, options: .atomic)
        defer { try? FileManager.default.removeItem(at: folder) }
        try FileManager.default.setAttributes([.posixPermissions: 0o600],
                                              ofItemAtPath: folder.path)
        do {
            _ = try gh(["pr", "create", "--repo", claim.snapshot.repository,
                        "--base", claim.approval.base, "--head", claim.approval.head,
                        "--title", claim.approval.title, "--body-file", folder.path])
        } catch {
            if let existing = try? findPull(claim, commit: commit) { return existing }
            throw error
        }
        guard let created = try findPull(claim, commit: commit) else { throw Failure.pull }
        return created
    }
}
#endif
