import assert from 'node:assert/strict'
import { writeFileSync, existsSync } from 'node:fs'
export async function trial({ a, see, click, shot, field }) {
  const dir = process.env.JM_DATA
  for (const n of [0, 4, 20, 100]) {
    if (n) {
      writeFileSync(dir + '/add-' + n, '')
      for (let i = 0; i < 50 && !existsSync(dir + '/added-' + n); i++) await a.waitForTimeout(100)
      await a.reload()
      await see(a, 'Zubair’s Space')
      await a
        .locator('.stn')
        .nth(n === 4 ? 4 : 9)
        .waitFor()
    }
    const count = n === 100 ? 107 : n === 20 ? 16 : n === 4 ? 1 : 0
    if (n === 4) await shot(a, 'graph-desktop')
    const graph = a.locator('tr-network')
    const summary = a.locator('#summary')
    const focused = async (selector) => a.waitForFunction((s) => document.activeElement.matches(s), selector)
    const key = (k) => a.keyboard.press(k)
    await see(a, count ? count + (count === 1 ? ' needs you' : ' need you') : 'Nothing needs you')
    for (const width of [320, 393, 820, 1512, 1280]) {
      await a.setViewportSize({ width, height: 852 })
      const limit = width < 700 ? 4 : 8
      for (const colorScheme of ['light', 'dark']) {
        await a.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
        for (const size of [32, 16]) {
          await a.evaluate((s) => (document.documentElement.style.fontSize = s + 'px'), size)
          const nodes = graph.locator('.stn')
          await a.waitForFunction(
            (x) => document.querySelectorAll('.stn').length === x,
            1 + Math.min(n, limit) + Number(n > limit),
          )
          assert.equal(
            await nodes
              .first()
              .locator('small')
              .evaluate((s) => getComputedStyle(s).fontSize),
            size + 'px',
          )
          assert.equal(
            await summary.innerText(),
            count ? count + (count === 1 ? ' needs you' : ' need you') : 'Nothing needs you',
          )
          if (n > limit)
            assert.match(
              await nodes.last().innerText(),
              new RegExp(n - limit + ' more spaces\\s+' + (count - (limit === 4 ? 1 : 4)) + ' need you', 'i'),
            )
          if (width < 700)
            assert.equal(
              new Set(
                await graph
                  .locator('.stn i')
                  .evaluateAll((icons) => icons.map((i) => i.getBoundingClientRect().left)),
              ).size,
              1,
            )
          const clipped = await a
            .locator('.space-map button,.path>button,.space-map,.space-map small,.space-map b')
            .evaluateAll((nodes) =>
              nodes
                .filter((el) => {
                  const r = el.getBoundingClientRect()
                  return (
                    r.left < -1 ||
                    r.right > innerWidth + 1 ||
                    (el.tagName === 'BUTTON' &&
                      (r.height < 44 || r.width < 44 || el.scrollWidth > el.clientWidth + 1))
                  )
                })
                .map((el) => el.innerText),
            )
          assert.deepEqual(clipped, [], [n, width, colorScheme, size, clipped].join(' '))
          if (size === 16 && n === 4 && width === 1280 && colorScheme === 'dark')
            await shot(a, 'graph-desktop')
          if (size === 16 && n === 4 && width === 393 && colorScheme === 'light') await shot(a, 'graph-phone')
        }
      }
    }
    console.log(
      n,
      'neighbours,',
      count,
      'decisions checked at 320/393/820/1512/1280, light/dark and 100/200%',
    )
    if (n === 4) {
      const tree = await a.locator('body').ariaSnapshot()
      assert.match(
        tree,
        /textbox "Only you"[\s\S]*Zubair’s Space[\s\S]*1 needs you[\s\S]*Family[\s\S]*All spaces/,
      )
      await graph.locator('.warn').focus()
      await key('Enter')
      await focused('[id^="invite-"]')
      await key('Escape')
      await focused('.stn.warn')
      const box = a.locator('tr-composer textarea')
      await box.focus()
      await a.keyboard.type('Private draft')
      await a.locator('.thread').waitFor()
      assert.equal(await box.inputValue(), 'Private draft')
      await key('Escape')
      await graph.waitFor()
      assert.equal(await box.inputValue(), 'Private draft')
      await box.fill('')
    }
    if (n === 100) {
      await summary.focus()
      await key('Enter')
      await focused('[id^="work-"]')
      assert.equal(await a.locator('.decision').count(), 107)
      assert.match(await a.locator(':focus').innerText(), /Reader 100-11/)
      await key('Enter')
      await focused('[id^="invite-"]')
      assert.match(await a.locator(':focus').innerText(), /Reader 100-11/)
      await key('Escape')
      await focused('[id^="work-"]')
      await key('Escape')
      await focused('#summary')
      await graph.locator('.stn').last().click()
      await focused('#find-space')
      assert.equal(await a.locator('[id^="space-"]').count(), 101)
      await field(a, 'Find a space', 'Study 100')
      await a.locator('.decision').nth(4).waitFor()
      await shot(a, 'graph-list')
      await key('Tab')
      await focused('[id^="space-"]')
      await key('Tab')
      await focused('[id^="list-"]')
      await key('Enter')
      await focused('[id^="invite-"]')
      assert.match(await a.locator(':focus').innerText(), /Reader 100-11/)
      await key('Escape')
      await focused('[id^="list-"]')
      assert.equal(await a.locator('#find-space').inputValue(), 'Study 100')
      await key('Enter')
      await focused('[id^="invite-"]')
      await a.locator(':focus').getByRole('button', { name: 'Revoke' }).click()
      await see(a, '106 need you')
      console.log(
        'Exact recipient opened from graph, Work and filtered list. Escape restored focus. Revocation cleared one marker.',
      )
    }
  }
}
