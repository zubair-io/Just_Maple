#if os(macOS)
import CryptoKit
import Darwin
import Foundation

enum MacCodeDependencies {
    enum Failure: LocalizedError {
        case lock, cache
        var errorDescription: String? {
            switch self {
            case .lock: "This repository needs a public npm lockfile for isolated tests"
            case .cache: "Pinned npm packages are not cached on this Mac; prepare them before retrying"
            }
        }
    }

    nonisolated private static func blob(_ root: String, _ name: String) throws -> Data? {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/git")
        process.arguments = ["-c", "core.fsmonitor=false", "-c",
            "core.hooksPath=/dev/null", "-C", root, "show", "HEAD:" + name]
        process.environment = ["PATH": "/usr/bin:/bin", "HOME": "/tmp",
            "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null",
            "GIT_TERMINAL_PROMPT": "0"]
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = FileHandle.nullDevice
        try process.run()
        let timer = DispatchWorkItem { if process.isRunning { process.terminate() } }
        DispatchQueue.global().asyncAfter(deadline: .now() + 10, execute: timer)
        var bytes = Data()
        while true {
            let part = pipe.fileHandleForReading.readData(ofLength:
                min(65_536, 2_000_001 - bytes.count))
            if part.isEmpty { break }
            bytes.append(part)
            if bytes.count > 2_000_000 {
                process.terminate()
                process.waitUntilExit()
                timer.cancel()
                throw Failure.lock
            }
        }
        process.waitUntilExit()
        timer.cancel()
        return process.terminationStatus == 0 ? bytes : nil
    }

    nonisolated private static func input(_ root: String) throws ->
        (package: Data, lock: Data, digest: String)? {
        let package = try blob(root, "package.json")
        let lock = try blob(root, "package-lock.json")
        if package == nil && lock == nil { return nil }
        guard let package, let lock, package.count <= 65_536,
              let packageObject = try? JSONSerialization.jsonObject(with: package) as? [String: Any],
              let lockObject = try? JSONSerialization.jsonObject(with: lock) as? [String: Any],
              lockObject["lockfileVersion"] as? Int == 3,
              let entries = lockObject["packages"] as? [String: [String: Any]],
              !entries.isEmpty && entries.count <= 10_000,
              entries[""] != nil && packageObject["name"] as? String ==
                entries[""]?["name"] as? String else { throw Failure.lock }
        for (path, entry) in entries where !path.isEmpty {
            guard path.hasPrefix("node_modules/") && !path.contains("..") &&
                  entry["link"] == nil,
                  let resolved = entry["resolved"] as? String,
                  resolved.hasPrefix("https://registry.npmjs.org/"),
                  let integrity = entry["integrity"] as? String,
                  integrity.hasPrefix("sha512-") || integrity.hasPrefix("sha1-")
            else { throw Failure.lock }
        }
        var material = Data()
        material.append(package)
        material.append(0)
        material.append(lock)
        let digest = SHA256.hash(data: material).map { String(format: "%02x", $0) }.joined()
        return (package, lock, digest)
    }

    nonisolated private static func cacheRoot(_ support: URL) throws -> URL {
        let root = support.appendingPathComponent("Dependencies", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true,
                                                attributes: [.posixPermissions: 0o700])
        let values = try root.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
        guard values.isDirectory == true && values.isSymbolicLink != true else {
            throw Failure.cache
        }
        return root
    }

    nonisolated private static func ready(_ root: URL, _ digest: String) -> URL? {
        let folder = root.appendingPathComponent(digest, isDirectory: true)
        let marker = folder.appendingPathComponent("ready")
        let modules = folder.appendingPathComponent("node_modules", isDirectory: true)
        guard (try? String(contentsOf: marker, encoding: .utf8)) == digest,
              let values = try? modules.resourceValues(forKeys:
                [.isDirectoryKey, .isSymbolicLinkKey]),
              values.isDirectory == true && values.isSymbolicLink != true else { return nil }
        return modules
    }

    nonisolated static func prepare(root: String, support: URL) throws -> URL? {
        guard let input = try input(root) else { return nil }
        let root = try cacheRoot(support)
        if let found = ready(root, input.digest) { return found }
        let lockFile = root.appendingPathComponent(input.digest + ".lock")
        let descriptor = open(lockFile.path, O_CREAT | O_RDWR | O_NOFOLLOW, 0o600)
        guard descriptor >= 0 else { throw Failure.cache }
        defer { flock(descriptor, LOCK_UN); close(descriptor) }
        let until = Date().addingTimeInterval(90)
        while flock(descriptor, LOCK_EX | LOCK_NB) != 0 {
            guard Date() < until else { throw Failure.cache }
            Thread.sleep(forTimeInterval: 0.5)
        }
        if let found = ready(root, input.digest) { return found }
        let temporary = root.appendingPathComponent("install-" + UUID().uuidString,
                                                 isDirectory: true)
        try FileManager.default.createDirectory(at: temporary,
            withIntermediateDirectories: false,
            attributes: [.posixPermissions: 0o700])
        defer { try? FileManager.default.removeItem(at: temporary) }
        try input.package.write(to: temporary.appendingPathComponent("package.json"),
                                options: .atomic)
        try input.lock.write(to: temporary.appendingPathComponent("package-lock.json"),
                             options: .atomic)
        let empty = temporary.appendingPathComponent("global.npmrc")
        try Data().write(to: empty, options: .atomic)
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/local/bin/npm")
        process.arguments = ["ci", "--offline", "--ignore-scripts", "--no-audit", "--no-fund"]
        process.currentDirectoryURL = temporary
        process.environment = ["HOME": NSHomeDirectory(),
            "PATH": "/usr/local/bin:/usr/bin:/bin",
            "NPM_CONFIG_USERCONFIG": "/dev/null",
            "NPM_CONFIG_GLOBALCONFIG": empty.path,
            "NPM_CONFIG_CACHE": NSHomeDirectory() + "/.npm",
            "NPM_CONFIG_REGISTRY": "https://registry.npmjs.org/",
            "NPM_CONFIG_OFFLINE": "true", "NPM_CONFIG_IGNORE_SCRIPTS": "true",
            "NPM_CONFIG_AUDIT": "false", "NPM_CONFIG_FUND": "false",
            "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_TERMINAL_PROMPT": "0"]
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        do { try process.run() } catch { throw Failure.cache }
        let timer = DispatchWorkItem { if process.isRunning { process.terminate() } }
        DispatchQueue.global().asyncAfter(deadline: .now() + 180, execute: timer)
        process.waitUntilExit()
        timer.cancel()
        guard process.terminationStatus == 0 else { throw Failure.cache }
        try FileManager.default.createDirectory(at:
            temporary.appendingPathComponent("node_modules", isDirectory: true),
            withIntermediateDirectories: true)
        try input.digest.write(to: temporary.appendingPathComponent("ready"),
                               atomically: true, encoding: .utf8)
        let final = root.appendingPathComponent(input.digest, isDirectory: true)
        try FileManager.default.moveItem(at: temporary, to: final)
        guard let result = ready(root, input.digest) else { throw Failure.cache }
        return result
    }

    nonisolated static func available(root: String, support: URL) throws -> URL? {
        guard let input = try input(root) else { return nil }
        guard let result = ready(try cacheRoot(support), input.digest) else {
            throw Failure.cache
        }
        return result
    }
}
#endif
