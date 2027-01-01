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
    if (process.env.JM_NARROW === '1') {
      return await narrow({ a, b, db, dir, send, see, click, shot, nav, option })
    }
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

async function narrow({ a, b, db, dir, send, see, click, shot, nav, option }) {
  await send(a, 'Review Maple requirements and copy findings to Notebooks')
  await see(a, 'Correct review')
  await send(a, 'Review Maple policies')
  await see(a, 'Review Maple policies')
  for (let i = 0; i < 1200 && !existsSync(dir + '/held'); i++) await a.waitForTimeout(100)
  assert.ok(existsSync(dir + '/held'))
  await send(a, 'Actually only review the first document')
  await see(a, 'Which review should change?')
  await a.reload()
  await see(a, 'Choose a review')
  await a.locator('.stn').filter({ hasText: 'Zubair’s Space' }).first().click()
  await see(a, 'Which review should change?')
  const region = a.getByRole('region', { name: 'Review correction' })
  await a.waitForFunction(() => document.activeElement?.id.startsWith('narrow-'))
  const buttons = region.getByRole('button', { name: /Recheck Requirements/ })
  assert.equal(await buttons.count(), 2)
  const jobs = () => db.prepare('SELECT * FROM jobs ORDER BY rowid').all()
  assert.deepEqual(
    jobs().map((j) => j.generation),
    [1, 1],
  )
  await region.scrollIntoViewIfNeeded()
  await shot(a, 'narrow')
  await a.setViewportSize({ width: 393, height: 852 })
  await a.emulateMedia({ colorScheme: 'light' })
  await region.scrollIntoViewIfNeeded()
  assert.equal(await a.evaluate(() => document.documentElement.scrollWidth), 393)
  await shot(a, 'narrow-phone')
  await buttons.filter({ hasText: 'For Notebooks' }).press('Enter')
  await see(a, 'Revised review · Requirements · Notebooks')
  await a.waitForFunction((id) => document.activeElement?.id === 'job-' + id, jobs()[0].id)
  assert.deepEqual(
    jobs().map((j) => j.generation),
    [2, 1],
  )
  console.log(
    'Two open reviews survived reload. Only the selected transfer changed from keyboard on phone layout.',
  )
  await click(a, 'Stop Review Maple policies')
  await see(a, 'Just Maple · stopped')
  await writeFile(dir + '/release', '1')
  await see(a, 'Share selected with Notebooks', 145000)
  const [j, other] = jobs()
  assert.equal(other.state, 'cancelled')
  assert.equal(JSON.parse(j.inputs).docs.length, 1)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM calls WHERE actual>0 AND slot IS NULL').get().n, 2)
  assert.equal(db.prepare('SELECT MAX(head) n FROM documents').get().n, 1)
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
  console.log('Two Muse receipts, original answer fenced, authorized Editor read approved revision 2.')
}
