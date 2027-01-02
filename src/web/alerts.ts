import type { Stop } from '../../vendor/transit-angular/src/index'

export interface Decision {
  id: string
  scope: string
  label: string
  page: string
  expires?: number
  created?: number
}

export function alertsFor(spaces: any[], actor: string, choices: { key: string }[], now = Date.now()) {
  const unique = new Map<string, Decision>()
  for (const s of spaces) {
    const add = (id: string, label: string, page: string, expires?: number, created?: number) => {
      if (expires != null && expires <= now) return
      unique.set(id, { id, scope: s.id, label, page, expires, created })
    }
    const r = s.recovery
    if (r?.id && (s.role === 'owner' || (s.role === 'editor' && r.editor === actor)))
      add('recover-' + r.id, 'Owner access lost', 'people', r.expires)
    if (s.archived) continue
    if (s.id === actor) {
      for (const c of choices) add('choose-' + c.key, 'Choose a Space', 'chat')
      for (const turn of s.messages || []) {
        if (turn.corrections?.length)
          add('narrow-' + turn.id, 'Choose a review', 'chat', undefined, turn.at)
      }
    }
    if (r?.proposal && !r.accepted && r.editor === actor)
      add('nominate-' + r.proposal, 'Review nomination', 'people')
    if (s.transfer?.recipient === actor)
      add('transfer-' + s.transfer.id, 'Review ownership offer', 'people', s.transfer.expires)
    if (s.role === 'viewer') continue
    for (const j of s.jobs) {
      if (j.actor !== actor) continue
      if (j.state === 'waiting')
        add(
          'job-' + j.id,
          'Review ' + j.findings.length + ' findings',
          'chat',
          j.decision?.expires,
          j.created,
        )
      if (j.state === 'blocked')
        add(
          'job-' + j.id,
          j.decision?.state === 'expired' ? 'Review again' : 'Check blocked work',
          'chat',
          undefined,
          j.created,
        )
    }
    if (s.role === 'owner')
      for (const i of s.invitations)
        if (i.claimant) add('invite-' + i.id, 'Confirm ' + i.name, 'people', i.expires)
    for (const c of s.conflicts) add('edit-' + c.id, 'Resolve edit', 'docs', undefined, c.updated)
  }
  return [...unique.values()].sort(
    (a, b) =>
      (a.expires ?? Infinity) - (b.expires ?? Infinity) || (a.created ?? Infinity) - (b.created ?? Infinity),
  )
}

export function spaceStops(spaces: any[], me: any, alerts: Decision[], limit: number): Stop[] {
  const shown = spaces.filter((s) => !s.archived || s.recovery?.id)
  const list: Stop[] = shown.slice(0, limit + 1).map((s, i) => {
    const todo = alerts.filter((a) => a.scope === s.id)
    const others = s.members.filter((m: any) => m.id !== me.id)
    return {
      id: s.id,
      label: s.name,
      initial: i ? undefined : me.name.slice(0, 1),
      icon: s.icon,
      attention: !!todo.length,
      detail:
        todo.length > 1
          ? todo.length + ' need you · ' + todo[0].label
          : todo[0]?.label ||
            (others.length ? 'With ' + others.map((m: any) => m.name).join(', ') : 'Only you'),
    }
  })
  const left = shown.length - list.length
  if (left) {
    const hidden = alerts.filter((a) => !list.some((s) => s.id === a.scope)).length
    list.push({
      id: 'all',
      label: left + ' more spaces',
      icon: 'work',
      attention: !!hidden,
      detail: hidden ? hidden + (hidden === 1 ? ' needs you' : ' need you') : undefined,
    })
  }
  return list
}

export function focusTarget(id: string) {
  requestAnimationFrame(() => {
    const target =
      document.getElementById(id) ||
      Array.from(document.querySelectorAll<HTMLElement>('[data-stop]')).find((n) => n.dataset.stop === id)
    target?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: 'nearest' })
  })
}

export function spaceMenu(personal: boolean, page: string): Stop[] {
  const items = [
    ['chat', 'Conversation', 'chat'],
    ['notebooks', 'Notebooks', 'page'],
    ['docs', 'Documents', 'page'],
    ['people', 'People', 'all'],
    ['work', 'Work', 'work'],
    ['notes', 'Memory', 'note'],
    ['models', 'Models', 'chip'],
  ]
  return items
    .filter(([k]) => !personal || !['docs', 'notebooks', 'people'].includes(k))
    .map(([id, label, icon]) => ({ id, label, icon, current: page === id }))
}

export function groupDecisions(alerts: Decision[]) {
  const groups = new Map<string, Decision[]>()
  for (const a of alerts) {
    if (!groups.has(a.scope)) groups.set(a.scope, [])
    groups.get(a.scope)!.push(a)
  }
  return groups
}

export function describeChoice(space: any, actor: string, id: string) {
  if (!space) return ''
  const others = space.members.filter((m: any) => m.id !== actor).map((m: any) => m.name)
  return [
    others.length ? 'With ' + others.join(', ') : 'Only you',
    space.docs[0]?.title || 'No documents',
    id.slice(0, 6),
  ].join(' · ')
}
