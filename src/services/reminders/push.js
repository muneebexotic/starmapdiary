const webpush = require("web-push");
const { env } = require("../../config/env");
const { PUSH_TTL_SECONDS } = require("./constants");

let configured = false;

function ensurePushConfigured() {
  if (configured) return true;
  if (!env.vapidPublicKey || !env.vapidPrivateKey) return false;

  webpush.setVapidDetails(env.vapidSubject, env.vapidPublicKey, env.vapidPrivateKey);
  configured = true;
  return true;
}

// 404 and 410 mean the browser threw the subscription away (site data cleared, permission
// revoked, app uninstalled). Those rows will never work again.
function isGone(error) {
  return error?.statusCode === 404 || error?.statusCode === 410;
}

async function sendPushToSubscriptions({ subscriptions, payload }) {
  if (!ensurePushConfigured()) {
    return {
      sentCount: 0,
      failedCount: subscriptions.length,
      staleEndpoints: [],
      lastError: "VAPID keys are not configured."
    };
  }

  const body = JSON.stringify(payload);
  const options = { TTL: PUSH_TTL_SECONDS, urgency: "normal", topic: payload.tag || undefined };

  const results = await Promise.allSettled(
    subscriptions.map((sub) =>
      webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        body,
        options
      )
    )
  );

  let sentCount = 0;
  let failedCount = 0;
  let lastError = "";
  const staleEndpoints = [];

  results.forEach((result, i) => {
    if (result.status === "fulfilled") {
      sentCount += 1;
      return;
    }
    failedCount += 1;
    lastError = result.reason?.body || result.reason?.message || "Failed to send push notification.";
    if (isGone(result.reason)) staleEndpoints.push(subscriptions[i].endpoint);
  });

  return {
    sentCount,
    failedCount,
    staleEndpoints,
    lastError
  };
}

module.exports = {
  ensurePushConfigured,
  sendPushToSubscriptions
};
