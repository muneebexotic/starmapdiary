const {
  forgetToken,
  getBearerToken,
  getUserFromToken,
  createUserScopedClient
} = require("../lib/supabase");

async function requireAuth(req, res, next) {
  const token = getBearerToken(req);
  const user = await getUserFromToken(token);

  if (!user) {
    return res.status(401).json({ error: "Unauthorized." });
  }

  req.auth = {
    token,
    user,
    scopedClient: createUserScopedClient(token)
  };

  return next();
}

// PostgREST checks the token again on every query. If it decides the token has expired (its
// clock is a little ahead of ours, or the hour ran out mid-request), that has to reach the
// browser as a 401: that's the answer it renews the session on and retries. As a 400 it was
// just an error message, and the entry wasn't saved.
const EXPIRED_TOKEN = /jwt expired|invalid jwt|jwt (is )?malformed|PGRST30[0-3]/i;

function sendDataError(req, res, error, fallback = "Something went wrong. Try again.") {
  const text = `${error?.code || ""} ${error?.message || ""}`;
  if (EXPIRED_TOKEN.test(text)) {
    forgetToken(req.auth?.token);
    return res.status(401).json({ error: "Unauthorized." });
  }
  return res.status(400).json({ error: error?.message || fallback });
}

module.exports = { requireAuth, sendDataError };
