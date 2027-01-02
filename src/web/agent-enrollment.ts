export type AgentEnrollment = {
  home: string
  callback: string
  state: string
  publicKey: string
  label: string
}

export function agentEnrollment(hash: string, origin: string): AgentEnrollment | null {
  const encoded = new URLSearchParams(hash.replace(/^#/, '')).get('agent')
  if (!encoded || encoded.length > 1024) return null
  try {
    const value = JSON.parse(atob(encoded.replaceAll('-', '+').replaceAll('_', '/')))
    if (value.home !== origin ||
        !['app.justmaple.blackmaple:/device', 'app.justmaple.blackmaple.preview:/device']
          .includes(value.callback) ||
        typeof value.state !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value.state) ||
        typeof value.publicKey !== 'string' || !/^[A-Za-z0-9_-]{100,200}$/.test(value.publicKey) ||
        typeof value.label !== 'string' || !value.label.trim() || value.label.length > 60)
      return null
    return value as AgentEnrollment
  } catch { return null }
}
