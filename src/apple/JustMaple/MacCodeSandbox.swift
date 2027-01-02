#if os(macOS)
import Foundation
import Darwin

enum MacCodeSandbox {
    nonisolated private static let image = "paperaero:local"
    nonisolated private static let imageID = "837d2b554929e8085975524c1cb4db80093888ba3ee7f9a0ae465daf72b7a7c6"
    nonisolated private static let container = "/opt/homebrew/bin/container"

    enum Failure: LocalizedError {
        case source, image, workspace, command
        var errorDescription: String? {
            switch self {
            case .source: "Repository root or GitHub origin changed"
            case .image: "Reviewed Mac sandbox image is unavailable"
            case .workspace: "Isolated coding workspace is unavailable"
            case .command: "Isolated Git preparation failed"
            }
        }
    }

    // Only fixed, typed arguments reach Process. The repository, job and model
    // never supply an executable, shell script, mount target or container image.
    nonisolated private static func output(_ executable: String, _ arguments: [String],
                               timeout: TimeInterval = 60) throws -> String {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: executable)
        process.arguments = arguments
        process.environment = ["PATH": "/usr/bin:/bin:/opt/homebrew/bin",
                               "HOME": "/tmp", "GIT_TERMINAL_PROMPT": "0"]
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = pipe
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
            let chunk = pipe.fileHandleForReading.readData(ofLength: 65_537 - data.count)
            if chunk.isEmpty { break }
            data.append(chunk)
            if data.count > 65_536 {
                if process.isRunning { process.terminate() }
                process.waitUntilExit()
                timer.cancel()
                throw Failure.command
            }
        }
        process.waitUntilExit()
        timer.cancel()
        guard process.terminationStatus == 0,
              let text = String(data: data, encoding: .utf8) else { throw Failure.command }
        return text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    nonisolated private static func mounts(source: String, work: String) throws -> [String] {
        guard !source.contains(","), !work.contains(","),
              !source.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains),
              !work.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains)
        else { throw Failure.source }
        return ["--rm", "--progress", "none", "--network", "none", "--no-dns", "--read-only",
                "--tmpfs", "/tmp", "--cpus", "2", "--memory", "2G",
                "--uid", String(getuid()), "--gid", String(getgid()),
                "--env", "HOME=/tmp", "--env", "GIT_CONFIG_NOSYSTEM=1",
                "--env", "GIT_CONFIG_GLOBAL=/dev/null",
                "--env", "GIT_TERMINAL_PROMPT=0",
                "--mount", "type=bind,source=\(source),target=/source,readonly",
                "--mount", "type=bind,source=\(work),target=/work"]
    }

    nonisolated static func prepare(root: String, repository: String, job: String,
                        generation: Int, base: URL? = nil,
                        containerPath: String = container,
                        imageName: String = image,
                        expectedImageID: String = imageID) throws -> String {
        guard UUID(uuidString: job) != nil, generation > 0,
              let source = MacCodeSource.inspect(URL(fileURLWithPath: root)),
              source.root == root, source.repository == repository,
              let head = MacCodeSource.head(root) else { throw Failure.source }
        let description: String
        do { description = try output(containerPath, ["image", "inspect", imageName]) }
        catch { throw Failure.image }
        guard let data = description.data(using: .utf8),
              let entries = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]],
              entries.count == 1, entries[0]["id"] as? String == expectedImageID
        else { throw Failure.image }

        let support = base ?? FileManager.default.urls(for: .applicationSupportDirectory,
                                                       in: .userDomainMask)[0]
            .appendingPathComponent("JustMaple/Coding", isDirectory: true)
        let folder = support.appendingPathComponent("\(job.lowercased())-\(generation)",
                                                   isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: folder,
                withIntermediateDirectories: true,
                attributes: [.posixPermissions: 0o700])
            let values = try folder.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
            guard values.isDirectory == true && values.isSymbolicLink != true else {
                throw Failure.workspace
            }
        } catch { throw Failure.workspace }
        let common = try mounts(source: root, work: folder.path)
        func git(_ arguments: [String]) throws -> String {
            try output(containerPath, ["run"] + common + [imageName, "/usr/bin/git"] + arguments)
        }
        let bare = folder.appendingPathComponent("source.git")
        if !FileManager.default.fileExists(atPath: bare.path) {
            _ = try git(["-c", "safe.directory=/source", "clone", "--bare",
                         "--no-hardlinks", "/source", "/work/source.git"])
        }
        let worktree = folder.appendingPathComponent("job")
        if !FileManager.default.fileExists(atPath: worktree.path) {
            _ = try git(["-C", "/work/source.git", "worktree", "add", "--detach",
                         "/work/job", "HEAD"])
        }
        let prepared = try git(["-C", "/work/job", "rev-parse", "--verify", "HEAD"])
        guard prepared == head else { throw Failure.source }
        return "Isolated Git worktree prepared at source HEAD \(head). Verification is pending."
    }
}
#endif
