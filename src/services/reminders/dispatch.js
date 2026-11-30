const { DateTime } = require("luxon");
const { getAdminClient } = require("../../lib/supabase-admin");
// Settings are paged so nobody past the row cap is skipped.
const { fetchAllRows } = require("../../lib/paginate");
const { coerceSettingsRow, hasCompletedEntryToday } = require("./status");
const { getDueSlot } = require("./time");
const { sendPushToSubscriptions } = require("./push");

// Users are handled a few at a time: one at a time is slow enough to hit a serverless time
// limit with a few hundred users, and all at once would open hundreds of connections.
const CONCURRENCY = 6;
const IN_FILTER_CHUNK = 200;

async function insertDispatchLogUnique(adminClient, row) {
  const { data, error } = await adminClient
    .from("reminder_dispatch_log")
    .insert(row)
    .select("id")
    .single();

  if (!error) {
    return { inserted: true, id: data.id };
  }

  if (error.code === "23505") {
    return { inserted: false, id: null };
  }

  throw new Error(error.message);
}

async function updateDispatchLog(adminClient, id, updates) {
  const { error } = await adminClient
    .from("reminder_dispatch_log")
    .update(updates)
    .eq("id", id);

  if (error) {
    throw new Error(error.message);
  }
}

function fetchEnabledSettings(adminClient) {
  return fetchAllRows(({ count }) =>
    adminClient
      .from("reminder_settings")
      .select("user_id,timezone,enabled,reminder_times", count ? { count: "exact" } : undefined)
      .eq("enabled", true)
      .order("user_id", { ascending: true })
  );
}

// One query per chunk of users instead of one per user. Anyone with no live subscription is
// dropped here, before any other work: there is nowhere to deliver their reminder.
async function fetchSubscriptionsByUser(adminClient, userIds) {
  const byUser = new Map();

  for (let i = 0; i < userIds.length; i += IN_FILTER_CHUNK) {
    const chunk = userIds.slice(i, i + IN_FILTER_CHUNK);
    const { data, error } = await adminClient
      .from("push_subscriptions")
      .select("id,user_id,endpoint,p256dh,auth")
      .eq("enabled", true)
      .in("user_id", chunk);

    if (error) throw new Error(error.message);

    for (const sub of data || []) {
      if (!byUser.has(sub.user_id)) byUser.set(sub.user_id, []);
      byUser.get(sub.user_id).push(sub);
    }
  }

  return byUser;
}

async function removeStaleSubscriptions(adminClient, endpoints) {
  if (!endpoints.length) return;

  const { error } = await adminClient.from("push_subscriptions").delete().in("endpoint", endpoints);

  if (error) {
    throw new Error(error.message);
  }
}

// Three of the same sentence a day reads as nagging, so the wording moves with the day. Kept
// invitational, as everywhere else: nothing about losing or missing anything.
const REMINDER_COPY = {
  first: "Nothing written today yet. A line or two is enough.",
  middle: "Today's star is still waiting for you.",
  last: "Last call for today's star. There's still time."
};

function makePushPayload(slot = null, schedule = []) {
  const index = schedule.indexOf(slot);
  let body = REMINDER_COPY.first;
  if (index > 0) body = index === schedule.length - 1 ? REMINDER_COPY.last : REMINDER_COPY.middle;

  return {
    title: "Star Map Diary",
    body,
    // One tag for the whole day: each reminder replaces the previous one in the tray instead of
    // stacking three, and the service worker re-alerts for it.
    tag: "nightly-reminder",
    data: { url: "/" }
  };
}

async function processUser({ adminClient, row, subscriptions, now, send }) {
  const { timezone, reminderTimes } = coerceSettingsRow(row);
  const { localDate, slot } = getDueSlot(timezone, reminderTimes, now);
  if (!slot) return "idle";

  const logRow = {
    user_id: row.user_id,
    local_date: localDate,
    slot_time: slot,
    channel: "web_push",
    created_at: DateTime.utc().toISO()
  };

  const completedToday = await hasCompletedEntryToday({
    client: adminClient,
    userId: row.user_id,
    timezone,
    now
  });

  if (completedToday) {
    const inserted = await insertDispatchLogUnique(adminClient, { ...logRow, status: "skipped_done" });
    return inserted.inserted ? "skipped" : "duplicate";
  }

  // The unique (user, date, slot, channel) row is claimed before sending, so two overlapping
  // cron runs can never both deliver the same reminder.
  const reservation = await insertDispatchLogUnique(adminClient, {
    ...logRow,
    status: "failed",
    error: "Reserved"
  });

  if (!reservation.inserted) {
    return "duplicate";
  }

  const result = await send({ subscriptions, payload: makePushPayload(slot, reminderTimes) });
  await removeStaleSubscriptions(adminClient, result.staleEndpoints);

  if (result.sentCount > 0) {
    await updateDispatchLog(adminClient, reservation.id, { status: "sent", error: null });
    return "sent";
  }

  const failed = result.failedCount > result.staleEndpoints.length;
  await updateDispatchLog(adminClient, reservation.id, {
    status: failed ? "failed" : "skipped_no_permission",
    error: failed ? result.lastError || "Push send failed." : "Every subscription had expired."
  });

  return failed ? "failed" : "skipped";
}

async function runWithConcurrency(items, limit, worker) {
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      await worker(items[index]);
    }
  });
  await Promise.all(runners);
}

// `adminClient` and `send` are only passed in by tests.
async function dispatchDueReminders({
  now = DateTime.utc(),
  adminClient = getAdminClient(),
  send = sendPushToSubscriptions
} = {}) {
  const settingsRows = await fetchEnabledSettings(adminClient);
  const subscriptionsByUser = await fetchSubscriptionsByUser(
    adminClient,
    settingsRows.map((row) => row.user_id)
  );

  const counters = {
    scannedUsers: settingsRows.length,
    reachableUsers: subscriptionsByUser.size,
    sent: 0,
    skipped: 0,
    failed: 0
  };

  const reachable = settingsRows.filter((row) => subscriptionsByUser.has(row.user_id));

  await runWithConcurrency(reachable, CONCURRENCY, async (row) => {
    try {
      const outcome = await processUser({
        adminClient,
        row,
        subscriptions: subscriptionsByUser.get(row.user_id),
        now,
        send
      });
      if (outcome === "sent") counters.sent += 1;
      if (outcome === "skipped") counters.skipped += 1;
      if (outcome === "failed") counters.failed += 1;
    } catch (error) {
      // One user's bad row must not stop everyone else's reminder.
      counters.failed += 1;
      console.error(`[reminders] dispatch failed for one user: ${error.message}`);
    }
  });

  return counters;
}

module.exports = {
  dispatchDueReminders,
  makePushPayload,
  REMINDER_COPY
};
