import assert from 'node:assert/strict'
import './app/home'
const { binding, connect, models, transport } = await import('../src/server/providers')
const { id, run } = await import('../src/server/store')
const person = id()
run('INSERT INTO people VALUES(?,?,1,NULL)', person, 'Hosted person')
assert.equal(binding(person).localAvailable, false)
assert.throws(() => transport(person), /Connect a model provider/)
await assert.rejects(models(person, person), /Connect a model provider/)
await assert.rejects(
  connect(person, person, { key: id(), endpoint: 'http://127.0.0.1:11434/v1', credential: 'unused' }, () => {}),
  /public HTTPS model endpoint/,
)
await assert.rejects(
  connect(person, person, { key: id(), endpoint: 'https://192.168.1.1/v1', credential: 'unused' }, () => {}),
  /public HTTPS model endpoint/,
)
