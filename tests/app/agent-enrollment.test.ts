import { expect, test } from 'bun:test'
import { agentEnrollment } from '../../src/web/agent-enrollment'

const origin = 'https://pilot.justmaple.app'
const value = {
  home: origin,
  callback: 'app.justmaple.blackmaple:/device',
  state: 'a'.repeat(43),
  publicKey: 'b'.repeat(120),
  label: 'My Mac',
}
const fragment = (data: unknown) => '#agent=' + Buffer.from(JSON.stringify(data)).toString('base64url')

test('native enrollment is bound to the current home and exact app callback', () => {
  expect(agentEnrollment(fragment(value), origin)).toEqual(value)
  expect(agentEnrollment(fragment({ ...value, home: 'https://other.example' }), origin)).toBeNull()
  expect(agentEnrollment(fragment({ ...value, callback: 'https://other.example/device' }), origin)).toBeNull()
  expect(agentEnrollment(fragment({ ...value, state: 'short' }), origin)).toBeNull()
  expect(agentEnrollment(fragment({ ...value, publicKey: '' }), origin)).toBeNull()
  expect(agentEnrollment('#agent=broken', origin)).toBeNull()
})
