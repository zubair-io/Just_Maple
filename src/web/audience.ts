export function audienceFor(person: any, here: any, spaces: any[], reply: any) {
  if (here.id === person.id) {
    if (!reply || reply.id === person.id) return 'Only you'
    const space = spaces.find((s) => s.id === reply.id)
    return 'Only you · ' + reply.name + (space?.model ? ' model · Space allowance' : ' · No model')
  }
  if (here.role === 'viewer')
    return 'Ask privately · ' + here.name + (here.model ? ' model · Space allowance' : ' · No model')
  return here.members.length === 1
    ? 'Only you'
    : 'Shared with ' + here.members.filter((member: any) => member.id !== person.id).map((member: any) => member.name).join(', ')
}
