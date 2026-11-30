const test = require("node:test");
const assert = require("node:assert/strict");
const { fetchAllRows } = require("../src/lib/paginate");

// A stand-in for a PostgREST table with a server-side row cap.
function table(total, { cap = 1000, reportCount = true } = {}) {
  const rows = Array.from({ length: total }, (_, i) => ({ id: i }));
  const calls = [];
  const makeQuery = ({ count }) => ({
    range(from, to) {
      calls.push({ from, to, count });
      const data = rows.slice(from, Math.min(to + 1, from + cap));
      return Promise.resolve({ data, error: null, count: count && reportCount ? total : null });
    }
  });
  return { makeQuery, calls };
}

test("reads everything when the cap is the page size", async () => {
  const { makeQuery } = table(2500);
  const rows = await fetchAllRows(makeQuery);
  assert.equal(rows.length, 2500);
});

test("reads everything when the project's cap is lower than the page size", async () => {
  const { makeQuery, calls } = table(12, { cap: 5 });
  const rows = await fetchAllRows(makeQuery);
  assert.equal(rows.length, 12);
  assert.deepEqual(rows.map((r) => r.id), [...Array(12).keys()]);
  assert.equal(calls.filter((c) => c.count).length, 1, "the total is only asked for once");
});

test("an empty table is one request", async () => {
  const { makeQuery, calls } = table(0);
  assert.deepEqual(await fetchAllRows(makeQuery), []);
  assert.equal(calls.length, 1);
});

test("without a count it stops at the first short page", async () => {
  const { makeQuery } = table(1500, { reportCount: false });
  assert.equal((await fetchAllRows(makeQuery)).length, 1500);
});

test("errors surface", async () => {
  const makeQuery = () => ({ range: () => Promise.resolve({ data: null, error: { message: "boom" } }) });
  await assert.rejects(fetchAllRows(makeQuery), /boom/);
});
