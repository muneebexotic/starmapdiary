const express = require("express");
const { env } = require("../config/env");
const {
  baseClient,
  getBearerToken,
  getUserFromToken,
  revokeSession,
  updatePasswordWithToken
} = require("../lib/supabase");

const router = express.Router();

// Supabase only honours this if the same URL is on the project's redirect allow-list; when it is
// unset the mail falls back to the project Site URL.
const emailOptions = env.publicSiteUrl ? { emailRedirectTo: env.publicSiteUrl } : undefined;
const recoveryOptions = env.publicSiteUrl ? { redirectTo: env.publicSiteUrl } : undefined;

const MIN_PASSWORD_LENGTH = 6;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RATE_LIMITED = "Too many emails just now. Wait a minute, then try again.";

function readEmail(body) {
  return String(body?.email || "").trim().toLowerCase();
}

function sessionPayload(data) {
  return {
    user: data.user ? { id: data.user.id, email: data.user.email } : null,
    session: data.session
  };
}

function isRateLimit(error) {
  return error?.status === 429 || /rate limit|only request this after/i.test(error?.message || "");
}

// Supabase's wording is written for developers. These are the ones people actually hit.
function friendlyAuthError(error, { rateLimited = RATE_LIMITED } = {}) {
  const code = error?.code || "";
  const message = error?.message || "";

  if (isRateLimit(error)) return rateLimited;
  if (code === "invalid_credentials" || /invalid login credentials/i.test(message)) {
    return "That email and password don't match.";
  }
  if (code === "same_password" || /different from the old password/i.test(message)) {
    return "That's your current password. Pick a new one.";
  }
  if (code === "weak_password" || /password should/i.test(message)) {
    return message || `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  if (code === "email_address_invalid" || /validate email|invalid format/i.test(message)) {
    return "That doesn't look like an email address.";
  }
  if (code === "signup_disabled") return "New accounts aren't open right now.";
  return message || "Something went wrong. Try again.";
}

function validateCredentials(email, password) {
  if (!email || !password) return "An email and a password, and you're in.";
  if (!EMAIL_PATTERN.test(email)) return "That doesn't look like an email address.";
  return null;
}

router.post("/signup", async (req, res) => {
  const email = readEmail(req.body);
  const password = String(req.body?.password || "");

  const invalid = validateCredentials(email, password);
  if (invalid) return res.status(400).json({ error: invalid });
  if (password.length < MIN_PASSWORD_LENGTH) {
    return res.status(400).json({ error: `Use at least ${MIN_PASSWORD_LENGTH} characters for the password.` });
  }

  const { data, error } = await baseClient.auth.signUp({ email, password, options: emailOptions });
  if (error) {
    return res.status(isRateLimit(error) ? 429 : 400).json({ error: friendlyAuthError(error) });
  }

  // No session means the account is being held until the address is confirmed. An address that
  // is already registered comes back looking exactly the same — Supabase returns a decoy user
  // with no identities — and answering both cases identically is the point: sign-up must not
  // become a way to ask which addresses have accounts here.
  if (!data.session?.access_token) {
    return res.json({ user: null, session: null, confirmationSent: true, email });
  }

  return res.json(sessionPayload(data));
});

router.post("/login", async (req, res) => {
  const email = readEmail(req.body);
  const password = String(req.body?.password || "");

  const invalid = validateCredentials(email, password);
  if (invalid) return res.status(400).json({ error: invalid });

  const { data, error } = await baseClient.auth.signInWithPassword({ email, password });
  if (error || !data.session) {
    // An unconfirmed address is not a wrong password, and telling someone their credentials are
    // invalid when they are in fact correct is a dead end. Its own status lets the client offer
    // another confirmation mail instead.
    if (error?.code === "email_not_confirmed" || /email not confirmed/i.test(error?.message || "")) {
      return res.status(403).json({
        error: "This email hasn't been confirmed yet.",
        needsConfirmation: true,
        email
      });
    }
    return res.status(isRateLimit(error) ? 429 : 401).json({
      error: friendlyAuthError(error, { rateLimited: "Too many attempts. Wait a minute, then try again." })
    });
  }

  return res.json(sessionPayload(data));
});

router.post("/resend-confirmation", async (req, res) => {
  const email = readEmail(req.body);

  if (!email) {
    return res.status(400).json({ error: "An email is required." });
  }

  const { error } = await baseClient.auth.resend({ type: "signup", email, options: emailOptions });

  // A rate limit is the one failure worth naming: the reader is waiting on a mail and needs to
  // know that waiting, not retrying, is the fix. Everything else — already confirmed, no such
  // account — reports success, for the same reason sign-up does.
  if (isRateLimit(error)) return res.status(429).json({ error: RATE_LIMITED });
  if (error) console.error("resend-confirmation:", error.message);

  return res.json({ ok: true, email });
});

// Step one of a reset: mail a recovery link. Like sign-up, the answer is the same whether or not
// the address has an account here.
router.post("/forgot-password", async (req, res) => {
  const email = readEmail(req.body);

  if (!EMAIL_PATTERN.test(email)) {
    return res.status(400).json({ error: "Enter the email you signed up with." });
  }

  const { error } = await baseClient.auth.resetPasswordForEmail(email, recoveryOptions);

  if (isRateLimit(error)) return res.status(429).json({ error: RATE_LIMITED });
  if (error) console.error("forgot-password:", error.message);

  return res.json({ ok: true, email });
});

// Step two: the recovery link signed the browser in with a short-lived session, and that session
// is what authorises choosing a new password.
router.post("/update-password", async (req, res) => {
  const token = getBearerToken(req);
  const password = String(req.body?.password || "");

  if (!token) return res.status(401).json({ error: "That reset link has expired. Ask for a new one." });
  if (password.length < MIN_PASSWORD_LENGTH) {
    return res.status(400).json({ error: `Use at least ${MIN_PASSWORD_LENGTH} characters.` });
  }

  const { error } = await updatePasswordWithToken(token, password);
  if (error) {
    if (error.status === 401 || error.status === 403) {
      return res.status(401).json({ error: "That reset link has expired. Ask for a new one." });
    }
    return res.status(isRateLimit(error) ? 429 : 400).json({ error: friendlyAuthError(error) });
  }

  return res.json({ ok: true });
});

// Supabase access tokens expire after an hour. The client trades its refresh token here rather
// than making the user retype a password. Refresh tokens rotate on every use, so the response
// carries a whole new session and the old refresh token is spent.
router.post("/refresh", async (req, res) => {
  const refreshToken = String(req.body?.refreshToken || "").trim();

  if (!refreshToken) {
    return res.status(400).json({ error: "A refresh token is required." });
  }

  const { data, error } = await baseClient.auth.refreshSession({ refresh_token: refreshToken });
  if (error || !data.session) {
    return res.status(401).json({ error: "That session has expired." });
  }

  return res.json(sessionPayload(data));
});

// Signing out on this device also ends the session at Supabase, so a copied refresh token is
// worthless afterwards. Always succeeds: the browser is forgetting the session either way.
router.post("/logout", async (req, res) => {
  await revokeSession(getBearerToken(req));
  return res.json({ ok: true });
});

router.get("/me", async (req, res) => {
  const token = getBearerToken(req);
  const user = await getUserFromToken(token);
  if (!user) return res.status(401).json({ error: "Unauthorized." });

  return res.json({ id: user.id, email: user.email });
});

module.exports = router;
