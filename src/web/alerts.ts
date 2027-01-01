export function alertsFor(spaces: any[], actor: string, choosing: boolean) {
  return spaces.flatMap((s) => [
    ...(s.id === actor && choosing
      ? [{ scope: s.id, label: 'Choose a Space', detail: 'Private request', page: 'chat' }]
      : []),
    ...(s.recovery?.proposal && !s.archived && !s.recovery.accepted && s.recovery.editor === actor
      ? [{ scope: s.id, label: 'Review nomination', detail: s.name, page: 'people' }]
      : []),
    ...(s.recovery?.id ? [{ scope: s.id, label: 'Owner access lost', detail: s.name, page: 'people' }] : []),
    ...(s.transfer?.recipient === actor
      ? [{ scope: s.id, label: 'Review ownership offer', detail: s.name, page: 'people' }]
      : []),
    ...s.jobs
      .filter(
        (j: any) => s.role !== 'viewer' && ['waiting', 'blocked'].includes(j.state) && j.actor === actor,
      )
      .map((j: any) => ({
        scope: s.id,
        label: j.state === 'waiting' ? 'Review ' + j.findings.length + ' findings' : 'Check blocked work',
        detail: j.detail,
        page: 'chat',
      })),
    ...s.invitations
      .filter((i: any) => i.claimant)
      .map((i: any) => ({
        scope: s.id,
        label: 'Confirm ' + i.name,
        detail: 'Requested ' + i.role,
        page: 'people',
      })),
    ...s.conflicts.map(() => ({
      scope: s.id,
      label: 'Resolve edit',
      detail: 'Acceptance checklist',
      page: 'docs',
    })),
  ])
}
