import { writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
export async function trial({ a, b, nav, option, see, send, field, click, shot }) {
  const db = new DatabaseSync(process.env.JM_DATA + '/app.sqlite', { readOnly: true })
  try {
    const sessions = db
      .prepare('SELECT expires-created lifetime FROM sessions JOIN clients ON sessions.id=clients.session')
      .all()
    // The shared journey also enrolls an independent account for isolation.
    assert.equal(sessions.length, 3)
    for (const { lifetime } of sessions) assert.ok(Math.abs(lifetime - 604800000) < 1000)
    await option(a, 'Models')
    await a.getByText('Set a cost limit', { exact: true }).click()
    await field(a, 'Daily limit in USD', '1')
    await field(a, 'Fixed USD per call', '0.70')
    await click(a, 'Approve rates')
    await see(a, '$1.00 daily limit')
    await nav(b, 'Notebooks')
    await see(b, 'Shared with Zubair')
    await send(b, 'What is the heading? Answer in two words.')
    await see(b, 'Just Maple · ready', 135000)
    await see(a, '$0.70 settled')
    await send(b, 'What else is in this file?')
    await see(b, 'Daily USD allowance exceeded', 20000)
    await shot(b, 'spend-blocked')
    await a.getByText('Check charges', { exact: true }).click()
    await see(a, 'receipt · $0.70')
    await shot(a, 'spend-owner')
    await nav(a, 'Maple')
    await see(a, 'Only you')
    await send(a, 'What can members edit? Answer in one sentence.')
    await see(a, 'Just Maple · ready', 135000)
    const calls = db
      .prepare('SELECT s.name,c.actual FROM calls c LEFT JOIN spaces s ON s.id=c.payer ORDER BY c.rowid')
      .all()
    assert.deepEqual(
      calls.map((c) => c.name),
      ['Notebooks', 'Maple'],
    )
    assert.ok(calls.every((c) => c.actual > 0))
    assert.equal(db.prepare('SELECT count(*) n FROM charges').get().n, 1)
    assert.equal(db.prepare('SELECT sum(delta) total FROM settlements').get().total, 700000)
    console.log(
      'Two live local calls. One simulated $0.70 settlement. Second Notebooks dispatch refused. Maple continued. No personal fallback.',
    )
    await option(a, 'Models')
    await a.getByText('Set a cost limit', { exact: true }).click()
    await field(a, 'Daily limit in USD', '1')
    await field(a, 'Fixed USD per call', '0.25')
    await click(a, 'Approve rates')
    await see(a, '$1.00 daily limit')
    await writeFile(process.env.JM_DATA + '/no-usage', '')
    await option(a, 'Conversation')
    await send(a, 'What is the title of the document?')
    await see(a, 'Receipt pending fixture', 20000)
    await option(a, 'Models')
    await see(a, '$0.25 reserved')
    await writeFile(process.env.JM_DATA + '/advance', '')
    await see(a, '$0.25 estimated', 25000)
    await a.getByText('Check charges', { exact: true }).click()
    await a
      .getByText(/estimate · \$0.25/)
      .first()
      .click()
    await field(a, 'Corrected total in USD', '0')
    await field(a, 'Reason', 'No charge')
    await field(a, 'Evidence reference', 'Fixture row 2')
    await click(a, 'Record correction')
    await see(a, 'owner · $0.00')
    const changes = db
      .prepare("SELECT delta FROM settlements WHERE kind IN ('estimate','owner') ORDER BY rowid")
      .all()
    assert.deepEqual(
      changes.map((r) => r.delta),
      [250000, -250000],
    )
    assert.equal(db.prepare('SELECT count(*) n FROM calls').get().n, 3)
    console.log(
      'Temporal posted one estimate after simulated 15 minutes. Owner released it with evidence. No repeated dispatch.',
    )
  } finally {
    db.close()
  }
}
