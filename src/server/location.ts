import { mkdirSync, existsSync } from 'node:fs'
export const dir = process.env.JM_DATA || '.local/home'
mkdirSync(dir, { recursive: true, mode: 0o700 })
if (existsSync(dir + '/recovery.pending'))
  throw Error('Recovery pending. Verify the staged home before starting.')
export const origin = process.env.JM_ORIGIN || 'http://localhost:4381'
const home = new URL(origin)
if (home.origin !== origin || (home.protocol !== 'https:' && home.hostname !== 'localhost'))
  throw Error('Invalid home')
