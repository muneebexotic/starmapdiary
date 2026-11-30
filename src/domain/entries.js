const VALID_SENTIMENTS = new Set(["positive", "neutral", "negative", "reflective"]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Entry timestamps drive the streak, so a client-supplied createdAt can't be trusted blindly:
// back-dating would fabricate a streak. Within this window the client's time is kept (it is the
// moment the person pressed the button); outside it the server's clock wins. Refusing the entry
// instead would leave someone with a slightly wrong phone clock unable to write at all.
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

function normalizeEntry(row) {
  return {
    id: row.id,
    text: row.text,
    sentiment: row.sentiment,
    createdAt: row.created_at,
    position: row.position
  };
}

function resolveCreatedAt(raw, now) {
  const ms = raw ? Date.parse(String(raw)) : Number.NaN;
  if (Number.isNaN(ms) || Math.abs(ms - now) > MAX_CLOCK_SKEW_MS) {
    return { createdAt: new Date(now).toISOString(), clamped: true };
  }
  return { createdAt: new Date(ms).toISOString(), clamped: false };
}

function validateCreateEntryPayload(body, { now = Date.now() } = {}) {
  const text = String(body?.text || "").trim();
  const sentiment = String(body?.sentiment || "");
  const position = body?.position;

  const validPosition =
    position &&
    Number.isFinite(position.x) &&
    Number.isFinite(position.y) &&
    Number.isFinite(position.z);

  if (!text) {
    return { valid: false, error: "Write something first." };
  }
  if (text.length > 4000) {
    return { valid: false, error: "That's longer than 4000 characters. Trim it a little." };
  }
  if (!VALID_SENTIMENTS.has(sentiment) || !validPosition) {
    return { valid: false, error: "Invalid entry payload." };
  }

  const { createdAt, clamped } = resolveCreatedAt(body?.createdAt, now);

  return {
    valid: true,
    clamped,
    value: {
      text,
      sentiment,
      createdAt,
      position: {
        x: position.x,
        y: position.y,
        z: position.z
      }
    }
  };
}

function isEntryId(value) {
  return UUID_PATTERN.test(String(value || ""));
}

module.exports = {
  MAX_CLOCK_SKEW_MS,
  normalizeEntry,
  validateCreateEntryPayload,
  isEntryId
};
