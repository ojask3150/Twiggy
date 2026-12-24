import { chromium } from "playwright-core";

const baseUrl = (process.env.BASE_URL || "http://127.0.0.1:3000").replace(/\/+$/, "");
const chromePath =
  process.env.CHROME_PATH || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const browser = await chromium.launch({
  headless: true,
  executablePath: chromePath,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});

async function focusTrail(page, count) {
  await page.locator("body").click({ position: { x: 2, y: 2 } });
  const trail = [];
  for (let i = 0; i < count; i += 1) {
    await page.keyboard.press("Tab");
    trail.push(
      await page.evaluate(() => {
        const el = document.activeElement;
        if (!el) return null;
        const style = getComputedStyle(el);
        return {
          tag: el.tagName,
          label:
            el.getAttribute("aria-label") ||
            el.getAttribute("placeholder") ||
            (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 28),
          outline: `${style.outlineStyle} ${style.outlineWidth}`,
        };
      }),
    );
  }
  return trail;
}

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(120000);
  await page.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
  await page.locator('main[data-hydrated="true"]').waitFor();
  const entryTrail = await focusTrail(page, 7);
  console.log("entry tab trail:");
  for (const item of entryTrail) console.log(`- ${JSON.stringify(item)}`);
  const visibleRings = entryTrail.filter(
    (item) => item && item.tag !== "BODY" && /solid/.test(item.outline),
  ).length;
  console.log(`entry items with visible focus outline: ${visibleRings}`);

  await page.locator("#guest-city").selectOption("Bengaluru");
  await page.getByRole("button", { name: /Start chatting/i }).click();
  await page.waitForURL("**/chat", { timeout: 120000 });
  await page.getByRole("heading", { name: /What are you hungry for/i }).waitFor();
  await page.locator("#composer-input").focus();
  await page.keyboard.press("Tab");
  const afterComposer = await page.evaluate(() => {
    const el = document.activeElement;
    const style = el ? getComputedStyle(el) : null;
    return el
      ? {
          label: el.getAttribute("aria-label") || el.textContent?.trim(),
          outline: style ? `${style.outlineStyle} ${style.outlineWidth}` : null,
        }
      : null;
  });
  console.log(`chat focus after composer send button: ${JSON.stringify(afterComposer)}`);

  // Keyboard activation of the voice shuttle language toggle.
  const lang = page.locator(".voice-lang");
  await lang.focus();
  await page.keyboard.press("Enter");
  console.log(`lang after keyboard Enter: ${await lang.innerText()}`);
  await page.keyboard.press("Enter");
  console.log(`lang after second Enter: ${await lang.innerText()}`);

  // Focus-visible lift on a card button: run a search first via suggestion keyboard.
  await page.locator("#composer-input").fill("Something spicy and veg under 300");
  await page.locator("#composer-input").press("Enter");
  await page.locator(".restaurant-card").first().waitFor({ timeout: 120000 });
  await page.locator(".restaurant-menu-btn").first().focus();
  await page.waitForTimeout(260);
  const focusCard = await page.evaluate(() => {
    const card = document.querySelector(".restaurant-card");
    const btn = document.querySelector(".restaurant-menu-btn");
    return {
      outline: btn ? `${getComputedStyle(btn).outlineStyle} ${getComputedStyle(btn).outlineWidth}` : null,
      transform: card ? getComputedStyle(card).transform : null,
      shadow: card ? getComputedStyle(card).boxShadow : null,
      btnHeight: Math.round(btn?.getBoundingClientRect().height || 0),
    };
  });
  console.log(`focus-visible card lift: ${JSON.stringify(focusCard)}`);
  await context.close();
} finally {
  await browser.close();
}
