export const SESSION_EXPIRED_MESSAGE = "That session has expired. Sign in to carry on.";
export const NETWORK_MESSAGE = "Can't reach Star Map Diary right now. Check your connection.";

export class ApiClient {
  constructor({ baseUrl, authTokenKey, refreshTokenKey, onAuthLost = null }) {
    this.baseUrl = baseUrl;
    this.authTokenKey = authTokenKey;
    this.refreshTokenKey = refreshTokenKey;
    this.onAuthLost = onAuthLost;
    // One renewal at a time. Bootstrap fires several authed calls at once, and a rotated
    // refresh token is single-use — a second concurrent renewal would spend a dead token.
    this.renewalInFlight = null;
  }

  get token() {
    return localStorage.getItem(this.authTokenKey) || "";
  }

  set token(value) {
    if (value) {
      localStorage.setItem(this.authTokenKey, value);
      return;
    }
    localStorage.removeItem(this.authTokenKey);
  }

  get refreshToken() {
    return localStorage.getItem(this.refreshTokenKey) || "";
  }

  set refreshToken(value) {
    if (value) {
      localStorage.setItem(this.refreshTokenKey, value);
      return;
    }
    localStorage.removeItem(this.refreshTokenKey);
  }

  // Both halves always move together: storing an access token without its refresh token is
  // what produced the hourly logout in the first place.
  setSession(session) {
    this.token = session?.access_token || "";
    this.refreshToken = session?.refresh_token || "";
  }

  clearToken() {
    this.token = "";
    this.refreshToken = "";
  }

  // Resolves true when the session was renewed and false when Supabase refused the refresh
  // token, which means the session is over. Rejects only when the answer never came (offline,
  // or the server is down): that says nothing about the session, so it must not end it.
  renewSession() {
    if (this.renewalInFlight) return this.renewalInFlight;

    const refreshToken = this.refreshToken;
    if (!refreshToken) return Promise.resolve(false);

    this.renewalInFlight = (async () => {
      try {
        // auth: false keeps this out of the 401 branch below, so renewal cannot recurse.
        const payload = await this.request("POST", "/auth/refresh", {
          body: { refreshToken },
          auth: false
        });

        if (!payload.session?.access_token) return false;
        this.setSession(payload.session);
        return true;
      } catch (error) {
        if (error.network || error.status >= 500) throw error;
        return false;
      } finally {
        this.renewalInFlight = null;
      }
    })();

    return this.renewalInFlight;
  }

  // `token` sends a specific access token instead of the stored one — used while a password
  // reset is in progress, when the recovery session must not be saved until it has done its job.
  async request(method, path, { body, auth = true, retryOn401 = true, token = null } = {}) {
    const headers = { "Content-Type": "application/json" };

    // Lets the server resolve local dates correctly on a first-ever load, before reminder
    // settings (which carry the stored timezone) have been written.
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (timezone) headers["X-Client-Timezone"] = timezone;

    let sentToken = "";
    if (token) {
      sentToken = token;
      headers.Authorization = `Bearer ${token}`;
    } else if (auth) {
      // A reload long after expiry can leave a stale access token, or none at all. Renewing up
      // front beats spending a round trip on a request that is certain to come back 401.
      sentToken = this.token;
      if (!sentToken && this.refreshToken) {
        if (!(await this.renewSession())) {
          // The refresh token is dead; leaving it in storage would fail every later call the
          // same way, so retire the session here rather than asking for a login that cannot work.
          this.clearToken();
          this.onAuthLost?.();
          throw new Error(SESSION_EXPIRED_MESSAGE);
        }
        sentToken = this.token;
      }
      if (!sentToken) throw new Error("Please log in to continue.");
      headers.Authorization = `Bearer ${sentToken}`;
    }

    let response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined
      });
    } catch (_error) {
      // Offline, DNS, a dropped connection. Not the same thing as a refused session, and must
      // never be treated as one: signing someone out because their train went into a tunnel
      // throws away a perfectly good login.
      const failure = new Error(NETWORK_MESSAGE);
      failure.network = true;
      throw failure;
    }

    if (response.status === 401 && auth && !token) {
      // A parallel request may have already renewed while this one was in flight; in that case
      // the token we sent is simply stale and a plain retry is enough.
      const alreadyRenewed = Boolean(this.token) && this.token !== sentToken;
      if (retryOn401 && (alreadyRenewed || (await this.renewSession()))) {
        return this.request(method, path, { body, auth, retryOn401: false });
      }

      this.clearToken();
      this.onAuthLost?.();
      throw new Error(SESSION_EXPIRED_MESSAGE);
    }

    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      // Some failures are really instructions — an unconfirmed sign-in wants a "check your
      // inbox" screen, not an error line — so the body travels with the error rather than being
      // flattened down to its message.
      const failure = new Error(payload.error || "Request failed.");
      failure.status = response.status;
      failure.payload = payload;
      throw failure;
    }

    return payload;
  }

  get(path, options) {
    return this.request("GET", path, options);
  }

  post(path, body, options = {}) {
    return this.request("POST", path, { ...options, body });
  }

  put(path, body, options = {}) {
    return this.request("PUT", path, { ...options, body });
  }

  delete(path, options) {
    return this.request("DELETE", path, options);
  }
}
