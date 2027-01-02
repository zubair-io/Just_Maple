export function showStartupError(error: unknown) {
  console.error('Just Maple could not start', error)
  const root = document.getElementById('app')
  const status = root?.querySelector('.startup') ?? document.createElement('main')
  status.className = 'startup'
  status.setAttribute('role', 'alert')
  const message = document.createElement('p')
  message.textContent = 'Just Maple could not start. Reload to try again.'
  const reload = document.createElement('a')
  reload.href = '/'
  reload.textContent = 'Reload Just Maple'
  status.replaceChildren(message, reload)
  root?.replaceChildren(status)
}
