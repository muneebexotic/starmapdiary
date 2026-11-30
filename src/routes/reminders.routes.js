const express = require("express");
const { requireAuth, sendDataError } = require("../middleware/auth");
const { env } = require("../config/env");
const { getAdminClient } = require("../lib/supabase-admin");
const {
  computeReminderStatus,
  coerceSettingsRow,
  getReminderSettingsRow
} = require("../services/reminders/status");
const { getReminderSchedule } = require("../services/reminders/schedule");
const { validateTimezone } = require("../services/reminders/time");

const router = express.Router();

router.use(requireAuth);

function clientTimezone(req) {
  return String(req.headers["x-client-timezone"] || "").trim();
}

function remindersOff(res) {
  return res.status(503).json({ error: "Reminders are switched off on this server." });
}

const OFF_STATUS = {
  completedToday: false,
  nextDueAt: null,
  timezone: "UTC",
  enabled: false,
  available: false,
  reminderTimes: [],
  publicKey: null
};

// The public key travels with the status so turning reminders on doesn't need a request of its
// own just to fetch it.
async function buildStatus(req, settingsRow) {
  const status = await computeReminderStatus({
    scopedClient: req.auth.scopedClient,
    userId: req.auth.user.id,
    // No row yet means nobody has turned reminders on.
    settingsRow: settingsRow || { enabled: false },
    fallbackTimezone: clientTimezone(req)
  });
  return { ...status, available: Boolean(env.vapidPublicKey), publicKey: env.vapidPublicKey || null };
}

function readSubscription(body) {
  const subscription = body?.subscription;
  const endpoint = typeof subscription?.endpoint === "string" ? subscription.endpoint : "";
  const p256dh = subscription?.keys?.p256dh;
  const auth = subscription?.keys?.auth;
  if (!/^https:\/\//.test(endpoint) || !p256dh || !auth) return null;
  return { endpoint, p256dh, auth };
}

// A push endpoint belongs to a browser, not to an account. When a second person signs in on the
// same browser, the endpoint row still carries the first person's user_id, and RLS rightly
// refuses to let the newcomer overwrite it. Holding the endpoint is proof of being on that
// browser, so the row is handed over — otherwise the first person keeps getting the second
// person's reminders and the second gets nothing.
async function releaseEndpointFromOtherUsers(endpoint, userId) {
  if (!env.supabaseServiceRoleKey) return;
  const { error } = await getAdminClient()
    .from("push_subscriptions")
    .delete()
    .eq("endpoint", endpoint)
    .neq("user_id", userId);

  if (error) console.warn(`[reminders] could not release push endpoint: ${error.message}`);
}

async function saveSubscription(req, { endpoint, p256dh, auth }) {
  await releaseEndpointFromOtherUsers(endpoint, req.auth.user.id);

  const { error } = await req.auth.scopedClient.from("push_subscriptions").upsert(
    {
      user_id: req.auth.user.id,
      endpoint,
      p256dh,
      auth,
      user_agent: String(req.headers["user-agent"] || "").slice(0, 400),
      enabled: true,
      updated_at: new Date().toISOString()
    },
    { onConflict: "endpoint" }
  );

  if (error) throw new Error(error.message);
}

async function removeSubscription(req, endpoint) {
  const { error } = await req.auth.scopedClient
    .from("push_subscriptions")
    .delete()
    .eq("user_id", req.auth.user.id)
    .eq("endpoint", endpoint);

  if (error) throw new Error(error.message);
}

router.get("/status", async (req, res) => {
  if (!env.remindersEnabled) return res.json(OFF_STATUS);

  try {
    const settingsRow = await getReminderSettingsRow(req.auth.scopedClient, req.auth.user.id);
    return res.json(await buildStatus(req, settingsRow));
  } catch (error) {
    return sendDataError(req, res, error, "Failed to load reminder status.");
  }
});

// Everything a reminder switch needs in one request: save the timezone and on/off state,
// register or forget this browser's push subscription, and answer with the new status.
//   { timezone?, enabled?, subscription?, endpoint? }
// `subscription` registers this browser; `endpoint` removes it.
router.put("/settings", async (req, res) => {
  if (!env.remindersEnabled) return remindersOff(res);

  const subscription = req.body?.subscription ? readSubscription(req.body) : null;
  if (req.body?.subscription && !subscription) {
    return res.status(400).json({ error: "Invalid push subscription payload." });
  }
  const endpointToRemove = typeof req.body?.endpoint === "string" ? req.body.endpoint.trim() : "";

  try {
    const hasTimezone = typeof req.body?.timezone === "string";
    const hasEnabled = typeof req.body?.enabled === "boolean";

    // Only read the stored row when the request leaves something out.
    let existingSettings = null;
    if (!hasTimezone || !hasEnabled) {
      const existing = await getReminderSettingsRow(req.auth.scopedClient, req.auth.user.id);
      // A brand-new row starts switched off: the app writes the timezone on every visit, and
      // that alone must not opt anyone into notifications.
      existingSettings = coerceSettingsRow(existing || { enabled: false }, {
        fallbackTimezone: clientTimezone(req)
      });
    }

    const timezone = hasTimezone ? req.body.timezone : existingSettings.timezone;
    const enabled = hasEnabled ? req.body.enabled : existingSettings.enabled;
    if (!validateTimezone(timezone)) {
      return res.status(400).json({ error: "Invalid timezone." });
    }

    const row = {
      user_id: req.auth.user.id,
      timezone,
      enabled,
      // The times aren't chosen per person; the row just records the schedule in force.
      reminder_times: getReminderSchedule(),
      updated_at: new Date().toISOString()
    };

    const saveSettings = req.auth.scopedClient
      .from("reminder_settings")
      .upsert(row, { onConflict: "user_id" })
      .then(({ error }) => {
        if (error) throw new Error(error.message);
      });

    const [, , , status] = await Promise.all([
      saveSettings,
      subscription ? saveSubscription(req, subscription) : null,
      endpointToRemove ? removeSubscription(req, endpointToRemove) : null,
      buildStatus(req, row)
    ]);

    return res.json({
      settings: { timezone, enabled, reminderTimes: status.reminderTimes },
      status
    });
  } catch (error) {
    return sendDataError(req, res, error, "Failed to save reminder settings.");
  }
});

router.get("/push/public-key", (_req, res) => {
  if (!env.remindersEnabled) return remindersOff(res);

  if (!env.vapidPublicKey) {
    return res.status(503).json({ error: "Notifications aren't set up on this server yet." });
  }
  return res.json({ publicKey: env.vapidPublicKey });
});

// Kept for older copies of the app still open in someone's browser; the current one does all of
// this through PUT /settings.
router.post("/push/subscribe", async (req, res) => {
  if (!env.remindersEnabled) return remindersOff(res);

  const subscription = readSubscription(req.body);
  if (!subscription) return res.status(400).json({ error: "Invalid push subscription payload." });

  try {
    await saveSubscription(req, subscription);
    return res.json({ ok: true });
  } catch (error) {
    return sendDataError(req, res, error);
  }
});

router.post("/push/unsubscribe", async (req, res) => {
  if (!env.remindersEnabled) return remindersOff(res);

  const endpoint = String(req.body?.endpoint || "").trim();
  if (!endpoint) {
    return res.status(400).json({ error: "endpoint is required." });
  }

  try {
    await removeSubscription(req, endpoint);
    return res.json({ ok: true });
  } catch (error) {
    return sendDataError(req, res, error);
  }
});

module.exports = router;
