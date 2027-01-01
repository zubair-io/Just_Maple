// No caches or fetch interception. A delivery token cannot open a Space.
self.addEventListener('push', (event) => {
  event.waitUntil(
    (async () => {
      const token = event.data?.text()
      if (!token || !/^[a-f0-9-]{36}$/.test(token)) return
      const result = await fetch('/attention', {
        cache: 'no-store',
        credentials: 'same-origin',
        headers: { 'X-Maple-Alert': token },
      })
      if (!result.ok || !(await result.json()).eligible) return
      await self.registration.showNotification('Just Maple needs your attention', { tag: token })
    })(),
  )
})
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil(self.clients.openWindow('/#attention'))
})
