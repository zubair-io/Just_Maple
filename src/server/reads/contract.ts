export type ReadInput = Readonly<{
  scope: string
  name: string
  alias: string
  clause: string
}>
export type Count = Readonly<{ value: number; document?: string; revision?: number }>
export interface CheckedRead {
  id: string
  version: number
  kind: 'read'
  privacy: 'space'
  minimumRole: 'viewer'
  location: 'server'
  retries: 0
  timeoutMs: number
  cost: 0
  matches: (clause: string) => boolean
  execute: (input: ReadInput) => Count | null
  // Re-read the authorized records. Only the verifier may render an answer.
  verify: (input: ReadInput, result: Count) => string | null
}
export const policy = {
  kind: 'read',
  privacy: 'space',
  minimumRole: 'viewer',
  location: 'server',
  retries: 0,
  timeoutMs: 750,
  cost: 0,
} as const
export const clean = (clause: string) =>
  clause
    .trim()
    .replace(/^(?:(?:and|then|also|please|could you|can you|would you|will you|just)\s+)*/i, '')
    .replace(/[?!;.,\s]+$/, '')
