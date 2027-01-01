import { expect, test } from 'bun:test'

// The first-owner condition requires an isolated empty installation.
test('independent registration is available and challenges stay browser-bound for five minutes', async () => {
  const child = Bun.spawn([process.execPath, 'tests/first-owner.ts'], { stdout: 'pipe', stderr: 'pipe' })
  const output = await new Response(child.stderr).text()
  expect(output).toBe('')
  expect(await child.exited).toBe(0)
})
