# Decision Log

Record decisions that affect product behavior, schema, security or architecture.

## Confirmed baseline
- Product name: LendLoop.
- Tagline: “Borrow what you need. Lend what you don’t.”
- Responsive web app, not native mobile.
- Next.js 16 stable / App Router / React / TypeScript.
- Clerk authentication.
- Convex database and backend.
- n8n automation: n8n Community Edition, self-hosted via Docker on a VPS (n8n Cloud not allowed; see "Architecture decision: n8n self-hosted with Docker").
- Roles: `user` and `admin`.
- Standard user can lend and borrow.
- Trusted Lender is an admin-controlled flag, not a role.
- Public (logged-out) listing data: everything about the item, nothing about the owner (approved in Phase 5, replaces “tool name and category only”; see Phase 5 notes).
- Convex enforces authorization; UI is not a security boundary.

## Pending decisions
- [ ] Confirm if Share your tool design brand is replaced fully by LendLoop (recommended: yes).
- [ ] Confirm image upload is required in v1.
- [x] (Phase 8: two-step pickup and return; the owner may also confirm a return directly) Confirm pickup/return two-step lifecycle vs simple one-step “mark returned”.
- [x] (Phase 7: half-open `[startDate, endDate)`) Confirm inclusive/exclusive date range semantics.
- [x] (Phase 7: yes; only approved/active loans hold dates) Confirm pending requests may overlap.
- [x] (Phase 8: borrower cancels pending/approved/ready; owner cancels approved/ready; no cancelling after pickup; extensions out of scope) Confirm cancellation and extension policies.
- [ ] Confirm exact owner details shown to borrower and at what status.
- [x] (Phase 10: mock only. Resend is approved only to evaluate in development, and no email can be sent) Confirm notification channel for evaluation (mock, email, Slack or Discord).
- [x] (Phase 9: yes, `/admin`) Confirm whether admins need a dedicated dashboard in the evaluation.

## Pending decisions found in the design audit (to resolve before Phase 2)
Recorded during Phase 1. These describe differences between the design export (`design/`) and the documentation. Nothing here has been decided; the documentation stays authoritative until each item is confirmed.

- [x] (Phase 5) Public Explore card content: the design shows guests the image, description, condition and availability badge (owner details are hidden). The docs allow name and category only (plus ID if needed). Which public fields are approved?
- [x] (Phase 5) Public product detail page: in the design, logged-out visitors can open product details (owner hidden behind "Sign in to see who is sharing this item"). Is a public detail page allowed, and with which fields?
- [x] (Phase 5: the design's 10 categories) Category list: the design uses Home & Kitchen, Garden & Outdoor, Sports & Fitness, Camping & Travel, Electronics, Cleaning, DIY & Tools, Baby & Kids, Books & Games (and Party & Events in Share a Tool). docs/02 suggests Power tools, Garden, Kitchen, Camping, Sports & fitness, Electronics, Cleaning, DIY & tools, Party & events, Baby & kids, Books & games, Other. Which list is final?
- [ ] Extra listing fields in the design (Brand, Model, Includes, up to 4 photos) are not in the requirements. Are any of them in v1 scope?
- [x] (Phase 7: 7 days, global) Maximum loan length: Product Details shows "Max. loan: Up to 7 days". Is there a maximum, and is it global or set per listing?
- [ ] Sign-up address field: the Auth Modal collects "Building, floor, neighbourhood" at sign-up. Should it be collected, when, and how much of it (data minimisation, docs/10)? It is also not a native Clerk sign-up field.
- [ ] Auth modal features: the design includes "Forgot your password?", a Terms/Privacy acceptance checkbox and Google sign-in. Confirm these match the Clerk configuration (Email + Google).
- [x] (Phase 8: design vocabulary kept; owner and borrower may cancel before pickup) Loan status vocabulary: the design uses pending, approved, ready (for pickup), borrowed, overdue, return pending, returned, declined and cancelled, with cancellation by either party after approval. Confirm this matches the lifecycle in docs/06 (this overlaps with the pickup/return and cancellation items above).
- [x] (Phase 8: not in scope; the button stays hidden) Extensions: the Borrowing/Lending designs include an extension icon. Are date extensions in scope (overlaps with the extension policy item above)?
- [ ] Footer links (How it works, FAQs, Community guidelines, Contact us, Terms of Service, Privacy Policy): do these pages exist in v1, or should the links be placeholders?
- [ ] Concept PNGs in `design/uploads/` use older navigation (My Requests / My Loans / About). Confirm the `.dc.html` screens (Explore / Borrowing / Lending) supersede them.

## Technical decisions recorded in Phase 1
- Node.js 24 LTS is the supported runtime (`.nvmrc`, `engines`). Vitest 5 does not support Node 25.
- pnpm 10.32.1 is the only package manager (`packageManager` field).
- TypeScript 5.9.3: `typescript-eslint` (used by `eslint-config-next`) supports TypeScript `<6.1`, and `create-next-app@16.4.6` installs TypeScript 5. TypeScript 7 is not used.
- ESLint 9.39.5: every plugin bundled in `eslint-config-next@16.4.6` declares ESLint 9 support, but not all of them declare ESLint 10 yet. The ESLint 9 line is no longer supported upstream, so revisit the move to ESLint 10 once the plugin peer ranges include it.
- Vitest (not Jest) for unit and component tests. Playwright for end-to-end tests.
- `@/*` resolves to `./src/*`. `app/` stays at the repository root (docs/09).
- `cacheComponents` and `partialPrefetching` stay enabled, as in the Next.js 16.4 defaults. Revalidate this against the Clerk and Convex integration in Phases 3–4.
- `agentRules: false` in `next.config.ts`, so `CLAUDE.md` remains the single source of agent instructions (no generated `AGENTS.md`).

## Notes from Phase 2 (UI integration with mock data)
Phase 2 reproduces the approved design as-is. None of the pending decisions above were resolved by it; these items still need a decision:
- [x] (Phase 5: approved as is) Public Explore cards currently show what the design shows signed-out visitors (photo, description, category, condition and availability; no owner details). This must be narrowed to the approved public fields when the Convex public query is built (Phase 5).
- [ ] The design's mock signed-in user is "Jaume Planas" with a real-looking photo (`public/images/avatars/jaume.jpg`). Confirm this may stay as demo content, or replace it with a neutral placeholder before any public deployment.
- [ ] Listings without photos use a neutral photo placeholder; the design used an editor-only "Drop photo" slot. Depends on the photo decision above.
- [ ] The DJI Osmo Mobile product page (the design's detailed example) is reachable from its owner's profile but is not in the design's Explore list. Confirm whether every listing should expose Brand/Model/Includes.
- [ ] Sign-in is simulated in memory for Phase 2 only (no persistence, no credentials stored). Phase 3 replaces it with Clerk and must decide how the custom modal maps to Clerk flows.

## Notes from Phase 3 (Clerk authentication)
Decisions taken while wiring the approved modal to Clerk (`@clerk/nextjs` 7, custom-flow API). Items marked [ ] still need a product decision.
- Sign-in UI is the LendLoop modal; Clerk's prebuilt pages are not used. Clerk's own redirects (`signInUrl`) and the proxy gate both open the modal on `/explore?auth=sign-in&redirect_url=…`. Return paths are accepted only as same-site relative paths (open-redirect protection).
- Account pages (`/borrowing`, `/lending`, `/share`, `/profile`, `/users/*`) are gated in `proxy.ts`. This is page access only; private data must still be authorised in Convex (Phase 4+). Explore and product pages stay public.
- The modal gained steps the static design did not show, built from its existing fields and styles: "Check your email" (email code for sign-up verification and Clerk's new-device check) and "Reset your password" (code + new password). Clerk's bot-protection challenge appears in Clerk's own small dialog when Clerk asks for it.
- An intended action that leaves the page (Google sign-in) is carried in the URL (e.g. `/tools/<id>?intent=request&from=…&to=…`) and re-validated on return; nothing is kept in localStorage.
- My Profile shows the Clerk name, email, image and join month. "Edit profile" saves the name to Clerk; the building field remains local mock data until the Convex profile exists.
- [ ] Clerk's password minimum on the development instance is 15 characters, while the design's copy and client check say "8+ characters". Either lower the Clerk setting to 8 or change the copy; until then Clerk's message is shown under the field.
- [ ] The sign-up address is validated as designed but not sent to Clerk or stored anywhere (not appropriate for Clerk metadata). Decide in Phase 4 whether it moves to the Convex profile or to a post-sign-up step.
- [ ] The Terms/Privacy checkbox is required by the form, but Clerk's legal-consent setting is off, so acceptance is not recorded. Enable it in Clerk (and pass `legalAccepted`) or record consent in Convex.

## Notes from Phase 4 (Convex backend and identity bridge)
- The Convex dev deployment is linked through `npx convex dev` (its name and region are left out because this repository is public). `convex/_generated/` is committed, as Convex recommends.
- Identity: Clerk's Convex integration (native, not a JWT template) issues session tokens with `aud: "convex"`; `convex/auth.config.ts` accepts only the Clerk issuer in the deployment variable `CLERK_JWT_ISSUER_DOMAIN`. Functions identify callers with `ctx.auth.getUserIdentity().subject` (stored as `users.clerkId`) and accept no user IDs, roles or emails from clients.
- Profiles are created/refreshed by `users.ensureCurrent` after sign-in (`ProfileSync`). New profiles are always `role: "user"`, `isTrustedLender: false`; admin assignment stays a manual operator step (dashboard) until an audited admin function exists.
- Every table and index from docs/05 exists; only `users` is written in Phase 4. `borrowRequests.endDate` semantics (inclusive vs. half-open) remain the open decision recorded under docs/06.
- [x] (Done: `name` claim added) Clerk's default session token has no name or email claims, so profiles fall back to the name "Neighbour". Add a `name` claim in Clerk (Sessions → Customize session token). Whether to add `email` too depends on the notification design (Phase 10); it is left out for data minimisation.
- [ ] The sign-up address field (Phase 3 note) is still not stored; the `users` table has no address field until that decision is made.

## Notes from Phase 5 (public Explore and product details on Convex)
Approved by the product owner before implementation:
- **Public item data.** Everyone, signed in or not, may see an item's photos, name, category, description, condition, availability, approximate location (e.g. "Patershol, Gent") and the static minimap image. This replaces the earlier "name and category only" rule.
- **Owner identity is members-only.** Logged-out visitors never receive the owner's name, avatar, profile link, Clerk ID, internal user ID or any other owner data. `convex/listings.ts` builds owner data only for a signed-in, enabled member with a Convex profile; for everyone else the `owner` key is absent from the response (enforced by return validators and tested in `tests/convex/listings.test.ts`).
- **Member view of the owner:** first name and last-name initial (e.g. "Marc S.") and avatar, linking to the profile page. (Since 2026-11-30, real members' profile links also include the full name; see "Member profiles".) Building, address, floor, door and precise location are not shown to anyone; the card's former building slot shows the area name.
- **Location privacy.** `listings.locationLabel` holds an approximate area only. The minimap stays the static image with an approximate-area circle; no map API or geolocation. The exact pickup location is decided with the approval workflow (Phase 7+).
- **Categories:** exactly the 10 from the design (`home`, `garden`, `sports`, `camping`, `electronics`, `cleaning`, `party`, `diy`, `kids`, `books`). The Explore filter row omits Party & Events, as in the design.
- **Product page** (`/tools/[id]`) reads the same Convex listing as Explore; unknown or malformed IDs get the not-found page (in production the status is 200 with `noindex`, because the page shell is streamed before the lookup finishes; dev answers 404). The calendar and "Request to borrow" stay mock UI until Phase 7.
- **Availability** is derived from loans: an item is "Borrowed" while a request for it is `borrowed`, `overdue` or `return_pending`. No loans exist before Phase 7, so every seeded item currently shows "Available" (the design marked three as borrowed).

Development seed data:
- `convex/seed.ts` (`seed:run`, `seed:clear`) loads the 13 tools in the design (12 on Explore plus the DJI Osmo Mobile), owned by 8 fictional neighbours. They are internal functions (not callable from the browser) and refuse to run unless the deployment sets `LENDLOOP_DEV_SEED=enabled`, which must never be set in production. Re-running updates rows in place (idempotent, keyed by `seedKey`).
- Seed users have `clerkId: "seed:<key>"` and a `seedKey`. Only Clerk-shaped subjects (`user_…`) are accepted as identities, and rows with a `seedKey` are never returned as the current user, so seed users cannot sign in or act as members.
- For the design's demo links, `listings.get` also accepts a seed key (e.g. `/tools/projector`), and a seed owner's profile link uses the seed key so the existing mock profile pages keep working. Real members' links use the Convex user ID. Their profiles were missing until the fix under "Member profiles" below.

Technical notes:
- `listings` gained `locationLabel` (required), optional `photos` (bundled `/images/...` paths, used by seed data; uploads stay a Phase 6 decision via `imageStorageIds`), `longDescription`, `conditionNote`, `details` (Brand/Model/Includes rows) and `seedKey`. `users` gained optional `imageUrl` and `seedKey`.
- The UI condition id `likeNew` became `like_new` to match Convex.
- Explore requests at most 100 listings; pagination comes when real data needs it.
- [ ] Whether listing owners can set `details` and `conditionNote` is part of the Phase 6 form decision (the design's Brand/Model/Includes fields).
- [x] Borrowing, Lending and user profile pages still use mock data (Phases 7–8; real member profiles added later, see "Member profiles" below).

Known limitations (Phase 5):
- **Unknown tool IDs answer HTTP 200 in production, not 404.** `/tools/[id]` uses Partial Prerendering (`cacheComponents`): the page shell starts streaming before the Convex lookup finds that the listing does not exist, and a status code cannot change once sent. Visitors still get the "Page not found" page, and Next.js adds `<meta name="robots" content="noindex">` so search engines do not index it. The dev server answers 404. A true 404 would need this route rendered without streaming (or the lookup moved ahead of the shell); revisit if SEO or monitoring needs real 404s.
- Seed users live in the same `users` table as real accounts, marked by `seedKey` and a `seed:` clerkId. Future admin screens or user counts must exclude rows with a `seedKey`.
- `listings.list` returns at most 100 listings (no pagination yet).

## Notes from Phase 6 (listing management)
Approved by the product owner before implementation:
- **Create, edit, delete own listings** (`convex/myListings.ts`). The owner is always the signed-in member from the verified Clerk token. Edit and delete work only on the caller's own **active** listings; another user's, archived, removed or seed listings answer "not found" without revealing they exist.
- **Area field** on the Share form (2–60 characters), stored as `listings.locationLabel` and shown publicly as in Phase 5. The form always shows the hint "Neighbourhood and city only. Never your street, house number, floor or postcode."
- **Delete = archive.** The record is kept (`status: "archived"`, `archivedAt`, `archivedBy`) for future borrowing history and disappears from Explore, product pages and My listings. Archiving is refused while the item is out on loan. Photos of an archived listing are **kept if the listing ever had a borrow request**, otherwise deleted (this also stops create-and-archive loops from growing storage without limit).
- **Photos:** 1–4 per listing, JPEG/PNG/WebP, at most 5 MB each, uploaded to Convex Storage.
- **Brand, Model, Includes and condition note** stay seed-only; the product page shows those rows only when they exist.
- **Limits:** 25 active listings per user; 20 unpublished (pending) photos per user; unpublished photos are deleted after 24 hours.

How uploads are protected (`convex/uploads.ts`, route `POST /photos` in `convex/http.ts`):
- There are no pre-signed upload URLs. The browser sends each file to the HTTP endpoint with its Clerk token, and nothing is stored until the server has checked: an enabled member (seed users excluded), the pending-photo limit, the size (declared and actual bytes, max 5 MB) and the **file signature** (JPEG `FF D8 FF`, PNG `89 50 4E 47 0D 0A 1A 0A`, WebP `RIFF…WEBP`). The browser's MIME type and filename are ignored; the file is stored with the detected type, so it is always served as an image.
- The upload is recorded by a transactional mutation that re-checks membership and the pending limit; a parallel upload that loses the last slot has its file deleted in the same request.
- Only the uploader can attach a photo, only while it is unattached (or already on that listing when editing). A photo can't be on two listings.
- Photo lifecycle (`uploads` table): `pending` → `attached` (on a listing) → removed while editing: deleted if the listing never had a borrow request, otherwise `retained`. The daily cron (`convex/crons.ts`) deletes only `pending` uploads older than 24 hours and re-checks that no listing references the file; it never touches `attached` or `retained` photos.
- Allowed browser origins come from the Convex variable `APP_ORIGINS` (dev: `http://localhost:3000,http://localhost:3100`). It is not set on production yet; set it to the production site when deploying. Authentication is the bearer token, not cookies, so the origin list is defence in depth.

Known limitations (Phase 6):
- **Area validation is best-effort, not a privacy guarantee.** Convex rejects common address patterns: runs of 3+ digits (postcodes, house numbers), UK/Dutch postcode shapes, decimal numbers and degrees (coordinates), floor/apartment/door/building words, and a street word next to a number ("Veldstraat 12"). Short numbers that are part of a name ("District 9", "Paris 15e") are allowed. An address without street words or long numbers (e.g. "Main 5") cannot be told apart from an area name and passes; the visible hint is the main safeguard. The keyword list in `convex/lib/listingRules.ts` is easy to extend.
- The signature check proves a file starts like a JPEG/PNG/WebP; it does not decode the whole image. Combined with storing the detected type, a disguised file cannot be served as anything but an image, but a corrupt image may still show as broken.
- Photos are not resized or compressed; large phone photos (up to 5 MB) are served as uploaded.
- Other users' profile pages (`/users/[id]`) and the Borrowing/Lending pages still use mock data.

## Notes from Phase 7 (borrow requests and availability)
Approved by the product owner before implementation:
- **Request flow** (`convex/borrowRequests.ts`): a signed-in member picks dates on the product page and sends a request, which creates a `pending` record. The borrower comes from the verified Clerk token and the owner is copied from the listing; neither is ever an argument. Owners can't request their own listing ("This is your listing" + Edit listing replaces the button). Archived, removed, unknown listings and listings of disabled owners answer "not found".
- **Demo listings are not requestable.** Listings with a `seedKey`, or whose owner is a seed user, are refused (`UNAVAILABLE`): their fictional owners can't sign in to answer. The product page shows "Demo item · requests are turned off". Seed data exists only in development.
- **Date model:** half-open `[startDate, endDate)` of calendar days stored as `YYYY-MM-DD`; `endDate` is the day after the last day of use. No timestamps represent local midnight. Loans last 1–7 days and start between today and today + 90 days.
- **Availability:** only `approved`, `ready_for_pickup`, `borrowed`, `overdue` and `return_pending` hold dates. Pending requests don't, so several neighbours may ask for the same dates; the owner chooses in Phase 8. A borrower can't have two open requests overlapping on the same listing (`DUPLICATE`). The public `availability` query returns booked dates only (no borrower, status or IDs).
- **Limits:** at most 20 open (pending) requests per borrower; optional plain-text message up to 200 characters, visible only to the borrower and that listing's owner (the owner's view arrives in Phase 8).
- **Cancel:** the borrower may cancel their own `pending` request only. Archiving a listing cancels its pending requests in the same transaction (`cancelledBy` = owner, `cancelReason: "listing_archived"`); the borrower sees "Listing removed".
- **No notifications yet** (Phase 10). The product page says "Request sent · waiting for the owner.", and Borrowing copy no longer promises notifications.
- **Lending stays mock** until Phase 8. Borrowing (`/borrowing`) reads `borrowRequests.mine` and offers only "See Product Details" and "Cancel Request"; the owner is shown as in Explore ("Marc S." and the area), never a building or address.

Time-zone policy:
- "Today" is the borrower's **local calendar date**. The browser sends its IANA time zone (`Intl.DateTimeFormat().resolvedOptions().timeZone`) as the borrower's **declared** calendar zone. Convex accepts only IANA-shaped names (no `+02:00` offsets) that its `Intl` runtime knows, stores the canonical name (`Asia/Kolkata` → `Asia/Calcutta`) on the request (`timeZone`), and computes today from **its own clock** in that zone. All date and duration checks run on the server (`convex/lib/requestRules.ts`).
- The time zone is **not** a verified location or identity, and it grants nothing else. A user can technically declare a different valid zone. Every real zone is within UTC−12…UTC+14, so this shifts "today" by at most about a day either way and never allows a date that has already ended everywhere; the 90-day and 7-day limits are counted from that same server-computed date.
- Daylight-saving changes can't shift ranges: day arithmetic uses UTC day numbers, and the only instant-to-date conversion is "today in this zone" through `Intl`. Verified on the Convex dev runtime before implementation (DST in Brussels and New York, UTC+14/−12, +5:45, Lord Howe).

Concurrency and Phase 8:
- `create` reads every request of the listing (`by_listing`) and inserts in the same mutation. Convex mutations are serializable: if another request on that listing commits first, the mutation is retried and re-checks. `findBlockingConflict(ctx, listingId, start, end, excludeId)` is the same check for Phase 8's approval, which must call it inside the approving mutation.
- Each send carries a client `idempotencyKey` (one per opened dialog); a retry with the same key returns the existing request instead of creating another.
- [ ] Phase 8: archiving is refused only while an item is borrowed/overdue/return-pending. It should also be refused (or defined) for `approved` and `ready_for_pickup`, which can't exist before Phase 8.

E2E tests:
- `tests/e2e/borrowing.spec.ts` uses two Clerk development test users: `E2E_CLERK_USER_*` (borrower) and `E2E_CLERK_OWNER_*` (owner, created manually in the Clerk dashboard). Credentials come from the local environment only; the test skips when any is missing. It never touches the demo listings and archives the listing it creates.

Known limitations (Phase 7):
- `convex-test` runs mutations one after another, so the parallel-request tests check outcomes, not Convex's internal retry; the retry itself is Convex's transaction guarantee.
- `borrowRequests.mine` returns the latest 100 requests (no pagination yet).
- E2E runs leave archived test listings and cancelled test requests in the dev deployment.

Open issue (Phase 7): signed-in member briefly treated as signed out after a page load
- **Symptom:** `tests/e2e/borrowing.spec.ts` fails (desktop and mobile) at the second "Send request" (line ~254): the "Confirm your request" dialog never opens because the LendLoop sign-in modal ("Welcome back") opens instead.
- **Root cause (observed with an instrumented run):** after a full page load, a member whose short-lived Clerk session token has expired gets a server render that reports Clerk as loaded and **signed out** (`useAuth().isLoaded === true`, `isSignedIn === false`) while Clerk's browser script is still loading. About 500 ms later the script refreshes the token and reports the member as signed in, but a click on "Request to borrow" in that window was already treated as a guest's: `requireAuth` opened the sign-in modal, which then stays open. Real users who return to a page after the token expired and click quickly hit the same thing. Captured state: before the click `clerkLoaded: false`, header signed out; right after the click the "Welcome back" dialog; 500 ms later `clerkLoaded: true`, signed in as the borrower, modal still open. No console errors.
- **Affected files:** `src/features/auth/AuthProvider.tsx` (`requireAuth`, `guardLink`); surfaced by `src/features/tools/ProductDetailsScreen.tsx` (Request to borrow).
- **Reproduce:** sign in as a member; stay idle until the session token expires (about a minute); do a full page load of another member's `/tools/<id>`; pick dates and click "Request to borrow" within the first half-second. The sign-in modal opens instead of "Confirm your request". The e2e test reproduces it reliably because it navigates and clicks immediately after a long flow.
- **Fix applied (approved option B), limited to `requireAuth` and `guardLink`:** both now treat Clerk as ready only when its browser script has loaded and confirmed the session (`useClerk().loaded`, observed through `clerk.addListener`), not from the server render. A `requireAuth` click before that is held and resolved once Clerk confirms: members get the action, genuine guests get the sign-in modal. `guardLink` lets links through until then (proxy.ts still gates account pages). Sign-in, sign-out, the sign-in gate and protected-page redirects are unchanged.
- **Status (updated in Phase 8):** covered by `tests/unit/require-auth.test.tsx` (7 tests; 4 fail against the original Phase 3 code, all pass with the fix). **Confirmed end to end:** in Phase 8 the complete Playwright suite passed (30/30, desktop and mobile), including `tests/e2e/borrowing.spec.ts`. This is one full run; keep watching it for flakiness.

## Notes from Phase 8 (incoming requests and loan lifecycle)
Approved by the product owner before implementation:
- **Lifecycle and actors** (enforced in Convex; every other transition, and any repeat, is refused):

  | From | To | Actor |
  |---|---|---|
  | pending | approved | owner (availability re-checked in the same transaction) |
  | pending | declined | owner |
  | pending | cancelled | borrower |
  | approved | ready_for_pickup | owner ("Item ready for pickup") |
  | approved, ready_for_pickup | cancelled | borrower or owner |
  | ready_for_pickup | borrowed | borrower ("Confirm Pickup") |
  | borrowed | overdue | system (hourly cron) |
  | borrowed, overdue | return_pending | borrower ("Mark as Returned") |
  | borrowed, overdue, return_pending | returned | owner ("Confirm Return") |

  No cancelling after pickup: the item follows the return flow. Extensions are not in scope.
- **Approval** re-checks availability inside the approving mutation and, in the same transaction, declines the other pending requests on that listing whose dates overlap (`declineReason: "dates_taken"`, actor `system`). Approval records `approvedAt`/`approvedBy`.
- **Pickup note:** the owner may add an optional plain-text note (max 200 characters) when approving. Only the borrower sees it, and only once the request is approved. No exact address is stored or shown anywhere.
- **Overdue:** a loan is overdue from the beginning of its `endDate` (the day after the last day of use) in the borrower's stored time zone. `dueAt` (that local midnight as a UTC instant) is computed server-side when pickup is confirmed. An hourly cron moves `borrowed` loans with `dueAt` ≤ now to `overdue`; it is idempotent (the status is re-checked in the same transaction, so a second run writes nothing).
- **Admins** act only as ordinary members in Phase 8. Viewing or managing other people's loans is Phase 9.
- **Archiving** a listing is refused while it has a loan that is `approved`, `ready_for_pickup`, `borrowed`, `overdue` or `return_pending`; pending requests are still cancelled automatically (Phase 7).
- **Status history:** every transition appends a `requestEvents` row (previous status, new status, actor role and user, server timestamp, optional reason). Only server code inserts rows; no function updates or deletes them.
- **Existing development data:** requests created before Phase 8 get history through an idempotent internal backfill that only records events the stored data establishes (creation by the borrower at `createdAt`; a cancellation with its stored `cancelledAt`, `cancelledBy` and reason). Statuses and timestamps are not changed, nothing is deleted, and backfilled rows are marked `backfilled: true`.

Implementation notes (Phase 8):
- `convex/loans.ts`: `approve`, `decline`, `markReady`, `confirmPickup`, `markReturned`, `confirmReturn` (each takes only the request ID; `approve` also the optional pickup note), the `incoming` query (Lending), the internal `markOverdueLoans` (hourly cron) and the internal `backfillHistory`. `borrowRequests.cancel` handles both parties' cancellations. Transition rules live in `convex/lib/lifecycle.ts`; every write goes through `applyTransition` (`convex/lib/history.ts`), which patches the request and appends the event in one transaction.
- Approval is refused when the requested dates have already passed (`DATES_PASSED`: `endDate` ≤ the borrower's today), so stale requests can't become loans.
- The borrower sees the owner as "Marc S." and the owner sees the borrower as "Bruno M." (same members-only view as Explore). No email, user ID or address is returned.
- The UI offers only the actions valid for the status and the person (Borrowing: Details, Cancel, Pickup details, Confirm Pickup, Mark as Returned; Lending: Approve with optional note, Decline, Item ready for pickup, Cancel Loan, Confirm Return). "Request Extension" is never offered. Toasts and banners no longer promise notifications or reminders (Phases 10–11).
- My Profile's lending and borrowing history sections show real data; only other members' profile pages (`/users/[id]`) still use Phase 2 mock data.
- Schema changes are additive and optional: `requestEvents` (new), and `borrowRequests.approvedBy`, `declinedBy`, `pickupNote`. Existing documents stay valid; no migration of stored fields. The dev deployment's 13 earlier requests were backfilled (26 events, statuses and timestamps unchanged; a second run added nothing).

Known limitations (Phase 8):
- Overdue is applied by an hourly cron, so a loan can show "On loan" for up to an hour after it became due.
- A loan that was approved but never picked up is not expired automatically; either party can cancel it.
- `convex-test` runs mutations one after another: the concurrent-approval test checks the outcome; the retry itself is Convex's transaction guarantee.
- `incoming` and `mine` return the latest 100 requests (no pagination yet).
- E2E runs leave archived test listings and finished test loans in the dev deployment.

## Notes from Phase 9 (admin dashboard)
Approved by the product owner before implementation:
- **Admin permissions** (all enforced in Convex with `requireAdmin`; nothing accepts a role, actor or timestamp from the client): remove any active listing, read every listing, request/loan (with full history), user and audit entry, and grant or revoke Trusted Lender. Admins **cannot** change loan states; their own requests and loans follow the Phase 8 member rules.
- **Bootstrap:** the admin role is assigned only by the internal function `admin:setRole` (CLI or Convex dashboard, i.e. someone with deploy access). There is no public mutation or UI for roles. Demo users can't be admins. Each role change is written to `adminAuditLogs` (`admin_role_granted` / `admin_role_revoked`) without an `adminUserId`, which marks it as an operator action.
- **Listing removal:** only active, non-demo listings; a reason is required (3–300 characters). Refused while the listing has a loan that is approved, ready for pickup, borrowed, overdue or return pending (no loan is ever changed). Otherwise the listing becomes `removed` (`removedAt`, `removedBy`, `removalReason`), its pending requests are cancelled (`cancelReason: "listing_removed"`, history actor `system`), photos are kept, and the audit entry is written in the same transaction.
- **Trusted Lender** is a designation, not a role, and grants no permissions. Only admins grant or revoke it, never for themselves, only for real enabled members; a no-op grant/revoke is refused (no duplicate audit entries). Reason optional when granting, required (3–300 characters) when revoking. Members see a small "Trusted Lender" pill next to the owner's name (product page owner block, Explore card owner line); logged-out visitors don't (Phase 5: nothing about the owner reaches them).
- **What admins see:** full names, email when stored, member since, role, Trusted Lender status and activity counts. Never Clerk IDs or tokens; never borrowers' messages or owners' pickup notes.
- **Audit log:** the existing `adminAuditLogs` table, extended with an optional fixed-shape `details` object (listing name at removal, pending requests cancelled, previous trust/role value) and a `by_target` index. Written only inside admin mutations; nothing updates or deletes entries; only admins read them.
- **Statistics** exclude demo data by reading only index ranges that skip seed rows (`listings.by_seedKey_and_status`, `users.by_seedKey_and_isTrustedLender`) and `borrowRequests.by_status` (requests on demo listings can't exist since Phase 7). "Active loans" counts `borrowed`, `overdue` and `return_pending`.
- **Search and lists:** Convex search indexes on listing and user names; listings, loans, users and the audit log are paginated.

Implementation notes (Phase 9):
- `convex/admin.ts`: `whoami` (for the UI; no error for non-admins), `overview`, `listings`, `listing`, `removeListing`, `loans`, `users`, `user`, `grantTrustedLender`, `revokeTrustedLender`, `auditLog`, and the internal `setRole`. Every function except `whoami` and the internal `setRole` starts with `requireAdmin`.
- The UI lives at `/admin` (five routes, gated as an account page in `proxy.ts`); non-admins see "Admins only" and no admin data is requested. The only change to existing screens is an "Admin dashboard" link in My Profile, shown to admins only, and the Trusted Lender badge for members.
- Schema (additive): indexes `users.by_seedKey_and_isTrustedLender`, `listings.by_seedKey_and_status`, search indexes `users.search_name` and `listings.search_name`, `adminAuditLogs.by_target`; `adminAuditLogs.adminUserId` became optional (operator entries) and gained `details` and two role actions; `listing_removed` added as a cancel/history reason; the members-only owner view gained `isTrustedLender`. No stored data needed migrating (the audit table was empty).
- Admin removal of a listing hides it like an archive does; its owner sees it disappear from My Profile with no explanation (no notifications until Phase 10).

Security notes (Phase 9):
- Roles change only through the internal `setRole` (deploy access required); there is no public role mutation (enforced by the public-write allowlist test in `tests/convex/loans.test.ts`).
- Admin results contain names, stored emails, roles, trust status and activity counts, but no Clerk IDs, tokens, borrowers' messages or owners' pickup notes (tested).
- Audit entries are inserted only inside the admin mutations and `setRole`, in the same transaction; no function updates or deletes them; only admins can read them.
- The admin link and dashboard visibility are presentation only: every admin query and mutation re-checks the role in Convex.

Known limitations (Phase 9):
- Statistics count index ranges with `collect()`, so cost grows with the number of matching rows (fine at evaluation scale; the Convex aggregate component would be the next step and needs approval as a dependency).
- Loan and member searches return at most about 100 results without pagination; plain lists are paginated.
- Admin sessions use the same Clerk session as members; MFA for admins (docs/10) is a Clerk setting not changed in this phase.
- `tests/e2e/admin.spec.ts` needs a third Clerk development test user (`+clerk_test` email) with the admin role on dev, given with the internal `admin:setRole`; without `E2E_CLERK_ADMIN_*` its two tests are skipped. Verified on 2026-11-29: both admin tests passed on desktop and mobile, and the full Playwright suite passed 34/34 with nothing skipped (members are still refused `/admin`; Phase 7 and Phase 8 tests stayed green).


## Architecture decision: n8n self-hosted with Docker (2026-11-29, before Phase 10)
- **Decision:** n8n MUST be n8n Community Edition, self-hosted with Docker and Docker Compose on a VPS. n8n Cloud is not allowed in any environment. This replaces the earlier "n8n (self-hosted via Docker or n8n Cloud)" option and "n8n Cloud for simplest operations" recommendation.
- **Cost:** the architecture must not depend on an n8n Cloud trial (for example the 14-day trial) or a recurring n8n Cloud subscription. The VPS, domain, off-site backup storage and any external email/notification delivery service still have their own costs.
- **Stack:** Next.js (App Router), Clerk for authentication, Convex for data and backend logic, n8n Community Edition self-hosted via Docker on a VPS for workflow automation, TypeScript.
- **Source of truth:** Convex remains the only source of truth for LendLoop application data. n8n holds only its own workflows, encrypted credentials and execution history; Convex must keep undelivered events in its outbox (built in Phase 10; see below), so n8n downtime may delay notifications but must never lose events or application data.
- **Persistence (decided; a PostgreSQL container runs on the development/demo instance, see the infrastructure status below):** n8n uses PostgreSQL (`DB_TYPE=postgresdb`) in its own container on every server instance (development/demo and production). Local n8n is optional; when used, it runs the same Compose definition with PostgreSQL, and SQLite is acceptable only for throwaway local experiments. Reasons: n8n's recommended production database, safer under concurrent executions, consistent online backups with `pg_dump`, independent of n8n container upgrades. It is part of the n8n deployment, never an application database, so the "no separate PostgreSQL for the MVP" rule (application data) still holds.
- **Infrastructure requirements:** every image (n8n, PostgreSQL, proxy) pinned to an exact version; persistent volumes (`n8n_data`, `postgres_data`, proxy certificates); HTTPS through a reverse proxy with automatic certificates; only ports 80/443 public, n8n and PostgreSQL on the internal Docker network; editor restricted, only webhook paths public; HMAC-signed requests in both directions with separate secrets; `restart: unless-stopped`; health checks (`pg_isready`, n8n `/healthz`) plus an external uptime check; server-side `.env` (mode 600, never committed) and `N8N_ENCRYPTION_KEY` backed up separately; daily off-VPS backups and a rehearsed restore; sanitized workflow JSON exports in `n8n/workflows/`. Full specification: `docs/17_N8N_SELF_HOSTING.md`.
- **Secrets in workflows:** Community Edition has no Variables or external-secrets feature, so the original plan was for workflows to read HMAC secrets from the container environment (`$env`). **Reopened on 2026-11-29:** the instance runs n8n 2.x, which blocks environment access from the Code node by default and recommends credentials for sensitive data. **Decided in Phase 10:** n8n credentials (`docs/17_N8N_SELF_HOSTING.md`, "HMAC secrets in n8n 2.x"); they were tested on the development instance. Exported JSON never contains secret values. Provider credentials are n8n credentials.
- **Development connectivity (decided 2026-11-29):** the Convex dev deployment runs in the cloud and can't reach a `localhost` n8n, so development uses a dedicated development n8n instance on the VPS, as an isolated Compose project with its own subdomain, separate from production. No HTTPS tunnel. Local Docker Compose remains available for offline workflow editing only. The VPS and the development/demo instance have since been provisioned (see the infrastructure status below). The production instance still needs separate approval, and whether it runs on its own VPS or this one is undecided.
- **Dev/production separation:** development and production n8n never share workflows, credentials, secrets, databases, volumes, encryption keys or webhook endpoints. The development instance talks only to the Convex dev deployment and production only to the Convex production deployment. Workflows are promoted from development to production only through the reviewed exports in `n8n/workflows/`. Details: `docs/17_N8N_SELF_HOSTING.md` ("Development and production separation").
- **Not done by this decision:** when it was recorded, no application code changed, nothing was deployed, no VPS was created, production was untouched and no dependency was added. The VPS came later; see below.

## Infrastructure status: n8n development/demo instance (recorded 2026-11-29)
- **Provisioned and verified manually by the project owner:** an Ubuntu LTS VPS running n8n Community Edition 2.x, PostgreSQL and Caddy with Docker Compose, on its own HTTPS subdomain. Identifying details are left out because this repository is public; they must be kept in private operations notes.
- **Scope:** development/demo only. It's connected to Convex development in mock mode (Phase 10), and it must never become the production instance.
- **Still open:** backups and a tested restore, checking n8n's database, logs and backups for request data, outside monitoring, and everything for production.
- **Reference:** `docs/17_N8N_SELF_HOSTING.md` contains the target specification and, under "Current status", a generalized summary of the setup. It isn't a complete record of the server. Additional security verification is pending.

## Notes from Phase 10 (notification outbox and mock delivery)
**Status (2026-11-30):** The development n8n instance is only used in **mock mode**. Its main workflow is published, and the error handler is unpublished and unlinked. **On 2026-11-30, the project owner authorized real email to genuine members in development, sent by Convex without n8n. It's on.** Its design, status, operations and GDPR review are in `docs/18_EMAIL_AND_PRIVACY.md`. Nothing is configured in production.

Approved decisions:
- **Convex decides everything:** claims, retries, recipients, wording and duplicates. In mock mode only, n8n checks requests, runs the mock step and reports the result.
- **Outbox:** one row per notification, saved with its history event in the same transaction. There is no backfill. Events for changes made before `AUTOMATION_START_AT` are never processed. Set that time once; don't move it earlier or reset it after a pause.
- **Notifications:** 11 kinds. Overdue notices wait for Phase 11, and telling owners about admin removals needs its own design. A notice is skipped only if the recipient has acted since, the request was declined or cancelled, or the loan has moved on and the notice is more than 10 minutes old (`docs/18_EMAIL_AND_PRIVACY.md`). Content is limited to the item name, dates, status and a fixed link. Item names that look like links are replaced, because email apps could turn them into phishing links.
- **Real email (added on 2026-11-30):** mock is the default and the fallback. `resend` mode works only in development, for events after `EMAIL_START_AT`. `EMAIL_AUDIENCE` limits it to listed test addresses (the default) or opens it to genuine members. Any other mode, environment or incomplete setting turns delivery off. Convex sends the email and never contacts n8n. This replaced "mock only".
- **Delivery:** one shared wake-up, with an hourly backup and no job per event. It replaced a one-minute cron that made up to 86,400 idle calls a month, or 43,200 even while delivery was off. It locks up to 10 events for 10 minutes, and sends 5 at a time with a 10-second limit. Only `202` is accepted, and redirects aren't followed.
- **Retries:** about 1 min, 5 min, 15 min, 1 h and 3 h, then every 6 h, with up to 20 attempts. The limit is 72 hours if unclaimed, or 23 hours after the first claim. Setup errors wait about 6 hours or until `automation:retrySetupErrors`. **An event that may have been sent is retried automatically with the same content**, within these limits. For real email, the same idempotency key lets Resend block duplicates. If it's still unclear, it ends as `failed / UNCERTAIN`, never `skipped`. After a pause of more than 72 hours, unclaimed events expire; clear them with `automation:acknowledgeExpired`.
- **Security:** HMAC over the exact raw body in both directions with different secrets, plus a JWT that expires after 5 minutes for n8n (it replaced a fixed token, which n8n might store). Four different secrets are required. Claims work once per attempt.
- **Operators:** `automation:status`, `acknowledge`, `acknowledgeExpired`, `cancel`, `replay`, `retrySetupErrors` and `closeBacklog` are internal, so they need deploy access.
- **Health:** unfinished events are reported after 30 minutes even while they wait for a retry, along with stuck locks, setup errors, open failures and recent email problems. Cleanup runs daily, with 90-day retention. It also deletes 90-day-old pending events that were never claimed.
- **Verified emails only:** an email is stored only when Clerk's token says `email_verified` is true. A too-long address is dropped, never shortened.

Checked on the real Convex development runtime, with temporary fake data, code and secrets (all removed afterwards):
- The real one-minute cron completed signed mock deliveries (token, HMAC, claim and result) against a fake n8n.
- Redirects weren't followed, and requests stopped after about 10 seconds.
- Parallel batches, claims and results each took effect once. Bad, stale, replayed, changed and oversized requests were refused.
- The public API refused every internal function, and Convex's generated types match the repository.

Checked with the real n8n instance and fake data:
- **Security:** 34 of 34 checks passed on a temporary workflow, and 6 of 6 on the published one. They covered the JWT, HMAC over raw bytes, strict fields and timestamps. n8n accepts a repeated valid request, but Convex allows only one claim: five identical requests gave one claim and one result.
- **Delivery:** all 11 kinds were delivered in mock mode by the real one-minute cron (later replaced), and outdated notices were skipped. No content was left afterwards.
- **Failures and recovery:** pause and resume, a wrong webhook address, n8n being unreachable, a result lost after a claim, and `TEMPORARY`, `UNKNOWN` and `REJECTED` results. n8n itself reported `SENT` and `TEMPORARY`; the other two were sent as signed test requests. In the outage and lost-result tests, the 10-minute lock was ended early. Two other events recovered after their real 10-minute locks expired. Acknowledge, cancel and replay were checked too, and health changed between 503 and 200 as expected.
- **Real app:** Playwright passed 34 of 34 with mock delivery on. Its 18 notifications ended as 6 sent (mock) and 12 skipped as outdated, with no email addresses or content left.
- **Saved runs:** n8n listed none, including after refused requests and claims. Its database, server logs and backups **weren't checked**.
- **Lesson:** pasting a workflow into n8n drops its settings, so n8n would save run data by default. Set the save options and timeout by hand, and check them **before publishing** (`n8n/README.md`).

**Phase 10 closed for development (project owner, 2026-11-30), with these items open.** None of them is done:
- **Inbox placement:** Gmail put the emails in spam. The localhost link and hidden text were removed, and Resend's only warning is gone, but nobody has confirmed that emails now reach the inbox.
- **Hosting:** emails have no link until the app has a public HTTPS address, ideally on the sending domain.
- **Privacy:** the notice and the other open GDPR items in `docs/18_EMAIL_AND_PRIVACY.md`. They already matter, because real members in development get emails.
- **Live tests:** bounces, complaints and suppressions.
- **Operations:** outside monitoring, and somewhere for replies to go.
- **n8n:** the postponed server work (needed before it's used with real data), and the sanitized Docker, proxy and `n8n/.env.example` files.
- **Production:** everything. It needs separate approval.

**Privacy decision (project owner, 2026-11-29):** for **development mock tests only**, n8n may temporarily store expiring JWTs, HMAC signatures and event IDs in its development database. n8n can keep them until its next cleanup, or longer after a crash or in a backup, and workflow settings can't prevent it. Conditions:
- Fake data only: no personal data or real email addresses.
- No production use. No real email delivery, except the tests allowed below.
- No reusable secrets in run data, logs or backups.
- The shortest safe retention. All four settings that save run data stay off. Changing server settings needs separate approval.
- Replay protection and one-time claims must be verified. Both were, on Convex development and with the real n8n.
- **Extended on 2026-11-30:** the same temporary storage (event IDs and expiring signatures only) is allowed for development email tests sent only to the project owner's own address. n8n never stores addresses, content or personal data, the data is kept for as short a time as possible, and mode goes back to `mock` after the tests.
- No other security requirement is relaxed. Delivery stayed off until the JWT, HMAC, replay and saved-run tests passed on n8n.

**Scope decision (project owner, 2026-11-29):** Phase 10 is about working mock notifications. SSH hardening, Docker limits, VPS changes, outside monitoring, backup improvements, production preparation and real email are **postponed**. They don't block the development mock connection, but they haven't been verified, and they're required before production or real data.

Also open: sanitized Docker Compose and proxy files, outside monitoring, and the privacy and production items in `docs/18_EMAIL_AND_PRIVACY.md`.

## Member profiles (fix after Phase 10)
- **Problem:** `/users/[id]` only knew the 8 demo neighbours, so "View profile" showed "Page not found" for every real member, on product pages and in request details.
- **Fix:** real members' profiles now load from `convex/profiles.ts` (`profiles.get`) and use the approved User Profile design. Demo neighbours keep their mock pages.
- **Who can see them:** signed-in, enabled members only. Everyone else gets the same empty answer as for an unknown, malformed or disabled profile ID. The profile loads in the browser, and the page title never includes the member's name.
- **What they show:** only what members can already see on product pages: first name and last-name initial, avatar, Trusted Lender badge, active listings, and the newest active listing's approximate area. `profiles.get` never returns the full name, email, address, role or Clerk ID, but profile links include the full name (see "Profile links" below).
- **Left out on purpose:** the design's "Member since" and "Sharing activity" would show members new information about each other. Real profiles don't include them.
- [ ] Decide whether real profiles should show "Member since" and "Sharing activity".
- If the other person's account no longer exists, request details show their row without a profile link.

**Profile links (project owner, 2026-11-30):** links look like `/users/k7m2p9xq-marc-soler`.
- **Only the 8-character code finds the profile** (`convex/lib/profileLinks.ts`). The name is decoration, so it can repeat, change, be wrong or be missing without changing which profile opens. The page always shows the member's real display name.
- **Code:** random, unique, permanent and created only by the server. `users.ensureCurrent` adds it when a member signs in, or next opens LendLoop while signed in. Until then, the link uses the Convex ID. Older links with that ID keep working, and demo neighbours keep theirs (e.g. `/users/marc`).
- **Name:** the member's full name, without accents, up to 50 characters (first approved as first name only, then changed to the full name). Words with anything other than plain Latin letters, apostrophes, hyphens or a final dot (such as email addresses, numbers or other alphabets) are left out. If no words remain, the link has only the code.
- **Privacy change, requested by the project owner:** this replaces the Phase 5 rule that members never receive each other's last names, **for links only**. Pages still show "Marc S.", but any signed-in member can read the full name in the links Convex sends (Explore, product pages, requests and loans). Anyone else who gets a link can read it too, even without an account, and it can appear in browser history and server logs. The privacy notice must say so. Logged-out visitors still get no profile links or profile data from LendLoop. The code isn't a secret and gives no access.

## Notes from Phase 11 (daily overdue reminders)
**Status (2026-12-01):** built to the original plan (`docs/11`, Workflow B). **On in development since 2026-12-01, 15:58:52 UTC** (the start time), with the project owner's explicit approval. The n8n workflow is published. Its first scheduled run is due on 2026-12-02 at 09:00 Madrid time and **hasn't been checked yet**. So far, it's only been run by hand: with fake data, and once against the real endpoints while reminders were off.

Decision (project owner, 2026-12-01): **reminders are real emails.** The daily n8n workflow makes each request, and Convex sends the email through Resend.
- **This is an exception for overdue reminders only** to the rule that keeps n8n out of the email path. Phase 10 emails still go straight from Convex to Resend.
- **n8n may temporarily store the IDs of real loans and expiring signatures**, for these reminders only. It never gets names, addresses or content. Keep that data for as short a time as possible.
- **Before turning it on:** check n8n's database, logs and backups, then run the workflow with fake data. **The project owner must confirm again before it's used with real loans.**

**Schedule (project owner, 2026-12-01):** every day at 09:00 `Europe/Madrid`, set on this workflow only. The loan's own dates still follow the borrower's time zone. The project owner approved activation on 2026-12-01, knowing that the provider backups and the key copy hadn't been confirmed. The steps to stop and resume are in `n8n/README.md`.

How it works:
- **Who:** only the borrower of an `overdue` loan, once a day, until the return is marked or confirmed. An approved loan that wasn't picked up never becomes overdue. There's no maximum number of days: the plan doesn't set one.
- **Key:** `overdue:<loan ID>:<date>:borrower`, with today's date in the borrower's time zone. Convex checks the key against the stored loan, and works out the recipient itself.
- **Endpoints:** `due`, `send` and `result`, under `/automation/reminders/`. They use the Phase 10 HMAC secret and checks, and each has its own signed purpose.
- **Sending:** the first request saves the reminder and a locked outbox event in one transaction, so repeated or overlapping requests don't send it again. Convex then uses the Phase 10 sending code: the claim, frozen email, Resend key, limits, blocked addresses, retries and delivery updates.
- **Retries:** n8n starts each reminder. Convex makes any later email retries with the same content and key, so a retry doesn't depend on n8n. A reminder is never sent after the return or on a later day. If an attempt may already have been sent, it ends as `UNCERTAIN`.
- **Result:** Convex knows what happened, so its status always wins. n8n's result is saved separately, once, and refused if it contradicts Convex. `RETRYING` can later be replaced by a final result.
- **Old loans:** loans due before `OVERDUE_REMINDERS_START_AT` never get a reminder.
- **Health:** it fails if loans have been overdue for more than 26 hours and none of them got a reminder in that time.

Checked with the real n8n on 2026-12-01, using made-up reminders and temporary Convex endpoints that checked real signatures (removed afterwards):
- **8 runs, all as expected:** two normal runs, an empty list, one failed reminder among three, a refused result, an error 500, a redirect and a slow answer. After a failure, the other reminders finished and the run was then marked as failed. The redirect wasn't followed, and the slow request was tried 3 times.
- **Real endpoints, with reminders off:** Convex refused to give the list, and n8n marked the run as failed without sending anything.
- **Schedule settings:** the time zone and the 09:00 daily schedule were checked in n8n, and the time zone again after a reload.
- **Saved runs:** n8n's list was empty afterwards. A read-only check **before** these runs found no saved runs, and no signatures or tokens in the logs still kept on the server. It wasn't repeated afterwards. Provider backups and an off-server copy of the encryption key haven't been confirmed.
- **Lesson:** "Import from URL" also drops the workflow's settings, so n8n would have saved run data. They were fixed, and checked after a reload, before the first run. n8n also picks credentials by itself, so check each one.

Known limitations:
- **No real reminder yet:** the Convex side is tested with signed requests and fake Clerk and Resend. The real n8n was tested against temporary fake endpoints (see below). The daily schedule hasn't run yet.
- **Data that may stay in n8n:** deleted rows and PostgreSQL's change log (WAL) can keep loan IDs and expired signatures for a while. Their contents weren't checked.
- **Limits:** each run offers up to 25 reminders, most recently due first, from the latest 200 overdue loans. If there are always more, older loans can miss out. They also count towards the shared email limits (50 a day in total, 20 per member).
- **If a daily run is missed,** its reminders aren't sent later that day unless someone runs the workflow. The next run sends that day's.
- **Backups:** no app backups were found on the server. Provider backups and an off-server copy of the n8n encryption key are **still unconfirmed**. Without them, n8n's workflows and credentials could be lost. If provider backups do exist, they can keep temporary data after it's deleted from the server.
- **Server:** n8n's owner doesn't use two-factor sign-in, and there are no limits on log size. Outside monitoring isn't set up, so nobody is alerted if the daily run stops, although the health check fails.
- **Development only:** Production isn't set up (Clerk, Convex, email, n8n and domain), and the code refuses to send from it.
- **Open from Phase 10:** spam, email links, and the privacy notice, which must also cover reminders.

## Notes from Phase 12 (hardening, documentation and delivery, 2026-12-07)
Done in one pass, at the project owner's request:
- **Phase 11 checked and committed:** daily runs from 2026-12-02 to 2026-12-07 each sent one reminder per overdue loan, in one attempt, written back as `SENT`. No open automation failures.
- **Docker Compose:** `n8n/docker-compose.yml`, `n8n/docker-compose.local.yml`, `n8n/Caddyfile`, `n8n/.env.example`. Validated with `docker compose config` only; not started from the repository. The development/demo instance still runs its older Compose file.
- **Recent activity UI (bonus):** `lastReminderAt` on `borrowRequests.mine` and `loans.incoming`, shown in the loan detail panel. Only the time of the latest `sent` reminder, only to the loan's two parties.
- **README:** architecture, both workflows, reliability, environment variables, security and data-minimization decisions, and the production note.
- **Convex dev:** the deployed site's origin was added to `APP_ORIGINS` (localhost kept).
- **Error workflow linked (2026-12-07):** the project owner chose to meet the brief literally. `LendLoop error handler` is published and set as the Error workflow of both workflows on the development instance, and it logs a mock alert (workflow name and execution ID only). This replaces the earlier "unlinked" decision. A throwaway failing workflow confirmed that the Error Trigger receives only error metadata, never input items, signatures, tokens or loan IDs. It was deleted afterwards. HTTP steps keep `continueRegularOutput`, so they never pass a request to it.
- **Tab dots (2026-12-07, owner's choice):** the Borrowing/Lending dots and the mobile bell were fixed mock dots. They now light only when the member received a notification for that side of a loan (`automationEvents` as borrower or owner, operator replays excluded) after they last opened the tab. The "seen" time is stored in Convex (`users.borrowingSeenAt` / `lendingSeenAt`) so it's the same on every device. Opening the tab clears it. The mobile header bell had no action, so it was removed (owner's request); the bottom tabs carry the dots on mobile.

Still open:
- `E2E_CLERK_USER_*` are missing locally, so the signed-in Playwright tests were skipped (18 passed, 16 skipped).
- Hetzner backups and an off-server copy of `N8N_ENCRYPTION_KEY` are still unconfirmed.
