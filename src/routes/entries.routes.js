const express = require("express");
const { requireAuth } = require("../middleware/auth");
const { env } = require("../config/env");
const { isEntryId, normalizeEntry, validateCreateEntryPayload } = require("../domain/entries");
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
// saved (or deleted) entry into an error the user sees.
async function streakAfterChange(req, { celebrate = true } = {}) {
  try {
    return await buildStreakAfterEntry({
      scopedClient: req.auth.scopedClient,
      userId: req.auth.user.id,
      headerTimezone: clientTimezone(req),
      graceEnabled: env.streakGraceEnabled,
      celebrate
    });
  } catch (streakError) {
    console.warn(`[streaks] could not build streak after a change: ${streakError.message}`);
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
    return res.status(400).json({ error: error.message });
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

  if (error) return res.status(400).json({ error: error.message });

  const streak = await streakAfterChange(req);
  return res.status(201).json({ entry: normalizeEntry(data), streak });
});

router.delete("/:id", async (req, res) => {
  const { id } = req.params;
  if (!isEntryId(id)) return res.status(404).json({ error: "That entry doesn't exist." });

  // RLS limits this to the caller's own rows; the explicit user filter just keeps the intent
  // readable and the query cheap.
  const { data, error } = await req.auth.scopedClient
    .from("diary_entries")
    .delete()
    .eq("id", id)
    .eq("user_id", req.auth.user.id)
    .select("id");

  if (error) return res.status(400).json({ error: error.message });
  if (!data || data.length === 0) return res.status(404).json({ error: "That entry doesn't exist." });

  const streak = await streakAfterChange(req, { celebrate: false });
  return res.json({ deleted: id, streak });
});

module.exports = router;
