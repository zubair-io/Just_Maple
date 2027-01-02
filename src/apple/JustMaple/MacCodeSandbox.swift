#if os(macOS)
import Foundation
import Darwin

enum MacCodeSandbox {
    nonisolated private static let image = "paperaero:local"
    nonisolated private static let imageID = "837d2b554929e8085975524c1cb4db80093888ba3ee7f9a0ae465daf72b7a7c6"
    nonisolated private static let container = "/opt/homebrew/bin/container"
    nonisolated private static let fileTool = #"""
import hashlib, json, os, stat, subprocess, sys, uuid
p = json.loads(sys.argv[1])
parts = p['path'].split('/')
if not parts or any(x in ('', '.', '..') for x in parts):
    raise ValueError('invalid path')
if any(x.lower() in ('.git', '.ssh') or x.lower().startswith('.env') or x.lower().endswith(('.pem', '.key')) for x in parts):
    raise ValueError('protected path')
directory = os.open('/work/job', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
for part in parts[:-1]:
    if p['command'] == 'create':
        try:
            os.mkdir(part, 0o700, dir_fd=directory)
        except FileExistsError:
            pass
    next_directory = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=directory)
    os.close(directory)
    directory = next_directory
name = parts[-1]
if p['command'] == 'create':
    body = p['text'].encode('utf-8')
    if len(body) > 16384:
        raise ValueError('new file too large')
    git = ['/usr/bin/git', '-C', '/work/job']
    tracked = subprocess.run(git + ['ls-tree', '-r', '--name-only', 'HEAD', '--', p['path']],
                             stdout=subprocess.PIPE, check=True)
    if p['path'] in tracked.stdout.decode('utf-8').splitlines():
        raise ValueError('tracked file already exists')
    ignored = subprocess.run(git + ['check-ignore', '-q', '--', p['path']])
    if ignored.returncode == 0:
        raise ValueError('ignored file is unavailable')
    if ignored.returncode != 1:
        raise ValueError('ignore rules unavailable')
    try:
        file = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                       0o600, dir_fd=directory)
        with os.fdopen(file, 'wb') as writer:
            writer.write(body)
            writer.flush()
            os.fsync(writer.fileno())
        os.fsync(directory)
    except FileExistsError:
        file = os.open(name, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=directory)
        meta = os.fstat(file)
        existing = os.read(file, 16385)
        os.close(file)
        if not stat.S_ISREG(meta.st_mode) or existing != body:
            raise ValueError('new file changed')
    subprocess.run(git + ['add', '-N', '--', p['path']], check=True)
    result = {'sha256': hashlib.sha256(body).hexdigest(), 'bytes': len(body)}
else:
    file = os.open(name, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=directory)
    meta = os.fstat(file)
    if not stat.S_ISREG(meta.st_mode) or meta.st_size > 65536:
        raise ValueError('file unavailable')
    body = os.read(file, 65537)
    os.close(file)
    if len(body) > 65536:
        raise ValueError('file too large')
if p['command'] == 'read':
    if len(body) > 8192:
        raise ValueError('read too large')
    text = body.decode('utf-8')
    result = {'text': text}
elif p['command'] == 'replace':
    old = p['old'].encode('utf-8')
    new = p['replacement'].encode('utf-8')
    if not old or body.count(old) != 1:
        raise ValueError('original text changed')
    changed = body.replace(old, new, 1)
    if len(changed) > 65536:
        raise ValueError('result too large')
    temporary = '.jm-' + uuid.uuid4().hex
    target = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                     stat.S_IMODE(meta.st_mode), dir_fd=directory)
    with os.fdopen(target, 'wb') as writer:
        writer.write(changed)
        writer.flush()
        os.fsync(writer.fileno())
    os.replace(temporary, name, src_dir_fd=directory, dst_dir_fd=directory)
    os.fsync(directory)
    result = {'sha256': hashlib.sha256(changed).hexdigest(), 'bytes': len(changed)}
elif p['command'] != 'create':
    raise ValueError('unknown operation')
os.close(directory)
encoded = json.dumps(result, ensure_ascii=False)
if len(encoded.encode('utf-8')) > 18000:
    raise ValueError('receipt too large')
print(encoded)
"""#
    nonisolated private static let listTool = #"""
import json, os, select, stat, subprocess, sys, time
request = json.loads(sys.argv[1])
path, after = request['path'], request['after']
if (not isinstance(path, str) or len(path.encode('utf-8')) > 200 or
        path.startswith('/') or '\\' in path or any(ord(c) < 32 or ord(c) == 127 for c in path)):
    raise ValueError('invalid directory')
if (not isinstance(after, str) or len(after.encode('utf-8')) > 200 or '/' in after or '\\' in after or
        any(ord(c) < 32 or ord(c) == 127 for c in after) or
        after.lower() in ('.git', '.ssh') or after.lower().startswith('.env') or
        after.lower().endswith(('.pem', '.key'))):
    raise ValueError('invalid cursor')
parts = path.split('/') if path else []
if any(x in ('', '.', '..') or x.lower() in ('.git', '.ssh') for x in parts) or any(
        x.lower().startswith('.env') or x.lower().endswith(('.pem', '.key')) for x in parts):
    raise ValueError('protected directory')
directory = os.open('/work/job', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
for part in parts:
    next_directory = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=directory)
    os.close(directory)
    directory = next_directory
args = ['/usr/bin/git', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null',
        '-C', '/work/job', 'ls-files', '--cached', '-z', '--']
if path:
    args.append(':(literal)' + path + '/')
prefix = path + '/' if path else ''
entries = []
truncated = False
previous = None
pending = b''
process = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
    stderr=subprocess.DEVNULL)
deadline = time.monotonic() + 25
try:
    while True:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise ValueError('tracked file listing timed out')
        ready, _, _ = select.select([process.stdout], [], [], min(remaining, 1))
        if not ready:
            continue
        chunk = os.read(process.stdout.fileno(), 65536)
        if not chunk:
            if pending or process.wait(timeout=2):
                raise ValueError('tracked files unavailable')
            break
        segments = (pending + chunk).split(b'\0')
        pending = segments.pop()
        for raw in segments:
            try:
                name = raw.decode('utf-8')
            except UnicodeDecodeError:
                continue
            if not name.startswith(prefix):
                continue
            child = name[len(prefix):].split('/')[0]
            if child == previous:
                continue
            previous = child
            if (not child or child <= after or len((prefix + child).encode('utf-8')) > 200 or
                    any(ord(c) < 32 or ord(c) == 127 for c in child) or
                    child.lower() in ('.git', '.ssh') or child.lower().startswith('.env') or
                    child.lower().endswith(('.pem', '.key'))):
                continue
            try:
                meta = os.stat(child, dir_fd=directory, follow_symlinks=False)
            except OSError:
                continue
            kind = 'directory' if stat.S_ISDIR(meta.st_mode) else 'file' if stat.S_ISREG(meta.st_mode) else None
            if kind:
                entries.append({'name': child, 'kind': kind})
            if len(entries) > 50:
                truncated = True
                break
        if truncated:
            break
finally:
    if process.poll() is None:
        process.kill()
        process.wait()
os.close(directory)
result = {'path': path, 'after': after, 'entries': entries[:50], 'truncated': truncated}
encoded = json.dumps(result, ensure_ascii=False)
if len(encoded.encode('utf-8')) > 8192:
    raise ValueError('listing too large')
print(encoded)
"""#
    nonisolated private static let verificationTool = #"""
import hashlib, json, os, stat, subprocess

def git(*args):
    return subprocess.run(['/usr/bin/git', '-c', 'core.fsmonitor=false',
        '-c', 'core.hooksPath=/dev/null', '-C', '/work/job', *args],
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=25)

base = git('rev-parse', '--verify', 'HEAD')
if base.returncode:
    raise ValueError('base revision unavailable')
head = base.stdout.decode('ascii').strip()
if len(head) != 40 or any(c not in '0123456789abcdef' for c in head):
    raise ValueError('invalid base revision')
status = git('status', '--porcelain=v1', '-z', '--untracked-files=all',
    '--', '.', ':(exclude)node_modules')
if status.returncode or len(status.stdout) > 16384:
    raise ValueError('worktree status unavailable')
entries = [entry for entry in status.stdout.split(b'\0') if entry]
if not entries or len(entries) > 100 or any(entry[:2] not in (b' M', b' A', b'M ', b'A ') for entry in entries):
    print(json.dumps({'base': head, 'check': 'failed',
        'reason': 'No isolated tracked edit, or an unexpected worktree change'}))
    raise SystemExit(0)
files = [entry[3:].decode('utf-8') for entry in entries]
for path in files:
    parts = path.split('/')
    if (not parts or any(part in ('', '.', '..', '.git', '.ssh') for part in parts)
            or parts[-1].lower().startswith('.env')
            or parts[-1].lower().endswith(('.pem', '.key'))
            or os.path.islink('/work/job/' + path)):
        print(json.dumps({'base': head, 'check': 'failed',
            'reason': 'Protected or linked file changed'}))
        raise SystemExit(0)
    meta = os.stat('/work/job/' + path, follow_symlinks=False)
    if not stat.S_ISREG(meta.st_mode) or meta.st_size > 65536:
        print(json.dumps({'base': head, 'check': 'failed',
            'reason': 'Changed file exceeds the review budget'}))
        raise SystemExit(0)
check = git('diff', '--no-ext-diff', '--check', 'HEAD')
if check.returncode:
    print(json.dumps({'base': head, 'check': 'failed',
        'reason': 'Git diff whitespace check failed',
        'diagnostic': check.stdout.decode('utf-8', 'replace')[:2000]}))
    raise SystemExit(0)
diff = git('diff', '--no-ext-diff', '--binary', 'HEAD')
if diff.returncode or not diff.stdout or len(diff.stdout) > 1048576:
    print(json.dumps({'base': head, 'check': 'failed',
        'reason': 'Diff is unavailable or exceeds the review budget'}))
    raise SystemExit(0)
print(json.dumps({'base': head, 'check': 'passed', 'files': files,
    'diff_sha256': hashlib.sha256(diff.stdout).hexdigest(),
    'excerpt': diff.stdout[:8192].decode('utf-8', 'replace')}, ensure_ascii=False))
"""#
    nonisolated private static let testTool = #"""
import hashlib, json, re, subprocess, tempfile

def git(*args):
    return subprocess.run(['/usr/bin/git', '-c', 'core.fsmonitor=false',
        '-c', 'core.hooksPath=/dev/null', '-c', 'safe.directory=/work/job',
        '-C', '/work/job', *args],
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=15, check=True).stdout

base = git('rev-parse', '--verify', 'HEAD').decode('ascii').strip()
try:
    package = json.loads(git('show', 'HEAD:package.json'))
    script = package.get('scripts', {}).get('test')
except subprocess.CalledProcessError:
    script = None
words = script.split() if isinstance(script, str) else ['bun', 'test']
if (words[:2] != ['bun', 'test'] or any(
        not re.fullmatch(r'[A-Za-z0-9_./-]+', part) or part.startswith(('/', '-'))
        or '..' in part for part in words[2:])):
    raise ValueError('unsupported test script in the committed package')
runner = ' '.join(words)
before = git('diff', '--no-ext-diff', '--binary', 'HEAD')
status = git('status', '--porcelain=v1', '-z', '--untracked-files=all',
    '--', '.', ':(exclude)node_modules')
if not before or len(before) > 1048576 or len(status) > 16384:
    raise ValueError('worktree exceeds test budget')
with tempfile.TemporaryFile() as output:
    try:
        result = subprocess.run(['/usr/local/bin/bun', 'test', *words[2:]], cwd='/work/job',
            stdin=subprocess.DEVNULL, stdout=output, stderr=subprocess.STDOUT,
            timeout=55, check=False)
        exit_code = result.returncode
    except subprocess.TimeoutExpired:
        exit_code = 124
    if exit_code == 0:
        output.seek(0)
        excerpt = output.read(8192).decode('utf-8', 'replace')
    else:
        output.seek(0, 2)
        output.seek(max(0, output.tell() - 8192))
        excerpt = output.read(8192).decode('utf-8', 'replace')
after = git('diff', '--no-ext-diff', '--binary', 'HEAD')
unchanged = before == after and status == git('status', '--porcelain=v1', '-z',
    '--untracked-files=all', '--', '.', ':(exclude)node_modules')
print(json.dumps({'base': base, 'runner': runner,
    'check': 'passed' if exit_code == 0 and unchanged else 'failed',
    'exit': exit_code, 'diff_sha256': hashlib.sha256(before).hexdigest(),
    'output': excerpt}, ensure_ascii=False))
"""#

    enum Failure: LocalizedError {
        case source, image, workspace, command
        var errorDescription: String? {
            switch self {
            case .source: "Repository root or GitHub origin changed"
            case .image: "Reviewed Mac sandbox image is unavailable"
            case .workspace: "Isolated coding workspace is unavailable"
            case .command: "Isolated Mac command failed; check the container runtime"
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
                               "HOME": "/tmp", "GIT_TERMINAL_PROMPT": "0",
                               "GIT_CONFIG_NOSYSTEM": "1",
                               "GIT_CONFIG_GLOBAL": "/dev/null"]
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

    nonisolated private static func mounts(work: String,
                                           dependencies: URL? = nil) throws -> [String] {
        guard !work.contains(","),
              !work.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains),
              dependencies?.path.contains(",") != true,
              dependencies?.path.unicodeScalars.contains(where:
                CharacterSet.controlCharacters.contains) != true
        else { throw Failure.source }
        let fixed = ["--rm", "--progress", "none", "--network", "none", "--no-dns", "--read-only",
                "--tmpfs", "/tmp", "--cpus", "2", "--memory", "2G",
                "--uid", String(getuid()), "--gid", String(getgid()),
                "--env", "HOME=/tmp", "--env", "GIT_CONFIG_NOSYSTEM=1",
                "--env", "GIT_CONFIG_GLOBAL=/dev/null",
                "--env", "GIT_TERMINAL_PROMPT=0",
                "--mount", "type=bind,source=\(work),target=/work"]
        return dependencies.map { fixed + ["--mount",
            "type=bind,source=\($0.path),target=/work/job/node_modules,readonly"] }
            ?? fixed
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
        let common = try mounts(work: folder.path)
        func git(_ arguments: [String]) throws -> String {
            try output(containerPath, ["run"] + common + [imageName, "/usr/bin/git",
                "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"] + arguments)
        }
        let bare = folder.appendingPathComponent("source.git")
        if !FileManager.default.fileExists(atPath: bare.path) {
            let localSource = URL(fileURLWithPath: root, isDirectory: true).absoluteString
            _ = try output("/usr/bin/git", ["-c", "core.fsmonitor=false",
                "-c", "core.hooksPath=/dev/null", "-c", "protocol.file.allow=always",
                "clone", "--bare", "--depth=1", "--no-tags", localSource, bare.path],
                timeout: 180)
        }
        guard (try? bare.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey]))?
            .isDirectory == true,
            (try? bare.resourceValues(forKeys: [.isSymbolicLinkKey]))?
            .isSymbolicLink != true,
            try git(["-c", "safe.directory=/work/source.git", "-C", "/work/source.git",
                     "rev-parse", "--verify", "HEAD"]) == head
        else { throw Failure.source }
        let worktree = folder.appendingPathComponent("job")
        if !FileManager.default.fileExists(atPath: worktree.path) {
            _ = try git(["-C", "/work/source.git", "worktree", "add", "--detach",
                         "/work/job", "HEAD"])
        }
        let prepared = try git(["-C", "/work/job", "rev-parse", "--verify", "HEAD"])
        guard prepared == head else { throw Failure.source }
        _ = try MacCodeDependencies.prepare(root: root, support: support)
        guard MacCodeSource.head(root) == head else { throw Failure.source }
        return "Isolated Git worktree prepared at source HEAD \(head). Verification is pending."
    }

    nonisolated static func fileOperation(root: String, repository: String, job: String,
                                          generation: Int, command: String,
                                          path: String, old: String? = nil,
                                          replacement: String? = nil,
                                          text: String? = nil,
                                          base: URL? = nil) throws -> String {
        guard command == "read" || command == "replace" || command == "create",
              !path.isEmpty && path.utf8.count <= 200 && !path.hasPrefix("/") &&
              !path.contains("\\") &&
              !path.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains) &&
              path.split(separator: "/", omittingEmptySubsequences: false)
                .allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." &&
                              $0.lowercased() != ".git" && $0.lowercased() != ".ssh" &&
                              !$0.lowercased().hasPrefix(".env") &&
                              !$0.lowercased().hasSuffix(".pem") &&
                              !$0.lowercased().hasSuffix(".key") }),
              command == "read" || (command == "create" &&
                (text?.utf8.count ?? 16_385) <= 16_384) || (old?.isEmpty == false &&
                old!.utf8.count <= 16_384 && (replacement?.utf8.count ?? 16_385) <= 16_384)
        else { throw Failure.command }
        let support = base ?? FileManager.default.urls(for: .applicationSupportDirectory,
                                                       in: .userDomainMask)[0]
            .appendingPathComponent("JustMaple/Coding", isDirectory: true)
        let folder = support.appendingPathComponent("\(job.lowercased())-\(generation)",
                                                   isDirectory: true)
        guard FileManager.default.fileExists(atPath: folder.appendingPathComponent("job").path)
        else { throw Failure.workspace }
        _ = try prepare(root: root, repository: repository, job: job,
                        generation: generation, base: base)
        let input: [String: String] = ["command": command, "path": path,
                                       "old": old ?? "", "replacement": replacement ?? "",
                                       "text": text ?? ""]
        let data = try JSONSerialization.data(withJSONObject: input)
        guard let payload = String(data: data, encoding: .utf8) else { throw Failure.command }
        let common = try mounts(work: folder.path)
        return try output(container, ["run"] + common + [image, "/usr/bin/python3",
                                                       "-c", fileTool, payload])
    }

    nonisolated static func listFiles(root: String, repository: String, job: String,
                                      generation: Int, path: String = "",
                                      after: String = "",
                                      base: URL? = nil) throws -> String {
        guard path.isEmpty || (!path.hasPrefix("/") && path.utf8.count <= 200 &&
              !path.contains("\\") &&
              !path.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains) &&
              path.split(separator: "/", omittingEmptySubsequences: false)
                .allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." &&
                              $0.lowercased() != ".git" && $0.lowercased() != ".ssh" &&
                              !$0.lowercased().hasPrefix(".env") &&
                              !$0.lowercased().hasSuffix(".pem") &&
                              !$0.lowercased().hasSuffix(".key") })),
              after.isEmpty || (!after.contains("/") && !after.contains("\\") &&
                after.utf8.count <= 200 &&
                !after.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains) &&
                after.lowercased() != ".git" && after.lowercased() != ".ssh" &&
                !after.lowercased().hasPrefix(".env") &&
                !after.lowercased().hasSuffix(".pem") &&
                !after.lowercased().hasSuffix(".key"))
        else { throw Failure.command }
        let support = base ?? FileManager.default.urls(for: .applicationSupportDirectory,
                                                       in: .userDomainMask)[0]
            .appendingPathComponent("JustMaple/Coding", isDirectory: true)
        let folder = support.appendingPathComponent("\(job.lowercased())-\(generation)",
                                                   isDirectory: true)
        guard FileManager.default.fileExists(atPath: folder.appendingPathComponent("job").path)
        else { throw Failure.workspace }
        _ = try prepare(root: root, repository: repository, job: job,
                        generation: generation, base: base)
        let common = try mounts(work: folder.path)
        let payload = try JSONSerialization.data(withJSONObject: ["path": path, "after": after])
        guard let input = String(data: payload, encoding: .utf8) else { throw Failure.command }
        return try output(container, ["run"] + common + [image, "/usr/bin/python3",
                                                          "-c", listTool, input])
    }

    nonisolated static func searchFiles(root: String, repository: String, job: String,
                                        generation: Int, query: String,
                                        base: URL? = nil) throws -> String {
        guard !query.isEmpty && query.count <= 80 &&
              !query.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains)
        else { throw Failure.command }
        let support = base ?? FileManager.default.urls(for: .applicationSupportDirectory,
                                                       in: .userDomainMask)[0]
            .appendingPathComponent("JustMaple/Coding", isDirectory: true)
        let folder = support.appendingPathComponent("\(job.lowercased())-\(generation)",
                                                   isDirectory: true)
        guard FileManager.default.fileExists(atPath: folder.appendingPathComponent("job").path)
        else { throw Failure.workspace }
        _ = try prepare(root: root, repository: repository, job: job,
                        generation: generation, base: base)
        let common = try mounts(work: folder.path)
        let payload = try JSONSerialization.data(withJSONObject: ["query": query])
        guard let input = String(data: payload, encoding: .utf8) else { throw Failure.command }
        return try output(container, ["run"] + common + [image, "/usr/bin/python3",
                                                          "-c", MacCodeSearch.script, input])
    }

    nonisolated static func verify(root: String, repository: String, job: String,
                                   generation: Int, base: URL? = nil) throws -> String {
        let support = base ?? FileManager.default.urls(for: .applicationSupportDirectory,
                                                       in: .userDomainMask)[0]
            .appendingPathComponent("JustMaple/Coding", isDirectory: true)
        let folder = support.appendingPathComponent("\(job.lowercased())-\(generation)",
                                                   isDirectory: true)
        guard FileManager.default.fileExists(atPath: folder.appendingPathComponent("job").path)
        else { throw Failure.workspace }
        _ = try prepare(root: root, repository: repository, job: job,
                        generation: generation, base: base)
        let common = try mounts(work: folder.path)
        return try output(container, ["run"] + common + [image, "/usr/bin/python3",
                                                       "-c", verificationTool])
    }

    nonisolated static func runTests(root: String, repository: String, job: String,
                                     generation: Int, base: URL? = nil) throws -> String {
        let support = base ?? FileManager.default.urls(for: .applicationSupportDirectory,
                                                       in: .userDomainMask)[0]
            .appendingPathComponent("JustMaple/Coding", isDirectory: true)
        let folder = support.appendingPathComponent("\(job.lowercased())-\(generation)",
                                                   isDirectory: true)
        guard FileManager.default.fileExists(atPath: folder.appendingPathComponent("job").path)
        else { throw Failure.workspace }
        _ = try prepare(root: root, repository: repository, job: job,
                        generation: generation, base: base)
        let dependencies = try MacCodeDependencies.available(root: root, support: support)
        if dependencies != nil {
            try FileManager.default.createDirectory(at:
                folder.appendingPathComponent("job/node_modules", isDirectory: true),
                withIntermediateDirectories: true)
        }
        let common = try mounts(work: folder.path,
                                dependencies: dependencies)
        return try output(container, ["run"] + common + [image, "/usr/bin/python3",
                                                       "-c", testTool], timeout: 75)
    }
}
#endif
