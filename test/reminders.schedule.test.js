const test = require("node:test");
const assert = require("node:assert/strict");
const { DateTime } = require("luxon");

const { getDueSlot, normalizeReminderTimes } = require("../src/services/reminders/time");
const { coerceSettingsRow, readReminderTimes } = require("../src/services/reminders/status");
const { DEFAULT_REMINDER_TIMES } = require("../src/services/reminders/constants");

const at = (iso, zone = "UTC") => DateTime.fromISO(iso, { zone }).toUTC();

test("the default is one reminder, late evening", () => {
  assert.deepEqual(DEFAULT_REMINDER_TIMES, ["21:00:00"]);
});

test("only the most recent slot is due, never a backlog of earlier ones", () => {
  const times = ["09:00:00", "13:00:00", "21:00:00"];
  const { slot } = getDueSlot("UTC", times, at("2026-11-30T21:10:00"));
  assert.equal(slot, "21:00:00");
});

test("a slot that passed too long ago is skipped rather than sent late", () => {
  const times = ["13:00:00"];
  assert.equal(getDueSlot("UTC", times, at("2026-11-30T13:45:00")).slot, "13:00:00");
  assert.equal(getDueSlot("UTC", times, at("2026-11-30T15:00:00")).slot, null);
});

test("first cron run of the evening sends one reminder, not one per earlier slot", () => {
  // This exact schedule used to produce four notifications at 23:05 for a user whose first
  // scheduler run came late in the day.
  const legacy = ["01:00:00", "13:00:00", "19:00:00", "23:00:00"];
  const { slot } = getDueSlot("UTC", legacy, at("2026-11-30T23:05:00"));
  assert.equal(slot, "23:00:00");
});

test("slots are evaluated in the user's own timezone", () => {
  const now = at("2026-11-30T21:05:00", "Asia/Karachi");
  const { slot, localDate } = getDueSlot("Asia/Karachi", ["21:00:00"], now);
  assert.equal(slot, "21:00:00");
  assert.equal(localDate, "2026-11-30");
  assert.equal(getDueSlot("UTC", ["21:00:00"], now).slot, null);
});

test("nothing is due before the first slot", () => {
  assert.equal(getDueSlot("UTC", ["21:00:00"], at("2026-11-30T20:59:00")).slot, null);
});

test("legacy default schedules read as the current default", () => {
  assert.deepEqual(readReminderTimes(["01:00:00", "13:00:00", "19:00:00", "23:00:00"]), ["21:00:00"]);
  assert.deepEqual(readReminderTimes(["09:00:00", "14:00:00", "20:00:00"]), ["21:00:00"]);
  assert.deepEqual(readReminderTimes(["22:30:00"]), ["22:30:00"]);
  assert.deepEqual(readReminderTimes(null), ["21:00:00"]);
  assert.deepEqual(readReminderTimes(["nonsense"]), ["21:00:00"]);
});

test("a missing timezone falls back to the browser's, then UTC", () => {
  assert.equal(coerceSettingsRow({}, { fallbackTimezone: "Europe/Berlin" }).timezone, "Europe/Berlin");
  assert.equal(coerceSettingsRow({}, { fallbackTimezone: "Not/AZone" }).timezone, "UTC");
  assert.equal(coerceSettingsRow({ timezone: "Asia/Tokyo" }, { fallbackTimezone: "Europe/Berlin" }).timezone, "Asia/Tokyo");
});

test("reminder times are validated and capped", () => {
  assert.deepEqual(normalizeReminderTimes(["21:30", "08:00"]), ["08:00:00", "21:30:00"]);
  assert.throws(() => normalizeReminderTimes(["25:00"]));
  assert.throws(() => normalizeReminderTimes([]));
  assert.throws(() => normalizeReminderTimes(["01:00", "02:00", "03:00", "04:00", "05:00"]));
});
