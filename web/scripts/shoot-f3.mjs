import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const shotsDir = path.join(root, "shots");
const baseUrl = (process.env.BASE_URL || "http://127.0.0.1:3000").replace(/\/+$/, "");
const chromePath =
  process.env.CHROME_PATH || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

await mkdir(shotsDir, { recursive: true });

const browser = await chromium.launch({
  headless: true,
  executablePath: chromePath,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});

const consoleErrors = [];
const orderRequests = [];

async function preparePage(page) {
  page.setDefaultTimeout(180000);
  page.on("pageerror", (error) => consoleErrors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(`console: ${message.text()}`);
  });
  page.on("request", (request) => {
    const url = request.url();
    if (url.includes("/api/orders")) {
      orderRequests.push(`${request.method()} ${url}`);
    }
  });
}

async function settle(page) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(250);
}

async function scrollMessagesTo(page, selector, block = "center") {
  await page.evaluate(
    ({ selector, block }) => {
      const container = document.querySelector(".messages");
      const target = document.querySelector(selector);
      if (!container || !target) return;
      const c = container.getBoundingClientRect();
      const t = target.getBoundingClientRect();
      const top = container.scrollTop + (t.top - c.top);
      container.scrollTop =
        block === "start" ? Math.max(0, top - 12) : top - (container.clientHeight - t.height) / 2;
    },
    { selector, block },
  );
  await page.waitForTimeout(200);
}

async function waitForTurnDone(page) {
  await page.waitForFunction(
    () => {
      const assistants = document.querySelectorAll(".message.assistant");
      const assistant = assistants[assistants.length - 1];
      if (!assistant) return false;
      return !assistant.querySelector(".bubble-pending") && !assistant.querySelector(".stream-caret");
    },
    null,
    { timeout: 180000 },
  );
  await settle(page);
}

async function guestLogin(page) {
  await page.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
  await page.locator('main[data-hydrated="true"]').waitFor();
  await page.locator("#guest-city").selectOption("Bengaluru");
  await page.locator("#guest-budget").fill("5000");
  await page.getByRole("button", { name: /Start chatting/i }).click();
  await page.waitForURL("**/chat", { timeout: 180000 });
  await page.getByRole("heading", { name: /What are you hungry for/i }).waitFor();
  await settle(page);
}

async function addFirstSafeDish(page) {
  await page.getByRole("button", { name: /Something spicy and veg under/i }).click();
  await page.locator(".restaurant-card").first().waitFor({ timeout: 180000 });
  await waitForTurnDone(page);
  await page.locator(".restaurant-menu-btn").first().click();
  await page.locator(".dish-card").first().waitFor({ timeout: 180000 });
  await waitForTurnDone(page);
  const safeAdd = page.locator(".dish-card:not(.is-blocked) .dish-add-btn").first();
  const label = await safeAdd.getAttribute("aria-label");
  if (!label) throw new Error("No safe dish add button found");
  await safeAdd.click();
  await page.locator(".confirm-card").first().waitFor({ timeout: 180000 });
  await page.locator(".cart-item").first().waitFor({ timeout: 60000 });
  await waitForTurnDone(page);
  return label;
}

try {
  // --- Scenario A: restored session + live order tracker ---
  const desktop = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  });
  const page = await desktop.newPage();
  await preparePage(page);
  await guestLogin(page);
  const addLabel = await addFirstSafeDish(page);
  console.log(`added dish: ${addLabel}`);
  console.log(`cart before restore: ${await page.locator(".cart-badge").innerText()}`);

  // Reload while a preview is pending: restore history + cart + confirmation card.
  await page.reload({ waitUntil: "networkidle" });
  await page.getByRole("heading", { name: /What are you hungry for/i }).waitFor({
    timeout: 180000,
  });
  await page.locator(".restore-badge").waitFor({ timeout: 30000 });
  await page.locator(".confirm-card").first().waitFor({ timeout: 30000 });
  await page.locator(".cart-item").first().waitFor({ timeout: 30000 });
  await waitForTurnDone(page);
  const restoredMessages = await page.locator(".message").count();
  const restoredCartBadge = await page.locator(".cart-badge").innerText();
  console.log(`restored messages: ${restoredMessages}`);
  console.log(`restored cart badge: ${restoredCartBadge}`);
  console.log(`restored confirm cards: ${await page.locator(".confirm-card").count()}`);
  await scrollMessagesTo(page, ".confirm-card:not(:has(.confirm-resolved))", "center");
  await settle(page);
  await page.screenshot({ path: path.join(shotsDir, "f3-restored-1440.png"), fullPage: true });
  console.log("captured shots/f3-restored-1440.png");

  await page.setViewportSize({ width: 390, height: 844 });
  await scrollMessagesTo(page, ".confirm-card:not(:has(.confirm-resolved))", "center");
  await settle(page);
  await page.screenshot({ path: path.join(shotsDir, "f3-restored-390.png"), fullPage: true });
  console.log("captured shots/f3-restored-390.png");
  await page.setViewportSize({ width: 1440, height: 900 });
  await settle(page);

  // Confirm the restored preview -> order placed -> cart clears -> tracker updates live.
  await page.locator(".confirm-card:not(:has(.confirm-resolved)) .confirm-yes").click();
  await page.locator(".tracker-card").first().waitFor({ timeout: 180000 });
  await waitForTurnDone(page);
  await page.waitForFunction(
    () => {
      const card = document.querySelector(".tracker-card");
      const status = card?.getAttribute("data-order-status");
      return status && status !== "UNKNOWN" && status !== "PLACED";
    },
    null,
    { timeout: 60000 },
  );
  // Wait for the cart panel to clear after the order is placed.
  await page.waitForFunction(
    () =>
      document.querySelectorAll(".cart-item").length === 0 &&
      document.querySelector(".cart-badge")?.textContent?.trim() === "0",
    null,
    { timeout: 30000 },
  );
  const trackerStatus = await page.locator(".tracker-card").first().getAttribute("data-order-status");
  const trackerText = (await page.locator(".tracker-card").first().innerText()).replace(/\s+/g, " ");
  console.log(`tracker status: ${trackerStatus}`);
  console.log(`tracker: ${trackerText.slice(0, 220)}`);
  console.log(`cart badge after order: ${await page.locator(".cart-badge").innerText()}`);
  await scrollMessagesTo(page, ".tracker-card", "center");
  await settle(page);
  await page.screenshot({ path: path.join(shotsDir, "f3-tracker-1440.png"), fullPage: true });
  console.log("captured shots/f3-tracker-1440.png");

  await page.setViewportSize({ width: 390, height: 844 });
  await scrollMessagesTo(page, ".tracker-card", "center");
  await settle(page);
  await page.screenshot({ path: path.join(shotsDir, "f3-tracker-390.png"), fullPage: true });
  console.log("captured shots/f3-tracker-390.png");
  await page.setViewportSize({ width: 1440, height: 900 });
  await settle(page);

  // Reload after order: tracker restores from replayed order_update events.
  await page.reload({ waitUntil: "networkidle" });
  await page.getByRole("heading", { name: /What are you hungry for/i }).waitFor({
    timeout: 180000,
  });
  await page.locator(".restore-badge").waitFor({ timeout: 30000 });
  await page.waitForFunction(
    () => {
      const status = document.querySelector(".tracker-card")?.getAttribute("data-order-status");
      return Boolean(status && status !== "UNKNOWN");
    },
    null,
    { timeout: 30000 },
  );
  console.log(
    `restored tracker status: ${await page.locator(".tracker-card").first().getAttribute("data-order-status")}`,
  );
  console.log(`restored cart items after order: ${await page.locator(".cart-item").count()}`);

  // --- Scenario B: profile page with server-visible cart violation ---
  const profileContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  });
  const profilePage = await profileContext.newPage();
  await preparePage(profilePage);
  await guestLogin(profilePage);
  await addFirstSafeDish(profilePage);

  const apiBase = process.env.NEXT_PUBLIC_API_URL || "http://127.0.0.1:8000";
  const cartInfo = await profilePage.evaluate(async (base) => {
    const raw = localStorage.getItem("twiggy.auth.v1");
    if (!raw) return null;
    const auth = JSON.parse(raw);
    const response = await fetch(`${base}/api/cart`, {
      headers: { Authorization: `Bearer ${auth.token}` },
    });
    return response.ok ? response.json() : null;
  }, apiBase);
  const firstItem = cartInfo?.items?.[0];
  console.log(
    `profile scenario cart item: ${firstItem?.name ?? "unknown"} allergens=${JSON.stringify(firstItem?.allergens ?? [])}`,
  );

  await profilePage.goto(`${baseUrl}/profile`, { waitUntil: "networkidle" });
  await profilePage.getByRole("heading", { name: /^Profile$/i }).waitFor({ timeout: 60000 });
  await settle(profilePage);

  // Trigger a conflict: add a matching allergen if present, otherwise switch to Jain.
  const dishAllergens = Array.isArray(firstItem?.allergens) ? firstItem.allergens : [];
  if (dishAllergens.length > 0) {
    const labelMap = {
      dairy: "Dairy",
      egg: "Egg",
      gluten: "Gluten",
      peanut: "Peanut",
      shellfish: "Shellfish",
      soy: "Soy",
      tree_nut: "Tree nut",
    };
    const label = labelMap[dishAllergens[0]] || dishAllergens[0];
    await profilePage.getByText(label, { exact: true }).click();
  } else {
    await profilePage.getByText("Jain", { exact: true }).click();
  }
  await profilePage.getByRole("button", { name: /Save profile/i }).click();
  await profilePage.locator(".profile-saved").waitFor({ timeout: 60000 });
  await profilePage.locator(".profile-violations").waitFor({ timeout: 60000 });
  const violationText = (await profilePage.locator(".profile-violations").innerText()).replace(
    /\s+/g,
    " ",
  );
  console.log(`profile violations: ${violationText.slice(0, 200)}`);
  await settle(profilePage);
  await profilePage.screenshot({ path: path.join(shotsDir, "f3-profile-1440.png"), fullPage: true });
  console.log("captured shots/f3-profile-1440.png");

  await profilePage.setViewportSize({ width: 390, height: 844 });
  await settle(profilePage);
  await profilePage.screenshot({ path: path.join(shotsDir, "f3-profile-390.png"), fullPage: true });
  console.log("captured shots/f3-profile-390.png");

  if (orderRequests.length > 0) {
    throw new Error(`UI must not call order endpoints: ${orderRequests.join(", ")}`);
  }
  console.log("order endpoint requests: 0");
  await desktop.close();
  await profileContext.close();
} finally {
  await browser.close();
}

if (consoleErrors.length > 0) {
  console.log("browser errors:");
  for (const error of consoleErrors) console.log(`- ${error}`);
} else {
  console.log("browser errors: none");
}
