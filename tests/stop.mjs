import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'

export async function targetedStop({ a, b, nav, send, see, shot, option }) {
  const db = new DatabaseSync(process.env.JM_DATA + '/app.sqlite', { readOnly: true })
  const long = 'Write 400 words about what the heading means. Repeat the phrase Original heading throughout.'
  const keep = 'What is the exact text of this document? Give only the text.'
  const discard = 'What else is in the document?'
  const job = (text) =>
    db.prepare('SELECT j.* FROM jobs j JOIN messages m ON m.job=j.id WHERE m.text=?').get(text)
  const call = (text) => db.prepare('SELECT * FROM calls WHERE job=?').get(job(text).id)
  async function waitFor(predicate, timeout = 12000) {
    const deadline = Date.now() + timeout
    while (!predicate() && Date.now() < deadline) await b.waitForTimeout(100)
    assert.ok(predicate(), 'Timed out waiting for ' + predicate)
  }
  try {
    await option(a, 'Conversation')
    await nav(b, 'Notebooks')
    await send(b, long)
    await waitFor(() => job(long)?.state === 'running' && call(long)?.slot === 'busy')
    await send(b, keep)
    await waitFor(() => job(keep)?.state === 'queued')
    await send(b, discard)
    await waitFor(() => job(discard)?.state === 'queued')
    const stop = (text) =>
      b
        .getByText(text, { exact: true })
        .locator('..')
        .locator('xpath=following-sibling::*[1]')
        .getByRole('button', { name: /^Stop/ })
    const started = Date.now()
    await stop(discard).click()
    await waitFor(() => job(discard).state === 'cancelled')
    assert.equal(call(discard), undefined)
    assert.equal(job(long).state, 'running')
    assert.equal(job(keep).state, 'queued')
    console.log('Queued cancellation acknowledged in', Date.now() - started, 'ms without dispatch')
    await option(b, 'Work')
    await see(a, long)
    assert.equal(await a.getByRole('button', { name: /^Stop / }).count(), 0)
    await shot(b, 'stop-controls')
    const at = Date.now()
    await b.getByRole('button', { name: /^Stop Write 400/ }).click()
    await waitFor(() => job(long).state === 'cancelled')
    console.log('Running cancellation acknowledged in', Date.now() - at, 'ms')
    await b.waitForTimeout(300)
    assert.notEqual(call(long).slot, 'unknown', 'Lost model occupancy on stop')
    assert.equal(job(keep).state, 'queued')
    await see(b, 'Stop requested')
    await shot(b, 'stop-pending')
    await waitFor(() => job(keep).state === 'ready', 140000)
    assert.match(job(keep).detail, /Original heading/i)
    assert.equal(job(long).state, 'cancelled')
    assert.equal(job(long).usage, null)
    assert.equal(job(long).findings, null)
    assert.ok(call(long).actual > 0)
    assert.ok(call(keep).started >= call(long).finished)
    assert.equal(db.prepare('SELECT count(*) n FROM calls').get().n, 2)
    await b.reload()
    await see(b, 'Alex’s Space')
    await nav(b, 'Notebooks')
    await b.getByText('Original heading', { exact: true }).waitFor()
    await option(b, 'Work')
    await see(b, 'Stopped')
    await shot(b, 'stop-complete')
    console.log(
      'PASS: both stops survived reload. The other answer started after',
      call(keep).started - at,
      'ms of waiting. Cancelled usage',
      call(long).actual,
      'tokens.',
    )
  } finally {
    db.close()
  }
}
