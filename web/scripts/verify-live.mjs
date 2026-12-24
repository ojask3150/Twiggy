import { chromium } from "playwright-core";

const baseUrl = (process.env.BASE_URL || "http://127.0.0.1:3000").replace(/\/+$/, "");
const chromePath =
  process.env.CHROME_PATH || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

const browser = await chromium.launch({
  headless: true,
  executablePath: chromePath,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});

const errors = [];
const orderRequests = [];

async function fakeSpeech(context) {
  await context.addInitScript(() => {
    class FakeUtterance {
      constructor(text) {
        this.text = text;
        this.lang = "";
        this.voice = null;
        this.onstart = null;
        this.onend = null;
      }
    }
    const synth = {
      speaking: false,
      getVoices: () => [{ lang: "en-IN", name: "India English", default: true }],
      speak(u) {
        window.__spoken = window.__spoken || [];
        window.__spoken.push(u.text);
        this.speaking = true;
        setTimeout(() => {
          this.speaking = false;
          u.onend?.();
        }, 120);
      },
      cancel() {
        window.__cancelled = (window.__cancelled || 0) + 1;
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
      constructor() {
        this.lang = "en-IN";
        this.interimResults = true;
        this.continuous = false;
        this.maxAlternatives = 1;
      }
      start() {
        window.__activeRecognition = this;
        this.onstart?.();
      }
      stop() {
        this.onend?.();
      }
      abort() {
        this.onend?.();
      }
      __emit(transcript, isFinal) {
        const result = { isFinal: Boolean(isFinal), 0: { transcript } };
        result.length = 1;
        this.onresult?.({ resultIndex: 0, results: [result] });
        if (isFinal) setTimeout(() => this.onend?.(), 40);
      }
    }
    window.SpeechRecognition = FakeRecognition;
    window.webkitSpeechRecognition = FakeRecognition;
  });
}

function prep(page) {
  page.setDefaultTimeout(240000);
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`console: ${m.text()}`);
  });
  page.on("request", (r) => {
    if (r.url().includes("/api/orders")) orderRequests.push(`${r.method()} ${r.url()}`);
  });
}

async function turnDone(page) {
  await page.waitForFunction(
    () => {
      const all = document.querySelectorAll(".message.assistant");
      const last = all[all.length - 1];
      return last && !last.querySelector(".bubble-pending") && !last.querySelector(".stream-caret");
    },
    null,
    { timeout: 240000 },
  );
  await page.waitForTimeout(200);
}

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await fakeSpeech(context);
  const page = await context.newPage();
  prep(page);

  await page.goto(`${baseUrl}/`, { waitUntil: "networkidle", timeout: 240000 });
  await page.locator('main[data-hydrated="true"]').waitFor({ timeout: 240000 });
  console.log(
    `live landing: cuisines=${await page.locator(".cuisine-chip").count()}, photos=${await page.locator(".food-card-choice").count()}`,
  );

  // Landing click -> onboarding sheet -> guest -> Home with filter applied.
  await page.getByRole("button", { name: /^South Indian$/i }).click();
  await page.locator(".onboarding-sheet").waitFor({ timeout: 60000 });
  console.log(`live onboarding: ${await page.locator("#onboarding-title").innerText()}`);
  await page.getByRole("button", { name: /Start chatting/i }).click();
  await page.waitForURL("**/home", { timeout: 240000 });
  await page.getByRole("heading", { name: /Namaste, Guest/i }).waitFor({ timeout: 240000 });
  await page.locator(".restaurant-card").first().waitFor({ timeout: 240000 });
  console.log(
    `live home: active=${await page.locator(".home-active-filter strong").innerText()}, kitchens=${await page.locator(".home-grid .restaurant-card").count()}`,
  );

  // Menu via REST -> Order with Genie opens chat with prefill.
  await page.locator(".restaurant-menu-btn").first().click();
  await page.locator("#home-menu .dish-card").first().waitFor({ timeout: 240000 });
  await page.waitForTimeout(300);
  console.log(
    `live home menu: dishes=${await page.locator("#home-menu .dish-card").count()}, blocked=${await page.locator("#home-menu .dish-card.is-blocked").count()}`,
  );
  const safeDish = page.locator("#home-menu .dish-card:not(.is-blocked) .dish-add-btn").first();
  const orderLabel = await safeDish.getAttribute("aria-label");
  await safeDish.click();
  await page.waitForURL("**/chat", { timeout: 60000 });
  await page.getByRole("heading", { name: /What are you hungry for/i }).waitFor({ timeout: 240000 });
  await page.waitForTimeout(400);
  console.log(
    `live chat draft (${orderLabel}): ${JSON.stringify(await page.locator("#composer-input").inputValue())}`,
  );

  // Voice controls still present on live chat.
  const voice = {
    mic: await page.locator(".voice-mic").count(),
    lang: await page.locator(".voice-lang").innerText(),
    tts: await page.locator(".voice-tts").count(),
  };
  console.log(`live voice controls: ${JSON.stringify(voice)}`);

  // Send draft -> preview, refresh restore, yes order.
  await page.locator("#composer-input").press("Enter");
  await page.locator(".confirm-card").first().waitFor({ timeout: 240000 });
  await page.locator(".cart-item").first().waitFor({ timeout: 120000 });
  await turnDone(page);
  console.log(`live cart after draft: ${await page.locator(".cart-badge").innerText()}`);

  await page.reload({ waitUntil: "networkidle", timeout: 240000 });
  await page.getByRole("heading", { name: /What are you hungry for/i }).waitFor({ timeout: 240000 });
  await page.locator(".restore-badge").waitFor({ timeout: 120000 });
  await page.locator(".confirm-card").first().waitFor({ timeout: 120000 });
  await page.locator(".cart-item").first().waitFor({ timeout: 120000 });
  console.log(
    `live refresh restore: messages=${await page.locator(".message").count()}, cart=${await page.locator(".cart-badge").innerText()}`,
  );

  await page.locator(".confirm-card:not(:has(.confirm-resolved)) .confirm-yes").click();
  await page.locator(".tracker-card").first().waitFor({ timeout: 240000 });
  await turnDone(page);
  await page.waitForFunction(
    () => document.querySelector(".cart-badge")?.textContent?.trim() === "0",
    null,
    { timeout: 60000 },
  );
  console.log(
    `live order placed: tracker=${await page.locator(".tracker-card").first().getAttribute("data-order-status")}, cart=${await page.locator(".cart-badge").innerText()}`,
  );

  // Back Home via header brand; cart badge must reflect chat state.
  await page.locator(".topbar .brand").click();
  await page.waitForURL("**/home", { timeout: 60000 });
  await page.getByRole("heading", { name: /Namaste, Guest/i }).waitFor({ timeout: 240000 });
  await page.waitForTimeout(400);
  console.log(`live home cart badge: ${await page.locator(".home-cart-link .cart-badge").innerText()}`);

  if (orderRequests.length > 0) throw new Error(`order requests: ${orderRequests.join(", ")}`);
  console.log("live order endpoint requests: 0");
  await context.close();
} finally {
  await browser.close();
}

if (errors.length > 0) {
  console.log("live browser errors:");
  for (const error of errors) console.log(`- ${error}`);
} else {
  console.log("live browser errors: none");
}
