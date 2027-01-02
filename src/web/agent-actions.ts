import { startAuthentication } from '@simplewebauthn/browser'
import { api } from './delivery'
import type { AgentEnrollment } from './agent-enrollment'

export async function verifyAgentDevice(enrollment: AgentEnrollment | null, device?: string) {
  if (!device && !enrollment) throw Error('No Mac is waiting to connect')
  const request = device
    ? { kind: 'agentRevoke', device }
    : { kind: 'agentRegister', name: enrollment!.label, publicKey: enrollment!.publicKey }
  const started = await api('auth/begin', request)
  const response = await startAuthentication({ optionsJSON: started.options })
  const result = await api('auth/finish', { key: started.key, response })
  return device ? null : enrollment!.callback + '?' +
    new URLSearchParams({ state: enrollment!.state, device: result.device })
}
