// Bun caches the SQLite module across files. All child processes must use
// that same disposable home regardless of test discovery order.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
process.env.JM_DATA = mkdtempSync(tmpdir() + '/jm-test-')
