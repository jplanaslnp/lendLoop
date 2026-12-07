import { NAME_MAX } from "./listingRules";
import type { NotificationKind } from "./notifications";
import { addIsoDays, dayNumber } from "./requestRules";

/**
 * Notification emails (Phase 10): the item name, dates, status and a fixed
 * LendLoop link. The input type has no room for anything else, so names,
 * messages, pickup notes, addresses and admin reasons can't be included.
 * The same input always gives the same email.
 */
export type NotificationEmailInput = {
  kind: NotificationKind;
  itemName: string;
  /** Half-open `[startDate, endDate)`, as stored on the request. */
  startDate: string;
  endDate: string;
  /** The app's origin, already checked by `parseAppUrl`. */
  appUrl: string;
};

export type NotificationEmail = { subject: string; text: string; html: string };

type Template = {
  title: string;
  body: string;
  status: string;
  path: "/borrowing" | "/lending";
  /** The button's text. */
  action: string;
};

const TEMPLATES: Record<NotificationKind, Template> = {
  request_created: {
    title: "New request",
    body: "A neighbour would like to borrow your item. Open LendLoop to approve or decline the request.",
    status: "Pending",
    path: "/lending",
    action: "Review the request",
  },
  request_approved: {
    title: "Request approved",
    body: "The owner approved your request. Open LendLoop to see the details.",
    status: "Approved",
    path: "/borrowing",
    action: "View your request",
  },
  request_declined: {
    title: "Request declined",
    body: "The owner declined your request.",
    status: "Declined",
    path: "/borrowing",
    action: "View your requests",
  },
  request_dates_taken: {
    title: "Dates no longer available",
    body: "Your request was declined because these dates are no longer available.",
    status: "Declined",
    path: "/borrowing",
    action: "View your requests",
  },
  ready_for_pickup: {
    title: "Ready for pickup",
    body: "Your item is ready. Open LendLoop to see the pickup details, and confirm the pickup once you have the item.",
    status: "Ready for pickup",
    path: "/borrowing",
    action: "See pickup details",
  },
  pickup_confirmed: {
    title: "Pickup confirmed",
    body: "The borrower confirmed that they have picked up your item.",
    status: "Borrowed",
    path: "/lending",
    action: "View the loan",
  },
  return_marked: {
    title: "Please confirm the return",
    body: "The borrower marked your item as returned. Once you have it back, confirm the return in LendLoop.",
    status: "Return pending",
    path: "/lending",
    action: "Confirm the return",
  },
  return_confirmed: {
    title: "Return confirmed",
    body: "The owner confirmed that the item is back.",
    status: "Returned",
    path: "/borrowing",
    action: "View your loans",
  },
  cancelled_by_borrower: {
    title: "Cancelled by the borrower",
    body: "The borrower cancelled before pickup.",
    status: "Cancelled",
    path: "/lending",
    action: "View your requests",
  },
  cancelled_by_owner: {
    title: "Cancelled by the owner",
    body: "The owner cancelled before pickup.",
    status: "Cancelled",
    path: "/borrowing",
    action: "View your requests",
  },
  listing_unavailable: {
    title: "Item no longer available",
    body: "This item is no longer available, so your request was cancelled.",
    status: "Cancelled",
    path: "/borrowing",
    action: "View your requests",
  },
  overdue_reminder: {
    title: "Your loan is overdue",
    body: "The return date has passed. Please return the item as soon as you can, then mark it as returned in LendLoop.",
    status: "Overdue",
    path: "/borrowing",
    action: "View your loans",
  },
};

const GENERIC_ITEM = "Shared item";

/** URLs, domains, email addresses and IP addresses (after NFKC). */
const LINK_LIKE =
  /:\/\/|\b(?:mailto|tel):|[\p{L}\p{N}-][.。]\p{L}{2,}|\d{1,3}(?:\.\d{1,3}){3}/iu;

/**
 * An item name that is safe in a subject line and a message. Members choose
 * item names and email apps turn web addresses into links, so a name that
 * looks like one is replaced; it could otherwise put a phishing link in a
 * LendLoop email. Line breaks and invisible characters are removed first.
 */
export function safeItemName(raw: string): string {
  const name = raw
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "")
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (!name || LINK_LIKE.test(name)) return GENERIC_ITEM;
  return Array.from(name).slice(0, NAME_MAX).join("").trim();
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

function formatDay(iso: string): string {
  if (dayNumber(iso) === null) throw new Error("Not a date.");
  const [year, month, day] = iso.split("-").map(Number) as [
    number,
    number,
    number,
  ];
  return `${MONTHS[month - 1]} ${day}, ${year}`;
}

/** Shows the last day of use, not the stored day after it. */
export function formatLoanDates(startDate: string, endDate: string): string {
  const lastDay = addIsoDays(endDate, -1);
  return startDate === lastDay
    ? formatDay(startDate)
    : `${formatDay(startDate)} – ${formatDay(lastDay)}`;
}

/** LendLoop's colours (app/globals.css); email can't use CSS variables. */
const COLORS = {
  page: "#e8f0e2",
  text: "#2f4636",
  muted: "#556a5b",
  brand: "#7040a0",
  line: "#d5e3cf",
} as const;

const NO_LINK = "Open LendLoop in your browser to continue.";

/** Why the member got this email; there's nothing to unsubscribe from. */
const FOOTER =
  "You received this service email because of a borrow request or loan on LendLoop. LendLoop never asks for your password by email.";

/**
 * A plain-text and an HTML version. The HTML uses simple tables and inline
 * styles, which email apps support best. It has no images, scripts, tracking,
 * hidden text or other remote content, and at most one link.
 *
 * There's no link until the app has a public HTTPS address: a localhost link
 * only works on one computer, and makes emails more likely to go to spam.
 */
export function renderNotification(
  input: NotificationEmailInput,
): NotificationEmail {
  const { title, body, status, path, action } = TEMPLATES[input.kind];
  const item = safeItemName(input.itemName);
  const dates = formatLoanDates(input.startDate, input.endDate);
  const link = input.appUrl.startsWith("https://")
    ? new URL(path, input.appUrl).href
    : null;

  const text = [
    title,
    "",
    body,
    "",
    `Item: ${item}`,
    `Dates: ${dates}`,
    `Status: ${status}`,
    "",
    link ? `${action}: ${link}` : NO_LINK,
    "",
    "--",
    FOOTER,
  ].join("\n");

  const details = [
    ["Item", item],
    ["Dates", dates],
    ["Status", status],
  ]
    .map(
      ([label, value]) =>
        `<tr><td style="padding:6px 16px 6px 0;color:${COLORS.muted};white-space:nowrap;vertical-align:top">${label}</td><td style="padding:6px 0;font-weight:600;word-break:break-word">${escapeHtml(value!)}</td></tr>`,
    )
    .join("\n");

  const button = link
    ? `<a href="${escapeHtml(link)}" style="display:inline-block;padding:12px 20px;background:${COLORS.brand};color:#ffffff;font-weight:600;text-decoration:none;border-radius:8px">${escapeHtml(action)}</a>`
    : `<p style="margin:0">${NO_LINK}</p>`;

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
</head>
<body style="margin:0;padding:0;background:${COLORS.page};color:${COLORS.text};font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${COLORS.page}">
<tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px">
<tr><td style="padding:0 0 16px;font-size:20px;font-weight:700;color:${COLORS.brand}">LendLoop</td></tr>
<tr><td style="padding:28px 24px;background:#ffffff;border:1px solid ${COLORS.line};border-radius:12px">
<h1 style="margin:0 0 12px;font-size:22px;line-height:1.3">${escapeHtml(title)}</h1>
<p style="margin:0 0 20px">${escapeHtml(body)}</p>
<table cellpadding="0" cellspacing="0" border="0" style="margin:0 0 24px;font-size:15px">
${details}
</table>
${button}
</td></tr>
<tr><td style="padding:16px 0 0;font-size:13px;color:${COLORS.muted}">${escapeHtml(FOOTER)}</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;

  return { subject: `${title}: ${item}`, text, html };
}
