import { test, expect } from 'bun:test'
import './home'
const { run, one, id, documentHeads } = await import('../../src/server/store')
const { command } = await import('../../src/server/api')
const { reference } = await import('../../src/server/memory')
const owner = id(),
  editor = id(),
  viewer = id()
for (const actor of [owner, editor, viewer]) run('INSERT INTO people VALUES(?,?,1,?)', actor, actor, 'local')
function call(actor: string, scope: string, action: string, data: any = {}): any {
  return command(actor, { key: id(), scope, action, ...data })
}
const source = call(owner, owner, 'create', { name: 'Forest' }).id
const destination = call(owner, owner, 'create', { name: 'Leaves' }).id
run("INSERT INTO members VALUES(?,?,'viewer')", source, viewer)
run("INSERT INTO members VALUES(?,?,'editor')", source, editor)
call(owner, source, 'model', { model: 'local' })
const body = '  # Heading\n\n- one\n- two\n\n'
const doc = call(owner, source, 'save', { title: 'Notes', body, base: 0 }).id
test('restore copies authoritative text exactly, preserves authors and detects stale previews', () => {
  expect(documentHeads(source)[0].body).toBe(body)
  call(editor, source, 'save', { id: doc, base: 1, body: 'Second' })
  const restore = { id: doc, base: 2, from: 1 }
  expect(() => call(viewer, source, 'restore', restore)).toThrow()
  expect(() => call(owner, destination, 'restore', restore)).toThrow()
  expect(() => call(owner, source, 'restore', { ...restore, from: 9 })).toThrow()
  expect(() => call(owner, source, 'restore', { ...restore, body: 'substitution' })).toThrow()
  call(owner, source, 'save', { id: doc, base: 2, body: 'Third' })
  expect(() => call(editor, source, 'restore', restore)).toThrow('Document changed')
  const op = { ...restore, base: 3, key: id() }
  const result = call(editor, source, 'restore', op)
  expect(result).toMatchObject({ id: doc, version: 4, from: 1 })
  expect(call(editor, source, 'restore', op)).toEqual(result)
  expect(documentHeads(source)[0]).toMatchObject({ head: 4, body, actor: editor })
  expect(one('SELECT body,actor FROM revisions WHERE doc=? AND version=3', doc)).toEqual({
    body: 'Third',
    actor: owner,
  })
  expect(one('SELECT body,actor FROM revisions WHERE doc=? AND version=1', doc)).toEqual({
    body,
    actor: owner,
  })
  expect(one('SELECT restored FROM revision_info WHERE doc=? AND version=4', doc).restored).toBe(1)
})
test('decline never publishes or destroys findings and stale approvals cannot resurrect a transfer', () => {
  const { job } = call(owner, owner, 'ask', { text: 'Review Forest and copy the findings to Leaves' })
  const findings = [{ anchor: 1, quote: 'Heading', item: 'Check the heading', document: doc, revision: 1 }]
  run("UPDATE jobs SET state='waiting',findings=? WHERE id=?", JSON.stringify(findings), job)
  const choice = { id: job, generation: 1 }
  expect(() => call(editor, editor, 'decline', choice)).toThrow()
  expect(() => call(owner, owner, 'decline', { ...choice, generation: 0 })).toThrow()
  expect(() => call(owner, source, 'decline', choice)).toThrow()
  call(owner, owner, 'decline', choice)
  expect(() => call(owner, owner, 'share', { ...choice, anchors: [1] })).toThrow()
  expect(() => call(owner, owner, 'retry', choice)).toThrow()
  expect(documentHeads(destination)).toEqual([])
  const j = reference(owner, owner, job)
  expect(j.state).toBe('partial')
  expect(j.target).toBeNull()
  expect(JSON.parse(j.findings)).toEqual(findings)
  expect(call(owner, owner, 'ask', { reply: job, text: 'Expand the first finding' }).job).toBeTruthy()
})

test('a changed checklist after disclosure is rejected, even if the writer saves it perfectly', async () => {
  const { verifyFindings } = await import('../../src/server/work')
  const receiver = call(owner, owner, 'create', { name: 'Saplings' }).id
  const { job } = call(owner, owner, 'ask', { text: 'Review Forest and copy the findings to Saplings' })
  const findings = verifyFindings(
    {
      findings: [
        { quote: 'Heading', item: 'First' },
        { quote: 'one', item: 'Second' },
        { quote: 'two', item: 'Third' },
      ],
    },
    documentHeads(source),
  )
  run("UPDATE jobs SET state='waiting',findings=? WHERE id=?", JSON.stringify(findings), job)
  const { doc: target } = one('SELECT doc FROM jobs WHERE id=?', job)
  call(owner, receiver, 'save', {
    id: target,
    base: 0,
    title: 'Acceptance checklist',
    body: 'Keep this text.',
  })
  expect(call(owner, owner, 'share', { id: job, generation: 1, anchors: [1, 2, 3] }).conflict).toBeTrue()
  const handle = one('SELECT handle FROM shared_edits WHERE job=?', job).handle
  const original = one('SELECT selected FROM jobs WHERE id=?', job).selected
  const [x, y, z] = JSON.parse(original)
  for (const changed of [
    [y, x, z],
    [x, y],
    [x, x, z],
    [x, y, { ...z, item: 'Wrong' }],
    [x, y, z, { anchor: id(), item: 'Extra' }],
  ]) {
    run('UPDATE jobs SET selected=? WHERE id=?', JSON.stringify(changed), job)
    expect(() => call(owner, receiver, 'resolve', { id: handle, base: 1 })).toThrow()
    expect(documentHeads(receiver)[0].head).toBe(1)
  }
  run('UPDATE jobs SET selected=? WHERE id=?', original, job)
  const prefix = 'Keep this text.\n\n'
  for (const changed of [
    prefix + '- [ ] First\n- [ ] Second',
    prefix + '- [ ] First\n- [ ] First\n- [ ] Third',
    prefix + '- [ ] Second\n- [ ] First\n- [ ] Third',
  ]) {
    const literal = "'" + changed.replaceAll("'", "''") + "'"
    run(`CREATE TEMP TRIGGER wrong_check AFTER INSERT ON revisions WHEN new.version=2 BEGIN
      UPDATE revisions SET body=${literal} WHERE doc=new.doc AND version=new.version; END`)
    try {
      expect(() => call(owner, receiver, 'resolve', { id: handle, base: 1 })).toThrow(
        'Saved checklist failed verification',
      )
      expect(documentHeads(receiver)[0].head).toBe(1)
      expect(one('SELECT * FROM checklist_checks WHERE job=?', job)).toBeNull()
    } finally {
      run('DROP TRIGGER wrong_check')
    }
  }
  run(`CREATE TEMP TRIGGER wrong_check AFTER INSERT ON revisions WHEN new.version=2 BEGIN
    UPDATE revisions SET operation='unrelated-revision' WHERE doc=new.doc AND version=new.version; END`)
  try {
    expect(() => call(owner, receiver, 'resolve', { id: handle, base: 1 })).toThrow(
      'Saved checklist failed verification',
    )
    expect(documentHeads(receiver)[0].head).toBe(1)
    expect(one('SELECT * FROM checklist_checks WHERE job=?', job)).toBeNull()
  } finally {
    run('DROP TRIGGER wrong_check')
  }
  const receipt = call(owner, receiver, 'resolve', { id: handle, base: 1 })
  expect(receipt.count).toBe(3)
  expect(receipt.verifier).toBe('checklist-v1')
  expect(documentHeads(receiver)[0].body).toBe('Keep this text.\n\n- [ ] First\n- [ ] Second\n- [ ] Third')
})
