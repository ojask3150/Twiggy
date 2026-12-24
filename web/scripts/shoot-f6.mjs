import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const shotsDir = path.join(root, "shots");
const fixturesDir = path.join(root, "fixtures");
const baseUrl = (process.env.BASE_URL || "http://127.0.0.1:3000").replace(/\/+$/, "");
const chromePath =
  process.env.CHROME_PATH || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

await mkdir(shotsDir, { recursive: true });

const fixture = async (name) =>
  JSON.parse(await readFile(path.join(fixturesDir, name), "utf8"));

const normalOrder = await fixture("trace-normal-order.json");
const allergenBlock = await fixture("trace-allergen-block.json");

function toSse(events) {
  return events
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join("");
}

function appendDeliveryEvents(events) {
  const maxSeq = Math.max(...events.map((event) => event.seq || 0));
  const placed = events.find((event) => event.type === "order_update");
  const timeline = [...(placed.timeline || [])];
  const baseTs = Date.parse(placed.ts);
  const steps = [
    { status: "ACCEPTED", cancellable: true, eta: placed.eta_minutes - 2 },
    { status: "PREPARING", cancellable: false, eta: placed.eta_minutes - 6 },
    { status: "OUT_FOR_DELIVERY", cancellable: false, eta: 4 },
    { status: "DELIVERED", cancellable: false, eta: 0 },
  ];
  const extra = [];
  let previous = placed.status;
  steps.forEach((step, index) => {
    const ts = new Date(baseTs + (index + 1) * 1200).toISOString();
    timeline.push({ status: step.status, at: ts });
    extra.push({
      ...placed,
      type: "order_update",
      seq: maxSeq + 1 + index,
      ts,
      status: step.status,
      previous_status: previous,
      eta_remaining_minutes: step.eta,
      cancellable: step.cancellable,
      timeline: timeline.map((entry) => ({ ...entry })),
    });
    previous = step.status;
  });
  return [...events, ...extra];
}

const browser = await chromium.launch({
  headless: true,
  executablePath: chromePath,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});

const consoleErrors = [];
const orderRequests = [];

function prep(page) {
  page.setDefaultTimeout(180000);
  page.on("pageerror", (error) => consoleErrors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(`console: ${message.text()}`);
  });
  page.on("request", (request) => {
    const url = request.url();
    if (url.includes("/api/orders")) orderRequests.push(`${request.method()} ${url}`);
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

async function installFakeSpeech(context) {
  await context.addInitScript(() => {
    class FakeUtterance {
      constructor(text) {
        this.text = text;
        this.lang = "";
      }
    }
    const synth = {
      speaking: false,
      getVoices: () => [{ lang: "en-IN", name: "India English", default: true }],
      speak(u) {
        this.speaking = true;
        setTimeout(() => {
          this.speaking = false;
          u.onend?.();
        }, 100);
      },
      cancel() {
        this.speaking = false;
      },
      addEventListener() {},
      removeEventListener() {},
    };
    try {
      Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
    } catch {}
    window.SpeechSynthesisUtterance = FakeUtterance;
    class FakeRecognition {
      start() {
        this.onstart?.();
      }
      stop() {
        this.onend?.();
      }
      abort() {
        this.onend?.();
      }
    }
    window.SpeechRecognition = FakeRecognition;
    window.webkitSpeechRecognition = FakeRecognition;
  });
}

try {
  // A) Landing with demo section + link to how-it-works
  const landingContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const landing = await landingContext.newPage();
  prep(landing);
  await landing.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
  await landing.locator('main[data-hydrated="true"]').waitFor();
  await settle(landing);
  console.log(`landing demo section: ${await landing.locator(".demo-section").count()}`);
  console.log(`landing demo state: ${await landing.locator(".phone-frame").getAttribute("data-demo-state")}`);
  console.log(`landing how link: ${await landing.locator(".landing-how-link").getAttribute("href")}`);
  console.log(`landing how link visible: ${await landing.locator(".landing-how-link").isVisible()}`);
  await landing.screenshot({ path: path.join(shotsDir, "f6-landing-1440.png"), fullPage: true });
  console.log("captured shots/f6-landing-1440.png");
  await landing.setViewportSize({ width: 390, height: 844 });
  await settle(landing);
  await landing.screenshot({ path: path.join(shotsDir, "f6-landing-390.png"), fullPage: true });
  console.log("captured shots/f6-landing-390.png");
  const landingOverflow = await overflowAt(landing, [320, 390, 768, 1440]);
  console.log(`landing overflow: ${JSON.stringify(landingOverflow)}`);
  await landingContext.close();

  // B) /how-it-works graph + replay + safety + demo
  const howContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const how = await howContext.newPage();
  prep(how);
  await how.goto(`${baseUrl}/how-it-works`, { waitUntil: "networkidle" });
  await how.locator('main.how-main').waitFor();
  await settle(how);
  console.log(`graph nodes: ${await how.locator(".genie-node").count()}`);
  console.log(`graph legend cards: ${await how.locator(".graph-node-card").count()}`);
  console.log(`safety layer cards: ${await how.locator(".safety-layer-card").count()}`);
  console.log(`replay fixtures: ${await how.locator(".replay-fixture-btn").count()}`);
  console.log(`how demo state: ${await how.locator(".phone-frame").getAttribute("data-demo-state")}`);
  const progressBefore = await how.locator(".replay-progress").innerText();
  await how.getByRole("button", { name: /^Play$/ }).click();
  await how.waitForTimeout(1600);
  const progressPlaying = await how.locator(".replay-progress").innerText();
  await how.getByRole("button", { name: /^Pause$/ }).click().catch(() => {});
  console.log(`replay progress: ${progressBefore} -> ${progressPlaying}`);
  console.log(`replay active node: ${await how.locator(".genie-node.is-active").getAttribute("data-node")}`);

  await how.getByRole("button", { name: /Allergen block/i }).click();
  for (let i = 0; i < 8; i += 1) {
    await how.getByRole("button", { name: /^Step$/ }).click();
    if ((await how.locator(".replay-error-code").count()) > 0) break;
  }
  console.log(`replay allergen error: ${await how.locator(".replay-error-code").innerText()}`);
  console.log(`replay active node on block: ${await how.locator(".genie-node.is-active").getAttribute("data-node")}`);
  await settle(how);
  await how.screenshot({ path: path.join(shotsDir, "f6-how-1440.png"), fullPage: true });
  console.log("captured shots/f6-how-1440.png");

  await how.locator(".effects-toggle-top").click();
  await how.waitForTimeout(120);
  console.log(`replay play disabled under reduced: ${await how.getByRole("button", { name: /^Play$/ }).isDisabled()}`);
  console.log(`how demo state under reduced: ${await how.locator(".phone-frame").getAttribute("data-demo-state")}`);
  await how.locator(".effects-toggle-top").click();

  await how.setViewportSize({ width: 390, height: 844 });
  await settle(how);
  await how.screenshot({ path: path.join(shotsDir, "f6-how-390.png"), fullPage: true });
  console.log("captured shots/f6-how-390.png");
  const howOverflow = await overflowAt(how, [320, 390, 768, 1440]);
  console.log(`how-it-works overflow: ${JSON.stringify(howOverflow)}`);
  await howContext.close();

  // C) Live chat shell driven by recorded SSE fixtures (no LLM calls)
  const chatContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await installFakeSpeech(chatContext);
  const chat = await chatContext.newPage();
  prep(chat);
  await chat.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
  await chat.locator('main[data-hydrated="true"]').waitFor();
  await chat.getByRole("button", { name: /Continue as guest/i }).click();
  await chat.locator(".onboarding-sheet").waitFor();
  await chat.locator("#guest-city").selectOption("Bengaluru");
  await chat.locator("#guest-budget").fill("5000");
  await chat.getByRole("button", { name: /Start chatting/i }).click();
  await chat.waitForURL("**/home", { timeout: 180000 });
  await chat.goto(`${baseUrl}/chat`, { waitUntil: "networkidle" });
  await chat.getByRole("heading", { name: /What are you hungry for/i }).waitFor();
  await settle(chat);

  let requestIndex = 0;
  await chat.route("**/api/agent/chat", async (route) => {
    const turnEvents = requestIndex === 0 ? normalOrder.turns[0].events : appendDeliveryEvents(normalOrder.turns[1].events);
    requestIndex += 1;
    await route.fulfill({
      status: 200,
      headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
      body: toSse(turnEvents),
    });
  });

  console.log(`chat voice orb: ${await chat.locator(".voice-orb").count()}`);
  console.log(`chat quick replies initial: ${JSON.stringify(await chat.locator(".quick-reply").allInnerTexts())}`);
  console.log(`chat header how link: ${await chat.locator('.topbar a[href="/how-it-works"]').count()}`);

  await chat.locator("#composer-input").fill("Something spicy and veg under 300");
  await chat.locator("#composer-input").press("Enter");
  await chat.locator(".confirm-card").first().waitFor({ timeout: 60000 });
  await settle(chat);
  console.log(`chat quick replies confirm: ${JSON.stringify(await chat.locator(".quick-reply").allInnerTexts())}`);
  console.log(`chat live graph visited: ${await chat.locator(".mini-graph-node.is-visited").count()}`);
  console.log(`chat live graph active: ${await chat.locator(".mini-graph-node.is-active").innerText()}`);
  await chat.screenshot({ path: path.join(shotsDir, "f6-chat-confirm-1440.png"), fullPage: true });
  console.log("captured shots/f6-chat-confirm-1440.png");

  await chat.locator(".confirm-yes").click();
  await chat.locator('.tracker-card[data-order-status="DELIVERED"]').waitFor({ timeout: 60000 });
  await settle(chat);
  console.log(`tracker status: ${await chat.locator(".tracker-card").getAttribute("data-order-status")}`);
  console.log(`tracker route marker: ${await chat.locator(".tracker-route-marker").getAttribute("style")}`);
  console.log(`tracker confetti pieces: ${await chat.locator(".tracker-confetti-piece").count()}`);
  console.log(`tracker eta text: ${await chat.locator(".tracker-route-eta").textContent()}`);
  console.log(`chat quick replies delivered: ${JSON.stringify(await chat.locator(".quick-reply").allInnerTexts())}`);
  await chat.locator(".tracker-card").evaluate((el) => el.scrollIntoView({ block: "start" }));
  await settle(chat);
  await chat.locator(".tracker-card").screenshot({ path: path.join(shotsDir, "f6-tracker-card.png") });
  console.log("captured shots/f6-tracker-card.png");
  await chat.screenshot({ path: path.join(shotsDir, "f6-chat-delivered-1440.png"), fullPage: true });
  console.log("captured shots/f6-chat-delivered-1440.png");

  await chat.setViewportSize({ width: 390, height: 844 });
  await settle(chat);
  await chat.screenshot({ path: path.join(shotsDir, "f6-chat-delivered-390.png"), fullPage: true });
  console.log("captured shots/f6-chat-delivered-390.png");
  await chat.setViewportSize({ width: 1440, height: 900 });
  await settle(chat);

  // Safety toast + log from the recorded allergen block trace (new chat).
  await chat.locator(".topbar button", { hasText: "New chat" }).click();
  await chat.locator(".confirm-card").waitFor({ state: "detached" }).catch(() => {});
  await settle(chat);
  requestIndex = 0;
  await chat.unroute("**/api/agent/chat");
  await chat.route("**/api/agent/chat", async (route) => {
    requestIndex += 1;
    await route.fulfill({
      status: 200,
      headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
      body: toSse(allergenBlock.turns[0].events),
    });
  });
  await chat.locator("#composer-input").fill("Add Prawn Curry (Regular) (D0357)");
  await chat.locator("#composer-input").press("Enter");
  await chat.locator(".safety-toast").waitFor({ timeout: 60000 });
  await settle(chat);
  console.log(`safety toast title: ${await chat.locator(".safety-toast strong").innerText()}`);
  console.log(`safety log items: ${await chat.locator(".safety-log-item").count()}`);
  console.log(`safety log text: ${(await chat.locator(".safety-log-item").first().innerText()).replace(/\s+/g, " ")}`);
  await chat.screenshot({ path: path.join(shotsDir, "f6-chat-safety-1440.png"), fullPage: true });
  console.log("captured shots/f6-chat-safety-1440.png");
  await chat.setViewportSize({ width: 390, height: 844 });
  await settle(chat);
  await chat.screenshot({ path: path.join(shotsDir, "f6-chat-safety-390.png"), fullPage: false });
  console.log("captured shots/f6-chat-safety-390.png");
  await chat.setViewportSize({ width: 1440, height: 900 });

  // Voice orb listening state
  await chat.getByRole("button", { name: /Start voice input/i }).click();
  await chat.waitForTimeout(150);
  console.log(`voice orb listening: ${await chat.locator(".voice-orb-btn.is-listening").count()}`);
  await chat.screenshot({ path: path.join(shotsDir, "f6-chat-voice-1440.png"), fullPage: false });
  console.log("captured shots/f6-chat-voice-1440.png");

  console.log(`order endpoint requests: ${orderRequests.length}`);
  if (orderRequests.length > 0) throw new Error(`UI called orders endpoints: ${orderRequests.join(", ")}`);
  await chatContext.close();
} finally {
  await browser.close();
}

console.log(
  consoleErrors.length ? `browser errors:\n- ${consoleErrors.join("\n- ")}` : "browser errors: none",
);
