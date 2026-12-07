import { httpRouter } from "convex/server";

import { claimEvent, health, reportResult } from "./automationHttp";
import { resendWebhook } from "./emailWebhook";
import { dueReminders, reportReminder, sendReminder } from "./reminderHttp";
import { uploadPhoto, uploadPreflight } from "./uploads";

/** HTTP endpoints on the Convex site URL (`*.convex.site`). */
const http = httpRouter();

http.route({ path: "/photos", method: "POST", handler: uploadPhoto });
http.route({ path: "/photos", method: "OPTIONS", handler: uploadPreflight });

// Phase 10: answer 404 until their secrets are set (convex/automationHttp.ts).
http.route({ path: "/automation/claim", method: "POST", handler: claimEvent });
http.route({
  path: "/automation/result",
  method: "POST",
  handler: reportResult,
});
http.route({ path: "/automation/health", method: "GET", handler: health });
// Phase 11: n8n's daily overdue workflow (convex/reminderHttp.ts).
http.route({
  path: "/automation/reminders/due",
  method: "POST",
  handler: dueReminders,
});
http.route({
  path: "/automation/reminders/send",
  method: "POST",
  handler: sendReminder,
});
http.route({
  path: "/automation/reminders/result",
  method: "POST",
  handler: reportReminder,
});
http.route({ path: "/resend/webhook", method: "POST", handler: resendWebhook });

export default http;
