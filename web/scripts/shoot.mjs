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
const chatMessages = [];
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
    if (url.includes("/api/agent/chat") && request.method() === "POST") {
      try {
        const body = JSON.parse(request.postData() || "{}");
        if (typeof body.message === "string") chatMessages.push(body.message);
      } catch {
        // Ignore non-JSON request bodies.
      }
    }
  });
}

async function settle(page) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
}

async function scrollMessagesTo(page, selector, block = "start") {
  await page.evaluate(
    ({ selector, block }) => {
      const container = document.querySelector(".messages");
      const target = document.querySelector(selector);
      if (!container || !target) return;
      const c = container.getBoundingClientRect();
      const t = target.getBoundingClientRect();
      const top = container.scrollTop + (t.top - c.top);
      container.scrollTop =
        block === "center" ? top - (container.clientHeight - t.height) / 2 : Math.max(0, top - 12);
    },
    { selector, block },
  );
  await page.waitForTimeout(250);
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

try {
  const desktop = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  });
  const page = await desktop.newPage();
  await preparePage(page);

  // Entry page with the food-photo hero.
  await page.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
  await page.locator('main[data-hydrated="true"]').waitFor();
  await settle(page);
  await page.screenshot({ path: path.join(shotsDir, "f2-entry-1440.png"), fullPage: true });
  console.log("captured shots/f2-entry-1440.png");

  // Guest login against the local real backend + scripted LLM stub.
  await page.getByText("Peanut", { exact: true }).click();
  await page.getByText("Dairy", { exact: true }).click();
  await page.locator("#guest-city").selectOption("Bengaluru");
  await page.locator("#guest-budget").fill("5000");
  await page.getByRole("button", { name: /Start chatting/i }).click();
  await page.waitForURL("**/chat", { timeout: 180000 });
  await page.getByRole("heading", { name: /What are you hungry for/i }).waitFor();
  await settle(page);
  console.log("guest login reached /chat");

  // 1. Search -> restaurant cards.
  await page.getByRole("button", { name: /Something spicy and veg under/i }).click();
  await page.locator(".restaurant-card").first().waitFor({ timeout: 180000 });
  await waitForTurnDone(page);
  console.log(`restaurant cards: ${await page.locator(".restaurant-card").count()}`);
  await scrollMessagesTo(page, ".restaurant-grid");
  await settle(page);
  await page.screenshot({ path: path.join(shotsDir, "f2-restaurants-1440.png"), fullPage: true });

  // 2. Show menu -> dish cards (including a blocked state).
  await page.locator(".restaurant-menu-btn").first().click();
  await page.locator(".dish-card").first().waitFor({ timeout: 180000 });
  await waitForTurnDone(page);
  console.log(`dish cards: ${await page.locator(".dish-card").count()}`);
  console.log(`blocked dish cards: ${await page.locator(".dish-card.is-blocked").count()}`);
  await scrollMessagesTo(page, ".dish-grid");
  await settle(page);
  await page.screenshot({ path: path.join(shotsDir, "f2-menu-1440.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await scrollMessagesTo(page, ".dish-grid");
  await settle(page);
  await page.screenshot({ path: path.join(shotsDir, "f2-menu-390.png"), fullPage: true });
  console.log("captured shots/f2-menu-390.png");
  await page.setViewportSize({ width: 1440, height: 900 });
  await settle(page);

  // 3. Add the first safe dish -> cart + confirmation card.
  const safeAdd = page.locator(".dish-card:not(.is-blocked) .dish-add-btn").first();
  const addLabel = await safeAdd.getAttribute("aria-label");
  const match = (addLabel || "").match(/^Add (.+) \((D\d{4})\) to cart$/);
  if (!match) throw new Error(`Unexpected add button label: ${addLabel}`);
  const [, dishName, dishId] = match;
  await safeAdd.click();
  await page.locator(".confirm-card").first().waitFor({ timeout: 180000 });
  await page.locator(".cart-item").first().waitFor({ timeout: 60000 });
  await waitForTurnDone(page);
  console.log(`added: ${dishName} (${dishId})`);
  console.log(`cart items: ${await page.locator(".cart-item").count()}`);
  console.log(`cart badge: ${await page.locator(".cart-badge").innerText()}`);
  console.log(`confirmation cards: ${await page.locator(".confirm-card").count()}`);
  await scrollMessagesTo(page, ".confirm-card:not(:has(.confirm-resolved))", "center");
  await settle(page);
  await page.screenshot({ path: path.join(shotsDir, "f2-chat-1440.png"), fullPage: true });
  console.log("captured shots/f2-chat-1440.png");

  // 4. Phone viewport of the same live conversation.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => {
    const el = document.querySelector(".messages");
    if (el) el.scrollTop = el.scrollHeight;
  });
  await page.waitForTimeout(250);
  await settle(page);
  await page.screenshot({ path: path.join(shotsDir, "f2-chat-390.png"), fullPage: true });
  console.log("captured shots/f2-chat-390.png");
  await page.setViewportSize({ width: 1440, height: 900 });
  await settle(page);

  // 5. No -> sends literal "no" as a chat message.
  const beforeNo = chatMessages.length;
  await page.locator(".confirm-card:not(:has(.confirm-resolved)) .confirm-no").click();
  await page.waitForFunction(
    () => document.body.innerText.includes("Okay, I won't place that order."),
    null,
    { timeout: 180000 },
  );
  await waitForTurnDone(page);
  const noMessage = chatMessages[beforeNo];
  console.log(`No button sent: ${JSON.stringify(noMessage)}`);
  if (noMessage !== "no") throw new Error(`Expected No button to send "no", got ${noMessage}`);
  console.log(`resolved confirmation cards: ${await page.locator(".confirm-resolved").count()}`);

  // 6. High-value path: add 8 more -> first card warns; yes -> second prompt.
  const beforeHigh = chatMessages.length;
  await page.locator("#composer-input").fill(`Add 8 of ${dishName} (${dishId})`);
  await page.locator("#composer-input").press("Enter");
  await page.waitForFunction(
    () => {
      const cards = Array.from(document.querySelectorAll(".confirm-card"));
      const active = cards.find((card) => !card.querySelector(".confirm-resolved"));
      return Boolean(active && /above ₹2,000/i.test(active.textContent || ""));
    },
    null,
    { timeout: 180000 },
  );
  await waitForTurnDone(page);
  console.log("high-value first card shown");
  await scrollMessagesTo(page, ".confirm-card:not(:has(.confirm-resolved))", "center");
  await settle(page);
  await page.screenshot({ path: path.join(shotsDir, "f2-high-value-first-1440.png"), fullPage: true });

  const beforeYes = chatMessages.length;
  await page.locator(".confirm-card:not(:has(.confirm-resolved)) .confirm-yes").click();
  await page.locator('.confirm-card[data-stage="high_value_ack"]').waitFor({ timeout: 180000 });
  await waitForTurnDone(page);
  const yesMessage = chatMessages[beforeYes];
  console.log(`Yes button sent: ${JSON.stringify(yesMessage)}`);
  if (yesMessage !== "yes") throw new Error(`Expected Yes button to send "yes", got ${yesMessage}`);
  const secondPrompt = await page.locator('.confirm-card[data-stage="high_value_ack"]').innerText();
  console.log(`second prompt: ${secondPrompt.replace(/\s+/g, " ").slice(0, 180)}`);
  await scrollMessagesTo(page, '.confirm-card[data-stage="high_value_ack"]', "center");
  await settle(page);
  await page.screenshot({ path: path.join(shotsDir, "f2-high-value-second-1440.png"), fullPage: true });
  console.log("captured shots/f2-high-value-second-1440.png");

  console.log(`order endpoint requests: ${orderRequests.length}`);

  // 7. Entry page at phone width in a fresh context.
  const mobile = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
  });
  const mobilePage = await mobile.newPage();
  await preparePage(mobilePage);
  await mobilePage.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
  await mobilePage.locator('main[data-hydrated="true"]').waitFor();
  await settle(mobilePage);
  await mobilePage.screenshot({ path: path.join(shotsDir, "f2-entry-390.png"), fullPage: true });
  console.log("captured shots/f2-entry-390.png");

  for (const width of [320, 390]) {
    await mobilePage.setViewportSize({ width, height: 844 });
    const overflow = await mobilePage.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    console.log(`entry horizontal overflow at ${width}px: ${overflow}px`);
  }

  if (orderRequests.length > 0) {
    throw new Error(`UI must not call order endpoints: ${orderRequests.join(", ")}`);
  }
  await desktop.close();
  await mobile.close();
} finally {
  await browser.close();
}

if (consoleErrors.length > 0) {
  console.log("browser errors:");
  for (const error of consoleErrors) console.log(`- ${error}`);
} else {
  console.log("browser errors: none");
}
