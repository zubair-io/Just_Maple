import { Component, input, signal } from '@angular/core'

@Component({
  selector: 'jm-alerts',
  styles: [
    `
      section {
        margin: 20px 0;
        padding: 18px 0;
        border-block: 1px solid var(--line);
      }
      section p {
        margin: 8px 0;
        line-height: 1.4;
      }
      .pill {
        min-height: 44px;
        margin-top: 4px;
      }
    `,
  ],
  template: `<section aria-label="Review alerts">
    <h3>Review alerts</h3>
    <p class="sub">
      This browser’s push service can see delivery times and the home’s contact address. Alerts show only
      “Just Maple needs your attention”. We’ll try once more in the last hour.
    </p>
    <p role="status">{{ status() }}</p>
    @if (available() || enabled()) {
      <button class="pill" [disabled]="busy()" (click)="toggle()">
        {{ enabled() ? 'Turn off alerts' : 'Turn on alerts' }}
      </button>
    }
  </section>`,
})
export class Alerts {
  device = input.required<string>()
  available = signal(false)
  enabled = signal(false)
  busy = signal(false)
  status = signal('Checking this browser…')
  private key = ''
  private async change(sub?: PushSubscription) {
    const response = await fetch('/devices/' + this.device() + '/notifications', {
      method: sub ? 'PUT' : 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sub || {}),
    })
    if (!response.ok) throw Error()
    this.enabled.set(!!sub)
  }
  async ngOnInit() {
    try {
      const response = await fetch('/attention', { cache: 'no-store' })
      if (!response.ok) throw Error()
      const settings = await response.json()
      this.enabled.set(settings.enabled)
      this.key = settings.publicKey
      if (!this.key) {
        this.status.set('Push is not configured on this home. Check Work for deadlines.')
        return
      }
      if (!('Notification' in window) || !('PushManager' in window) || !('serviceWorker' in navigator)) {
        this.status.set('Push unavailable. Check Work for review deadlines.')
        return
      }
      this.available.set(true)
      if (Notification.permission === 'denied') {
        if (settings.enabled) await this.change()
        this.status.set('Notifications blocked. Allow them in browser settings or check Work.')
      } else
        this.status.set(
          settings.enabled ? 'Alerts on for this session.' : 'Alerts off. Deadlines stay in Work.',
        )
    } catch {
      this.status.set('Could not check alerts. Reopen Signed-in devices to retry.')
    }
  }
  async toggle() {
    this.busy.set(true)
    try {
      if (this.enabled()) {
        await this.change()
        this.status.set('Alerts off. Deadlines stay in Work.')
        const reg = await navigator.serviceWorker?.getRegistration('/')
        await (await reg?.pushManager.getSubscription())?.unsubscribe().catch(() => false)
        return
      }
      if ((await Notification.requestPermission()) !== 'granted') {
        this.status.set('No permission granted. Deadlines stay in Work.')
        return
      }
      await navigator.serviceWorker.register('/alerts.js')
      const reg = await navigator.serviceWorker.ready
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: this.key })
      await this.change(sub)
      this.status.set('Alerts on for this session.')
    } catch {
      this.status.set('Could not change alerts. Check this browser and try again.')
    } finally {
      this.busy.set(false)
    }
  }
}
