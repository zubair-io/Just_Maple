import { expect, test } from 'bun:test'

test('public host does not give new accounts access to host Ollama', async () => {
  const child = Bun.spawn([process.execPath, 'tests/hosted-model.ts'], {
    env: { ...process.env, JM_ORIGIN: 'https://pilot.justmaple.app' },
    stdout: 'pipe', stderr: 'pipe',
  })
  expect(await new Response(child.stderr).text()).toBe('')
  expect(await child.exited).toBe(0)
})
