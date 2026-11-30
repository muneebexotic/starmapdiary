const test = require("node:test");
const assert = require("node:assert/strict");
const { DateTime } = require("luxon");

// dispatch.js pulls in the env module, which insists on these existing.
process.env.SUPABASE_URL = process.env.SUPABASE_URL || "http://localhost";
process.env.SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || "anon";

const { dispatchDueReminders } = require("../src/services/reminders/dispatch");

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

const NOW = DateTime.fromISO("2026-11-30T21:10:00Z");

function world() {
  const settings = (user_id, reminder_times = ["21:00:00"]) => ({ user_id, timezone: "UTC", enabled: true, reminder_times });
  const sub = (user_id, endpoint) => ({ id: endpoint, user_id, endpoint, p256dh: "k", auth: "a", enabled: true });
  return {
    reminder_settings: [
      settings("waiting"),
      settings("wrote"),
      settings("no-device"),
      settings("legacy", ["01:00:00", "13:00:00", "19:00:00", "23:00:00"]),
      settings("dead-device"),
      { ...settings("switched-off"), enabled: false }
    ],
    push_subscriptions: [
      sub("waiting", "https://push/waiting"),
      sub("wrote", "https://push/wrote"),
      sub("legacy", "https://push/legacy"),
      sub("dead-device", "https://push/dead"),
      sub("switched-off", "https://push/off")
    ],
    diary_entries: [{ id: "e1", user_id: "wrote", created_at: "2026-11-30T20:00:00.000Z" }],
    reminder_dispatch_log: []
  };
}

function recordingSender(sent) {
  return async ({ subscriptions }) => {
    const stale = subscriptions.filter((s) => s.endpoint.includes("dead")).map((s) => s.endpoint);
    sent.push(...subscriptions.map((s) => s.endpoint));
    return {
      sentCount: subscriptions.length - stale.length,
      failedCount: stale.length,
      staleEndpoints: stale,
      lastError: stale.length ? "410 Gone" : ""
    };
  };
}

test("one run sends to exactly the people who are due and haven't written", async () => {
  const tables = world();
  const sent = [];
  const counters = await dispatchDueReminders({ now: NOW, adminClient: fakeClient(tables), send: recordingSender(sent) });

  // "legacy" had the old four-slot default, which now reads as 21:00, so it is due too.
  assert.deepEqual(sent.sort(), ["https://push/dead", "https://push/legacy", "https://push/waiting"]);
  assert.equal(counters.sent, 2);
  assert.equal(counters.skipped, 2); // wrote today, dead device
  assert.equal(counters.failed, 0);
  assert.equal(counters.scannedUsers, 5);
  assert.equal(counters.reachableUsers, 4);

  const log = Object.fromEntries(tables.reminder_dispatch_log.map((r) => [r.user_id, r.status]));
  assert.deepEqual(log, {
    waiting: "sent",
    wrote: "skipped_done",
    legacy: "sent",
    "dead-device": "skipped_no_permission"
  });
  assert.ok(!tables.push_subscriptions.some((s) => s.user_id === "dead-device"), "dead subscription removed");
});

test("a second run in the same window sends nothing again", async () => {
  const tables = world();
  const sent = [];
  const client = fakeClient(tables);
  await dispatchDueReminders({ now: NOW, adminClient: client, send: recordingSender(sent) });
  const second = await dispatchDueReminders({ now: NOW.plus({ minutes: 15 }), adminClient: client, send: recordingSender(sent) });

  assert.equal(second.sent, 0);
  assert.equal(sent.filter((e) => e === "https://push/waiting").length, 1);
});

test("a legacy four-slot schedule doesn't send a burst", async () => {
  const tables = world();
  const sent = [];
  // 23:05 used to fire 01:00, 13:00, 19:00 and 23:00 together. Legacy rows now read as 21:00,
  // which by 23:05 is outside the window.
  await dispatchDueReminders({ now: DateTime.fromISO("2026-11-30T23:05:00Z"), adminClient: fakeClient(tables), send: recordingSender(sent) });
  assert.ok(!sent.includes("https://push/legacy"));
});

test("one user's failure doesn't stop the others", async () => {
  const tables = world();
  const sent = [];
  const send = async (args) => {
    if (args.subscriptions[0].user_id === "dead-device") throw new Error("network down");
    return recordingSender(sent)(args);
  };
  const counters = await dispatchDueReminders({ now: NOW, adminClient: fakeClient(tables), send });
  assert.equal(counters.sent, 2);
  assert.equal(counters.failed, 1);
  assert.ok(sent.includes("https://push/waiting"));
});
