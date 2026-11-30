const express = require("express");
const { requireAuth, sendDataError } = require("../middleware/auth");
const { env } = require("../config/env");
const { normalizeEntry, validateCreateEntryPayload } = require("../domain/entries");
const { buildStreakAfterEntry } = require("../services/streaks/after-entry");
// A single select would quietly drop everything after a diary's thousandth night.
const { fetchAllRows } = require("../lib/paginate");

const router = express.Router();

const ENTRY_COLUMNS = "id,text,sentiment,created_at,position";

router.use(requireAuth);

function clientTimezone(req) {
  return String(req.headers["x-client-timezone"] || "").trim();
}

// Writing the diary is the product; the streak is decoration. A failure here must never turn a
// saved entry into an error the user sees.
async function streakAfterEntry(req) {
  try {
    return await buildStreakAfterEntry({
      scopedClient: req.auth.scopedClient,
      userId: req.auth.user.id,
      headerTimezone: clientTimezone(req),
      graceEnabled: env.streakGraceEnabled
    });
  } catch (streakError) {
    console.warn(`[streaks] could not build streak after entry: ${streakError.message}`);
    return null;
  }
}

router.get("/", async (req, res) => {
  try {
    const rows = await fetchAllRows(({ count }) =>
      req.auth.scopedClient
        .from("diary_entries")
        .select(ENTRY_COLUMNS, count ? { count: "exact" } : undefined)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
    );
    return res.json({ entries: rows.map(normalizeEntry) });
  } catch (error) {
    return sendDataError(req, res, error);
  }
});

router.post("/", async (req, res) => {
  const validation = validateCreateEntryPayload(req.body);
  if (!validation.valid) {
    return res.status(400).json({ error: validation.error });
  }

  const { text, sentiment, createdAt, position } = validation.value;

  const { data, error } = await req.auth.scopedClient
    .from("diary_entries")
    .insert({
      user_id: req.auth.user.id,
      text,
      sentiment,
      created_at: createdAt,
      position
    })
    .select(ENTRY_COLUMNS)
    .single();

  if (error) return sendDataError(req, res, error);

  const streak = await streakAfterEntry(req);
  return res.status(201).json({ entry: normalizeEntry(data), streak });
});

module.exports = router;
