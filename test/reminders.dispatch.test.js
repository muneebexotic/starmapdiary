const test = require("node:test");
const assert = require("node:assert/strict");
const { DateTime } = require("luxon");

// dispatch.js pulls in the env module, which insists on these existing.
process.env.SUPABASE_URL = process.env.SUPABASE_URL || "http://localhost";
process.env.SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || "anon";

const { dispatchDueReminders, REMINDER_COPY } = require("../src/services/reminders/dispatch");

// Just enough of supabase-js's query builder for dispatch.js, over in-memory tables.
function fakeClient(tables) {
  let nextId = 1;
  const uniqueKeys = { reminder_dispatch_log: ["user_id", "local_date", "slot_time", "channel"] };

  return {
    from(name) {
      const table = tables[name] || (tables[name] = []);
      const filters = [];
      let op = "select";
      let payload = null;
      let single = false;
      let rangeFrom = 0;
      let rangeTo = Infinity;
      let limit = Infinity;

      const builder = {
        select() { return builder; },
        insert(row) { op = "insert"; payload = row; return builder; },
        update(row) { op = "update"; payload = row; return builder; },
        delete() { op = "delete"; return builder; },
        eq(col, val) { filters.push((r) => r[col] === val); return builder; },
        neq(col, val) { filters.push((r) => r[col] !== val); return builder; },
        gte(col, val) { filters.push((r) => r[col] >= val); return builder; },
        lt(col, val) { filters.push((r) => r[col] < val); return builder; },
        in(col, vals) { filters.push((r) => vals.includes(r[col])); return builder; },
        order() { return builder; },
        limit(n) { limit = n; return builder; },
        range(from, to) { rangeFrom = from; rangeTo = to; return builder; },
        single() { single = true; return builder; },
        then(resolve, reject) {
          try { resolve(run()); } catch (error) { reject(error); }
        }
      };

      function matching() {
        return table.filter((row) => filters.every((f) => f(row)));
      }

      function run() {
        if (op === "insert") {
          const keys = uniqueKeys[name];
          if (keys && table.some((r) => keys.every((k) => r[k] === payload[k]))) {
            return { data: null, error: { code: "23505", message: "duplicate key" } };
          }
          const row = { id: `row-${nextId++}`, ...payload };
          table.push(row);
          return { data: single ? row : [row], error: null };
        }
        if (op === "update") {
          matching().forEach((r) => Object.assign(r, payload));
          return { data: null, error: null };
        }
        if (op === "delete") {
          const gone = new Set(matching());
          tables[name] = table.filter((r) => !gone.has(r));
          return { data: null, error: null };
        }
        const all = matching();
        const data = all.slice(rangeFrom, Math.min(rangeTo + 1, all.length)).slice(0, limit);
        return { data, error: null, count: all.length };
      }

      return builder;
    }
  };
}

const DAY = "2026-11-30";
const at = (time) => DateTime.fromISO(`${DAY}T${time}:00Z`);

function world() {
  const settings = (user_id, extra = {}) => ({ user_id, timezone: "UTC", enabled: true, reminder_times: ["21:00:00"], ...extra });
  const sub = (user_id, endpoint) => ({ id: endpoint, user_id, endpoint, p256dh: "k", auth: "a", enabled: true });
  return {
    reminder_settings: [
      settings("waiting"),
      settings("wrote-early"),
      settings("no-device"),
      settings("dead-device"),
      settings("switched-off", { enabled: false })
    ],
    push_subscriptions: [
      sub("waiting", "https://push/waiting"),
      sub("wrote-early", "https://push/wrote-early"),
      sub("dead-device", "https://push/dead"),
      sub("switched-off", "https://push/off")
    ],
    diary_entries: [{ id: "e1", user_id: "wrote-early", created_at: `${DAY}T10:00:00.000Z` }],
    reminder_dispatch_log: []
  };
}

function recordingSender(sent) {
  return async ({ subscriptions, payload }) => {
    const stale = subscriptions.filter((s) => s.endpoint.includes("dead")).map((s) => s.endpoint);
    for (const s of subscriptions) sent.push({ endpoint: s.endpoint, body: payload.body, tag: payload.tag });
    return {
      sentCount: subscriptions.length - stale.length,
      failedCount: stale.length,
      staleEndpoints: stale,
      lastError: stale.length ? "410 Gone" : ""
    };
  };
}

// Every 15 minutes from midnight to midnight, the way cron-job.org calls it.
async function runWholeDay(tables, send, { beforeRun = () => {} } = {}) {
  const client = fakeClient(tables);
  for (let minutes = 0; minutes < 24 * 60; minutes += 15) {
    const now = DateTime.fromISO(`${DAY}T00:00:00Z`).plus({ minutes });
    beforeRun(now, tables);
    await dispatchDueReminders({ now, adminClient: client, send });
  }
}

test("someone who doesn't write gets exactly three reminders over the day", async () => {
  const tables = world();
  const sent = [];
  await runWholeDay(tables, recordingSender(sent));

  const theirs = sent.filter((s) => s.endpoint === "https://push/waiting");
  assert.equal(theirs.length, 3);
  assert.deepEqual(
    theirs.map((s) => s.body),
    [REMINDER_COPY.first, REMINDER_COPY.middle, REMINDER_COPY.last]
  );
  assert.ok(theirs.every((s) => s.tag === "nightly-reminder"));

  const slots = tables.reminder_dispatch_log
    .filter((r) => r.user_id === "waiting")
    .map((r) => `${r.slot_time}:${r.status}`)
    .sort();
  assert.deepEqual(slots, ["13:00:00:sent", "19:00:00:sent", "22:00:00:sent"]);
});

test("writing stops the rest of the day's reminders", async () => {
  const tables = world();
  const sent = [];
  await runWholeDay(tables, recordingSender(sent), {
    beforeRun: (now, t) => {
      if (now.toUTC().toFormat("HH:mm") === "14:30") {
        t.diary_entries.push({ id: "e2", user_id: "waiting", created_at: `${DAY}T14:30:00.000Z` });
      }
    }
  });

  // 13:00 went out before the entry at 14:30; 19:00 and 22:00 don't.
  assert.equal(sent.filter((s) => s.endpoint === "https://push/waiting").length, 1);
  assert.equal(sent.filter((s) => s.endpoint === "https://push/wrote-early").length, 0);
});

test("nobody without a device, or with reminders off, is touched", async () => {
  const tables = world();
  const sent = [];
  await runWholeDay(tables, recordingSender(sent));

  assert.ok(!sent.some((s) => s.endpoint === "https://push/off"));
  assert.ok(!tables.reminder_dispatch_log.some((r) => ["no-device", "switched-off"].includes(r.user_id)));
});

test("a dead subscription is removed after its first failure", async () => {
  const tables = world();
  const sent = [];
  await runWholeDay(tables, recordingSender(sent));

  assert.equal(sent.filter((s) => s.endpoint === "https://push/dead").length, 1);
  assert.ok(!tables.push_subscriptions.some((s) => s.user_id === "dead-device"));
});

test("a scheduler that was down for a slot doesn't send it late", async () => {
  const tables = world();
  const sent = [];
  const client = fakeClient(tables);
  // First run of the day comes at 20:45: 13:00 is long gone and 19:00 is outside the window.
  await dispatchDueReminders({ now: at("20:45"), adminClient: client, send: recordingSender(sent) });
  assert.equal(sent.length, 0);
  await dispatchDueReminders({ now: at("22:05"), adminClient: client, send: recordingSender(sent) });
  assert.deepEqual(
    sent.filter((s) => s.endpoint === "https://push/waiting").map((s) => s.body),
    [REMINDER_COPY.last]
  );
});

test("one user's failure doesn't stop the others", async () => {
  const tables = world();
  const sent = [];
  const send = async (args) => {
    if (args.subscriptions[0].user_id === "dead-device") throw new Error("network down");
    return recordingSender(sent)(args);
  };
  const counters = await dispatchDueReminders({ now: at("13:05"), adminClient: fakeClient(tables), send });
  assert.equal(counters.sent, 1);
  assert.equal(counters.skipped, 1); // wrote-early
  assert.equal(counters.failed, 1);
  assert.ok(sent.some((s) => s.endpoint === "https://push/waiting"));
});
