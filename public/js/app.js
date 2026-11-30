import {
  API_BASE,
  AUTH_REFRESH_TOKEN_KEY,
  AUTH_TOKEN_KEY,
  ENTRY_MAX_LENGTH,
  HAS_ACCOUNT_KEY
} from "./config/constants.js";
import { SENTIMENT_CONFIG } from "./config/sentiment.js";
import { classifySentiment } from "./features/sentiment.js";
import { ReminderManager } from "./features/reminders.js";
import { StreakManager } from "./features/streaks.js";
import { ApiClient, SESSION_EXPIRED_MESSAGE } from "./services/api-client.js";
import { parseAuthHandoff } from "./services/auth-handoff.js";
import { SceneManager } from "./three/scene-manager.js";

const byId = (id) => document.getElementById(id);

const elements = {
  app: byId("app"),
  tooltip: byId("tooltip"),
  deck: byId("deck"),
  messageLine: byId("message-line"),
  milestoneLine: byId("milestone-line"),
  metaRow: byId("meta-row"),
  metaDate: byId("meta-date"),
  metaStreak: byId("meta-streak"),
  metaStreakDot: byId("meta-streak-dot"),
  input: byId("entry-input"),
  submitBtn: byId("submit-btn"),
  focusToggleBtn: byId("focus-toggle-btn"),
  reminderSwitch: byId("reminder-switch"),
  reminderHint: byId("reminder-hint"),
  reminderTimeRow: byId("reminder-time-row"),
  reminderTime: byId("reminder-time"),
  iosInstallHint: byId("ios-install-hint"),
  authPanel: byId("auth-panel"),
  authHeading: byId("auth-heading"),
  authBlurb: byId("auth-blurb"),
  authForm: byId("auth-form"),
  emailField: byId("email-field"),
  emailInput: byId("email-input"),
  passwordField: byId("password-field"),
  passwordLabel: byId("password-label"),
  passwordInput: byId("password-input"),
  passwordToggle: byId("password-toggle"),
  passwordHint: byId("password-hint"),
  forgotBtn: byId("forgot-btn"),
  authPrimaryBtn: byId("auth-primary-btn"),
  authModeBtn: byId("auth-mode-btn"),
  authStatus: byId("auth-status"),
  authCheck: byId("auth-check"),
  authCheckTitle: byId("auth-check-title"),
  authCheckBody: byId("auth-check-body"),
  authCheckNote: byId("auth-check-note"),
  authCheckOpen: byId("auth-check-open"),
  authResendBtn: byId("auth-resend-btn"),
  authSignInBtn: byId("auth-signin-btn"),
  authBackBtn: byId("auth-back-btn"),
  logoutBtn: byId("logout-btn"),
  logScrim: byId("log-scrim"),
  log: byId("log"),
  logRange: byId("log-range"),
  logCalendar: byId("log-calendar"),
  logCaption: byId("log-caption"),
  logAccount: byId("log-account"),
  streakBlock: byId("streak-block"),
  streakHeadline: byId("streak-headline"),
  streakSub: byId("streak-sub"),
  streakNext: byId("streak-next"),
  streakSwitch: byId("streak-switch"),
  streakSwitchHint: byId("streak-switch-hint"),
  streakLive: byId("streak-live"),
  reader: byId("reader"),
  readerStar: byId("reader-star"),
  readerLeader: byId("reader-leader"),
  readerColumn: byId("reader-column"),
  readerMeta: byId("reader-meta"),
  readerMood: byId("reader-mood"),
  readerWhen: byId("reader-when"),
  readerText: byId("reader-text"),
  readerFoot: byId("reader-foot"),
  readerClose: byId("reader-close"),
  readerDelete: byId("reader-delete"),
  readerPrev: byId("reader-prev"),
  readerNext: byId("reader-next"),
  readerConfirm: byId("reader-confirm"),
  readerConfirmKeep: byId("reader-confirm-keep"),
  readerConfirmDelete: byId("reader-confirm-delete")
};

const api = new ApiClient({
  baseUrl: API_BASE,
  authTokenKey: AUTH_TOKEN_KEY,
  refreshTokenKey: AUTH_REFRESH_TOKEN_KEY,
  // Fires only once a refresh has been refused, so reaching here really is the end of the session.
  onAuthLost: () => {
    if (!state.signedIn) return;
    endSession();
    setMessage(SESSION_EXPIRED_MESSAGE, { alert: true });
  }
});

const DIM_STORAGE_KEY = "star_map_diary_focus_mode_v1";
const FIRST_RUN_KEY = "star_map_diary_focus_tip_seen_v1";
const MESSAGE_HOLD_MS = 5200;
const MIN_PASSWORD_LENGTH = 6;
const OFFLINE_RETRY_MS = 15000;
const DEFAULT_BLURB =
  "A private diary. Each night you write becomes a star, and nights in a row are drawn into a constellation.";
// Matches "Minimum interval per user" in the project's SMTP settings. Counting down to zero any
// sooner would arm the button while Supabase is still refusing to send, which reads as a bug in
// the app rather than a wait. Raise both together or neither.
const RESEND_COOLDOWN_SECONDS = 60;

// Where a recognised provider keeps its inbox. The gap between "we sent a link" and reading it
// is where sign-ups are lost, so the ones we know get a door rather than an instruction.
const INBOX_LINKS = {
  "gmail.com": { label: "Open Gmail", url: "https://mail.google.com/mail/u/0/" },
  "googlemail.com": { label: "Open Gmail", url: "https://mail.google.com/mail/u/0/" },
  "outlook.com": { label: "Open Outlook", url: "https://outlook.live.com/mail/0/" },
  "hotmail.com": { label: "Open Outlook", url: "https://outlook.live.com/mail/0/" },
  "live.com": { label: "Open Outlook", url: "https://outlook.live.com/mail/0/" },
  "yahoo.com": { label: "Open Yahoo Mail", url: "https://mail.yahoo.com/" },
  "icloud.com": { label: "Open iCloud Mail", url: "https://www.icloud.com/mail/" },
  "me.com": { label: "Open iCloud Mail", url: "https://www.icloud.com/mail/" },
  "proton.me": { label: "Open Proton Mail", url: "https://mail.proton.me/" },
  "protonmail.com": { label: "Open Proton Mail", url: "https://mail.proton.me/" }
};

const state = {
  activeUser: null,
  reading: null,
  dimmed: false,
  logOpen: false,
  signedIn: false,
  // Someone who has signed in on this device before almost certainly wants "sign in", not
  // "create an account". Defaulting to sign-up sent returning people into a sign-up that
  // pretends to succeed (by design, for privacy) and then never sends a mail.
  authMode: readFlag(HAS_ACCOUNT_KEY) ? "login" : "signup",
  // "form" (sign up / sign in), "forgot" (ask for a reset link), "check" (a mail went out),
  // "reset" (choose a new password after following the link).
  authView: "form",
  checkKind: "confirm",
  authBusy: false,
  pendingEmail: "",
  // The session a recovery link handed over. Held in memory only, and stored as the real
  // session once a new password has been saved.
  recovery: null,
  submitting: false,
  confirmingDelete: false,
  deleting: false,
  signingOut: false,
  today: localDateKey()
};

let messageTimer = null;
let firstRunTimers = [];
let resendTimer = null;
let resendRemaining = 0;
let offlineTimer = null;
// Whether the tips running now were the empty-sky version. Those don't count as having seen the
// real ones, which come round on the next visit with stars to orbit.
let firstRunEmptySky = false;

const scene = new SceneManager({
  container: elements.app,
  tooltip: elements.tooltip,
  onStarSelected: openReader
});

const reminders = new ReminderManager({
  api,
  elements,
  setStatus: setMessage
});

const streaks = new StreakManager({
  api,
  elements,
  setMessage,
  // The constellation trail is the primary reward; the counts are only the readout.
  trail: {
    setData: (status) => scene.setStreakData(status),
    playDraw: () => scene.playTrailDraw(),
    playSweep: () => scene.playMilestoneSweep()
  },
  onSelectNight: handleSelectNight,
  onStatusChange: (status) => syncPlaceholder(Boolean(status?.todayLogged))
});

wireEvents();
bootstrap();

function wireEvents() {
  elements.submitBtn.addEventListener("click", handleSubmit);
  elements.metaRow.addEventListener("click", toggleLog);
  elements.logScrim.addEventListener("click", closeLog);
  elements.focusToggleBtn.addEventListener("click", handleDimToggle);

  elements.authForm.addEventListener("submit", (event) => {
    event.preventDefault();
    handleAuthSubmit();
  });
  elements.authModeBtn.addEventListener("click", handleAuthModeButton);
  elements.forgotBtn.addEventListener("click", showForgotPassword);
  elements.passwordToggle.addEventListener("click", togglePasswordVisibility);
  elements.authResendBtn.addEventListener("click", handleResend);
  elements.authSignInBtn.addEventListener("click", () => returnToAuthForm({ mode: "login" }));
  elements.authBackBtn.addEventListener("click", () => {
    if (state.checkKind === "reset") return showForgotPassword();
    return returnToAuthForm({ focus: "email" });
  });
  elements.logoutBtn.addEventListener("click", handleLogout);

  elements.input.addEventListener("input", () => {
    syncEntryInputHeight();
    syncSendState();
  });

  elements.input.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      handleSubmit();
    }
  });

  elements.readerClose.addEventListener("click", closeReader);
  elements.readerPrev.addEventListener("click", () => stepReader(-1));
  elements.readerNext.addEventListener("click", () => stepReader(1));
  elements.readerDelete.addEventListener("click", askToDelete);
  elements.readerConfirmKeep.addEventListener("click", cancelDelete);
  elements.readerConfirmDelete.addEventListener("click", confirmDelete);
  // Tapping the sky closes the reader.
  elements.reader.addEventListener("click", (event) => {
    if (event.target === elements.reader) closeReader();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      if (state.confirmingDelete) return cancelDelete();
      if (state.reading) return closeReader();
      if (state.logOpen) return closeLog();
      if (state.dimmed) return applyDim(false);
      return undefined;
    }
    if (state.reading && !state.confirmingDelete && !isTyping(event.target)) {
      if (event.key === "ArrowLeft") stepReader(-1);
      if (event.key === "ArrowRight") stepReader(1);
    }
    return undefined;
  });

  window.addEventListener("resize", () => {
    syncBottomInset();
    if (state.reading) positionReader(state.reading);
  });

  // The date line, the placeholder and "today" in the log all go stale if the page stays open
  // past midnight, which a diary left open on a desk regularly does.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") checkDayRollover();
  });
  window.setInterval(checkDayRollover, 60 * 1000);

  window.addEventListener("online", () => {
    if (!state.activeUser && !state.recovery && (api.token || api.refreshToken)) enterApp();
  });

  if (window.visualViewport) {
    const onViewportChange = () => {
      const offset = Math.max(
        0,
        window.innerHeight - window.visualViewport.height - window.visualViewport.offsetTop
      );
      document.documentElement.style.setProperty("--keyboard-offset", `${offset}px`);
    };
    window.visualViewport.addEventListener("resize", onViewportChange);
    window.visualViewport.addEventListener("scroll", onViewportChange);
  }
}

async function bootstrap() {
  initializeDim();
  syncEntryInputHeight();
  syncSendState();
  renderMetaDate();

  // A link from an email lands back here carrying a finished session. Reading it before anything
  // else is what turns "now go and sign in" into simply being signed in.
  const handoff = readAuthHandoff();

  if (handoff?.type === "recovery" && handoff.session) {
    beginPasswordReset(handoff.session);
    return;
  }

  if (handoff?.session) api.setSession(handoff.session);

  // An expired access token is no longer a reason to stay out: the refresh token alone is
  // enough for the client to renew on the first authed call below.
  if (!api.token && !api.refreshToken) {
    if (handoff?.error) state.authMode = "login";
    setSignedInState(false);
    if (handoff?.error) setMessage(handoff.error, { alert: true });
    return;
  }

  const justConfirmed = handoff?.type === "signup";
  await enterApp({
    greeting: justConfirmed ? "Email confirmed. This sky is yours — start it tonight." : ""
  });
}

// Everything that happens once there is a session: who it belongs to, their stars, their
// reminders and streak. Only a refused session signs anyone out; a network failure keeps the
// session and tries again.
async function enterApp({ greeting = "" } = {}) {
  window.clearTimeout(offlineTimer);

  let me;
  try {
    me = await api.get("/auth/me");
  } catch (error) {
    if (error.network || error.status >= 500) {
      showOffline();
      return false;
    }
    // A refused session has already been ended by onAuthLost.
    if (state.signedIn) endSession();
    setSignedInState(false);
    setMessage(SESSION_EXPIRED_MESSAGE, { alert: true });
    return false;
  }

  state.activeUser = me;
  writeFlag(HAS_ACCOUNT_KEY, true);
  setSignedInState(true);

  try {
    await loadEntriesFromServer();
  } catch (error) {
    if (!state.signedIn) return false;
    setMessage(error.message, { alert: true });
  }

  if (!state.signedIn) return false;
  await Promise.all([reminders.start(), streaks.start()]);
  syncPlaceholder(Boolean(streaks.status?.todayLogged));

  if (greeting) setMessage(greeting);
  // Otherwise the first tip would wipe that line about a second after it appeared.
  startFirstRun({ delay: greeting ? MESSAGE_HOLD_MS : 0 });
  return true;
}

// The session is still good; the server just isn't answering. Show the sky and the composer,
// say what's wrong, and try again on our own.
function showOffline() {
  setSignedInState(true);
  setMessage("Can't reach your diary right now. Trying again…", { alert: true, hold: true });
  window.clearTimeout(offlineTimer);
  offlineTimer = window.setTimeout(() => {
    if (!state.activeUser) enterApp();
  }, OFFLINE_RETRY_MS);
}

// ── Auth ─────────────────────────────────────────────────────

// The fragment is read once and wiped from the address bar, so a live session doesn't linger in
// history or travel with a copied link.
function readAuthHandoff() {
  const handoff = parseAuthHandoff(window.location.hash);
  if (handoff) {
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
  }
  return handoff;
}

function handleAuthModeButton() {
  if (state.authView === "forgot") return returnToAuthForm({ mode: "login" });
  if (state.authView === "reset") return cancelPasswordReset();
  return toggleAuthMode();
}

function toggleAuthMode() {
  state.authMode = state.authMode === "signup" ? "login" : "signup";
  // The address carries over — retyping it is pure friction — but the password does not: it was
  // typed against the other mode's rules, and a stale one only buys a confusing failure.
  elements.passwordInput.value = "";
  renderAuth();
  clearMessage();
  // Land on whichever field is still empty, so switching modes doesn't raise a phone keyboard
  // over a field that has nothing left to type into it.
  (elements.emailInput.value.trim() ? elements.passwordInput : elements.emailInput).focus();
}

function renderAuth() {
  const view = state.authView;
  const signup = state.authMode === "signup";
  const onForm = view === "form";
  const forgot = view === "forgot";
  const reset = view === "reset";
  const check = view === "check";

  elements.authHeading.hidden = !(forgot || reset);
  elements.authHeading.textContent = forgot
    ? "Forgotten your password?"
    : reset
      ? "Choose a new password."
      : "";

  elements.authBlurb.hidden = check;
  if (forgot) {
    elements.authBlurb.textContent =
      "Enter the email you signed up with. We'll send a link that lets you choose a new one.";
  } else if (reset) {
    elements.authBlurb.textContent = state.recovery?.email
      ? `For ${state.recovery.email}. You'll be signed straight in afterwards.`
      : "You'll be signed straight in afterwards.";
  } else {
    elements.authBlurb.textContent = DEFAULT_BLURB;
  }

  elements.authForm.hidden = check;
  elements.authCheck.hidden = !check;
  elements.emailField.hidden = reset;
  elements.passwordField.hidden = forgot;
  elements.passwordLabel.textContent = reset ? "New password" : "Password";
  elements.passwordHint.hidden = !((onForm && signup) || reset);
  elements.forgotBtn.hidden = !(onForm && !signup);

  elements.authPrimaryBtn.textContent = forgot
    ? "Send the link"
    : reset
      ? "Save new password"
      : signup
        ? "Begin"
        : "Return";

  elements.authModeBtn.hidden = check;
  elements.authModeBtn.textContent = forgot
    ? "Back to sign in"
    : reset
      ? "Cancel"
      : signup
        ? "I already have an account"
        : "Create an account instead";

  elements.passwordInput.setAttribute(
    "autocomplete",
    signup || reset ? "new-password" : "current-password"
  );
  elements.passwordInput.setAttribute("minlength", signup || reset ? String(MIN_PASSWORD_LENGTH) : "0");
}

function togglePasswordVisibility() {
  const show = elements.passwordInput.type === "password";
  elements.passwordInput.type = show ? "text" : "password";
  elements.passwordToggle.textContent = show ? "Hide" : "Show";
  elements.passwordToggle.setAttribute("aria-pressed", String(show));
  elements.passwordInput.focus();
}

function resetPasswordVisibility() {
  elements.passwordInput.type = "password";
  elements.passwordToggle.textContent = "Show";
  elements.passwordToggle.setAttribute("aria-pressed", "false");
}

async function handleAuthSubmit() {
  if (state.authBusy) return;
  if (state.authView === "forgot") return requestPasswordReset();
  if (state.authView === "reset") return saveNewPassword();
  if (state.authView !== "form") return undefined;

  const email = elements.emailInput.value.trim();
  const password = elements.passwordInput.value;
  const signup = state.authMode === "signup";

  if (!email || !password) {
    setMessage("An email and a password, and you're in.", { alert: true });
    (email ? elements.passwordInput : elements.emailInput).focus();
    return undefined;
  }

  if (!looksLikeEmail(email)) {
    setMessage("That doesn't look like an email address.", { alert: true });
    elements.emailInput.focus();
    return undefined;
  }

  if (signup && password.length < MIN_PASSWORD_LENGTH) {
    setMessage(`Use at least ${MIN_PASSWORD_LENGTH} characters for the password.`, { alert: true });
    elements.passwordInput.focus();
    return undefined;
  }

  setAuthBusy(true, signup ? "Sending the link…" : "Signing in…");

  try {
    const response = await api.post(
      signup ? "/auth/signup" : "/auth/login",
      { email, password },
      { auth: false }
    );

    // No session means Supabase is holding the account until the address is confirmed.
    if (!response.session?.access_token) {
      showCheckInbox(response.email || email, "confirm");
      return undefined;
    }

    api.setSession(response.session);
    elements.passwordInput.value = "";
    resetPasswordVisibility();
    setAuthBusy(false);
    await enterApp();
  } catch (error) {
    // An unconfirmed address isn't a failed sign-in; it's a sign-up that never finished. Sending
    // it to the same screen as a wrong password would strand someone whose password is correct.
    if (error.payload?.needsConfirmation) {
      showCheckInbox(error.payload.email || email, "confirm");
      return undefined;
    }
    setMessage(error.message, { alert: true });
  } finally {
    setAuthBusy(false);
  }
  return undefined;
}

function setAuthBusy(busy, label) {
  state.authBusy = busy;
  elements.authPrimaryBtn.setAttribute("aria-disabled", String(busy));
  elements.authPrimaryBtn.setAttribute("aria-busy", String(busy));
  if (busy && label) elements.authPrimaryBtn.textContent = label;
  else renderAuth();
}

// ── Forgotten password ───────────────────────────────────────

function showForgotPassword() {
  window.clearInterval(resendTimer);
  resendRemaining = 0;
  state.authView = "forgot";
  if (state.pendingEmail) elements.emailInput.value = state.pendingEmail;
  elements.passwordInput.value = "";
  renderAuth();
  clearMessage();
  elements.emailInput.focus();
  if (elements.emailInput.value) elements.emailInput.select();
}

async function requestPasswordReset() {
  const email = elements.emailInput.value.trim();
  if (!looksLikeEmail(email)) {
    setMessage("Enter the email you signed up with.", { alert: true });
    elements.emailInput.focus();
    return;
  }

  setAuthBusy(true, "Sending the link…");
  try {
    await api.post("/auth/forgot-password", { email }, { auth: false });
    showCheckInbox(email, "reset");
  } catch (error) {
    setMessage(error.message, { alert: true });
  } finally {
    setAuthBusy(false);
  }
}

// The recovery link signed this browser in for one purpose. Until a new password is saved the
// session stays in memory, so closing the tab here doesn't leave anyone half signed in.
async function beginPasswordReset(session) {
  state.recovery = { session, email: "" };
  state.authView = "reset";
  setSignedInState(false);
  elements.passwordInput.value = "";
  elements.passwordInput.focus();

  try {
    const me = await api.get("/auth/me", { token: session.access_token });
    if (state.recovery) {
      state.recovery.email = me.email || "";
      renderAuth();
    }
  } catch (_error) {
    // The form still works without showing the address.
  }
}

async function saveNewPassword() {
  const recovery = state.recovery;
  const password = elements.passwordInput.value;
  if (!recovery) return;

  if (password.length < MIN_PASSWORD_LENGTH) {
    setMessage(`Use at least ${MIN_PASSWORD_LENGTH} characters.`, { alert: true });
    elements.passwordInput.focus();
    return;
  }

  setAuthBusy(true, "Saving…");
  try {
    await api.post("/auth/update-password", { password }, { token: recovery.session.access_token });
    state.recovery = null;
    state.authView = "form";
    state.authMode = "login";
    elements.passwordInput.value = "";
    resetPasswordVisibility();
    api.setSession(recovery.session);
    setAuthBusy(false);
    await enterApp({ greeting: "New password saved. Welcome back." });
  } catch (error) {
    if (error.status === 401) {
      state.recovery = null;
      showForgotPassword();
      setMessage("That reset link has expired. Ask for a new one.", { alert: true });
      return;
    }
    setMessage(error.message, { alert: true });
  } finally {
    setAuthBusy(false);
  }
}

function cancelPasswordReset() {
  state.recovery = null;
  elements.passwordInput.value = "";
  resetPasswordVisibility();
  // Someone already signed in on this device who opened a reset link and changed their mind
  // goes straight back to their sky.
  if (api.token || api.refreshToken) {
    state.authView = "form";
    enterApp();
    return;
  }
  returnToAuthForm({ mode: "login", focus: "email" });
}

// ── Waiting on the inbox ─────────────────────────────────────

function showCheckInbox(email, kind) {
  state.authView = "check";
  state.checkKind = kind;
  state.pendingEmail = email;
  // The password has done its work, and this screen can sit open for a while.
  elements.passwordInput.value = "";

  const address = document.createElement("b");
  address.textContent = email;

  if (kind === "reset") {
    elements.authCheckBody.replaceChildren(
      "If ",
      address,
      " has an account here, a link to choose a new password is on its way. It brings you straight back."
    );
    elements.authCheckNote.textContent =
      "Nothing after a minute or two? Look in spam or promotions, then send it again.";
    elements.authSignInBtn.textContent = "Back to sign in";
  } else {
    elements.authCheckBody.replaceChildren(
      "A confirmation link is on its way to ",
      address,
      ". Open it and you'll come back here already signed in."
    );
    elements.authCheckNote.textContent =
      "Nothing after a minute or two? Look in spam or promotions, then send it again. If this " +
      "address already has an account, no email is sent — sign in instead.";
    elements.authSignInBtn.textContent = "Sign in instead";
  }

  const inbox = INBOX_LINKS[email.split("@")[1]?.toLowerCase()];
  elements.authCheckOpen.hidden = !inbox;
  if (inbox) {
    elements.authCheckOpen.textContent = inbox.label;
    elements.authCheckOpen.href = inbox.url;
  }

  renderAuth();
  clearMessage();
  // A mail has just gone out, so the wait starts now rather than on the first press.
  startResendCooldown();
}

function startResendCooldown() {
  window.clearInterval(resendTimer);
  resendRemaining = RESEND_COOLDOWN_SECONDS;
  renderResendButton();

  resendTimer = window.setInterval(() => {
    resendRemaining -= 1;
    renderResendButton();
    if (resendRemaining <= 0) window.clearInterval(resendTimer);
  }, 1000);
}

function renderResendButton() {
  const waiting = resendRemaining > 0;
  elements.authResendBtn.textContent = waiting
    ? `Send it again in ${resendRemaining}s`
    : "Send it again";
  elements.authResendBtn.setAttribute("aria-disabled", String(waiting));
}

async function handleResend() {
  if (resendRemaining > 0 || !state.pendingEmail || state.authBusy) return;

  const path = state.checkKind === "reset" ? "/auth/forgot-password" : "/auth/resend-confirmation";
  state.authBusy = true;
  try {
    await api.post(path, { email: state.pendingEmail }, { auth: false });
    setMessage("Sent again. Give it a minute.");
    startResendCooldown();
  } catch (error) {
    setMessage(error.message, { alert: true });
  } finally {
    state.authBusy = false;
  }
}

// Two ways off the inbox screen. Correcting a typo wants the address selected and ready to
// replace; discovering you already had an account wants the password, with the address left alone.
function returnToAuthForm({ mode = null, focus = "password" } = {}) {
  window.clearInterval(resendTimer);
  resendRemaining = 0;
  state.authView = "form";
  if (mode) state.authMode = mode;

  if (state.pendingEmail) elements.emailInput.value = state.pendingEmail;
  elements.passwordInput.value = "";

  renderAuth();
  clearMessage();

  if (focus === "email" || !elements.emailInput.value) {
    elements.emailInput.focus();
    elements.emailInput.select();
    return;
  }
  elements.passwordInput.focus();
}

async function handleLogout() {
  if (state.signingOut) return;
  state.signingOut = true;
  elements.logoutBtn.setAttribute("aria-disabled", "true");

  const token = api.token;
  // A signed-out device shouldn't keep getting someone's "tonight is still open" notifications,
  // least of all a shared one.
  const hadReminders = await reminders.forgetThisDevice();
  if (token) api.post("/auth/logout", {}, { token }).catch(() => {});

  endSession();
  elements.input.value = "";
  syncEntryInputHeight();
  syncSendState();
  state.authMode = "login";
  renderAuth();
  setMessage(hadReminders ? "Signed out. Reminders on this device are off too." : "Signed out.");

  state.signingOut = false;
  elements.logoutBtn.setAttribute("aria-disabled", "false");
}

// Signing out and being signed out land in the same place; only the message differs.
function endSession() {
  api.clearToken();
  state.activeUser = null;
  window.clearTimeout(offlineTimer);
  endFirstRun({ remember: false });
  closeReader();
  closeLog();
  scene.clearEntries();
  reminders.stop();
  streaks.stop();
  if (state.authView !== "reset") state.authView = "form";
  if (readFlag(HAS_ACCOUNT_KEY)) state.authMode = "login";
  setSignedInState(false);
}

function setSignedInState(signedIn) {
  state.signedIn = signedIn;
  elements.authPanel.hidden = signedIn;
  elements.deck.hidden = !signedIn;
  elements.focusToggleBtn.hidden = !signedIn;
  document.body.classList.toggle("signed-in", signedIn);

  const email = state.activeUser?.email;
  elements.logAccount.textContent = email ? `Signed in as ${email}` : "";

  syncBottomInset();

  if (signedIn) {
    // Nothing is pending any more, and the next sign-out should open on the form.
    window.clearInterval(resendTimer);
    state.authView = "form";
    state.pendingEmail = "";
    elements.authStatus.textContent = "";
    return;
  }

  renderAuth();
  clearMessage();
}

// ── Entries ──────────────────────────────────────────────────

async function loadEntriesFromServer() {
  const payload = await api.get("/entries");

  streaks.clearFilter();
  scene.clearEntries();
  scene.addEntries(payload.entries || []);
}

async function handleSubmit() {
  if (!state.signedIn || state.submitting) return;

  const text = elements.input.value.trim();
  if (!text) {
    elements.input.focus();
    return;
  }

  if (text.length > ENTRY_MAX_LENGTH) {
    setMessage(`That's longer than ${ENTRY_MAX_LENGTH} characters. Trim it a little.`, { alert: true });
    return;
  }

  const sentiment = classifySentiment(text);
  const createdAt = new Date().toISOString();
  const firstToday = !streaks.status?.todayLogged;

  // Someone writing has found their way around; the tips would only talk over the feedback.
  endFirstRun();
  // Without this a double tap, or Cmd+Enter pressed twice, saved the same night twice.
  state.submitting = true;
  syncSendState();

  try {
    const response = await api.post("/entries", {
      text,
      sentiment,
      createdAt,
      position: scene.getSuggestedPosition(sentiment, createdAt)
    });

    scene.addEntry(response.entry);
    scene.flareEntry(response.entry.id);

    // Only clear what was sent. Anything typed while the request was in flight stays.
    if (elements.input.value.trim() === text) elements.input.value = "";
    syncEntryInputHeight();
    renderMetaDate();
    setMessage(firstToday ? "Tonight's star is placed." : "Added to tonight.");

    await Promise.all([
      reminders.onEntrySaved(),
      streaks.onEntrySaved(response.streak, { newDay: firstToday })
    ]);
    syncPlaceholder(true);
  } catch (error) {
    if (state.signedIn) setMessage(error.message, { alert: true });
  } finally {
    state.submitting = false;
    syncSendState();
  }
}

// ── Reading a night ──────────────────────────────────────────

function openReader(entry) {
  const mood = SENTIMENT_CONFIG[entry.sentiment] || SENTIMENT_CONFIG.neutral;
  const when = new Date(entry.createdAt);
  const wasOpen = Boolean(state.reading);

  state.reading = entry;
  endFirstRun();
  closeLog();
  setConfirmingDelete(false);
  scene.clearHover();
  // The sky holds still while a night is being read.
  scene.setDrift(false);
  syncOverlayState();

  elements.readerMood.style.background = mood.color;
  elements.readerMood.style.boxShadow = `0 0 12px ${mood.color}`;
  elements.readerWhen.textContent = `${when.toLocaleDateString(undefined, {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: when.getFullYear() === new Date().getFullYear() ? undefined : "numeric"
  })} · ${when.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })} · ${mood.label}`;
  elements.readerText.textContent = entry.text;

  const nights = scene.getEntriesChronological();
  const index = nights.findIndex((candidate) => candidate.id === entry.id);
  elements.readerPrev.disabled = index <= 0;
  elements.readerNext.disabled = index < 0 || index >= nights.length - 1;

  elements.reader.hidden = false;
  elements.readerColumn.scrollTop = 0;
  positionReader(entry);
  if (!wasOpen || !elements.readerColumn.contains(document.activeElement)) {
    elements.readerColumn.focus({ preventScroll: true });
  }
}

// Desktop pins the text beside the star with a hairline between them; phone anchors it to the
// bottom edge. Either way the star you touched stays lit.
function positionReader(entry) {
  const mood = SENTIMENT_CONFIG[entry.sentiment] || SENTIMENT_CONFIG.neutral;
  const pos = scene.getEntryScreenPosition(entry.id);
  const star = elements.readerStar;
  const leader = elements.readerLeader;
  const column = elements.readerColumn;

  const onScreen =
    pos && pos.onScreen && pos.x >= 0 && pos.x <= window.innerWidth && pos.y >= 0 && pos.y <= window.innerHeight;

  if (!onScreen) {
    star.classList.remove("visible");
    leader.style.width = "0px";
    column.style.left = "";
    column.style.top = "";
    return;
  }

  star.style.left = `${pos.x}px`;
  star.style.top = `${pos.y}px`;
  star.style.background =
    `radial-gradient(circle, rgba(255,255,255,0.95) 0%, rgba(255,255,255,0.5) 9%, ` +
    `${mood.color}70 30%, transparent 68%)`;
  star.classList.add("visible");

  if (window.innerWidth < 900) {
    leader.style.width = "0px";
    column.style.left = "";
    column.style.top = "";
    return;
  }

  const width = column.offsetWidth || 440;
  const height = column.offsetHeight || 200;
  const gap = 130;
  const margin = 24;
  const toRight = pos.x + gap + width + margin <= window.innerWidth || pos.x < window.innerWidth / 2;
  const rawLeft = toRight ? pos.x + gap : pos.x - gap - width;
  const left = Math.max(margin, Math.min(rawLeft, window.innerWidth - width - margin));

  // Line the date up with the star, so the hairline reads as a label pointing at it.
  const metaCentre = elements.readerMeta.offsetTop + elements.readerMeta.offsetHeight / 2;
  const top = Math.max(margin, Math.min(pos.y - metaCentre, window.innerHeight - height - margin));

  column.style.left = `${left}px`;
  column.style.top = `${top}px`;

  // From just off the star to the near edge of the column at the date line. When the column had
  // to be nudged to stay on screen the hairline tilts instead of pointing at nothing.
  const startX = toRight ? pos.x + 12 : pos.x - 12;
  const endX = toRight ? left - 10 : left + width + 10;
  const endY = top + metaCentre;
  const dx = endX - startX;
  const dy = endY - pos.y;
  const length = Math.max(0, Math.hypot(dx, dy));

  leader.style.left = `${startX}px`;
  leader.style.top = `${pos.y}px`;
  leader.style.width = `${length}px`;
  leader.style.transform = `rotate(${Math.atan2(dy, dx)}rad)`;
}

function stepReader(direction) {
  if (!state.reading || state.confirmingDelete) return;
  const nights = scene.getEntriesChronological();
  const index = nights.findIndex((candidate) => candidate.id === state.reading.id);
  const next = nights[index + direction];
  if (next) openReader(next);
}

function closeReader() {
  if (!state.reading) return;
  state.reading = null;
  setConfirmingDelete(false);
  elements.reader.hidden = true;
  elements.readerStar.classList.remove("visible");
  scene.setDrift(true);
  syncOverlayState();
}

function askToDelete() {
  if (!state.reading) return;
  setConfirmingDelete(true);
  elements.readerConfirmKeep.focus();
}

function cancelDelete() {
  setConfirmingDelete(false);
  elements.readerDelete.focus();
}

function setConfirmingDelete(confirming) {
  state.confirmingDelete = confirming;
  elements.readerFoot.hidden = confirming;
  elements.readerConfirm.hidden = !confirming;
}

async function confirmDelete() {
  const entry = state.reading;
  if (!entry || state.deleting) return;

  state.deleting = true;
  elements.readerConfirmDelete.setAttribute("aria-disabled", "true");
  elements.readerConfirmDelete.textContent = "Deleting…";

  try {
    const response = await api.delete(`/entries/${encodeURIComponent(entry.id)}`);
    forgetEntry(entry.id);
    await Promise.all([reminders.refreshStatus(), streaks.refresh({ status: response.streak })]);
    setMessage("That night is gone.");
  } catch (error) {
    // Already gone on the server (deleted on another device): the sky should agree.
    if (error.status === 404) {
      forgetEntry(entry.id);
      await streaks.refresh();
    } else {
      setMessage(error.message, { alert: true });
      cancelDelete();
    }
  } finally {
    state.deleting = false;
    elements.readerConfirmDelete.setAttribute("aria-disabled", "false");
    elements.readerConfirmDelete.textContent = "Delete";
  }
}

function forgetEntry(entryId) {
  closeReader();
  scene.removeEntry(entryId);
}

// ── The log ──────────────────────────────────────────────────

function toggleLog() {
  if (state.logOpen) closeLog();
  else openLog();
}

function openLog() {
  if (state.logOpen) return;
  state.logOpen = true;
  elements.log.hidden = false;
  elements.logScrim.hidden = false;
  elements.metaRow.setAttribute("aria-expanded", "true");
  syncOverlayState();
  elements.log.focus({ preventScroll: true });
}

function closeLog() {
  if (!state.logOpen) return;
  const hadFocus = elements.log.contains(document.activeElement);
  state.logOpen = false;
  elements.log.hidden = true;
  elements.logScrim.hidden = true;
  elements.metaRow.setAttribute("aria-expanded", "false");
  syncOverlayState();
  if (hadFocus && state.signedIn && !state.reading) elements.metaRow.focus({ preventScroll: true });
}

function handleSelectNight(date) {
  if (date) scene.filterByDate(date);
  else scene.clearFilter();
}

function syncOverlayState() {
  document.body.classList.toggle("reading", Boolean(state.reading));
  document.body.classList.toggle("log-open", state.logOpen);
  scene.setOverlayOpen(Boolean(state.reading) || state.logOpen);
}

// ── Composer ─────────────────────────────────────────────────

function syncEntryInputHeight() {
  const input = elements.input;
  if (!input) return;

  const computed = window.getComputedStyle(input);
  const base = Number.parseFloat(computed.getPropertyValue("--compose-height")) || 60;
  const maxHeight = Number.parseFloat(computed.maxHeight) || 168;

  input.style.height = `${base}px`;
  const next = Math.min(maxHeight, Math.max(base, input.scrollHeight));
  input.style.height = `${next}px`;
  input.style.overflowY = input.scrollHeight > maxHeight ? "auto" : "hidden";
}

function syncSendState() {
  const ready = elements.input.value.trim().length > 0 && !state.submitting;
  elements.submitBtn.classList.toggle("ready", ready);
  elements.submitBtn.classList.toggle("sending", state.submitting);
  elements.submitBtn.setAttribute("aria-disabled", String(!ready));
  elements.submitBtn.setAttribute("aria-busy", String(state.submitting));
}

// The placeholder is the nudge: rule N-2 of the redesign, replacing the old banner copy.
function syncPlaceholder(todayLogged) {
  elements.input.placeholder = todayLogged ? "Another line?" : "Tonight is still open.";
}

function renderMetaDate() {
  elements.metaDate.textContent = new Date().toLocaleDateString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "long"
  });
}

function localDateKey(date = new Date()) {
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

function checkDayRollover() {
  const today = localDateKey();
  if (today === state.today) return;
  state.today = today;
  renderMetaDate();
  if (!state.signedIn || !state.activeUser) return;
  // Yesterday's "Another line?" is today's "Tonight is still open."
  syncPlaceholder(false);
  streaks.refresh();
  reminders.refreshStatus();
}

// The galaxy is framed in the sky above the deck, not behind it. Measured from the date row
// rather than the top of the deck, so a message appearing above it doesn't nudge the camera.
function syncBottomInset() {
  if (!state.signedIn || state.dimmed || elements.deck.hidden) {
    scene.setBottomInset(0);
    return;
  }
  const top = elements.metaRow.getBoundingClientRect().top;
  scene.setBottomInset(top > 0 ? window.innerHeight - top + 8 : 0);
}

// ── The single message channel ────────────────────────────────

// The deck is hidden while signed out, so anything written to its message line would land in a
// hidden element — which is how every sign-up error used to disappear without a trace. Signed
// out, the auth panel carries the same single channel.
function setMessage(message, { alert = false, hold = false } = {}) {
  window.clearTimeout(messageTimer);

  if (state.signedIn) {
    elements.messageLine.textContent = message || "";
    elements.messageLine.classList.toggle("is-alert", Boolean(message) && alert);
    if (message && !hold) {
      messageTimer = window.setTimeout(clearMessage, alert ? MESSAGE_HOLD_MS * 1.5 : MESSAGE_HOLD_MS);
    }
    return;
  }

  // Signed out there is nothing else on screen to move on to, so the line holds until something
  // replaces it rather than timing out while it is still the only instruction on the page.
  elements.authStatus.textContent = message || restingAuthHint();
  elements.authStatus.classList.toggle("is-alert", Boolean(message) && alert);
}

function clearMessage() {
  window.clearTimeout(messageTimer);
  elements.messageLine.textContent = "";
  elements.messageLine.classList.remove("is-alert");
  elements.authStatus.textContent = restingAuthHint();
  elements.authStatus.classList.remove("is-alert");
}

// Saying a link is coming before the button is pressed is what stops the mail being a surprise.
function restingAuthHint() {
  if (state.signedIn || state.authView !== "form") return "";
  return state.authMode === "signup" ? "We'll email one link to confirm it's you." : "";
}

// ── Hide the interface ───────────────────────────────────────

function initializeDim() {
  applyDim(readFlag(DIM_STORAGE_KEY), { persist: false });
}

function handleDimToggle() {
  applyDim(!state.dimmed);
  endFirstRun();
}

function applyDim(dimmed, { persist = true } = {}) {
  state.dimmed = dimmed;
  document.body.classList.toggle("composer-hidden", dimmed);
  elements.focusToggleBtn.setAttribute("aria-pressed", String(dimmed));
  elements.focusToggleBtn.setAttribute(
    "aria-label",
    dimmed ? "Show the interface" : "Hide the interface and just look"
  );

  if (dimmed) {
    closeLog();
    if (elements.deck.contains(document.activeElement)) document.activeElement.blur();
  }
  if (persist) writeFlag(DIM_STORAGE_KEY, dimmed);
  syncBottomInset();
}

// ── First run ────────────────────────────────────────────────
// Three beats through the shared message line. Nothing permanent, nothing that can collide.

function startFirstRun({ delay = 0 } = {}) {
  if (readFlag(FIRST_RUN_KEY)) return;
  endFirstRun({ remember: false });

  const touch = navigator.maxTouchPoints > 0 && !window.matchMedia("(hover: hover)").matches;
  // An empty sky has nothing to orbit or tap yet, so a new diary is pointed at the composer.
  const emptySky = scene.getEntriesChronological().length === 0;
  firstRunEmptySky = emptySky;
  firstRunTimers = [
    window.setTimeout(
      () =>
        setMessage(
          emptySky
            ? "Write a line below. It becomes your first star."
            : touch
              ? "Drag to orbit. Pinch to zoom."
              : "Drag to orbit. Scroll to zoom."
        ),
      delay + 900
    ),
    window.setTimeout(
      () =>
        setMessage(
          emptySky
            ? "Each night you write adds another, and nights in a row are joined up."
            : touch
              ? "Tap a star to glimpse it. Tap it again to read."
              : "Hover a star to glimpse it. Click to read it."
        ),
      delay + 4600
    ),
    window.setTimeout(
      () => setMessage("The ring at the top right hides everything, so you can just look."),
      delay + 8600
    ),
    window.setTimeout(() => endFirstRun(), delay + 14000)
  ];
}

function endFirstRun({ remember = true } = {}) {
  while (firstRunTimers.length) window.clearTimeout(firstRunTimers.pop());
  if (remember && !firstRunEmptySky) writeFlag(FIRST_RUN_KEY, true);
}

// ── Small helpers ────────────────────────────────────────────

function looksLikeEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function isTyping(target) {
  return target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
}

function readFlag(key) {
  try {
    return window.localStorage.getItem(key) === "1";
  } catch (_error) {
    return false;
  }
}

function writeFlag(key, enabled) {
  try {
    if (enabled) window.localStorage.setItem(key, "1");
    else window.localStorage.removeItem(key);
  } catch (_error) {
    // Ignore storage failures in restricted browser modes.
  }
}
