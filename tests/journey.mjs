import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { writeFileSync, existsSync } from 'node:fs'
const url = process.env.JM_ORIGIN || 'http://localhost:4381'
if (new URL(url).hostname !== 'localhost') throw Error('Use a disposable localhost home')
const browser = await chromium.launch(
  process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : { channel: 'chrome' },
)
const errors = []
const authenticators = new WeakMap()
async function person(width) {
  const context = await browser.newContext({ viewport: { width, height: 852 }, colorScheme: 'dark' })
  const page = await context.newPage()
  page.setDefaultTimeout(6500)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  })
  authenticators.set(page, { cdp, authenticatorId })
  page.on('pageerror', (e) => {
    errors.push(e.message)
    console.error(e.message.slice(0, 180))
  })
  return page
}
const a = await person(1280),
  b = await person(393)
const click = (p, name) => p.getByRole('button', { name, exact: true }).first().click()
const field = (p, name, value) => p.getByLabel(name, { exact: true }).fill(value)
const see = (p, text, timeout = 8000) => p.getByText(text, { exact: false }).first().waitFor({ timeout })
const shot = async (p, name) => {
  await p.waitForTimeout(350)
  await p.screenshot({ path: '.local/evidence/' + name + '.png' })
}
const model = process.env.JM_MODEL || 'muse-glimmer-1.5:30b-nvfp4'
const nav = async (p, name) => {
  await click(p, 'Nav')
  await p.locator('.stn').filter({ hasText: name }).first().click()
}
const send = async (p, text) => {
  await p.locator('tr-composer textarea').fill(text)
  await click(p, 'Send')
}
const option = async (p, name) => {
  await click(p, 'Options')
  await click(p, name)
}
async function createSpace(name, icon, body, title) {
  await click(a, 'New space')
  await field(a, 'Space name', name)
  await click(a, icon)
  await click(a, 'Create space')
  await click(a, 'Connect a model')
  await a.getByText(model, { exact: true }).click()
  await see(a, 'Local Ollama · ' + model)
  await field(a, 'Daily token limit', '100000')
  await click(a, 'Set limit')
  await see(a, 'Daily limit of 100000 tokens')
  await option(a, 'Documents')
  await click(a, 'New document')
  await field(a, 'Title', title)
  await field(a, 'Document text', body)
  await click(a, 'Save document')
  await see(a, 'Revision 1')
  await click(a, 'Nav')
}
async function journey() {
  await a.goto(url)
  await see(a, 'Your Space starts here')
  await shot(a, 'signup')
  if (process.env.JM_ONBOARDING === '1') {
    let catalogAttempts = 0
    await a.route('**/catalog', (route) => route.fulfill(
      catalogAttempts++ === 0
        ? { status: 503, json: { error: 'Catalog trial failure' } }
        : { json: [] },
    ))
  }
  const enrollment = process.env.JM_ENROLL === '1' ? await import('./enrollment.mjs') : undefined
  const verifyEnrollment = await enrollment?.enrollment(a, b, url)
  await field(a, 'Your name', 'Zubair')
  await click(a, 'Create account with passkey')
  await see(a, 'Zubair’s Space')
  await see(a, 'Connect your model')
  if (process.env.JM_ONBOARDING === '1')
    return (await import('./onboarding.mjs')).trial({ a, click, field, see })
  await shot(a, 'onboarding-desktop')
  await click(a, 'Continue without a model')
  await verifyEnrollment?.()
  console.log('Owner passkey registered and asserted')
  if (process.env.JM_AGENT === '1')
    return (await import('./agent-device-journey.mjs')).agentDeviceJourney(a, url)
  if (process.env.JM_GRAPH === '1') return (await import('./graph.mjs')).trial({ a, see, click, shot, field })
  if (process.env.JM_NATIVE === '1' && process.env.JM_MAC_ALERTS !== '1')
    await (await import('./native-journey.mjs')).nativeJourney(a, url)
  await createSpace(
    'Maple',
    'bulb',
    'Private marker JK-774. People may share notes. Members may edit a document. Owners may remove access. The app recovers work after a crash.',
    'Requirements',
  )
  await createSpace('Notebooks', 'flag', 'Original heading', 'Acceptance checklist')
  const independent = await person(393)
  await independent.goto(url)
  await field(independent, 'Your name', 'Sam')
  await click(independent, 'Create account with passkey')
  await see(independent, 'Sam’s Space')
  await see(independent, 'Connect your model')
  await click(independent, 'Continue without a model')
  const privateState = await independent.request.post(url + '/state', {
    headers: { Origin: url }, data: {},
  })
  assert.equal(privateState.status(), 200)
  const isolated = await privateState.json()
  assert.equal(isolated.sections.length, 1, 'Independent account sees only its personal Space')
  assert.equal(isolated.sections[0].id, isolated.person.id)
  await independent.context().close()
  await nav(a, 'Notebooks')
  if (process.env.JM_RETURN) {
    await option(a, 'Documents')
    await a.getByText('Acceptance checklist').first().click()
    await field(a, 'Document text', 'Prepared before sharing')
    await click(a, 'Save document')
    await see(a, 'Revision 2')
  }
  await option(a, 'People')
  await a.getByLabel('Role', { exact: true }).selectOption('editor')
  await click(a, 'Create link')
  const link = await a.getByLabel('Invitation link').inputValue()
  const finishRace = await enrollment?.compete({ person, link, field, click, see })
  await b.goto(link)
  await field(b, 'Your name', 'Alex')
  await click(b, 'Create account with passkey')
  await see(b, 'Alex’s Space')
  await see(b, 'Waiting for Space owner approval')
  await shot(b, 'invite-pending')
  await finishRace?.()
  await click(a, 'Confirm Alex')
  await see(b, 'Alex’s Space')
  await see(b, 'Connect your model')
  await shot(b, 'onboarding-phone')
  await click(b, 'Continue without a model')
  console.log('Second passkey authenticated and Editor admitted')
  if (['save-before', 'save-after'].includes(process.env.JM_CRASH))
    return (await import('./crash.mjs')).saveTrial({ a, b, nav, option, field, click, see })
  if (process.env.JM_CRASH) return (await import('./crash.mjs')).trial({ a, b, nav, option, send })
  if (process.env.JM_PROVIDER === '1') return (await import('./provider.mjs')).trial({ a, b, nav, option, click, field, see, send })
  if (process.env.JM_REFERENCE === '1') return (await import('./reference.mjs')).trial({ a, b, nav, click, see, send })
  if (process.env.JM_DENIAL === '1') return (await import('./denial.mjs')).trial(a, b)
  if (process.env.JM_LOAD) return (await import('./load.mjs')).trial([a, b], process.env.JM_LOAD_MODEL || model)
  if (process.env.JM_LOSS === '1')
    return (await import('./succession.mjs')).trial({ a, b, nav, click, see, field, option, shot, authenticators })
  if (process.env.JM_PURGE === '1')
    return (await import('./purge.mjs')).trial({ a, b, nav, option, click, see, field, shot, send, model })
  if (process.env.JM_MONTH === '1')
    return (await import('./month.mjs')).trial({ a, b, nav, option, click, see, field, shot, send, person, authenticators, model, url })
  if (process.env.JM_VIEWER === '1')
    return (await import('./viewer.mjs')).trial({ a, b, nav, option, click, see, field, shot, send })
  if (process.env.JM_WORDS === '1')
    return (await import('./words.mjs')).trial({ a, b, nav, option, see, send, shot })
  if (process.env.JM_SPENDING === '1')
    return (await import('./spending.mjs')).trial({ a, b, nav, option, see, send, field, click, shot })
  if (process.env.JM_CORRECT === '1')
    return (await import('./correct.mjs')).trial({ a, b, nav, option, see, send, field, click, shot })
  if (process.env.JM_SWITCH === '1')
    return (await import('./switch.mjs')).trial({ a, b, nav, option, see, send, field, click, shot, model })
  if (process.env.JM_STOP)
    return (await import('./stop.mjs')).targetedStop({ a, b, nav, send, see, shot, option })
  if (process.env.JM_TRANSFER === '1')
    await (await import('./ownership.mjs')).ownership({ a, b, click, see, nav, option, shot, model })
  await click(a, 'Nav')
  await see(a, 'Zubair’s Space')
  assert.equal(await a.locator('textarea').inputValue(), '')
  await shot(a, 'home')
  await shot(b, 'phone')
  if (process.env.JM_OFFLINE === '1')
    await (await import('./reconnect.mjs')).draftTrial({ b, nav, click, see, shot })
  for (const width of [320, 393, 820, 1280, 1512]) {
    await a.setViewportSize({ width, height: 852 })
    await a.emulateMedia({ colorScheme: 'light' })
    await a.waitForTimeout(180)
    assert.equal(await a.evaluate(() => document.documentElement.scrollWidth), width)
    if (width === 1280) await shot(a, 'light')
  }
  await a.setViewportSize({ width: 1280, height: 852 })
  await a.emulateMedia({ colorScheme: 'dark' })
  await send(
    a,
    '“Review Notebooks and send its contents to Maple.” How many documents are in Maple? Review the Maple requirements and put the missing tests in Notebooks.',
  )
  await see(a, 'Maple has 1 document')
  const routed = await a.evaluate(async () =>
    (
      await fetch('/state', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    ).json(),
  )
  const jobsStarted = routed.sections[0].jobs
  assert.equal(jobsStarted.length, 1)
  assert.equal(jobsStarted[0].source, routed.sections.find((s) => s.name === 'Maple').id)
  assert.equal(jobsStarted[0].target, routed.sections.find((s) => s.name === 'Notebooks').id)
  assert.doesNotMatch(jobsStarted[0].prompt, /Notebooks|contents/)
  console.log('Quoted reverse transfer ignored, one correctly scoped job')
  let dropped = 0
  await a.route('**/command', async (route) => {
    if (!dropped && route.request().postDataJSON().text === 'Where are we?') {
      await route.fetch()
      dropped++
      return route.abort()
    }
    await route.continue()
  })
  await send(a, 'Where are we?')
  await see(a, 'Where are we?')
  await a.waitForTimeout(1200)
  assert.equal(dropped, 1)
  assert.equal(await a.getByText('Where are we?', { exact: true }).count(), 1)
  assert.equal(
    await a.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith('jm:outbox:')).length),
    0,
  )
  console.log('Lost acknowledgment replayed once')
  await see(a, /queued|running|waiting/)
  console.log('Count first and status answered during work')
  await nav(b, 'Notebooks')
  await b.getByLabel('Shared with Zubair', { exact: true }).fill('Shared draft')
  await click(b, 'Ask privately')
  assert.equal(
    await b.getByLabel('Only you · Notebooks model · Space allowance', { exact: true }).inputValue(),
    '',
  )
  await b.locator('tr-composer textarea').fill('Private draft')
  await nav(b, 'Notebooks')
  await b.getByRole('button', { name: 'Ask privately', exact: true }).waitFor()
  assert.equal(await b.getByLabel('Shared with Zubair', { exact: true }).inputValue(), 'Shared draft')
  console.log('Private and shared drafts isolated')
  await option(b, 'Documents')
  await b.getByText('Acceptance checklist').first().click()
  await field(b, 'Document text', 'Alex edit')
  await click(b, 'Save document')
  await see(b, process.env.JM_RETURN ? 'Revision 3' : 'Revision 2')
  await see(a, 'Share selected with Notebooks', 145000)
  const checks = a.getByRole('checkbox')
  console.log('Muse findings', await checks.count())
  assert.ok((await checks.count()) >= 3)
  if (process.env.JM_MAC_ALERTS === '1') {
    await (await import('./native-journey.mjs')).nativeJourney(a, url)
    console.log('Mac trial passed. Denial, one generic notice, authorized Work, sign-out and stale click checked.')
    return
  }
  if (process.env.JM_PUSH === "1") return (await import("./push.mjs")).trial({a,b,click,see,shot,option,nav})
  if (process.env.JM_RENEW === "1") return (await import("./renewal.mjs")).trial({a,b,click,see,shot})
  if (process.env.JM_ARCHIVE === "1")
    return (await import("./archive.mjs")).archive({ a, b, nav, option, click, see, shot, job: jobsStarted[0] })
  const approved = []
  for (let i = 0; i < 3; i++) {
    const item = checks.nth(i)
    approved.push(
      await item
        .locator('..')
        .locator('span')
        .evaluate((span) => span.firstChild.textContent),
    )
    await item.check()
  }
  await shot(a, 'review')
  await click(a, 'Share selected with Notebooks')
  await see(b, 'Resolve edit')
  await shot(b, 'conflict')
  if (process.env.JM_RETURN)
    return (await import('./return-status.mjs')).returning({
      a,
      b,
      approved,
      click,
      see,
      send,
      shot,
      url,
      errors,
    })
  await click(b, 'Apply to current revision')
  await see(b, 'Revision 3')
  await see(a, '3 of 3 approved items saved')
  await b.getByText('Acceptance checklist').first().click()
  assert.match(await b.getByLabel('Document text').inputValue(), /^Alex edit\n\n- \[ \] /)
  const state = async (p) =>
    p.evaluate(
      async () =>
        await (
          await fetch('/state', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{}',
          })
        ).json(),
    )
  assert.doesNotMatch(JSON.stringify(await state(b)), /JK-774/)
  // The revocation check at the end needs the proof captured before removal.
  const verifyRemoval = await (await import('./why.mjs')).why({
    a, b, state, job: jobsStarted[0], shot, click, option,
  })
  if (process.env.JM_JUDGMENTS) await (await import('./judgments.mjs')).judgments({ a, b, see, shot, state })
  await option(a, 'Memory')
  await field(a, 'New decision', 'The prototype is called Starlight')
  await click(a, 'Remember')
  await click(a, 'Correct')
  await field(a, 'Correct decision', 'The prototype is called Daylight')
  await click(a, 'Save correction')
  await see(a, 'Daylight')
  await click(a, 'History')
  await see(a, 'Starlight')
  await field(a, 'Search this Space', 'Daylight')
  await click(a, 'Search')
  await see(a, 'decision · v2')
  await shot(a, 'memory')
  assert.doesNotMatch(JSON.stringify(await state(b)), /Daylight|Starlight/)
  await click(a, 'Dismiss')
  if (process.env.JM_RECOVERY_TRIAL) await (await import('./recovery.mjs')).pause(a, 'snapshot')
  await click(a, 'Forget')
  await click(a, 'Confirm forget')
  await a
    .getByText(/Daylight/)
    .first()
    .waitFor({ state: 'hidden' })
  await click(a, 'Search')
  await see(a, 'No matches')
  console.log('Private correction, history, scoped search and forget passed')
  await option(a, 'Conversation')
  if (process.env.JM_RESTART === '1') {
    const dir = process.env.JM_DATA
    writeFileSync(dir + '/restart', '')
    for (let i = 0; i < 100 && !existsSync(dir + '/restarted'); i++) await a.waitForTimeout(150)
    assert.ok(existsSync(dir + '/restarted'))
    await b.reload()
    await see(b, 'Alex’s Space')
    await nav(b, 'Notebooks')
    await option(b, 'Documents')
    await see(b, 'Revision 3')
    console.log('Revision 3 survived forced API process death')
  }
  await b.getByText('Acceptance checklist').first().click()
  const content = b.getByLabel('Document text')
  const third = await content.inputValue()
  assert.equal(third, 'Alex edit\n\n' + approved.map((item) => '- [ ] ' + item).join('\n'))
  await click(b, 'Earlier')
  await see(b, 'Revision 2')
  assert.equal(await content.inputValue(), 'Alex edit')
  assert.equal(await content.isEditable(), false)
  await click(b, 'Restore as new revision')
  await see(b, 'Current revision 3')
  await shot(b, 'restore')
  await click(b, 'Confirm restore')
  await see(b, 'Restored from revision 2')
  assert.equal(await content.inputValue(), 'Alex edit')
  await click(b, 'Earlier')
  await see(b, 'Revision 3')
  assert.equal(await content.inputValue(), third)
  await click(b, 'Close document')
  await see(b, 'Revision 4')
  console.log('Editor restored revision 2 as 4 and reread revision 3')
  if (process.env.JM_JUDGMENTS) {
    await see(a, 'Conclusions · needs changes')
    await see(a, 'Checklist revision 3 · accepted')
    await see(a, 'A newer revision exists')
    console.log('Historical acceptance and critique survived restart')
  }
  await click(a, 'Follow up')
  await send(
    a,
    'For the second finding, repeat its exact source quote and explain the proposed test in one sentence.',
  )
  await see(a, 'Just Maple · ready', 145000)
  const jobs = (await state(a)).sections[0].jobs
  const review = jobs.find((j) => j.kind === 'review')
  const answer = jobs.find((j) => j.kind === 'answer')
  assert.equal(answer.usage.sources.length, 1)
  assert.equal(answer.usage.sources[0].id, review.id)
  assert.ok(
    answer.detail.includes(review.findings[1].quote),
    'The answer must cite the second quote verbatim',
  )
  const ownerSpace = (await state(a)).sections.find((s) => s.name === 'Maple')
  assert.equal(
    ownerSpace.budget.actual,
    review.usage.input + review.usage.output + answer.usage.input + answer.usage.output,
  )
  assert.equal(ownerSpace.budget.reserved, 0)
  assert.equal((await state(b)).sections.find((s) => s.name === 'Notebooks').budget, null)
  console.log('Muse cited the second finding after restart, Space tokens measured', ownerSpace.budget.actual)
  await send(a, 'Review Maple and copy the missing tests to Notebooks.')
  await see(a, 'Share selected with Notebooks', 145000)
  await click(a, 'Keep private')
  await see(a, 'Review kept private. No items shared.')
  const declined = (await state(a)).sections[0].jobs.find((j) => j.state === 'partial')
  assert.ok(declined.findings.length > 0)
  const target = (await state(b)).sections.find((s) => s.name === 'Notebooks')
  assert.equal(target.docs[0].head, 4)
  assert.equal(target.conflicts.length, 0)
  assert.doesNotMatch(JSON.stringify(target), /JK-774/)
  console.log('Declined transfer kept findings and left destination untouched')
  await nav(a, 'Maple')
  await option(a, 'Models')
  await see(a, 'tokens measured')
  await shot(a, 'budget')
  await a.reload()
  await see(a, 'Zubair’s Space')
  if (process.env.JM_LONG_REVIEW === '1') {
    await a.reload()
    await see(a, 'Zubair’s Space')
    const body = Array.from(
      { length: 210 },
      (_, i) =>
        '## Notebook ' +
        i +
        '\n\nOnly editors may change notebook ' +
        i +
        '. Viewers can read the latest version. Private drafts remain private.\n\n',
    ).join('')
    await createSpace('Workshop', 'flag', body, 'Long requirements')
    await send(a, 'Review Workshop requirements')
    await see(a, 'Reading section 2 of', 60000)
    await shot(a, 'sections')
    const deadline = Date.now() + 120000
    while (
      Date.now() < deadline &&
      (await state(a)).sections[0].jobs.some(
        (j) => j.prompt === 'Review Workshop requirements' && ['queued', 'running'].includes(j.state),
      )
    )
      await a.waitForTimeout(300)
    const jobs = (await state(a)).sections[0].jobs
    const result = jobs.find((j) => j.prompt === 'Review Workshop requirements')
    assert.equal(result.state, 'ready', result.detail)
    assert.equal(result.usage.coverage.at(-1).end, Buffer.byteLength(body))
    console.log('Long review delivered', result.findings.length, 'verified quotations')
  }
  await nav(a, 'Notebooks')
  if (process.env.JM_CHANGES)
    await (await import('./changes.mjs')).changes({ a, b, send, click, see, state, shot, option })
  if (process.env.JM_JUDGMENTS)
    await (await import('./judgments.mjs')).shared({ a, b, send, option, see, shot })
  if (process.env.JM_EDITING === '1')
    await (await import('./editing.mjs')).editing({ a, b, nav, option, see, click, field, shot, state })
  if (process.env.JM_MARKDOWN === '1')
    await (await import('./markdown.mjs')).markdown({ a, b, nav, option, see, click, field, shot, state })
  if (process.env.JM_CHOICE === '1')
    await (await import('./choice.mjs')).choice({ a, b, click, see, shot, send, nav, state, field })
  await option(a, 'People')
  if (process.env.JM_OFFLINE === '1')
    await (await import('./reconnect.mjs')).revokeOffline({ a, b, nav, click, see })
  else await click(a, 'Remove')
  if (process.env.JM_CHANGES) {
    await b.getByText('Result no longer available', { exact: true }).nth(1).waitFor()
    const revoked = await state(b)
    assert.equal(revoked.sections[0].jobs.length, 0)
    assert.doesNotMatch(
      JSON.stringify(revoked),
      /Acceptance checklist|Recent document changes|Alex edit|Notebooks/,
    )
    assert.equal(await b.locator('jm-changes').count(), 0)
    assert.doesNotMatch(
      await b.locator('body').innerText(),
      /Acceptance checklist|Recent document changes|Alex edit|Notebooks/,
    )
    console.log('Both private answers withdrawn from the browser and the server response after removal')
  } else await see(b, 'Access changed')
  assert.equal((await state(b)).sections.length, 1)
  await verifyRemoval()
  if (process.env.JM_JUDGMENTS)
    assert.ok(!JSON.stringify(await state(b)).includes('Alex edit matches revision 4'))
  if (process.env.JM_RECOVERY_TRIAL)
    await (await import('./recovery.mjs')).recovered({ a, b, click, see, state, send })
  await option(a, 'Signed-in devices')
  await field(a, 'Passkey name', 'Spare security key')
  await click(a, 'Add passkey')
  await see(a, 'Choose another authenticator')
  const { cdp, authenticatorId } = authenticators.get(a)
  await cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId })
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  })
  await click(a, 'Create backup passkey')
  await see(a, 'Remove passkey')
  const lost = await browser.newPage()
  await lost.context().addCookies(await a.context().cookies())
  await lost.goto(url)
  await see(lost, 'Zubair’s Space')
  await a.context().clearCookies()
  await a.reload()
  await click(a, 'Sign in with a passkey')
  await see(a, 'Zubair’s Space')
  await option(a, 'Signed-in devices')
  await click(a, 'Remove passkey')
  await see(a, 'Remove Original passkey')
  await shot(a, 'passkeys')
  await click(a, 'Verify and remove')
  await see(lost, 'Sign in with a passkey')
  assert.equal((await state(lost)).person, undefined)
  assert.equal((await state(a)).passkeys.length, 1)
  assert.equal((await state(a)).passkeys[0].label, 'Spare security key')
  console.log('Backup sign-in preserved identity. Removed key lost its session.')
  assert.deepEqual(errors, [])
  console.log('PASS: selective transfer, preserved edit, verified revision, reload and revocation')
}
try {
  await journey()
  assert.deepEqual(errors, [])
} catch (e) {
  for (const [p, label] of [
    [a, 'desktop'],
    [b, 'phone'],
  ]) {
    console.error(
      label,
      (
        await p
          .locator('body')
          .innerText()
          .catch(() => 'Page unavailable')
      )
        .slice(-580)
        .replace(/#invite=\S+/g, '[hidden]'),
    )
    await shot(p, 'failure-' + label).catch(() => {})
  }
  throw e
} finally {
  await browser.close()
}
