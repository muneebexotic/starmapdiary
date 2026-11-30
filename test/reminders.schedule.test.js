const test = require("node:test");
const assert = require("node:assert/strict");
const { DateTime } = require("luxon");

const { getDueSlot, normalizeReminderTimes } = require("../src/services/reminders/time");
const { coerceSettingsRow } = require("../src/services/reminders/status");
const { getReminderSchedule } = require("../src/services/reminders/schedule");

const at = (iso, zone = "UTC") => DateTime.fromISO(iso, { zone }).toUTC();

function withScheduleEnv(value, fn) {
  const previous = process.env.REMINDER_TIMES;
  if (value === undefined) delete process.env.REMINDER_TIMES;
  else process.env.REMINDER_TIMES = value;
  try {
    return fn();
  } finally {
    if (previous === undefined) delete process.env.REMINDER_TIMES;
    else process.env.REMINDER_TIMES = previous;
  }
}

test("three reminders a day by default: 1 PM, 7 PM and 10 PM", () => {
  withScheduleEnv(undefined, () => {
    assert.deepEqual(getReminderSchedule(), ["13:00:00", "19:00:00", "22:00:00"]);
  });
});

test("REMINDER_TIMES overrides the schedule, and a bad value falls back to the default", () => {
  withScheduleEnv("21:30, 08:00 ,12:00", () => {
    assert.deepEqual(getReminderSchedule(), ["08:00:00", "12:00:00", "21:30:00"]);
  });
  withScheduleEnv("tea time", () => {
    assert.deepEqual(getReminderSchedule(), ["13:00:00", "19:00:00", "22:00:00"]);
  });
});

test("whatever a settings row stored, everyone gets the current schedule", () => {
  withScheduleEnv(undefined, () => {
    for (const stored of [["21:00:00"], ["01:00:00", "13:00:00", "19:00:00", "23:00:00"], null, ["junk"]]) {
      assert.deepEqual(coerceSettingsRow({ reminder_times: stored }).reminderTimes, ["13:00:00", "19:00:00", "22:00:00"]);
    }
  });
});

test("each slot is due on its own, and only the most recent one", () => {
  const times = ["13:00:00", "19:00:00", "22:00:00"];
  assert.equal(getDueSlot("UTC", times, at("2026-11-30T12:59:00")).slot, null);
  assert.equal(getDueSlot("UTC", times, at("2026-11-30T13:10:00")).slot, "13:00:00");
  assert.equal(getDueSlot("UTC", times, at("2026-11-30T19:05:00")).slot, "19:00:00");
  assert.equal(getDueSlot("UTC", times, at("2026-11-30T22:40:00")).slot, "22:00:00");
});

test("a slot that passed too long ago is skipped rather than sent late", () => {
  const times = ["13:00:00", "19:00:00", "22:00:00"];
  assert.equal(getDueSlot("UTC", times, at("2026-11-30T14:45:00")).slot, null);
  assert.equal(getDueSlot("UTC", times, at("2026-11-30T23:45:00")).slot, null);
});

test("slots are evaluated in the user's own timezone", () => {
  const now = at("2026-11-30T19:05:00", "Asia/Karachi");
  const { slot, localDate } = getDueSlot("Asia/Karachi", ["13:00:00", "19:00:00", "22:00:00"], now);
  assert.equal(slot, "19:00:00");
  assert.equal(localDate, "2026-11-30");
  // 19:05 in Karachi is 14:05 UTC: the 13:00 UTC slot passed 65 minutes earlier.
  assert.equal(getDueSlot("UTC", ["13:00:00", "19:00:00", "22:00:00"], now).slot, "13:00:00");
});

test("a missing timezone falls back to the browser's, then UTC", () => {
  assert.equal(coerceSettingsRow({}, { fallbackTimezone: "Europe/Berlin" }).timezone, "Europe/Berlin");
  assert.equal(coerceSettingsRow({}, { fallbackTimezone: "Not/AZone" }).timezone, "UTC");
  assert.equal(coerceSettingsRow({ timezone: "Asia/Tokyo" }, { fallbackTimezone: "Europe/Berlin" }).timezone, "Asia/Tokyo");
});

test("reminder times are validated", () => {
  assert.deepEqual(normalizeReminderTimes(["21:30", "08:00"]), ["08:00:00", "21:30:00"]);
  assert.throws(() => normalizeReminderTimes(["25:00"]));
  assert.throws(() => normalizeReminderTimes([]));
  assert.throws(() => normalizeReminderTimes(["01:00", "02:00", "03:00", "04:00", "05:00", "06:00", "07:00"]));
});
