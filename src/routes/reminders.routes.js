const express = require("express");
const { requireAuth } = require("../middleware/auth");
const { env } = require("../config/env");
const { getAdminClient } = require("../lib/supabase-admin");
const {
  computeReminderStatus,
  coerceSettingsRow,
  getReminderSettingsRow
} = require("../services/reminders/status");
const { normalizeReminderTimes, validateTimezone } = require("../services/reminders/time");

const router = express.Router();

router.use(requireAuth);

function clientTimezone(req) {
  return String(req.headers["x-client-timezone"] || "").trim();
}

function remindersOff(res) {
  return res.status(503).json({ error: "Reminders are switched off on this server." });
}

router.get("/status", async (req, res) => {
  if (!env.remindersEnabled) {
    return res.json({
      completedToday: false,
      nextDueAt: null,
      timezone: "UTC",
      enabled: false,
      available: false,
      reminderTimes: []
    });
  }

  try {
    const settingsRow = await getReminderSettingsRow(req.auth.scopedClient, req.auth.user.id);
    const status = await computeReminderStatus({
      scopedClient: req.auth.scopedClient,
      userId: req.auth.user.id,
      // No row yet means nobody has turned reminders on.
      settingsRow: settingsRow || { enabled: false },
      fallbackTimezone: clientTimezone(req)
    });

    return res.json({ ...status, available: Boolean(env.vapidPublicKey) });
  } catch (error) {
    return res.status(400).json({ error: error.message || "Failed to load reminder status." });
  }
});

router.put("/settings", async (req, res) => {
  if (!env.remindersEnabled) return remindersOff(res);

  try {
    const existing = await getReminderSettingsRow(req.auth.scopedClient, req.auth.user.id);
    // A brand-new row starts switched off: the app writes the timezone on every visit, and that
    // alone must not opt anyone into notifications.
    const existingSettings = coerceSettingsRow(existing || { enabled: false }, {
      fallbackTimezone: clientTimezone(req)
    });

    const timezone = req.body?.timezone ?? existingSettings.timezone;
    const enabled = typeof req.body?.enabled === "boolean" ? req.body.enabled : existingSettings.enabled;
    const reminderTimesInput = req.body?.reminderTimes ?? existingSettings.reminderTimes;

    if (!validateTimezone(timezone)) {
      return res.status(400).json({ error: "Invalid timezone." });
    }

    let reminderTimes;
    try {
      reminderTimes = normalizeReminderTimes(reminderTimesInput);
    } catch (validationError) {
      return res.status(400).json({ error: validationError.message });
    }

    const { data, error } = await req.auth.scopedClient
      .from("reminder_settings")
      .upsert(
        {
          user_id: req.auth.user.id,
          timezone,
          enabled,
          reminder_times: reminderTimes,
          updated_at: new Date().toISOString()
        },
        { onConflict: "user_id" }
      )
      .select("timezone,enabled,reminder_times")
      .single();

    if (error) {
      return res.status(400).json({ error: error.message });
    }

    return res.json({
      settings: {
        timezone: data.timezone,
        enabled: data.enabled,
        reminderTimes: coerceSettingsRow(data).reminderTimes
      }
    });
  } catch (error) {
    return res.status(400).json({ error: error.message || "Failed to save reminder settings." });
  }
});

router.get("/push/public-key", (_req, res) => {
  if (!env.remindersEnabled) return remindersOff(res);

  if (!env.vapidPublicKey) {
    return res.status(503).json({ error: "Notifications aren't set up on this server yet." });
  }
  return res.json({ publicKey: env.vapidPublicKey });
});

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

router.post("/push/subscribe", async (req, res) => {
  if (!env.remindersEnabled) return remindersOff(res);

  const subscription = req.body?.subscription;
  const endpoint = typeof subscription?.endpoint === "string" ? subscription.endpoint : "";
  const p256dh = subscription?.keys?.p256dh;
  const auth = subscription?.keys?.auth;

  if (!/^https:\/\//.test(endpoint) || !p256dh || !auth) {
    return res.status(400).json({ error: "Invalid push subscription payload." });
  }

  await releaseEndpointFromOtherUsers(endpoint, req.auth.user.id);

  const { error } = await req.auth.scopedClient
    .from("push_subscriptions")
    .upsert(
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

  if (error) {
    return res.status(400).json({ error: error.message });
  }

  return res.json({ ok: true });
});

router.post("/push/unsubscribe", async (req, res) => {
  if (!env.remindersEnabled) return remindersOff(res);

  const endpoint = String(req.body?.endpoint || "").trim();
  if (!endpoint) {
    return res.status(400).json({ error: "endpoint is required." });
  }

  const { error } = await req.auth.scopedClient
    .from("push_subscriptions")
    .delete()
    .eq("user_id", req.auth.user.id)
    .eq("endpoint", endpoint);

  if (error) {
    return res.status(400).json({ error: error.message });
  }

  return res.json({ ok: true });
});

module.exports = router;
