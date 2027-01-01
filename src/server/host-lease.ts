import { Database } from 'bun:sqlite'
import { dir } from './location'

// This independent, empty database holds only a process-lifetime OS lock.
// Never unlink it. A second handle to the same inode must contend even
// through a symlink. Process death releases the lock without a stale PID file.
const lease = new Database(dir + '/host.lock.sqlite', { create: true })
try {
  lease.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE')
} catch (error) {
  lease.close()
  if ((error as { code?: string }).code === 'SQLITE_BUSY')
    throw Error('Just Maple is already running in this data folder.')
  throw error
}
process.once('exit', () => lease.close())
