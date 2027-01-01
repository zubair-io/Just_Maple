import { expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'

function freePort() {
  const listener = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response() })
  const port = listener.port
  listener.stop(true)
  return port
}

test('one host per folder, independent homes allowed, SIGKILL releases the lease', async () => {
  const root = mkdtempSync(tmpdir() + '/jm-host-')
  const home = root + '/home'
  const origin = 'http://localhost:' + freePort()
  const children = new Set<ReturnType<typeof Bun.spawn>>()
  async function start(dir: string) {
    const port = freePort()
    const child = Bun.spawn([process.execPath, 'src/server/main.ts'], {
      env: { ...process.env, PORT: String(port), JM_DATA: dir, JM_ORIGIN: origin },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    children.add(child)
    const address = 'http://127.0.0.1:' + port + '/state'
    const ready = async () =>
      (
        await fetch(address, {
          method: 'POST',
          headers: { Host: new URL(origin).host, origin, 'Content-Type': 'application/json' },
          body: '{}',
        })
      ).ok
    for (let n = 0; n < 200; n++) {
      if (child.exitCode !== null || child.signalCode)
        return { child, ready, error: await new Response(child.stderr).text() }
      if (await ready().catch(() => false)) return { child, ready, error: '' }
      await Bun.sleep(20)
    }
    throw Error('Host did not report readiness or exit')
  }
  try {
    const first = await start(home)
    expect(first.error).toBe('')
    const identity = () => readFileSync(home + '/worker.json', 'utf8')
    const before = identity()
    symlinkSync(home, root + '/alias')
    const second = await start(root + '/alias')
    expect(second.error).toContain('already running')
    expect(second.child.exitCode).not.toBe(0)
    expect(identity() === before).toBeTrue()
    expect(await first.ready()).toBeTrue()
    const independent = await start(root + '/other')
    expect(independent.error).toBe('')
    first.child.kill('SIGKILL')
    await first.child.exited
    const busy = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: () => new Response('busy', { status: 503 }),
    })
    try {
      const failed = Bun.spawn([process.execPath, 'src/server/main.ts'], {
        env: { ...process.env, JM_ORIGIN: origin, JM_DATA: home, PORT: String(busy.port) },
        stdout: 'ignore',
        stderr: 'ignore',
      })
      children.add(failed)
      expect(await failed.exited).not.toBe(0)
      expect(identity() === before).toBeTrue()
    } finally {
      busy.stop(true)
    }
    const replacement = await start(home)
    expect(replacement.error).toBe('')
    expect(JSON.parse(identity()).queue === JSON.parse(before).queue).toBeTrue()
    expect(await independent.ready()).toBeTrue()
  } finally {
    for (const child of children) if (child.exitCode === null && !child.signalCode) child.kill()
    await Promise.all(Array.from(children, (c) => c.exited))
    rmSync(root, { recursive: true, force: true })
  }
}, 25000)
