// Host-only recovery. No HTTP route or client authority to release a global slot.
if (!process.env.JM_DATA) throw Error('Set JM_DATA to the running home directory')
const { slot, clearIdle } = await import('../src/server/scheduler')
const current = slot()
if (process.argv[2] === '--confirmed-idle') {
  if (!current || current.slot !== 'unknown' || process.argv[3] !== current.attempt)
    throw Error('No matching hold')
  clearIdle(current.attempt)
  console.log('Model slot released. Usage remains reserved or estimated.')
} else if (current?.slot === 'unknown') {
  console.log('Confirm the local backend is idle before clearing attempt', current.attempt)
} else console.log(current ? 'Model slot busy' : 'No hold')
