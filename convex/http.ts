import { httpRouter } from "convex/server";

import { claimEvent, health, reportResult } from "./automationHttp";
import { resendWebhook } from "./emailWebhook";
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
http.route({ path: "/resend/webhook", method: "POST", handler: resendWebhook });

export default http;
