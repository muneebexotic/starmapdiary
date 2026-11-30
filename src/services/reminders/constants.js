// Three nudges a day, in each person's own timezone, for as long as nothing has been written
// that day. Writing anything stops the rest. Override with REMINDER_TIMES (see schedule.js).
const DEFAULT_REMINDER_TIMES = ["13:00:00", "19:00:00", "22:00:00"];

// A reminder that arrives hours late is worse than none. If the scheduler misses a slot by more
// than this, the slot is skipped rather than sent late. Keep it shorter than the gap between
// slots, or one run could find two slots due.
const DISPATCH_WINDOW_MINUTES = 90;

// Push services hold undeliverable messages for up to four weeks by default. A "today" nudge
// that turns up the next morning is noise, so it expires after a couple of hours.
const PUSH_TTL_SECONDS = 2 * 60 * 60;

const MAX_REMINDER_TIMES = 6;

module.exports = {
  DEFAULT_REMINDER_TIMES,
  DISPATCH_WINDOW_MINUTES,
  PUSH_TTL_SECONDS,
  MAX_REMINDER_TIMES
};
