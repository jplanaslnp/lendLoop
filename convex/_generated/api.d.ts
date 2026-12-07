/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as activity from "../activity.js";
import type * as admin from "../admin.js";
import type * as automation from "../automation.js";
import type * as automationHttp from "../automationHttp.js";
import type * as automationSender from "../automationSender.js";
import type * as borrowRequests from "../borrowRequests.js";
import type * as crons from "../crons.js";
import type * as emailDelivery from "../emailDelivery.js";
import type * as emailTest from "../emailTest.js";
import type * as emailWebhook from "../emailWebhook.js";
import type * as http from "../http.js";
import type * as lib_auth from "../lib/auth.js";
import type * as lib_automationConfig from "../lib/automationConfig.js";
import type * as lib_automationRules from "../lib/automationRules.js";
import type * as lib_automationState from "../lib/automationState.js";
import type * as lib_automationWake from "../lib/automationWake.js";
import type * as lib_clerkEmail from "../lib/clerkEmail.js";
import type * as lib_emailConfig from "../lib/emailConfig.js";
import type * as lib_history from "../lib/history.js";
import type * as lib_httpJson from "../lib/httpJson.js";
import type * as lib_imageFormat from "../lib/imageFormat.js";
import type * as lib_lifecycle from "../lib/lifecycle.js";
import type * as lib_listingRules from "../lib/listingRules.js";
import type * as lib_notificationTemplates from "../lib/notificationTemplates.js";
import type * as lib_notifications from "../lib/notifications.js";
import type * as lib_profileLinks from "../lib/profileLinks.js";
import type * as lib_reminderActivity from "../lib/reminderActivity.js";
import type * as lib_reminderRules from "../lib/reminderRules.js";
import type * as lib_requestBody from "../lib/requestBody.js";
import type * as lib_requestRules from "../lib/requestRules.js";
import type * as lib_resend from "../lib/resend.js";
import type * as lib_svixSignature from "../lib/svixSignature.js";
import type * as lib_webhookSignature from "../lib/webhookSignature.js";
import type * as listings from "../listings.js";
import type * as loans from "../loans.js";
import type * as myListings from "../myListings.js";
import type * as profiles from "../profiles.js";
import type * as reminderHttp from "../reminderHttp.js";
import type * as reminders from "../reminders.js";
import type * as seed from "../seed.js";
import type * as seedData from "../seedData.js";
import type * as uploads from "../uploads.js";
import type * as users from "../users.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  activity: typeof activity;
  admin: typeof admin;
  automation: typeof automation;
  automationHttp: typeof automationHttp;
  automationSender: typeof automationSender;
  borrowRequests: typeof borrowRequests;
  crons: typeof crons;
  emailDelivery: typeof emailDelivery;
  emailTest: typeof emailTest;
  emailWebhook: typeof emailWebhook;
  http: typeof http;
  "lib/auth": typeof lib_auth;
  "lib/automationConfig": typeof lib_automationConfig;
  "lib/automationRules": typeof lib_automationRules;
  "lib/automationState": typeof lib_automationState;
  "lib/automationWake": typeof lib_automationWake;
  "lib/clerkEmail": typeof lib_clerkEmail;
  "lib/emailConfig": typeof lib_emailConfig;
  "lib/history": typeof lib_history;
  "lib/httpJson": typeof lib_httpJson;
  "lib/imageFormat": typeof lib_imageFormat;
  "lib/lifecycle": typeof lib_lifecycle;
  "lib/listingRules": typeof lib_listingRules;
  "lib/notificationTemplates": typeof lib_notificationTemplates;
  "lib/notifications": typeof lib_notifications;
  "lib/profileLinks": typeof lib_profileLinks;
  "lib/reminderActivity": typeof lib_reminderActivity;
  "lib/reminderRules": typeof lib_reminderRules;
  "lib/requestBody": typeof lib_requestBody;
  "lib/requestRules": typeof lib_requestRules;
  "lib/resend": typeof lib_resend;
  "lib/svixSignature": typeof lib_svixSignature;
  "lib/webhookSignature": typeof lib_webhookSignature;
  listings: typeof listings;
  loans: typeof loans;
  myListings: typeof myListings;
  profiles: typeof profiles;
  reminderHttp: typeof reminderHttp;
  reminders: typeof reminders;
  seed: typeof seed;
  seedData: typeof seedData;
  uploads: typeof uploads;
  users: typeof users;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
