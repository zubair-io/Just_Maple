#if os(macOS)
import Foundation

enum MacCodeSearch {
    nonisolated static let script = #"""
import json, subprocess, sys
query = json.loads(sys.argv[1])['query']
if (not isinstance(query, str) or not query or len(query) > 80 or
        any(ord(c) < 32 or ord(c) == 127 for c in query)):
    raise ValueError('invalid search')
result = subprocess.run(['/usr/bin/git', '-c', 'core.fsmonitor=false',
    '-c', 'core.hooksPath=/dev/null', '-C', '/work/job', 'grep', '-l', '-z',
    '-I', '-F', '-e', query, '--', '.'], stdin=subprocess.DEVNULL,
    stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=20)
if result.returncode not in (0, 1) or len(result.stdout) > 1048576:
    raise ValueError('search unavailable')
paths = []
for raw in result.stdout.split(b'\0'):
    if not raw:
        continue
    path = raw.decode('utf-8')
    parts = path.split('/')
    if (len(path.encode('utf-8')) > 200 or
            any(p in ('', '.', '..') or p.lower() in ('.git', '.ssh') or
                p.lower().startswith('.env') or p.lower().endswith(('.pem', '.key'))
                for p in parts)):
        continue
    paths.append(path)
paths.sort()
print(json.dumps({'query': query, 'paths': paths[:30],
                  'truncated': len(paths) > 30}, ensure_ascii=False))
"""#
}
#endif
