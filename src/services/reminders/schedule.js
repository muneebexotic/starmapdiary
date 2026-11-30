const { DEFAULT_REMINDER_TIMES } = require("./constants");
const { normalizeReminderTimes } = require("./time");

// The reminder schedule is a product rule, not a per-person setting: everyone with reminders on
// gets the same slots in their own timezone. REMINDER_TIMES changes it without a code change,
// e.g. REMINDER_TIMES=12:00,18:00,21:30. Read straight from process.env (not config/env) so the
// streak code and the tests can use it without a full server environment.
let cachedRaw = null;
let cachedTimes = null;

function getReminderSchedule() {
  const raw = String(process.env.REMINDER_TIMES || "").trim();
  if (cachedTimes && raw === cachedRaw) return cachedTimes;

  cachedRaw = raw;
  cachedTimes = [...DEFAULT_REMINDER_TIMES];

  if (raw) {
    try {
      cachedTimes = normalizeReminderTimes(raw.split(",").map((value) => value.trim()).filter(Boolean));
    } catch (error) {
      console.warn(`[reminders] ignoring REMINDER_TIMES="${raw}": ${error.message}`);
    }
  }

  return cachedTimes;
}

module.exports = { getReminderSchedule };
