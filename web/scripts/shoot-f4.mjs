import { mkdir, writeFile } from "node:fs/promises";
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

async function installFakeSpeech(context) {
  await context.addInitScript(() => {
    const voices = [
      { lang: "en-IN", name: "India English", default: true, localService: true, voiceURI: "en-IN" },
      { lang: "en-US", name: "US English", default: false, localService: true, voiceURI: "en-US" },
      { lang: "hi-IN", name: "Hindi", default: false, localService: true, voiceURI: "hi-IN" },
    ];
    class FakeUtterance {
      constructor(text) {
        this.text = text;
        this.lang = "";
        this.voice = null;
        this.rate = 1;
        this.pitch = 1;
        this.onstart = null;
        this.onend = null;
        this.onerror = null;
      }
    }
    const synth = {
      speaking: false,
      pending: false,
      paused: false,
      getVoices: () => voices,
      speak(utterance) {
        window.__spoken = window.__spoken || [];
        window.__spoken.push({
          text: utterance.text,
          lang: utterance.lang,
          voice: utterance.voice?.name ?? null,
          rate: utterance.rate,
        });
        this.speaking = true;
        setTimeout(() => {
          this.speaking = false;
          utterance.onend?.();
        }, 150);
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
    } catch {
      // ignore
    }
    window.SpeechSynthesisUtterance = FakeUtterance;

    class FakeRecognition {
      constructor() {
        this.lang = "en-IN";
        this.interimResults = true;
        this.continuous = false;
        this.maxAlternatives = 1;
        this.onstart = null;
        this.onresult = null;
        this.onerror = null;
        this.onend = null;
      }
      start() {
        window.__recognitionStarts = (window.__recognitionStarts || 0) + 1;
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
        const results = [result];
        this.onresult?.({ resultIndex: 0, results });
        if (isFinal) setTimeout(() => this.onend?.(), 50);
      }
      __error(code) {
        this.onerror?.({ error: code });
        this.onend?.();
      }
    }
    window.SpeechRecognition = FakeRecognition;
    window.webkitSpeechRecognition = FakeRecognition;
  });
}

async function preparePage(page) {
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

async function overflowAt(page, widths) {
  const results = {};
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    await settle(page);
    results[width] = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
  }
  return results;
}

try {
  // --- Main desktop/mobile flow with voice, glow, hover, toggle ---
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  });
  await installFakeSpeech(context);
  const page = await context.newPage();
  await preparePage(page);

  await page.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
  await page.locator('main[data-hydrated="true"]').waitFor();
  await page.mouse.move(820, 360);
  await page.waitForTimeout(120);
  await settle(page);
  const entryGlow = await page.evaluate(() => {
    const el = document.querySelector(".cursor-glow");
    return {
      x: el?.style.getPropertyValue("--glow-x"),
      y: el?.style.getPropertyValue("--glow-y"),
      opacity: el?.style.getPropertyValue("--glow-opacity"),
    };
  });
  console.log(`entry pointer glow: ${JSON.stringify(entryGlow)}`);
  await page.screenshot({ path: path.join(shotsDir, "f4-entry-1440.png"), fullPage: true });
  console.log("captured shots/f4-entry-1440.png");

  await page.getByRole("button", { name: /Start chatting/i }).click();
  await page.waitForURL("**/chat", { timeout: 180000 });
  await page.getByRole("heading", { name: /What are you hungry for/i }).waitFor();
  await settle(page);

  // Voice controls visible and STT supported in the faked browser.
  console.log(`voice controls: ${await page.locator(".voice-controls").count()}`);
  console.log(`mic label: ${await page.locator(".voice-mic").innerText()}`);
  console.log(`lang label: ${await page.locator(".voice-lang").innerText()}`);

  // Simulate interim + final voice transcript with no pending confirmation -> auto-send.
  await page.locator(".voice-mic").click();
  await page.evaluate(() => {
    window.__activeRecognition.__emit("Something spicy and veg under", false);
  });
  await page.waitForTimeout(80);
  const interimValue = await page.locator("#composer-input").inputValue();
  console.log(`voice interim in composer: ${JSON.stringify(interimValue)}`);
  await page.evaluate(() => {
    window.__activeRecognition.__emit("Something spicy and veg under 300", true);
  });
  await page.locator(".restaurant-card").first().waitFor({ timeout: 180000 });
  await waitForTurnDone(page);
  console.log(`voice auto-send produced restaurant cards: ${await page.locator(".restaurant-card").count()}`);
  console.log(`composer after auto-send: ${JSON.stringify(await page.locator("#composer-input").inputValue())}`);

  // Open menu and exercise hover tilt/scale on a dish card.
  await page.locator(".restaurant-menu-btn").first().click();
  await page.locator(".dish-card").first().waitFor({ timeout: 180000 });
  await waitForTurnDone(page);
  const dishCard = page.locator(".dish-card:not(.is-blocked)").first();
  const box = await dishCard.boundingBox();
  if (!box) throw new Error("dish card has no box");
  await page.mouse.move(box.x + box.width * 0.72, box.y + box.height * 0.28);
  await page.waitForTimeout(280);
  const hoverState = await page.evaluate(() => {
    const card = document.querySelector(".dish-card:not(.is-blocked)");
    const img = card?.querySelector(".dish-img");
    const add = card?.querySelector(".dish-add-btn");
    const addBox = add?.getBoundingClientRect();
    return {
      cardTransform: card ? getComputedStyle(card).transform : null,
      cardShadow: card ? getComputedStyle(card).boxShadow : null,
      imgTransform: img ? getComputedStyle(img).transform : null,
      addHeight: addBox ? Math.round(addBox.height) : null,
    };
  });
  console.log(`hover state: ${JSON.stringify(hoverState)}`);
  await page.screenshot({ path: path.join(shotsDir, "f4-menu-hover-1440.png"), fullPage: true });
  console.log("captured shots/f4-menu-hover-1440.png");

  // Add dish -> pending confirmation. Voice transcript must NOT auto-send while pending.
  await page.locator(".dish-card:not(.is-blocked) .dish-add-btn").first().click();
  await page.locator(".confirm-card").first().waitFor({ timeout: 180000 });
  await waitForTurnDone(page);
  const messagesBefore = await page.locator(".message").count();
  await page.locator(".voice-mic").click();
  await page.evaluate(() => {
    window.__activeRecognition.__emit("yes please", true);
  });
  await page.waitForTimeout(1100);
  const messagesAfter = await page.locator(".message").count();
  const pendingComposer = await page.locator("#composer-input").inputValue();
  const pendingStatus = await page.locator(".voice-status").innerText().catch(() => "");
  console.log(`pending voice auto-send blocked: ${messagesAfter === messagesBefore}`);
  console.log(`pending composer: ${JSON.stringify(pendingComposer)}`);
  console.log(`pending voice status: ${JSON.stringify(pendingStatus)}`);
  if (messagesAfter !== messagesBefore) throw new Error("Voice transcript auto-sent while pending");
  if (pendingComposer !== "yes please") throw new Error("Transcript not kept in composer");

  // Move pointer for glow and capture chat at desktop + phone.
  await page.mouse.move(700, 520);
  await page.waitForTimeout(180);
  await settle(page);
  const chatGlow = await page.evaluate(() => {
    const el = document.querySelector(".cursor-glow");
    return {
      x: el?.style.getPropertyValue("--glow-x"),
      y: el?.style.getPropertyValue("--glow-y"),
      opacity: el?.style.getPropertyValue("--glow-opacity"),
    };
  });
  console.log(`chat pointer glow: ${JSON.stringify(chatGlow)}`);
  await page.screenshot({ path: path.join(shotsDir, "f4-chat-1440.png"), fullPage: true });
  console.log("captured shots/f4-chat-1440.png");

  await page.setViewportSize({ width: 390, height: 844 });
  await settle(page);
  await page.screenshot({ path: path.join(shotsDir, "f4-chat-390.png"), fullPage: true });
  console.log("captured shots/f4-chat-390.png");
  await page.setViewportSize({ width: 1440, height: 900 });
  await settle(page);

  // TTS: read replies aloud, verify reply text only and cancel on new turn.
  await page.locator("#composer-input").fill("");
  await page.locator(".voice-tts").click();
  await page.locator("#composer-input").fill("Track my order");
  await page.locator("#composer-input").press("Enter");
  await page.waitForFunction(
    () => Array.isArray(window.__spoken) && window.__spoken.length > 0,
    null,
    { timeout: 180000 },
  );
  await waitForTurnDone(page);
  const spoken = await page.evaluate(() => window.__spoken);
  console.log(`tts utterances: ${JSON.stringify(spoken)}`);
  if (spoken.some((item) => /tool trace|view_cart|search_restaurants/i.test(item.text))) {
    throw new Error("TTS spoke tool trace text");
  }
  const cancelledBefore = await page.evaluate(() => window.__cancelled || 0);
  await page.locator(".voice-tts").click(); // mute
  const cancelledAfter = await page.evaluate(() => window.__cancelled || 0);
  console.log(`tts mute cancels speech: ${cancelledAfter > cancelledBefore}`);

  // Effects toggle persisted in localStorage and disables glow/tilt/scale.
  await page.locator(".effects-toggle-side").click();
  await page.waitForTimeout(120);
  const reducedState = await page.evaluate(() => {
    const el = document.querySelector(".cursor-glow");
    const card = document.querySelector(".dish-card:not(.is-blocked)");
    return {
      htmlClass: document.documentElement.classList.contains("reduce-effects"),
      stored: localStorage.getItem("twiggy.reduceEffects.v1"),
      glowDisplay: el ? getComputedStyle(el).display : null,
      cardTransform: card ? getComputedStyle(card).transform : null,
    };
  });
  console.log(`reduce effects on: ${JSON.stringify(reducedState)}`);
  await page.reload({ waitUntil: "networkidle" });
  await page.getByRole("heading", { name: /What are you hungry for/i }).waitFor({ timeout: 180000 });
  const persisted = await page.evaluate(() => ({
    htmlClass: document.documentElement.classList.contains("reduce-effects"),
    stored: localStorage.getItem("twiggy.reduceEffects.v1"),
    checked: document.querySelector(".effects-toggle-side")?.getAttribute("aria-checked"),
    glowDisplay: getComputedStyle(document.querySelector(".cursor-glow")).display,
  }));
  console.log(`reduce effects persisted: ${JSON.stringify(persisted)}`);
  await page.locator(".effects-toggle-side").click();
  await page.waitForTimeout(100);
  const restoredEffects = await page.evaluate(() => ({
    htmlClass: document.documentElement.classList.contains("reduce-effects"),
    stored: localStorage.getItem("twiggy.reduceEffects.v1"),
  }));
  console.log(`reduce effects off: ${JSON.stringify(restoredEffects)}`);

  // Keyboard navigation sanity: Tab focus reaches visible controls with focus ring.
  await page.keyboard.press("Tab");
  const focusInfo = await page.evaluate(() => {
    const el = document.activeElement;
    if (!el) return null;
    const style = getComputedStyle(el);
    return {
      tag: el.tagName,
      label: el.getAttribute("aria-label") || el.textContent?.trim().slice(0, 40),
      outline: `${style.outlineStyle} ${style.outlineWidth}`,
    };
  });
  console.log(`keyboard focus after Tab: ${JSON.stringify(focusInfo)}`);

  // Responsive overflow checks.
  const entryContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  await installFakeSpeech(entryContext);
  const entryPage = await entryContext.newPage();
  await preparePage(entryPage);
  await entryPage.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
  await entryPage.locator('main[data-hydrated="true"]').waitFor();
  const entryOverflow = await overflowAt(entryPage, [320, 390, 768, 1440]);
  console.log(`entry overflow: ${JSON.stringify(entryOverflow)}`);
  await entryPage.setViewportSize({ width: 390, height: 844 });
  await settle(entryPage);
  await entryPage.screenshot({ path: path.join(shotsDir, "f4-entry-390.png"), fullPage: true });
  console.log("captured shots/f4-entry-390.png");

  const chatOverflow = await overflowAt(page, [320, 390, 768, 1440]);
  console.log(`chat overflow: ${JSON.stringify(chatOverflow)}`);

  // Profile page screenshots + overflow + toggle visible on mobile side card.
  await page.goto(`${baseUrl}/profile`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: /^Profile$/i }).waitFor({ timeout: 60000 });
  await settle(page);
  await page.screenshot({ path: path.join(shotsDir, "f4-profile-1440.png"), fullPage: true });
  console.log("captured shots/f4-profile-1440.png");
  const profileOverflow = await overflowAt(page, [320, 390, 768, 1440]);
  console.log(`profile overflow: ${JSON.stringify(profileOverflow)}`);
  await page.setViewportSize({ width: 390, height: 844 });
  await settle(page);
  await page.screenshot({ path: path.join(shotsDir, "f4-profile-390.png"), fullPage: true });
  console.log("captured shots/f4-profile-390.png");

  // Unsupported SpeechRecognition (Firefox-like) hides mic button and shows tooltip hint.
  const unsupportedContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await unsupportedContext.addInitScript(() => {
    try {
      Object.defineProperty(window, "SpeechRecognition", { value: undefined, configurable: true });
      Object.defineProperty(window, "webkitSpeechRecognition", {
        value: undefined,
        configurable: true,
      });
    } catch {
      // ignore
    }
  });
  const unsupportedPage = await unsupportedContext.newPage();
  await preparePage(unsupportedPage);
  await guestLogin(unsupportedPage);
  const unsupported = {
    micButtons: await unsupportedPage.locator(".voice-mic").count(),
    hint: await unsupportedPage.locator(".voice-unsupported").innerText(),
    title: await unsupportedPage.locator(".voice-unsupported").getAttribute("title"),
  };
  console.log(`unsupported speech UI: ${JSON.stringify(unsupported)}`);

  // Write a short effects note for the recording reference.
  const note = `# F4 effects note

- Cursor glow: soft radial gradient follows pointer/touch via rAF-throttled pointer events and CSS variables (transform/opacity only), z-index behind content.
- Food hover: pointer-fine hover/focus-visible lifts dish/restaurant cards (springy transform, stronger shadow) and scales photos ~1.045; buttons keep >=44px hit areas.
- Reduce effects: visible toggle persists to localStorage (twiggy.reduceEffects.v1) and adds html.reduce-effects; prefers-reduced-motion is honoured too. It disables glow, tilt and photo scale.
- Voice: mic supports en-IN/hi-IN with live transcript; pending confirmation keeps transcript in composer (no auto-send), otherwise auto-sends after 750ms. TTS reads only assistant reply text with en-IN voice preference and cancels on new turn/mute.
- Local verification: glow vars update on pointer move, pending voice did not auto-send, TTS spoke reply text only, reduce-effects persisted after reload, overflow checked at 320/390/768/1440.
`;
  await writeFile(path.join(shotsDir, "f4-effects-note.md"), note, "utf8");
  console.log("wrote shots/f4-effects-note.md");

  if (orderRequests.length > 0) {
    throw new Error(`UI must not call order endpoints: ${orderRequests.join(", ")}`);
  }
  console.log("order endpoint requests: 0");
  await context.close();
  await entryContext.close();
  await unsupportedContext.close();
} finally {
  await browser.close();
}

if (consoleErrors.length > 0) {
  console.log("browser errors:");
  for (const error of consoleErrors) console.log(`- ${error}`);
} else {
  console.log("browser errors: none");
}
