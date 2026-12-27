import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const shotsDir = path.join(root, "shots", "chat-layout");
const fixturesDir = path.join(root, "fixtures");
const baseUrl = (process.env.BASE_URL || "http://127.0.0.1:3100").replace(/\/+$/, "");
const chromePath =
  process.env.CHROME_PATH || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

const normalOrder = JSON.parse(
  await readFile(path.join(fixturesDir, "trace-normal-order.json"), "utf8"),
);
await mkdir(shotsDir, { recursive: true });

function toSse(events) {
  return events
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join("");
}

const profile = {
  id: 1,
  email: null,
  name: null,
  diet: "veg",
  allergens: [],
  city: "Bengaluru",
  budget: 5000,
  address: "Bengaluru default address",
  lat: null,
  lng: null,
};

const emptyCart = {
  items: [],
  total: 0,
  restaurant: null,
  violations: [],
  empty: true,
  over_budget: false,
  budget: 5000,
  address: "Bengaluru default address",
};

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
        }, 80);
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

async function newChatPage(browser, width, height, scenario) {
  const context = await browser.newContext({ viewport: { width, height } });
  await installFakeSpeech(context);
  await context.addInitScript(() => {
    window.localStorage.setItem(
      "twiggy.auth.v1",
      JSON.stringify({ token: "fixture-token", sessionId: "fixture-session" }),
    );
  });
  const page = await context.newPage();
  page.setDefaultTimeout(60000);
  const errors = [];
  const orderCalls = [];
  const chatCalls = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`);
  });
  page.on("request", (request) => {
    const url = request.url();
    if (url.includes("/api/orders")) orderCalls.push(`${request.method()} ${url}`);
    if (url.includes("/api/agent/chat")) chatCalls.push(`${request.method()} ${url}`);
  });

  let chatTurn = 0;
  const searchEvents = [
    ...normalOrder.turns[0].events.slice(0, 7),
    normalOrder.turns[0].events[normalOrder.turns[0].events.length - 1],
  ];
  const errorEvents = [
    {
      type: "error",
      seq: 1,
      ts: "2026-12-24T10:06:00.000Z",
      code: "provider_quota_exhausted",
      message: "Genie is resting, daily limit reached",
      hint: "Please try again tomorrow.",
    },
    {
      type: "token",
      message_id: "msg_error",
      delta: "",
      done: true,
      seq: 2,
      ts: "2026-12-24T10:06:00.100Z",
    },
  ];

  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const pathname = url.pathname;
    if (pathname === "/api/profile") return route.fulfill({ json: profile });
    if (pathname === "/api/cart") return route.fulfill({ json: emptyCart });
    if (pathname.startsWith("/api/agent/sessions/")) {
      if (route.request().method() === "DELETE") return route.fulfill({ status: 204 });
      return route.fulfill({
        json: {
          session_id: "fixture-session",
          cart: null,
          pending_preview: null,
          history: [],
          last_order_id: null,
          last_event_seq: 0,
        },
      });
    }
    if (pathname === "/api/agent/stream") {
      return route.fulfill({
        status: 200,
        headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
        body: "",
      });
    }
    if (pathname === "/api/agent/chat") {
      chatTurn += 1;
      let events;
      if (scenario === "error") {
        events = errorEvents;
      } else if (scenario === "search") {
        events = searchEvents;
      } else if (chatTurn === 1) {
        events = normalOrder.turns[0].events;
      } else {
        events = normalOrder.turns[1].events;
      }
      return route.fulfill({
        status: 200,
        headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
        body: toSse(events),
      });
    }
    return route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND", message: "mocked" } } });
  });

  await page.goto(`${baseUrl}/chat`, { waitUntil: "networkidle" });
  await page.locator(".chat-panel").waitFor();
  await page.evaluate(() => document.fonts.ready);
  return { context, page, errors, orderCalls, chatCalls };
}

async function waitImages(page) {
  await page.waitForFunction(
    () => Array.from(document.images).every((img) => img.complete),
    null,
    { timeout: 10000 },
  ).catch(() => {});
  await page.waitForTimeout(120);
}

async function waitTurnDone(page) {
  await page.waitForFunction(
    () => {
      const assistants = document.querySelectorAll(".message.assistant");
      const last = assistants[assistants.length - 1];
      if (!last) return false;
      return !last.querySelector(".bubble-pending") && !last.querySelector(".stream-caret");
    },
    null,
    { timeout: 30000 },
  );
  await page.waitForTimeout(150);
}

async function send(page, text) {
  await page.locator("#composer-input").fill(text);
  await page.locator("#composer-input").press("Enter");
}

async function collectMetrics(page, scenario) {
  return page.evaluate((scenarioName) => {
    const rect = (selector) => {
      const el = document.querySelector(selector);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width), height: Math.round(r.height) };
    };
    const overflow = (selector) => {
      const el = document.querySelector(selector);
      return el ? { clientHeight: el.clientHeight, scrollHeight: el.scrollHeight, clientWidth: el.clientWidth, scrollWidth: el.scrollWidth } : null;
    };
    const messages = document.querySelector(".messages");
    const confirm = document.querySelector(".confirm-card");
    const confirmRect = confirm?.getBoundingClientRect();
    const messagesRect = messages?.getBoundingClientRect();
    const side = document.querySelector(".side-stack");
    const sideStyle = side ? getComputedStyle(side) : null;
    return {
      scenario: scenarioName,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      documentOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      topbar: rect(".topbar"),
      chatPanel: rect(".chat-panel"),
      chatHeadCompact: document.querySelector(".chat-head")?.classList.contains("is-compact") ?? false,
      messages: rect(".messages"),
      messagesOverflow: overflow(".messages"),
      composerWrap: rect(".composer-wrap"),
      composer: rect(".composer"),
      quickReplies: document.querySelectorAll(".quick-reply").length,
      quickRepliesVisible: Boolean(document.querySelector(".quick-replies")),
      voiceControlsInsideComposer: document.querySelectorAll(".composer .voice-controls .voice-btn").length,
      composerHintText: document.querySelector(".composer-hint")?.textContent?.trim() || null,
      sidePanel: rect(".side-stack"),
      sideVisible: sideStyle ? sideStyle.visibility : null,
      sideOpen: side?.classList.contains("is-open") ?? false,
      carouselCount: document.querySelectorAll(".card-carousel").length,
      carouselArrows: document.querySelectorAll(".carousel-arrow").length,
      carouselDots: document.querySelectorAll(".carousel-dot").length,
      restaurantCardOverflow: overflow(".carousel-slide-restaurant .restaurant-card"),
      dishCardOverflow: overflow(".carousel-slide-dish .dish-card"),
      confirmCard: rect(".confirm-card"),
      confirmCardOverflow: confirm ? { clientHeight: confirm.clientHeight, scrollHeight: confirm.scrollHeight } : null,
      confirmFullyVisible: Boolean(confirmRect && messagesRect && confirmRect.top >= messagesRect.top - 1 && confirmRect.bottom <= messagesRect.bottom + 1),
      errorBubble: rect(".bubble-error"),
      trackerCard: rect(".tracker-card"),
    };
  }, scenario);
}

const viewports = [
  { width: 1920, height: 1080 },
  { width: 1366, height: 768 },
  { width: 390, height: 844 },
];
const scenarios = ["search", "confirm", "error", "placed"];

const browser = await chromium.launch({
  headless: true,
  executablePath: chromePath,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});

const report = [];
try {
  for (const viewport of viewports) {
    for (const scenario of scenarios) {
      const { context, page, errors, orderCalls, chatCalls } = await newChatPage(
        browser,
        viewport.width,
        viewport.height,
        scenario,
      );
      if (scenario === "search") {
        await send(page, "Something spicy and veg under 300");
        await page.locator(".restaurant-card").first().waitFor();
        await page.locator(".dish-card").first().waitFor();
        await waitTurnDone(page);
        await page.locator(".shelf-section").first().evaluate((el) => {
          const messages = el.closest(".messages");
          if (messages) messages.scrollTop = el.offsetTop - 8;
        });
        await waitImages(page);
        await page.screenshot({ path: path.join(shotsDir, `${viewport.width}x${viewport.height}-search-results.png`) });
        const metrics = await collectMetrics(page, scenario);
        // Also verify the dish carousel by scrolling to the menu shelf.
        await page.locator(".shelf-section").last().evaluate((el) => {
          const messages = el.closest(".messages");
          if (messages) messages.scrollTop = el.offsetTop - 8;
        });
        await waitImages(page);
        await page.screenshot({ path: path.join(shotsDir, `${viewport.width}x${viewport.height}-search-dishes.png`) });
        // Drawer check below 1280px.
        if (viewport.width < 1280) {
          await page.locator(".cart-btn").click();
          await page.locator(".side-stack.is-open").waitFor();
          await page.waitForTimeout(250);
          await page.screenshot({ path: path.join(shotsDir, `${viewport.width}x${viewport.height}-cart-drawer.png`) });
          metrics.drawerOpened = await page.locator(".side-stack.is-open").isVisible();
          metrics.drawerWidth = Math.round((await page.locator(".side-stack").boundingBox())?.width ?? 0);
          await page.locator(".side-drawer-close").click();
          await page.waitForTimeout(80);
          metrics.drawerClosed = !(await page.locator(".side-stack").evaluate((el) => el.classList.contains("is-open")));
        }
        report.push({ ...metrics, errors, orderCalls, chatCalls });
      } else if (scenario === "confirm") {
        await send(page, "Something spicy and veg under 300");
        await page.locator(".confirm-card").first().waitFor();
        await waitTurnDone(page);
        await page.locator(".confirm-card").evaluate((el) => el.scrollIntoView({ block: "nearest" }));
        await page.waitForTimeout(100);
        await page.screenshot({ path: path.join(shotsDir, `${viewport.width}x${viewport.height}-confirmation.png`) });
        report.push({ ...(await collectMetrics(page, scenario)), errors, orderCalls, chatCalls });
      } else if (scenario === "error") {
        await send(page, "Something spicy under 300");
        await page.locator(".bubble-error").waitFor();
        await waitTurnDone(page);
        await page.screenshot({ path: path.join(shotsDir, `${viewport.width}x${viewport.height}-error.png`) });
        report.push({ ...(await collectMetrics(page, scenario)), errors, orderCalls, chatCalls });
      } else {
        await send(page, "Something spicy and veg under 300");
        await page.locator(".confirm-card").first().waitFor();
        await waitTurnDone(page);
        await page.locator(".confirm-yes").click();
        await page.locator('.tracker-card[data-order-status="PLACED"]').waitFor();
        await waitTurnDone(page);
        await page.locator(".tracker-card").evaluate((el) => el.scrollIntoView({ block: "start" }));
        await waitImages(page);
        await page.waitForTimeout(100);
        await page.screenshot({ path: path.join(shotsDir, `${viewport.width}x${viewport.height}-placed.png`) });
        report.push({ ...(await collectMetrics(page, scenario)), errors, orderCalls, chatCalls });
      }
      await context.close();
    }
  }
} finally {
  await browser.close();
}

console.log(JSON.stringify(report, null, 2));
