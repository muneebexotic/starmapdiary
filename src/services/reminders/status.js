const { DateTime } = require("luxon");
const { getReminderSchedule } = require("./schedule");
const { getNextDueAt, toUtcBoundsForLocalDate, validateTimezone } = require("./time");

async function getReminderSettingsRow(scopedClient, userId) {
  const { data, error } = await scopedClient
    .from("reminder_settings")
    .select("user_id,timezone,enabled,reminder_times")
    .eq("user_id", userId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  return data;
}

async function hasCompletedEntryToday({ client, userId, timezone, now = DateTime.utc(), scoped = false }) {
  const localDate = now.setZone(timezone).toISODate();
  const { startUtcIso, endUtcIso } = toUtcBoundsForLocalDate(timezone, localDate);

  let query = client
    .from("diary_entries")
    .select("id")
    .gte("created_at", startUtcIso)
    .lt("created_at", endUtcIso)
    .limit(1);

  if (!scoped) {
    query = query.eq("user_id", userId);
  }

  const { data, error } = await query;
  if (error) {
    throw new Error(error.message);
  }

  return Array.isArray(data) && data.length > 0;
}

function coerceSettingsRow(row, { fallbackTimezone = "UTC" } = {}) {
  const timezone = validateTimezone(row?.timezone)
    ? row.timezone
    : validateTimezone(fallbackTimezone)
      ? fallbackTimezone
      : "UTC";
  const enabled = row?.enabled !== false;
  // Whatever the row stored (older versions wrote all sorts of schedules there), everyone gets
  // the current schedule.
  const reminderTimes = [...getReminderSchedule()];

  return {
    timezone,
    enabled,
    reminderTimes
  };
}

async function computeReminderStatus({ scopedClient, userId, settingsRow, fallbackTimezone }) {
  const { timezone, enabled, reminderTimes } = coerceSettingsRow(settingsRow, { fallbackTimezone });
  const completedToday = await hasCompletedEntryToday({
    client: scopedClient,
    userId,
    timezone,
    scoped: true
  });

  const nextDueAt = !enabled || completedToday ? null : getNextDueAt(timezone, reminderTimes);

  return {
    completedToday,
    nextDueAt,
    timezone,
    enabled,
    reminderTimes
  };
}

module.exports = {
  getReminderSettingsRow,
  hasCompletedEntryToday,
  computeReminderStatus,
  coerceSettingsRow
};
