import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'

export async function trial({ a, b, click, see, shot }) {
  const dir = process.env.JM_DATA
  assert.ok(dir.startsWith(process.cwd() + '/.local/trial.'))
  const state = (page) =>
    page.evaluate(async () =>
      (
        await fetch('/state', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      ).json(),
    )
  const pending = async () => (await state(a)).sections[0].jobs[0]
  const old = await pending()
  await a.getByRole('checkbox').first().check()
  await see(a, 'Share by')
  assert.equal(old.decision.expires - old.updated, 86400000)
  assert.equal(old.decision.state, 'pending')
  await shot(a, 'renew-before')
  // Advance only this approval in the disposable fixture. Keep both device
  // sessions and the Temporal worker on real clocks.
  execFileSync('bun', [
    '-e',
    `
 import { Database } from 'bun:sqlite'
 const db=new Database(process.env.JM_DATA+'/app.sqlite')
 db.transaction(()=>{
 const key=process.argv.at(-1)
 db.query("UPDATE review_decisions SET expires=expires-86401000 WHERE job=? AND state='pending'").run(key)
 })()`,
    old.id,
  ])
  await see(a, 'Approval expired', 12000)
  assert.equal(await a.getByRole('checkbox').count(), 0)
  await shot(a, 'renew-expired')
  writeFileSync(dir + '/restart', '')
  for (let i = 0; i < 100 && !existsSync(dir + '/restarted'); i++) await a.waitForTimeout(150)
  assert.ok(existsSync(dir + '/restarted'))
  await a.reload()
  await a.locator('.stn').filter({ hasText: 'Review again' }).first().click()
  const source = (await state(a)).sections.find((s) => s.id === old.source)
  const changed = await a.evaluate(
    async (s) =>
      (
        await fetch('/command', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'save',
            scope: s.id,
            epoch: s.epoch,
            key: crypto.randomUUID(),
            id: s.docs[0].id,
            base: 1,
            body: 'Owners can export a PDF. Editors can print a report. Only owners may remove a PDF. Reports preserve page numbers.',
          }),
        })
      ).json(),
    source,
  )
  assert.equal(changed.version, 2)
  await click(a, 'Review again')
  await see(a, 'Share by', 145000)
  const fresh = await pending()
  assert.equal(fresh.id, old.id)
  assert.ok(fresh.generation > old.generation)
  assert.equal(fresh.decision.state, 'pending')
  assert.ok(fresh.decision.expires > old.decision.expires)
  assert.ok(await a.getByRole('checkbox').count())
  assert.ok(fresh.findings.length && fresh.findings.every((f) => f.revision === 2))
  await shot(a, 'renew-fresh')
  assert.equal(await a.locator('input:checked').count(), 0)
  const stale = await a.evaluate(
    async (j) =>
      (
        await fetch('/command', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'share',
            scope: j.scope,
            key: crypto.randomUUID(),
            generation: j.generation,
            id: j.id,
            anchors: [1],
          }),
        })
      ).status,
    old,
  )
  assert.equal(stale, 409)
  await click(a, 'Keep private')
  await see(a, 'Review kept private')
  const reader = await state(b)
  assert.equal(reader.sections.find((s) => s.name === 'Notebooks').docs[0].head, 2)
  assert.ok(!JSON.stringify(reader).includes(old.id))
  assert.equal((await pending()).state, 'partial')
  console.log(
    'Expired a selected preview, restarted, verified fresh Muse citations from revision 2, verified empty selection and HTTP 409 on old consent. Destination unchanged.',
  )
}
