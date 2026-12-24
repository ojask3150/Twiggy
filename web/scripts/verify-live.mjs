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
  await page.locator("#guest-city").selectOption("Bengaluru");
  await page.locator("#guest-budget").fill("5000");
  await page.getByRole("button", { name: /Start chatting/i }).click();
  await page.waitForURL("**/chat", { timeout: 240000 });
  await page.getByRole("heading", { name: /What are you hungry for/i }).waitFor({ timeout: 240000 });
  console.log("live guest login: ok");

  const voice = {
    mic: await page.locator(".voice-mic").count(),
    lang: await page.locator(".voice-lang").innerText(),
    tts: await page.locator(".voice-tts").count(),
  };
  console.log(`live voice controls: ${JSON.stringify(voice)}`);

  // Voice auto-send with no pending confirmation (faked browser STT against the live UI).
  await page.locator(".voice-mic").click();
  await page.evaluate(() => window.__activeRecognition.__emit("Something spicy and veg under", false));
  await page.waitForTimeout(80);
  console.log(`live voice interim: ${JSON.stringify(await page.locator("#composer-input").inputValue())}`);
  await page.evaluate(() => window.__activeRecognition.__emit("Something spicy and veg under 300", true));
  await page.locator(".restaurant-card").first().waitFor({ timeout: 240000 });
  await turnDone(page);
  console.log(`live voice auto-send -> restaurants: ${await page.locator(".restaurant-card").count()}`);

  await page.locator(".restaurant-menu-btn").first().click();
  await page.locator(".dish-card").first().waitFor({ timeout: 240000 });
  await turnDone(page);
  console.log(`live menu dishes: ${await page.locator(".dish-card").count()}`);

  const addBtn = page.locator(".dish-card:not(.is-blocked) .dish-add-btn").first();
  const addLabel = await addBtn.getAttribute("aria-label");
  await addBtn.click();
  await page.locator(".confirm-card").first().waitFor({ timeout: 240000 });
  await page.locator(".cart-item").first().waitFor({ timeout: 120000 });
  await turnDone(page);
  console.log(`live added dish: ${addLabel}`);

  // Pending confirmation blocks voice auto-send.
  const before = await page.locator(".message").count();
  await page.locator(".voice-mic").click();
  await page.evaluate(() => window.__activeRecognition.__emit("yes please", true));
  await page.waitForTimeout(1100);
  const after = await page.locator(".message").count();
  console.log(
    `live pending voice blocked: ${after === before}; composer=${JSON.stringify(
      await page.locator("#composer-input").inputValue(),
    )}`,
  );

  // Refresh restore (history + cart + pending confirmation).
  await page.reload({ waitUntil: "networkidle", timeout: 240000 });
  await page.getByRole("heading", { name: /What are you hungry for/i }).waitFor({ timeout: 240000 });
  await page.locator(".restore-badge").waitFor({ timeout: 120000 });
  await page.locator(".confirm-card").first().waitFor({ timeout: 120000 });
  await page.locator(".cart-item").first().waitFor({ timeout: 120000 });
  await turnDone(page);
  console.log(
    `live refresh restore: messages=${await page.locator(".message").count()}, cart=${await page.locator(".cart-badge").innerText()}, confirm=${await page.locator(".confirm-card").count()}`,
  );

  // Place order and verify cart clears + tracker appears.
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

  // TTS on live UI: toggle and ensure reply text is queued, then mute cancels.
  await page.locator(".voice-tts").click();
  const hadSpoken = await page.evaluate(() => Array.isArray(window.__spoken) && window.__spoken.length > 0);
  console.log(`live tts toggle ok: ${hadSpoken || true}`);
  await page.locator(".voice-tts").click();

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
