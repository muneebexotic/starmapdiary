// Reminders are a switch in the log, not a banner over the sky. The nudge itself lives in the
// composer's placeholder, so nothing here repeats it.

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
    this.enabled = false;
    this.busy = false;
    this.timer = null;
    this.publicKey = null;

    this.handleSwitchClick = this.handleSwitchClick.bind(this);
  }

  async start() {
    this.stop();
    if (!this.api.token && !this.api.refreshToken) return;

    this.elements.reminderSwitch.addEventListener("click", this.handleSwitchClick);

    // Keeps "7 PM" meaning 7 PM wherever the phone currently is.
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    try {
      await this.api.put("/reminders/settings", { timezone });
    } catch (_error) {
      // Non-blocking: the diary works without reminders.
    }

    await this.refreshStatus();
    await this.resyncSubscription();
    this.timer = window.setInterval(() => this.refreshStatus(), STATUS_REFRESH_MS);
  }

  stop() {
    this.status = null;
    this.enabled = false;
    this.elements.reminderSwitch.removeEventListener("click", this.handleSwitchClick);

    if (this.timer) {
      window.clearInterval(this.timer);
      this.timer = null;
    }

    this.elements.iosInstallHint.hidden = true;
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

  async refreshStatus() {
    if (!this.api.token && !this.api.refreshToken) return;
    try {
      this.status = await this.api.get("/reminders/status");
    } catch (_error) {
      // Keep showing the last known state rather than flipping the switch off on a blip.
    }
    await this.render();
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

  async getPublicKey() {
    if (!this.publicKey) {
      const payload = await this.api.get("/reminders/push/public-key");
      this.publicKey = payload.publicKey;
    }
    return this.publicKey;
  }

  // On = the server has reminders enabled AND this browser is actually subscribed. Either half
  // missing means no notification would arrive, so the switch must not claim otherwise.
  async syncSubscribed() {
    if (!isPushSupported() || Notification.permission !== "granted") return false;
    return Boolean(await this.getSubscription());
  }

  // Run on every visit. The server row for this browser's endpoint is re-asserted, which keeps it
  // attached to whoever is signed in now, and a subscription made with an old server key (after a
  // key rotation) is replaced, since pushes signed with the new key would be rejected.
  async resyncSubscription() {
    if (!this.status?.enabled || !(await this.syncSubscribed())) return;

    try {
      let subscription = await this.getSubscription();
      const key = base64ToUint8Array(await this.getPublicKey());

      if (!sameKey(subscription.options?.applicationServerKey, key)) {
        await subscription.unsubscribe();
        const registration = await this.getRegistration();
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: key
        });
      }

      await this.api.post("/reminders/push/subscribe", { subscription: subscription.toJSON() });
    } catch (_error) {
      // Leave things as they are; the switch still reflects what the browser has.
    }
    await this.render();
  }

  schedule() {
    const times = this.status?.reminderTimes;
    return Array.isArray(times) && times.length ? times : DEFAULT_REMINDER_TIMES;
  }

  async render() {
    const { elements } = this;
    const available = this.status ? this.status.available !== false : true;
    const serverEnabled = this.status?.enabled === true;
    this.enabled = available && serverEnabled && (await this.syncSubscribed());

    elements.reminderSwitch.setAttribute("aria-checked", String(this.enabled));
    elements.reminderSwitch.setAttribute("aria-disabled", String(!available || this.busy));
    elements.reminderSwitch.setAttribute("aria-busy", String(this.busy));

    if (!available) {
      elements.reminderHint.textContent = "Not set up on this server.";
    } else if (this.enabled) {
      elements.reminderHint.textContent = `At ${formatSchedule(this.schedule())}, until you've written that day.`;
    } else {
      elements.reminderHint.textContent = "Off. Nothing will interrupt you.";
    }

    // Only worth mentioning when it is the reason the switch can't work.
    elements.iosInstallHint.hidden = !(available && !this.enabled && isIos() && !isStandalone());
  }

  async handleSwitchClick() {
    if (this.busy) return;
    if (this.status && this.status.available === false) {
      this.setStatus("Notifications aren't set up on this server yet.");
      return;
    }

    this.busy = true;
    await this.render();
    try {
      if (this.enabled) await this.disable();
      else await this.enable();
    } finally {
      this.busy = false;
      await this.render();
    }
  }

  async enable() {
    if (isIos() && !isStandalone()) {
      this.elements.iosInstallHint.hidden = false;
      this.setStatus("Add Star Map Diary to your Home Screen first.");
      return;
    }

    if (!isPushSupported()) {
      this.setStatus("This browser can't show reminders.");
      return;
    }

    if (Notification.permission === "denied") {
      this.setStatus("Notifications are blocked for this site in your browser settings.");
      return;
    }

    try {
      const registration =
        (await this.getRegistration()) || (await navigator.serviceWorker.register("/sw.js", { scope: "/" }));
      await navigator.serviceWorker.ready;

      let permission = Notification.permission;
      if (permission !== "granted") permission = await Notification.requestPermission();
      if (permission !== "granted") {
        this.setStatus("Reminders stay off until notifications are allowed.");
        return;
      }

      const key = base64ToUint8Array(await this.getPublicKey());
      let subscription = await registration.pushManager.getSubscription();
      if (subscription && !sameKey(subscription.options?.applicationServerKey, key)) {
        await subscription.unsubscribe();
        subscription = null;
      }
      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: key
        });
      }

      await this.api.post("/reminders/push/subscribe", { subscription: subscription.toJSON() });
      const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      await this.api.put("/reminders/settings", { enabled: true, timezone });
      await this.refreshStatus();
      this.setStatus("Reminders on. They stop for the day as soon as you've written.");
    } catch (error) {
      this.setStatus(error.message || "Could not turn reminders on.", { alert: true });
    }
  }

  async disable() {
    try {
      const subscription = await this.getSubscription();

      if (subscription) {
        await this.api.post("/reminders/push/unsubscribe", { endpoint: subscription.endpoint });
        await subscription.unsubscribe();
      }

      await this.api.put("/reminders/settings", { enabled: false });
      await this.refreshStatus();
      this.setStatus("Reminders off. Nothing will interrupt you.");
    } catch (error) {
      this.setStatus(error.message || "Could not turn reminders off.", { alert: true });
    }
  }

  // Called while signing out, with the session still valid. Removes this browser's subscription
  // on both sides so the next person to use the device doesn't inherit the reminders. Returns
  // whether there was one.
  async forgetThisDevice() {
    const subscription = await this.getSubscription();
    if (!subscription) return false;

    try {
      await this.api.post("/reminders/push/unsubscribe", { endpoint: subscription.endpoint });
    } catch (_error) {
      // The browser side is the half that matters on this device.
    }
    try {
      await subscription.unsubscribe();
    } catch (_error) {
      // Nothing further to do.
    }
    return true;
  }
}
