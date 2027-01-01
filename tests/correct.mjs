import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
export async function trial({ a, b, nav, option, see, send, field, click, shot }) {
  const dir = process.env.JM_DATA
  const db = new DatabaseSync(dir + '/app.sqlite', { readOnly: true })
  try {
    await nav(a, 'Maple')
    await option(a, 'Documents')
    await click(a, 'New document')
    await field(a, 'Title', 'Publishing')
    await field(a, 'Document text', 'Editors must confirm publication before release.')
    await click(a, 'Save document')
    await see(a, 'Revision 1')
    await click(a, 'Nav')
    await see(a, 'Zubair’s Space')
    await send(a, 'Review Maple requirements')
    await see(a, 'Correct review')
    for (let i = 0; i < 1200 && !existsSync(dir + '/held'); i++) await a.waitForTimeout(100)
    assert.ok(existsSync(dir + '/held'))
    console.log('Original Muse response held before publication')
    await click(a, 'Correct review')
    await a.getByLabel(/Requirements · revision/).uncheck()
    await a.getByLabel('Destination').selectOption({ label: 'Notebooks' })
    await shot(a, 'correct')
    await click(a, 'Recheck documents')
    await see(a, 'Revised review · Publishing · Notebooks')
    await writeFile(dir + '/release', '1')
    await see(a, 'Share selected with Notebooks', 145000)
    const rows = () => db.prepare("SELECT * FROM jobs WHERE kind='review'").all()
    const [j] = rows()
    assert.equal(rows().length, 1)
    assert.equal(j.generation, 2)
    assert.ok(!j.findings.includes('JK-774'))
    assert.ok(
      JSON.parse(j.findings).every((f) =>
        'Editors must confirm publication before release.'.includes(f.quote),
      ),
    )
    assert.equal(
      db.prepare('SELECT COUNT(*) n FROM calls WHERE job=? AND actual>0 AND slot IS NULL').get(j.id).n,
      2,
    )
    assert.equal(db.prepare('SELECT MAX(head) n FROM documents').get().n, 1)
    console.log('One review, two metered calls, one document in fresh findings, no automatic writes')
    await a.getByRole('checkbox').first().check()
    await click(a, 'Share selected with Notebooks')
    await see(a, 'checklist save verified', 30000)
    await nav(b, 'Notebooks')
    await option(b, 'Documents')
    await b.getByText('Acceptance checklist').first().click()
    await see(b, 'Revision 2')
    const body = await b.getByLabel('Document text').inputValue()
    assert.ok(body.includes(JSON.parse(j.findings)[0].item))
    assert.ok(!body.includes('JK-774'))
    console.log('Editor verified only the freshly authorized finding at revision 2')
  } finally {
    db.close()
  }
}
