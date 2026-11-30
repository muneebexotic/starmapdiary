const crypto = require("crypto");
const express = require("express");
const { env } = require("../config/env");
const { dispatchDueReminders } = require("../services/reminders/dispatch");

const router = express.Router();

function secretMatches(candidate) {
  if (!env.cronSecret || !candidate) return false;
  const a = Buffer.from(String(candidate));
  const b = Buffer.from(env.cronSecret);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// cron-job.org can send a header; some schedulers can only put the secret in the URL.
function isCronAuthorized(req) {
  const authHeader = String(req.headers.authorization || "");
  const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice("Bearer ".length).trim() : "";

  return [bearerToken, req.headers["x-cron-secret"], req.query?.secret].some(secretMatches);
}

async function handleDispatch(req, res) {
  if (!isCronAuthorized(req)) {
    return res.status(401).json({ error: "Unauthorized cron call." });
  }

  if (!env.remindersEnabled) {
    return res.json({
      ok: true,
      disabled: true,
      counters: { scannedUsers: 0, reachableUsers: 0, sent: 0, skipped: 0, failed: 0 }
    });
  }

  try {
    const counters = await dispatchDueReminders();
    return res.json({ ok: true, counters });
  } catch (error) {
    console.error("[reminders] dispatch run failed:", error);
    return res.status(500).json({ error: error.message || "Cron dispatch failed." });
  }
}

router.post("/reminders-dispatch", handleDispatch);
router.get("/reminders-dispatch", handleDispatch);

module.exports = router;
