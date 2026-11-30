// One reminder, late evening, and only on nights with nothing written yet. That is what the
// interface promises ("One notification, late evening"), so it is what the server sends.
const DEFAULT_REMINDER_TIMES = ["21:00:00"];

// Earlier releases wrote these schedules into every reminder_settings row on first load,
// including a 1 AM slot nobody chose. A row still holding one of them was never set by a person,
// so it is read as the current default instead.
const LEGACY_DEFAULT_SCHEDULES = [
  ["01:00:00", "13:00:00", "19:00:00", "23:00:00"],
  ["09:00:00", "14:00:00", "20:00:00"]
];

// A reminder that arrives hours late is worse than none. If the scheduler misses a slot by more
// than this, the slot is skipped rather than delivered at midnight.
const DISPATCH_WINDOW_MINUTES = 90;

// Push services hold undeliverable messages for up to four weeks by default. A "tonight" nudge
// that turns up the next morning is noise, so it expires after a couple of hours.
const PUSH_TTL_SECONDS = 2 * 60 * 60;

const MAX_REMINDER_TIMES = 4;

module.exports = {
  DEFAULT_REMINDER_TIMES,
  LEGACY_DEFAULT_SCHEDULES,
  DISPATCH_WINDOW_MINUTES,
  PUSH_TTL_SECONDS,
  MAX_REMINDER_TIMES
};
