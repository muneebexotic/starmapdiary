// Reminders are a switch in the log, not a banner over the sky. The nudge itself lives in the
// composer's placeholder, so nothing here repeats it.
//
// The switch answers the tap immediately and does the slow part (permission, the browser's push
// service, the server) afterwards. Taps made while that is happening aren't ignored: the switch
// follows the latest one and the work catches up, so it can't get stuck halfway.

// What the server sends unless it's configured otherwise. Only used to word the hint before the
// first status request comes back.
const DEFAULT_REMINDER_TIMES = ["13:00:00", "19:00:00", "22:00:00"];
const REMINDER_TAG = "nightly-reminder";
const STATUS_REFRESH_MS = 5 * 60 * 1000;

function isPushSupported() {
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

function isIos() {
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent || "") ||
    // iPadOS reports itself as a Mac; the touch points give it away.
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

function isStandalone() {
  return window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
}

function base64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

function sameKey(buffer, expected) {
  if (!buffer) return false;
  const actual = new Uint8Array(buffer);
  if (actual.length !== expected.length) return false;
  return actual.every((value, i) => value === expected[i]);
}

function browserTimezone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

export function formatReminderTime(time) {
  const [hours, minutes] = String(time).split(":").map(Number);
  const date = new Date(2000, 0, 1, hours || 0, minutes || 0);
  return date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

// "1:00 PM, 7:00 PM and 10:00 PM", in the reader's own language and clock.
export function formatSchedule(times) {
  const labels = times.map(formatReminderTime);
  try {
    return new Intl.ListFormat(undefined, { style: "long", type: "conjunction" }).format(labels);
  } catch (_error) {
    return labels.join(", ");
  }
}

export class ReminderManager {
  constructor({ api, elements, setStatus }) {
    this.api = api;
    this.elements = elements;
    this.setStatus = setStatus;

    this.status = null;
    // Whether this browser currently holds a push subscription.
    this.subscribed = false;
    // Where the switch is heading while work is in flight; null when settled.
    this.desired = null;
    this.working = false;
    this.permissionRequest = null;
    this.publicKey = null;
    this.timer = null;
    this.active = false;

    this.handleSwitchClick = this.handleSwitchClick.bind(this);
  }

  // On means the server will send AND this browser can receive. Either half missing means no
  // notification would arrive, so the switch must not claim otherwise.
  get actual() {
    return this.isAvailable() && this.status?.enabled === true && this.subscribed;
  }

  get shownOn() {
    return this.desired ?? this.actual;
  }

  isAvailable() {
    return this.status ? this.status.available !== false : true;
  }

  async start() {
    this.stop();
    if (!this.api.token && !this.api.refreshToken) return;

    this.active = true;
    this.elements.reminderSwitch.addEventListener("click", this.handleSwitchClick);

    // Registered up front so turning reminders on later doesn't wait for a worker to install.
    if (isPushSupported()) navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {});

    const [subscribed] = await Promise.all([
      this.readSubscribed(),
      // Keeps "7 PM" meaning 7 PM wherever the phone currently is, and brings the status back
      // in the same request.
      this.api
        .put("/reminders/settings", { timezone: browserTimezone() })
        .then((response) => this.applyStatus(response.status))
        .catch(() => this.refreshStatus({ render: false }))
    ]);
    if (!this.active) return;
    this.subscribed = subscribed;
    this.render();

    this.resyncSubscription();
    this.timer = window.setInterval(() => this.refreshStatus(), STATUS_REFRESH_MS);
  }

  stop() {
    this.active = false;
    this.status = null;
    this.subscribed = false;
    this.desired = null;
    this.permissionRequest = null;
    this.elements.reminderSwitch.removeEventListener("click", this.handleSwitchClick);

    if (this.timer) {
      window.clearInterval(this.timer);
      this.timer = null;
    }

    this.elements.iosInstallHint.hidden = true;
  }

  applyStatus(status) {
    if (!status) return;
    this.status = status;
    if (status.publicKey) this.publicKey = status.publicKey;
  }

  // Once today has an entry, a reminder still sitting in the notification tray is out of date.
  async onEntrySaved() {
    await Promise.all([this.refreshStatus(), this.clearDeliveredReminders()]);
  }

  async clearDeliveredReminders() {
    const registration = await this.getRegistration();
    if (!registration?.getNotifications) return;
    try {
      const shown = await registration.getNotifications({ tag: REMINDER_TAG });
      shown.forEach((notification) => notification.close());
    } catch (_error) {
      // Nothing to tidy.
    }
  }

  async refreshStatus({ render = true } = {}) {
    if (!this.api.token && !this.api.refreshToken) return;
    try {
      const status = await this.api.get("/reminders/status");
      // A toggle in flight owns the state; an older answer arriving now must not undo it.
      if (!this.working) this.applyStatus(status);
    } catch (_error) {
      // Keep showing the last known state rather than flipping the switch off on a blip.
    }
    if (!this.working) this.subscribed = await this.readSubscribed();
    if (render && this.active) this.render();
  }

  async getRegistration() {
    if (!isPushSupported()) return null;
    try {
      return (await navigator.serviceWorker.getRegistration("/")) || null;
    } catch (_error) {
      return null;
    }
  }

  async getSubscription() {
    const registration = await this.getRegistration();
    if (!registration) return null;
    try {
      return await registration.pushManager.getSubscription();
    } catch (_error) {
      return null;
    }
  }

  async readSubscribed() {
    if (!isPushSupported() || Notification.permission !== "granted") return false;
    return Boolean(await this.getSubscription());
  }

  async getPublicKey() {
    if (!this.publicKey) {
      const payload = await this.api.get("/reminders/push/public-key");
      this.publicKey = payload.publicKey;
    }
    return this.publicKey;
  }

  async ensureRegistration() {
    let registration = await this.getRegistration();
    if (!registration) registration = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
    // A worker that has only just installed has to activate before it can subscribe.
    if (!registration.active) registration = await navigator.serviceWorker.ready;
    return registration;
  }

  // Run on every visit, in the background. Re-asserting this browser's subscription keeps it
  // attached to whoever is signed in now, and one made with an old server key (after a key
  // rotation) is replaced, since pushes signed with the new key would be rejected.
  async resyncSubscription() {
    if (this.working || !this.status?.enabled || !this.subscribed) return;

    try {
      const registration = await this.ensureRegistration();
      let subscription = await registration.pushManager.getSubscription();
      if (!subscription) return;
      const key = base64ToUint8Array(await this.getPublicKey());

      if (!sameKey(subscription.options?.applicationServerKey, key)) {
        await subscription.unsubscribe();
        subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      }

      if (this.working || !this.active) return;
      const response = await this.api.put("/reminders/settings", { subscription: subscription.toJSON() });
      if (!this.working) this.applyStatus(response.status);
    } catch (_error) {
      // Leave things as they are; the switch still reflects what the browser has.
    }
  }

  render() {
    const { elements } = this;
    const available = this.isAvailable();
    const on = available && this.shownOn;

    elements.reminderSwitch.setAttribute("aria-checked", String(on));
    elements.reminderSwitch.setAttribute("aria-disabled", String(!available));
    elements.reminderSwitch.setAttribute("aria-busy", String(this.working));

    const times = this.status?.reminderTimes?.length ? this.status.reminderTimes : DEFAULT_REMINDER_TIMES;
    if (!available) {
      elements.reminderHint.textContent = "Not set up on this server.";
    } else if (on) {
      elements.reminderHint.textContent = `At ${formatSchedule(times)}, until you've written that day.`;
    } else {
      elements.reminderHint.textContent = "Off. Nothing will interrupt you.";
    }

    // Only worth mentioning when it is the reason the switch can't work.
    elements.iosInstallHint.hidden = !(available && !on && isIos() && !isStandalone());
  }

  // Why reminders can't be turned on here at all, if they can't.
  enableBlocker() {
    if (isIos() && !isStandalone()) return "Add Star Map Diary to your Home Screen first.";
    if (!isPushSupported()) return "This browser can't show reminders.";
    if (Notification.permission === "denied") {
      return "Notifications are blocked for this site in your browser settings.";
    }
    return null;
  }

  handleSwitchClick() {
    if (!this.isAvailable()) {
      this.setStatus("Notifications aren't set up on this server yet.");
      return;
    }

    const target = !this.shownOn;

    if (target) {
      const blocker = this.enableBlocker();
      if (blocker) {
        if (isIos() && !isStandalone()) this.elements.iosInstallHint.hidden = false;
        this.setStatus(blocker);
        return;
      }
      // Asked for here, inside the tap itself. Safari on iPhone only shows the permission prompt
      // for a direct tap, and asking after a few awaits silently gets "no".
      if (Notification.permission === "default" && !this.permissionRequest) {
        this.permissionRequest = Notification.requestPermission();
      }
    }

    this.desired = target;
    this.render();
    this.reconcile();
  }

  // Works towards whatever the switch shows now, however many times it was flipped meanwhile.
  async reconcile() {
    if (this.working) return;
    this.working = true;
    this.render();

    let result = null;
    try {
      while (this.active && this.desired !== null && this.desired !== this.actual) {
        result = this.desired ? await this.turnOn() : await this.turnOff();
        if (!result.ok) break;
      }
    } finally {
      this.working = false;
      this.desired = null;
      if (this.active) {
        this.render();
        if (result?.message) this.setStatus(result.message, { alert: !result.ok });
      }
    }
  }

  async turnOn() {
    try {
      if (this.permissionRequest) {
        await this.permissionRequest;
        this.permissionRequest = null;
      }
      if (Notification.permission !== "granted") {
        return { ok: false, message: "Reminders stay off until notifications are allowed." };
      }

      const registration = await this.ensureRegistration();
      const key = base64ToUint8Array(await this.getPublicKey());
      let subscription = await registration.pushManager.getSubscription();
      if (subscription && !sameKey(subscription.options?.applicationServerKey, key)) {
        await subscription.unsubscribe();
        subscription = null;
      }
      if (!subscription) {
        subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      }

      const response = await this.api.put("/reminders/settings", {
        enabled: true,
        timezone: browserTimezone(),
        subscription: subscription.toJSON()
      });
      this.applyStatus(response.status);
      this.subscribed = true;
      return { ok: true, message: "Reminders on. They stop for the day as soon as you've written." };
    } catch (error) {
      this.permissionRequest = null;
      this.subscribed = await this.readSubscribed();
      return { ok: false, message: error.message || "Could not turn reminders on." };
    }
  }

  async turnOff() {
    try {
      const subscription = await this.getSubscription();
      // The browser forgets the subscription while the server is told; neither waits on the other.
      const [response] = await Promise.all([
        this.api.put("/reminders/settings", {
          enabled: false,
          timezone: browserTimezone(),
          endpoint: subscription?.endpoint || ""
        }),
        subscription ? subscription.unsubscribe().catch(() => false) : null
      ]);
      this.applyStatus(response.status);
      this.subscribed = false;
      return { ok: true, message: "Reminders off. Nothing will interrupt you." };
    } catch (error) {
      this.subscribed = await this.readSubscribed();
      return { ok: false, message: error.message || "Could not turn reminders off." };
    }
  }

  // Called while signing out, with the session still valid. Removes this browser's subscription
  // on both sides so the next person to use the device doesn't inherit the reminders. Returns
  // whether there was one.
  async forgetThisDevice() {
    const subscription = await this.getSubscription();
    if (!subscription) return false;

    await Promise.all([
      this.api.post("/reminders/push/unsubscribe", { endpoint: subscription.endpoint }).catch(() => {}),
      subscription.unsubscribe().catch(() => {})
    ]);
    return true;
  }
}
