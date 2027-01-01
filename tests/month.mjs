import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, existsSync } from 'node:fs'

export async function trial({
  a,
  b,
  nav,
  option,
  click,
  see,
  field,
  shot,
  send,
  person,
  authenticators,
  model,
  url,
}) {
  const file = process.env.JM_DATA + '/inputs.jsonl'
  const calls = () =>
    existsSync(file)
      ? readFileSync(file, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line))
      : []
  const latest = () => JSON.parse(calls().at(-1).messages[1].content)
  const db = new DatabaseSync(process.env.JM_DATA + '/app.sqlite', { readOnly: true })
  const answered = async (page, prompt, expected) => {
    const sql = db.prepare('SELECT state,detail FROM jobs WHERE prompt LIKE ? ORDER BY rowid DESC LIMIT 1')
    await send(page, prompt)
    for (let i = 0; i < 725; i++) {
      const job = sql.get(prompt.split('?')[0].slice(0, 26) + '%')
      if (job && !['running', 'queued'].includes(job.state)) {
        assert.equal(job.state, 'ready')
        assert.match(job.detail, expected)
        await see(page, expected)
        return
      }
      await page.waitForTimeout(200)
    }
    assert.fail('No terminal answer')
  }
  const state = (p) =>
    p.evaluate(async () =>
      (
        await fetch('/state', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
      ).json(),
    )
  const rows = (t) => db.prepare('SELECT count(*) n FROM ' + t).get().n
  for (let i = 0; i < 150 && rows('messages') < 10000; i++) await a.waitForTimeout(100)
  assert.deepEqual(['spaces', 'messages', 'revisions'].map(rows), [20, 10000, 1000])
  assert.equal(db.prepare('SELECT count(distinct at/86400000) n FROM messages').get().n, 30)
  assert.equal((await state(b)).sections.length, 2)
  console.log('Thirty days, 20 Spaces, 10,000 messages and 1,000 revisions loaded')
  await a.reload()
  await b.reload()
  await see(a, 'Zubair’s Space')
  await see(b, 'Alex’s Space')
  const c = await person(1280)
  const from = authenticators.get(b),
    to = authenticators.get(c)
  // Emulate a synced passkey in a separate profile. No session cookie is copied.
  const { credentials } = await from.cdp.send('WebAuthn.getCredentials', {
    authenticatorId: from.authenticatorId,
  })
  await to.cdp.send('WebAuthn.addCredential', {
    authenticatorId: to.authenticatorId,
    credential: credentials[0],
  })
  await c.goto(url)
  await click(c, 'Sign in with a passkey')
  await see(c, 'Alex’s Space')
  await send(b, 'What is the capital of Peru?')
  await see(b, 'Connect a local model')
  assert.equal(calls().length, 0)
  await nav(a, 'Notebooks')
  const use = async (name) => {
    await option(a, 'Models')
    await a.getByText(name, { exact: true }).click()
    await see(a, 'Local Ollama · ' + name)
  }
  await use('fixture-review')
  await send(b, 'Review Notebooks requirements')
  await see(b, 'Check the title after reopening.', 30000)
  const review = (await state(b)).sections[0].jobs.find((j) => j.kind === 'review')
  assert.equal(review.findings[1].revision, 2)
  await option(a, 'Documents')
  await a.getByText('Acceptance checklist').first().click()
  await field(a, 'Document text', 'Keep the replacement title. Save each draft.')
  await click(a, 'Save document')
  await see(a, 'Revision 3')
  await option(a, 'People')
  await field(a, 'Rename', 'Writing room')
  await click(a, 'Rename space')
  await see(a, 'Writing room')
  await use(model)
  await c.reload()
  await see(c, 'Alex’s Space')
  await option(c, 'Conversation')
  await click(c, 'Follow up')
  await see(c, 'Writing room model')
  await send(c, 'Repeat only the exact quote from the second finding.')
  await see(c, 'Based on an older revision', 145000)
  const answer = (await state(c)).sections[0].jobs.find((j) => j.usage?.outdated)
  assert.equal(answer.usage.sources.length, 1)
  assert.equal(answer.usage.sources[0].id, review.id)
  assert.ok(answer.detail.includes(review.findings[1].quote))
  assert.equal(latest().referencedResult.length, 1)
  assert.equal(latest().referencedResult[0].anchor, 2)
  assert.doesNotMatch(JSON.stringify(latest()), /replacement title|Save each draft|ZZZ413/)
  assert.equal(calls().at(-1).model, model)
  await c.locator('summary').last().click()
  await see(c, review.id.slice(0, 8))
  console.log('Second session followed the prior revision and Why cited only the original review')
  await nav(c, 'Writing room')
  await option(c, 'Memory')
  await field(c, 'Search this Space', 'Writing room pilot')
  await click(c, 'Search')
  await see(c, 'LARCH912')
  await see(c, 'message · v1 ·')
  await shot(c, 'month-search')
  await option(a, 'Memory')
  await field(a, 'New decision', 'The launch colour is Amber642')
  await click(a, 'Remember')
  await click(a, 'Correct')
  await field(a, 'Correct decision', 'The launch colour is Cobalt817')
  await click(a, 'Save correction')
  await see(a, 'Cobalt817')
  await see(c, 'Cobalt817')
  assert.equal(await c.getByText('LARCH912', { exact: false }).count(), 0)
  await option(c, 'Conversation')
  await click(c, 'Ask privately')
  await answered(c, 'What is our launch colour? Reply with only its name and number.', /Cobalt\s*817/i)
  assert.match(JSON.stringify(latest()), /Cobalt817/)
  assert.doesNotMatch(JSON.stringify(latest()), /Amber642|ZZZ413|capital of Peru/)
  const protectedJob = (await state(c)).sections[0].jobs.find((j) => /Cobalt\s*817/i.test(j.detail))
  assert.ok(protectedJob)
  await click(a, 'Forget')
  await click(a, 'Confirm forget')
  await see(c, 'Result no longer available')
  assert.doesNotMatch(JSON.stringify(await state(b)), /Amber\s*642|Cobalt\s*817/)
  await nav(b, 'Writing room')
  await option(b, 'Memory')
  await field(b, 'Search this Space', 'Cobalt817')
  await click(b, 'Search')
  await see(b, 'No matches')
  await option(b, 'Conversation')
  await click(b, 'Ask privately')
  await answered(b, 'What was the pilot code in Writing room? Reply with only the code.', /LARCH\s*912/i)
  assert.match(JSON.stringify(latest().retrieved), /LARCH912/)
  assert.deepEqual(latest().retrieved.find((r) => r.text.includes('LARCH912')).space, {
    currentName: 'Writing room',
    formerNames: ['Notebooks'],
  })
  assert.doesNotMatch(JSON.stringify(latest()), /Amber\s*642|Cobalt\s*817|ZZZ413|capital of Peru/)
  console.log('Corrected and forgotten decisions excluded from search and new Muse requests')
  await option(a, 'People')
  await a
    .locator('.row')
    .filter({ hasText: 'Alex' })
    .getByRole('button', { name: 'Remove', exact: true })
    .click()
  await a.getByRole('button', { name: 'Make Viewer', exact: true }).waitFor({ state: 'detached' })
  const count = calls().length
  for (const p of [b, c]) {
    await p.reload()
    await see(p, 'Alex’s Space')
    const current = await state(p)
    assert.equal(current.sections.length, 1)
    assert.doesNotMatch(JSON.stringify(current), /LARCH\s*912|Cobalt\s*817|Preserve the original title/)
    const status = await p.evaluate(
      async (body) =>
        (
          await fetch('/command', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          })
        ).status,
      {
        action: 'ask',
        key: crypto.randomUUID(),
        scope: current.person.id,
        reply: review.id,
        text: 'Repeat the second finding',
      },
    )
    assert.equal(status, 409)
  }
  assert.equal(calls().length, count)
  assert.equal(count, 4)
  await option(c, 'Models')
  await c.getByText(model, { exact: true }).click()
  await see(c, 'Local Ollama · ' + model)
  await option(c, 'Conversation')
  await answered(c, 'What is the capital of Italy? Give only the city.', /Rome/i)
  assert.equal(calls().length, count + 1)
  assert.doesNotMatch(
    JSON.stringify(latest()),
    /LARCH\s*912|Amber\s*642|Cobalt\s*817|Preserve the original title|ZZZ413|replacement title|Notebooks|Writing room/,
  )
  console.log('Subsequent personal call had no removed data')
  db.close()
  console.log('Removal revoked both sessions. Stale replies did not dispatch.')
}
