import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const shotsDir = path.resolve(__dirname, "..", "shots");
const baseUrl = "https://twiggy-xi.vercel.app";
const chromePath =
  process.env.CHROME_PATH || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

const browser = await chromium.launch({
  headless: true,
  executablePath: chromePath,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
const errors = [];
const orderRequests = [];

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript(() => {
    class FakeUtterance {
      constructor(text) {
        this.text = text;
      }
    }
    const synth = {
      speaking: false,
      getVoices: () => [{ lang: "en-IN", name: "India English", default: true }],
      speak() {},
      cancel() {},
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

  const page = await context.newPage();
  page.setDefaultTimeout(240000);
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error" && !m.text().includes("404")) errors.push(`console: ${m.text()}`);
  });
  page.on("request", (r) => {
    if (r.url().includes("/api/orders")) orderRequests.push(`${r.method()} ${r.url()}`);
  });
  const settle = async () => {
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(300);
  };

  // Landing live
  await page.goto(`${baseUrl}/`, { waitUntil: "networkidle", timeout: 240000 });
  await page.locator('main[data-hydrated="true"]').waitFor({ timeout: 240000 });
  await settle();
  console.log(`live landing demo: ${await page.locator(".demo-section").count()} section, state=${await page.locator(".phone-frame").getAttribute("data-demo-state")}`);
  console.log(`live landing how link: ${await page.locator(".landing-how-link").getAttribute("href")}`);
  await page.screenshot({ path: path.join(shotsDir, "f6-live-landing-1440.png"), fullPage: true });

  // How it works live
  await page.goto(`${baseUrl}/how-it-works`, { waitUntil: "networkidle", timeout: 240000 });
  await page.locator("main.how-main").waitFor({ timeout: 240000 });
  await settle();
  const before = await page.locator(".replay-progress").innerText();
  await page.getByRole("button", { name: /^Play$/ }).click();
  await page.waitForTimeout(1600);
  const after = await page.locator(".replay-progress").innerText();
  await page.getByRole("button", { name: /^Pause$/ }).click().catch(() => {});
  await page.getByRole("button", { name: /Allergen block/i }).click();
  for (let i = 0; i < 8; i += 1) {
    await page.getByRole("button", { name: /^Step$/ }).click();
    if ((await page.locator(".replay-error-code").count()) > 0) break;
  }
  console.log(`live how-it-works: nodes=${await page.locator(".genie-node").count()}, replay ${before} -> ${after}, error=${await page.locator(".replay-error-code").innerText()}`);
  await settle();
  await page.screenshot({ path: path.join(shotsDir, "f6-live-how-1440.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await settle();
  await page.screenshot({ path: path.join(shotsDir, "f6-live-how-390.png"), fullPage: true });
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  console.log(`live how-it-works 390 overflow: ${overflow}`);
  await page.setViewportSize({ width: 1440, height: 900 });

  // Guest with shellfish allergy -> live allergen block -> safety toast + log
  await page.goto(`${baseUrl}/`, { waitUntil: "networkidle", timeout: 240000 });
  await page.locator('main[data-hydrated="true"]').waitFor({ timeout: 240000 });
  await page.getByRole("button", { name: /Continue as guest/i }).click();
  await page.locator(".onboarding-sheet").waitFor();
  await page.locator('input[name="diet"][value="nonveg"]').check({ force: true });
  await page.locator('input[name="allergens"][value="shellfish"]').check({ force: true });
  await page.locator("#guest-city").selectOption("Chennai");
  await page.locator("#guest-budget").fill("5000");
  await page.getByRole("button", { name: /Start chatting/i }).click();
  await page.waitForURL("**/home", { timeout: 240000 });
  await page.goto(`${baseUrl}/chat`, { waitUntil: "networkidle", timeout: 240000 });
  await page.getByRole("heading", { name: /What are you hungry for/i }).waitFor({ timeout: 240000 });
  await settle();
  console.log(`live chat quick replies: ${JSON.stringify(await page.locator(".quick-reply").allInnerTexts())}`);
  console.log(`live chat voice orb: ${await page.locator(".voice-orb").count()}, header how link: ${await page.locator('.topbar a[href="/how-it-works"]').count()}`);

  await page.locator("#composer-input").fill("Add Prawn Curry (Regular) (D0357)");
  await page.locator("#composer-input").press("Enter");
  await page.locator(".safety-toast").waitFor({ timeout: 240000 });
  console.log(`live safety toast: ${await page.locator(".safety-toast strong").innerText()}`);
  console.log(`live safety log items: ${await page.locator(".safety-log-item").count()}`);
  await settle();
  await page.screenshot({ path: path.join(shotsDir, "f6-live-chat-safety-1440.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await settle();
  await page.screenshot({ path: path.join(shotsDir, "f6-live-chat-safety-390.png"), fullPage: false });
  await page.setViewportSize({ width: 1440, height: 900 });

  console.log(`live order endpoint requests: ${orderRequests.length}`);
  if (orderRequests.length > 0) throw new Error(`order requests: ${orderRequests.join(", ")}`);
  await context.close();
} finally {
  await browser.close();
}
console.log(errors.length ? `live errors:\n- ${errors.join("\n- ")}` : "live errors: none");
