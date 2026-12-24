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
const chatRequests = [];
const searchRequests = [];

function preparePage(page) {
  page.setDefaultTimeout(180000);
  page.on("pageerror", (error) => consoleErrors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(`console: ${message.text()}`);
  });
  page.on("request", (request) => {
    const url = request.url();
    if (url.includes("/api/orders")) orderRequests.push(`${request.method()} ${url}`);
    if (url.includes("/api/agent/chat")) chatRequests.push(url);
    if (url.includes("/api/restaurants")) searchRequests.push(url);
  });
}

async function settle(page) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(250);
}

async function overflowAt(page, widths) {
  const out = {};
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    await settle(page);
    out[width] = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
  }
  return out;
}

try {
  // --- Guest flow: landing click -> onboarding -> home filter -> menu -> chat draft -> unavailable ---
  const guestContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await guestContext.newPage();
  preparePage(page);

  await page.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
  await page.locator('main[data-hydrated="true"]').waitFor();
  await settle(page);
  console.log(`landing cuisine buttons: ${await page.locator(".cuisine-chip").count()}`);
  console.log(`landing hero buttons: ${await page.locator(".food-card-choice").count()}`);
  console.log(`hero tag: ${JSON.stringify(await page.locator(".food-card-main .food-tag").innerText())}`);
  await page.screenshot({ path: path.join(shotsDir, "f5-landing-1440.png"), fullPage: true });
  console.log("captured shots/f5-landing-1440.png");

  await page.setViewportSize({ width: 390, height: 844 });
  await settle(page);
  await page.screenshot({ path: path.join(shotsDir, "f5-landing-390.png"), fullPage: true });
  console.log("captured shots/f5-landing-390.png");
  await page.setViewportSize({ width: 1440, height: 900 });
  await settle(page);

  // Click a hero photo -> stores dish intent + opens onboarding.
  await page.getByRole("button", { name: /Explore Masala Dosa/i }).click();
  await page.locator(".onboarding-sheet").waitFor();
  const intentAfterPhoto = await page.evaluate(() => sessionStorage.getItem("twiggy.intent.v1"));
  const sheetTitleAfterPhoto = await page.locator("#onboarding-title").innerText();
  console.log(`after photo click intent: ${intentAfterPhoto}`);
  console.log(`sheet title: ${sheetTitleAfterPhoto}`);
  await page.locator(".sheet-close").click();
  await page.locator(".onboarding-sheet").waitFor({ state: "detached" });

  // Click a cuisine chip -> stores cuisine intent + opens sheet (guest default).
  await page.getByRole("button", { name: /^South Indian$/i }).click();
  await page.locator(".onboarding-sheet").waitFor();
  const intentAfterChip = await page.evaluate(() => sessionStorage.getItem("twiggy.intent.v1"));
  console.log(`after chip click intent: ${intentAfterChip}`);
  console.log(`sheet title: ${await page.locator("#onboarding-title").innerText()}`);
  console.log(`sheet active tab: ${await page.locator('.sheet-tabs [aria-selected="true"]').innerText()}`);
  await settle(page);
  await page.screenshot({ path: path.join(shotsDir, "f5-onboarding-1440.png"), fullPage: true });
  console.log("captured shots/f5-onboarding-1440.png");

  await page.setViewportSize({ width: 390, height: 844 });
  await settle(page);
  await page.screenshot({ path: path.join(shotsDir, "f5-onboarding-390.png"), fullPage: false });
  console.log("captured shots/f5-onboarding-390.png");
  await page.setViewportSize({ width: 1440, height: 900 });
  await settle(page);

  await page.getByRole("button", { name: /Start chatting/i }).click();
  await page.waitForURL("**/home", { timeout: 180000 });
  await page.getByRole("heading", { name: /Namaste, Guest/i }).waitFor();
  await page.locator(".restaurant-card").first().waitFor({ timeout: 120000 });
  await settle(page);
  const guestHeader = await page.locator(".home-hero-card").innerText();
  console.log(`guest home header: ${guestHeader.replace(/\s+/g, " ").slice(0, 150)}`);
  console.log(`home active cuisine: ${await page.locator(".home-active-filter strong").innerText()}`);
  console.log(`home restaurants: ${await page.locator(".home-grid .restaurant-card").count()}`);
  console.log(
    `home restaurant cuisines: ${JSON.stringify(
      await page.locator(".home-grid .restaurant-cuisine-pill").allInnerTexts(),
    )}`,
  );
  await page.screenshot({ path: path.join(shotsDir, "f5-home-filter-1440.png"), fullPage: true });
  console.log("captured shots/f5-home-filter-1440.png");

  await page.setViewportSize({ width: 390, height: 844 });
  await settle(page);
  await page.screenshot({ path: path.join(shotsDir, "f5-home-filter-390.png"), fullPage: true });
  console.log("captured shots/f5-home-filter-390.png");
  await page.setViewportSize({ width: 1440, height: 900 });
  await settle(page);

  // View menu via REST; blocked dishes visible; Order with Genie opens chat prefilled.
  await page.locator(".restaurant-menu-btn").first().click();
  await page.locator("#home-menu .dish-card").first().waitFor({ timeout: 120000 });
  await settle(page);
  console.log(`home menu dishes: ${await page.locator("#home-menu .dish-card").count()}`);
  console.log(`home menu blocked dishes: ${await page.locator("#home-menu .dish-card.is-blocked").count()}`);
  console.log(`menu Order with Genie buttons: ${await page.locator("#home-menu .dish-add-btn").count()}`);
  await page.screenshot({ path: path.join(shotsDir, "f5-home-menu-1440.png"), fullPage: true });
  console.log("captured shots/f5-home-menu-1440.png");

  const safeDishBtn = page.locator("#home-menu .dish-card:not(.is-blocked) .dish-add-btn").first();
  const orderLabel = await safeDishBtn.getAttribute("aria-label");
  await safeDishBtn.click();
  await page.waitForURL("**/chat", { timeout: 60000 });
  await page.getByRole("heading", { name: /What are you hungry for/i }).waitFor();
  await settle(page);
  const draft = await page.locator("#composer-input").inputValue();
  const chatMessagesBeforeSend = await page.locator(".message").count();
  console.log(`chat prefilled from dish (${orderLabel}): ${JSON.stringify(draft)}`);
  console.log(`chat message count before sending: ${chatMessagesBeforeSend}`);
  console.log(`chat requests before opening Chat use: ${chatRequests.length}`);
  if (chatRequests.length > 0) throw new Error("Home browsing made LLM chat requests");

  // Send the prefilled draft -> chat flow unchanged -> cart badge reflects on Home.
  await page.locator("#composer-input").press("Enter");
  await page.locator(".confirm-card").first().waitFor({ timeout: 180000 });
  await page.locator(".cart-item").first().waitFor({ timeout: 60000 });
  console.log(`chat cart after prefilled order draft: ${await page.locator(".cart-badge").innerText()}`);

  // Return Home via header brand; cart badge must reflect the chat cart.
  await page.locator(".topbar .brand").click();
  await page.waitForURL("**/home", { timeout: 60000 });
  await page.getByRole("heading", { name: /Namaste, Guest/i }).waitFor();
  await page.locator(".restaurant-card").first().waitFor({ timeout: 120000 });
  await page.waitForFunction(
    () => document.querySelector(".home-cart-link .cart-badge")?.textContent?.trim() !== "0",
    null,
    { timeout: 30000 },
  );
  console.log(`home cart badge after chat add: ${await page.locator(".home-cart-link .cart-badge").innerText()}`);

  // Unavailable cuisine state (Biryani is not in Bengaluru).
  await page.getByRole("button", { name: /^Biryani, not available in Bengaluru$/i }).click();
  await page.locator(".home-unavailable").waitFor();
  const unavailableText = (await page.locator(".home-unavailable").innerText()).replace(/\s+/g, " ");
  console.log(`unavailable state: ${unavailableText.slice(0, 180)}`);
  const unavailableBadge = await page
    .locator('.cuisine-chip.is-unavailable[aria-pressed="true"] .cuisine-unavailable-badge')
    .innerText();
  console.log(`unavailable badge: ${JSON.stringify(unavailableBadge)}`);
  console.log(
    `available cuisine buttons: ${JSON.stringify(
      await page.locator(".home-unavailable .home-available-chips .btn").allInnerTexts(),
    )}`,
  );
  await settle(page);
  await page.screenshot({ path: path.join(shotsDir, "f5-home-unavailable-1440.png"), fullPage: true });
  console.log("captured shots/f5-home-unavailable-1440.png");
  await page.setViewportSize({ width: 390, height: 844 });
  await settle(page);
  await page.screenshot({ path: path.join(shotsDir, "f5-home-unavailable-390.png"), fullPage: true });
  console.log("captured shots/f5-home-unavailable-390.png");
  await page.setViewportSize({ width: 1440, height: 900 });

  // Keyboard + responsive checks (real Tab focus shows :focus-visible ring).
  await page.locator("body").click({ position: { x: 2, y: 2 } });
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  const chipFocus = await page.evaluate(() => {
    const el = document.activeElement;
    const style = el ? getComputedStyle(el) : null;
    return {
      tag: el?.tagName,
      label: el?.getAttribute("aria-label") || el?.textContent?.trim().slice(0, 30),
      outline: style ? `${style.outlineStyle} ${style.outlineWidth}` : null,
    };
  });
  console.log(`keyboard focus after Tab: ${JSON.stringify(chipFocus)}`);

  const landingOverflow = await overflowAt(page, [320, 390, 768, 1440]);
  console.log(`home overflow: ${JSON.stringify(landingOverflow)}`);

  // --- Logged-in flow: signup via onboarding -> Home with name header ---
  const loginContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const loginPage = await loginContext.newPage();
  preparePage(loginPage);
  await loginPage.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
  await loginPage.locator('main[data-hydrated="true"]').waitFor();
  await loginPage.getByRole("button", { name: /^Desserts$/i }).click();
  await loginPage.locator(".onboarding-sheet").waitFor();
  await loginPage.locator("#sheet-tab-signup").click();
  await loginPage.locator("#auth-name").fill("Aarav");
  await loginPage.locator("#auth-email").fill(`aarav+${Date.now()}@example.com`);
  await loginPage.locator("#auth-password").fill("secret123");
  await loginPage.getByRole("button", { name: /Create account/i }).click();
  await loginPage.waitForURL("**/home", { timeout: 120000 });
  await loginPage.getByRole("heading", { name: /Namaste, Aarav/i }).waitFor();
  await loginPage.locator(".restaurant-card").first().waitFor({ timeout: 120000 });
  await settle(loginPage);
  const loggedHeader = await loginPage.locator(".home-hero-card").innerText();
  console.log(`logged-in home header: ${loggedHeader.replace(/\s+/g, " ").slice(0, 150)}`);
  console.log(`logged-in active cuisine: ${await loginPage.locator(".home-active-filter strong").innerText()}`);
  await loginPage.screenshot({ path: path.join(shotsDir, "f5-home-loggedin-1440.png"), fullPage: true });
  console.log("captured shots/f5-home-loggedin-1440.png");
  await loginPage.setViewportSize({ width: 390, height: 844 });
  await settle(loginPage);
  await loginPage.screenshot({ path: path.join(shotsDir, "f5-home-loggedin-390.png"), fullPage: true });
  console.log("captured shots/f5-home-loggedin-390.png");

  // Landing overflow at phone/tablet widths in fresh context.
  const landingContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const landingPage = await landingContext.newPage();
  preparePage(landingPage);
  await landingPage.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
  await landingPage.locator('main[data-hydrated="true"]').waitFor();
  const entryOverflow = await overflowAt(landingPage, [320, 390, 768, 1440]);
  console.log(`landing overflow: ${JSON.stringify(entryOverflow)}`);

  console.log(`browse REST requests: ${searchRequests.length}`);
  console.log(`total chat requests (including deliberate Chat send): ${chatRequests.length}`);
  console.log(`order endpoint requests: ${orderRequests.length}`);
  if (orderRequests.length > 0) throw new Error(`UI called orders endpoints: ${orderRequests.join(", ")}`);

  await guestContext.close();
  await loginContext.close();
  await landingContext.close();
} finally {
  await browser.close();
}

if (consoleErrors.length > 0) {
  console.log("browser errors:");
  for (const error of consoleErrors) console.log(`- ${error}`);
} else {
  console.log("browser errors: none");
}
