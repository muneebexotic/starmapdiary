const { DateTime } = require("luxon");
const { DEFAULT_REMINDER_TIMES, LEGACY_DEFAULT_SCHEDULES } = require("./constants");
const { getNextDueAt, normalizeReminderTimes, toUtcBoundsForLocalDate, validateTimezone } = require("./time");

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

function isLegacyDefault(times) {
  return LEGACY_DEFAULT_SCHEDULES.some(
    (legacy) => legacy.length === times.length && legacy.every((value, i) => value === times[i])
  );
}

function readReminderTimes(stored) {
  if (!Array.isArray(stored) || stored.length === 0) return [...DEFAULT_REMINDER_TIMES];
  try {
    const times = normalizeReminderTimes(stored);
    return isLegacyDefault(times) ? [...DEFAULT_REMINDER_TIMES] : times;
  } catch (_error) {
    return [...DEFAULT_REMINDER_TIMES];
  }
}

function coerceSettingsRow(row, { fallbackTimezone = "UTC" } = {}) {
  const timezone = validateTimezone(row?.timezone)
    ? row.timezone
    : validateTimezone(fallbackTimezone)
      ? fallbackTimezone
      : "UTC";
  const enabled = row?.enabled !== false;
  const reminderTimes = readReminderTimes(row?.reminder_times);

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
  coerceSettingsRow,
  readReminderTimes
};
