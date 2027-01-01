import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { writeFile } from 'node:fs/promises'

export async function trial({ a, b, nav, option, see, send, field, click, shot, model }) {
  const db = new DatabaseSync(process.env.JM_DATA + '/app.sqlite', { readOnly: true })
  try {
    await option(a, 'Models')
    await a.getByText('scripted-first', { exact: true }).click()
    await see(a, 'Local Ollama · scripted-first')
    await option(a, 'Documents')
    await click(a, 'New document')
    await field(a, 'Title', 'Requirements')
    await field(a, 'Document text', 'Owners can remove people. Editors may update the title.')
    await click(a, 'Save document')
    await see(a, 'Revision 1')
    await option(a, 'Conversation')
    await nav(b, 'Notebooks')
    await option(b, 'Models')
    await see(b, 'Local Ollama · scripted-first')
    await option(b, 'Conversation')
    await see(b, 'Shared with Zubair')
    await send(b, 'Review Notebooks requirements')
    await see(a, 'Reading section 2 of', 30000)
    const job = () => db.prepare("SELECT * FROM jobs WHERE kind='review'").all()
    const [before] = job()
    await option(a, 'Models')
    await a.getByText(model, { exact: true }).click()
    await see(a, 'Local Ollama · ' + model)
    await see(b, 'Finishing the previous model call')
    await writeFile(process.env.JM_DATA + '/release', '')
    await option(a, 'Conversation')
    await see(b, 'Just Maple · ready', 145000)
    await see(a, 'Just Maple · ready')
    const [after] = job()
    assert.equal(job().length, 1)
    assert.equal(after.id, before.id)
    assert.equal(after.actor, before.actor)
    assert.ok(!after.findings.includes('STALE RESPONSE'))
    assert.deepEqual(
      JSON.parse(after.usage).coverage.map((r) => r.model),
      ['scripted-first', model],
    )
    const calls = db.prepare('SELECT model,actual,slot FROM calls WHERE job=? ORDER BY rowid').all(after.id)
    assert.deepEqual(
      calls.map((r) => r.model),
      ['scripted-first', 'scripted-first', model],
    )
    assert.ok(calls.every((r) => r.actual > 0 && !r.slot))
    assert.equal(db.prepare('SELECT MAX(head) v FROM documents').get().v, 1)
    await a.locator('summary').filter({ hasText: 'Why?' }).first().click()
    await see(a, model + ' · 1 checked section')
    await a.getByText('Checked total', { exact: false }).first().scrollIntoViewIfNeeded()
    await shot(a, 'switch-proof')
    await option(a, 'Models')
    await see(a, 'scripted-first · 200 measured tokens')
    await see(a, model + ' · ' + calls[2].actual + ' measured tokens')
    await option(b, 'Models')
    await see(b, 'Local Ollama · ' + model)
    assert.equal(await b.getByText('measured tokens', { exact: false }).count(), 0)
    console.log(
      'One editor review, two checked sections, stale reply discarded, original revisions preserved.',
    )
    console.log(
      'Owner ledger verified. Scripted 200 tokens including discarded call. ' +
        model +
        ' ' +
        calls[2].actual +
        ' measured tokens.',
    )
  } finally {
    db.close()
  }
}
