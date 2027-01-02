import assert from 'node:assert/strict'

export async function assertNotebookHeader(page, layout) {
  const heading = await page.locator('.page-signpost').boundingBox()
  const header = await page.locator('.page-head').boundingBox()
  const body = await page.locator('.surface').boundingBox()
  const close = await page.getByRole('button', { name: 'Close page' }).boundingBox()
  const rename = await page.getByRole('button', { name: 'Rename page' }).boundingBox()

  assert.equal(await page.locator('.page-verb').innerText(), 'Write:',
    'The Japanese Maple page verb is visible')
  assert.equal(await page.locator('.page-state').isVisible(), true,
    'The save state remains visible with the heading')
  assert.ok(heading && heading.height <= 44, 'The heading stays on one line')
  assert.ok(header && body && header.y + header.height <= body.y + 2,
    'The writing surface starts below the heading')
  assert.ok(close && heading.x + heading.width < close.x,
    'The heading leaves room for the close control')
  if (layout === 'phone') {
    assert.ok(rename && rename.height >= 44,
      'The page title remains a full-size touch target')
  }
}
