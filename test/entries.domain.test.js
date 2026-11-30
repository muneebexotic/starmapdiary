const test = require("node:test");
const assert = require("node:assert/strict");

const { validateCreateEntryPayload, isEntryId, MAX_CLOCK_SKEW_MS } = require("../src/domain/entries");

const NOW = Date.parse("2026-08-10T12:00:00.000Z");
const NOW_ISO = new Date(NOW).toISOString();

function payload(overrides = {}) {
  return {
    text: "A quiet evening.",
    sentiment: "reflective",
    createdAt: NOW_ISO,
    position: { x: 1, y: 2, z: 3 },
    ...overrides
  };
}

test("accepts a well-formed entry and canonicalizes the timestamp", () => {
  const result = validateCreateEntryPayload(payload({ createdAt: "2026-08-10T12:00:00+00:00" }), { now: NOW });

  assert.equal(result.valid, true);
  assert.equal(result.clamped, false);
  assert.equal(result.value.createdAt, "2026-08-10T12:00:00.000Z");
  assert.equal(result.value.text, "A quiet evening.");
});

test("case 16: a back-dated timestamp is replaced with server time, so it can't fake a streak", () => {
  const thirtyDaysAgo = new Date(NOW - 30 * 24 * 60 * 60 * 1000).toISOString();
  const result = validateCreateEntryPayload(payload({ createdAt: thirtyDaysAgo }), { now: NOW });

  assert.equal(result.valid, true);
  assert.equal(result.clamped, true);
  assert.equal(result.value.createdAt, NOW_ISO);
});

test("a future-dated timestamp is replaced with server time", () => {
  const tomorrow = new Date(NOW + 24 * 60 * 60 * 1000).toISOString();
  const result = validateCreateEntryPayload(payload({ createdAt: tomorrow }), { now: NOW });

  assert.equal(result.valid, true);
  assert.equal(result.value.createdAt, NOW_ISO);
});

test("case 17: a modest clock skew is kept, a large one falls back to the server clock", () => {
  const withinSkew = new Date(NOW + MAX_CLOCK_SKEW_MS - 1000).toISOString();
  const kept = validateCreateEntryPayload(payload({ createdAt: withinSkew }), { now: NOW });
  assert.equal(kept.value.createdAt, withinSkew);

  const beyondSkew = new Date(NOW + MAX_CLOCK_SKEW_MS + 1000).toISOString();
  const replaced = validateCreateEntryPayload(payload({ createdAt: beyondSkew }), { now: NOW });
  assert.equal(replaced.valid, true);
  assert.equal(replaced.value.createdAt, NOW_ISO);
});

test("a missing or unreadable timestamp is stamped with server time", () => {
  for (const createdAt of ["", "yesterday", undefined]) {
    const result = validateCreateEntryPayload(payload({ createdAt }), { now: NOW });
    assert.equal(result.valid, true);
    assert.equal(result.value.createdAt, NOW_ISO);
  }
});

test("rejects empty, oversized and malformed entries", () => {
  const cases = [
    payload({ text: "" }),
    payload({ text: "   " }),
    payload({ text: "x".repeat(4001) }),
    payload({ sentiment: "elated" }),
    payload({ position: { x: 1, y: 2 } })
  ];

  for (const body of cases) {
    assert.equal(validateCreateEntryPayload(body, { now: NOW }).valid, false);
  }
});

test("entry ids must be uuids before they reach the database", () => {
  assert.equal(isEntryId("0b7c4f53-8d9e-4a51-9b1d-3c2f6a7e8d90"), true);
  assert.equal(isEntryId("1; drop table"), false);
  assert.equal(isEntryId(""), false);
});
