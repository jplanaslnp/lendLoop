import { join } from "node:path";

import { expect, test, type Browser, type Page } from "@playwright/test";

/**
 * Admin dashboard (Phase 9) with three real Clerk development test users.
 * Credentials come from the environment only:
 *
 *   E2E_CLERK_ADMIN_EMAIL / E2E_CLERK_ADMIN_PASSWORD   admin
 *   E2E_CLERK_OWNER_EMAIL / E2E_CLERK_OWNER_PASSWORD   member who shares items
 *   E2E_CLERK_USER_EMAIL  / E2E_CLERK_USER_PASSWORD    regular member
 *
 * The admin account must have been given the admin role on the development
 * deployment by an operator (internal `admin:setRole`, see README). The test
 * removes a listing it created and grants, then revokes, Trusted Lender for
 * the owner account, so it leaves no designation behind.
 */
const admin = {
  email: process.env.E2E_CLERK_ADMIN_EMAIL ?? "",
  password: process.env.E2E_CLERK_ADMIN_PASSWORD ?? "",
};
const owner = {
  email: process.env.E2E_CLERK_OWNER_EMAIL ?? "",
  password: process.env.E2E_CLERK_OWNER_PASSWORD ?? "",
};
const member = {
  email: process.env.E2E_CLERK_USER_EMAIL ?? "",
  password: process.env.E2E_CLERK_USER_PASSWORD ?? "",
};

test.skip(
  [admin, owner, member].some((a) => !a.email || !a.password),
  "Set E2E_CLERK_ADMIN_*, E2E_CLERK_OWNER_* and E2E_CLERK_USER_* to run the admin tests",
);

const IMAGES = join(process.cwd(), "tests", "fixtures", "images");

const visible = (page: Page, text: string | RegExp) =>
  page.getByText(text).filter({ visible: true }).first();

async function signedInPage(
  browser: Browser,
  account: { email: string; password: string },
  path: string,
): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto(
    `/explore?auth=sign-in&redirect_url=${encodeURIComponent(path)}`,
  );
  const dialog = page.getByRole("dialog", { name: "Welcome back" });
  await dialog.getByLabel("Email address").fill(account.email);
  await dialog.getByLabel("Password", { exact: true }).fill(account.password);
  await dialog.getByRole("button", { name: "Sign in", exact: true }).click();
  const code = page.getByRole("dialog", { name: "Check your email" });
  await expect(async () => {
    const asked = await code.isVisible();
    expect(asked || !(await dialog.isVisible())).toBe(true);
  }).toPass({ timeout: 15_000 });
  if (await code.isVisible()) {
    await code.getByLabel("Verification code").fill("424242");
    await code.getByRole("button", { name: "Verify and continue" }).click();
  }
  await expect(page).toHaveURL(new RegExp(`${path}$`), { timeout: 20_000 });
  return page;
}

/**
 * Opens the details of the member who owns the listing the test just removed.
 * Names aren't unique (an old profile can outlive its Clerk account), so pick
 * the match whose listing counts include a removed listing.
 */
async function openOwnerDetails(page: Page, ownerName: string) {
  await page.getByRole("searchbox", { name: "Search members" }).fill(ownerName);
  const rows = page.getByRole("button", { name: `${ownerName} details` });
  await expect(rows.first()).toBeVisible({ timeout: 15_000 });
  const count = await rows.count();
  for (let i = 0; i < count; i++) {
    await rows.nth(i).click();
    const dialog = page.getByRole("dialog", { name: "Member details" });
    const listings = dialog
      .getByText(/^Listings$/)
      .locator("xpath=following-sibling::*[1]");
    await expect(listings).toBeVisible({ timeout: 15_000 });
    if (/\b[1-9]\d* removed\b/.test(await listings.innerText())) return dialog;
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  }
  throw new Error(`No member named ${ownerName} has a removed listing`);
}

test("regular members can't use the admin dashboard", async ({ browser }) => {
  const page = await signedInPage(browser, member, "/admin");
  await expect(visible(page, "Admins only")).toBeVisible({ timeout: 20_000 });
  await expect(
    page.getByRole("navigation", { name: "Admin sections" }),
  ).toHaveCount(0);
  await page.context().close();
});

test("an admin removes a listing and grants, then revokes, Trusted Lender", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const name = `E2E Moderated ${Date.now().toString(36)}`;

  // The owner shares an item.
  const ownerPage = await signedInPage(browser, owner, "/share");
  await ownerPage.getByLabel(/Item name/).fill(name);
  await ownerPage.getByLabel(/Category/).selectOption("garden");
  await ownerPage.getByRole("radio", { name: "Good" }).click();
  await ownerPage
    .getByLabel(/Description/)
    .fill("Rake with a long wooden handle.");
  await ownerPage.getByLabel(/Area/).fill("Patershol, Gent");
  await ownerPage
    .locator('input[type="file"]')
    .setInputFiles(join(IMAGES, "drill-small.jpg"));
  await ownerPage
    .getByRole("button", { name: "Publish item" })
    .filter({ visible: true })
    .first()
    .click();
  await expect(
    ownerPage.getByRole("dialog", { name: `${name} is live` }),
  ).toBeVisible({ timeout: 30_000 });

  const page = await signedInPage(browser, admin, "/admin");
  await expect(
    page.getByRole("navigation", { name: "Admin sections" }),
    "the admin test account must have the admin role on dev (admin:setRole)",
  ).toBeVisible({ timeout: 20_000 });
  await expect(
    page.getByRole("region", { name: "Platform statistics" }),
  ).toBeVisible({ timeout: 20_000 });

  // Remove the owner's listing, with a reason.
  await page.goto("/admin/listings");
  await page.getByRole("searchbox", { name: "Search listings" }).fill(name);
  await page.getByRole("button", { name: `${name} details` }).click();
  const listingDialog = page.getByRole("dialog", { name: "Listing details" });
  await listingDialog.getByRole("button", { name: "Remove listing" }).click();
  await listingDialog.getByRole("textbox").fill("E2E moderation check");
  await listingDialog
    .getByRole("button", { name: "Yes, remove listing" })
    .click();
  await expect(visible(page, `${name} was removed.`)).toBeVisible({
    timeout: 15_000,
  });

  // The owner no longer has it.
  await ownerPage.goto("/profile");
  await expect(
    ownerPage.getByRole("button", { name: `Actions for ${name}` }),
  ).toHaveCount(0, { timeout: 20_000 });

  // Grant, then revoke, Trusted Lender for the owner (found via a loan-free
  // search by the owner's name from the removed listing's details).
  await page.goto("/admin/listings");
  await page.getByRole("button", { name: "Removed" }).click();
  await page.getByRole("searchbox", { name: "Search listings" }).fill(name);
  await page.getByRole("button", { name: `${name} details` }).click();
  const ownerLine = await page
    .getByRole("dialog", { name: "Listing details" })
    .getByText(/^Owner$/)
    .locator("xpath=following-sibling::*[1]")
    .innerText();
  const ownerName = ownerLine.split(" · ")[0]!.trim();
  await page.keyboard.press("Escape");

  await page.goto("/admin/users");
  let userDialog = await openOwnerDetails(page, ownerName);
  await userDialog
    .getByRole("button", { name: "Grant Trusted Lender" })
    .click();
  await userDialog.getByRole("button", { name: "Yes, grant" }).click();
  await expect(
    visible(page, `${ownerName} is now a Trusted Lender.`),
  ).toBeVisible({ timeout: 15_000 });

  userDialog = await openOwnerDetails(page, ownerName);
  await userDialog
    .getByRole("button", { name: "Revoke Trusted Lender" })
    .click();
  await userDialog.getByRole("textbox").fill("E2E cleanup");
  await userDialog.getByRole("button", { name: "Yes, revoke" }).click();
  await expect(
    visible(page, `${ownerName} is no longer a Trusted Lender.`),
  ).toBeVisible({ timeout: 15_000 });

  // All three actions are in the audit log.
  await page.goto("/admin/audit");
  await expect(
    visible(page, new RegExp(`removed listing ${name}.*E2E moderation check`)),
  ).toBeVisible({ timeout: 20_000 });
  await expect(
    visible(page, `revoked Trusted Lender from ${ownerName}`),
  ).toBeVisible();
  await expect(
    visible(page, `granted Trusted Lender to ${ownerName}`),
  ).toBeVisible();

  await page.context().close();
  await ownerPage.context().close();
});
