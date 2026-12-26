/**
 * Records, edits and encodes the Twiggy Genie demo video from the real app.
 *
 *   node scripts/record-demo.mjs                 # record both clips + post-process
 *   node scripts/record-demo.mjs --no-post       # record only (raw-demo/)
 *   node scripts/record-demo.mjs --skip-main     # tracker recording + post
 *   node scripts/record-demo.mjs --post-only     # re-edit existing raw clips
 *
 * Main flow defaults to the live site; the tracker clip defaults to a local stack
 * running with a high SIM_SPEED (env var only) so PLACED -> DELIVERED is quick.
 *
 * Env overrides:
 *   DEMO_BASE_URL          (default https://twiggy-xi.vercel.app)
 *   DEMO_API_URL           (default https://twiggy-backend-pcij.onrender.com)
 *   DEMO_TRACKER_BASE_URL  (default http://localhost:3000)
 *   DEMO_TRACKER_API_URL   (default http://127.0.0.1:8000)
 *   DEMO_TRACKER_DISH      optional "Add <name> (<Dxxxx>)" when recording tracker alone
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

// Optional dependency: fall back to a system ffmpeg if ffmpeg-static is absent.
let ffmpegPath = process.env.FFMPEG_PATH || "ffmpeg";
try {
  const mod = await import("ffmpeg-static");
  const candidate = mod.default || mod;
  if (candidate && existsSync(candidate)) ffmpegPath = candidate;
} catch {
  // optional dependency not installed: use system ffmpeg
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const rawDir = path.join(root, "raw-demo");
const outDir = path.join(root, "public", "demo");
const shotsDir = path.join(root, "shots");
const mainRaw = path.join(rawDir, "main.webm");
const trackerRaw = path.join(rawDir, "tracker.webm");
const mainJson = path.join(rawDir, "main.json");
const trackerJson = path.join(rawDir, "tracker.json");
const posterPath = path.join(outDir, "twiggy-demo-poster.jpg");

const MAIN_BASE = (process.env.DEMO_BASE_URL || "https://twiggy-xi.vercel.app").replace(/\/+$/, "");
const MAIN_API = (process.env.DEMO_API_URL || "https://twiggy-backend-pcij.onrender.com").replace(
  /\/+$/,
  "",
);
const TRACKER_BASE = (process.env.DEMO_TRACKER_BASE_URL || "http://localhost:3000").replace(
  /\/+$/,
  "",
);
const TRACKER_API = (process.env.DEMO_TRACKER_API_URL || "http://127.0.0.1:8000").replace(
  /\/+$/,
  "",
);

const MOBILE_UA =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";
const VIEWPORT = { width: 390, height: 844 };
const FPS = 30;
const OUT_WIDTH = 540;

const args = new Set(process.argv.slice(2));
const postOnly = args.has("--post-only");
const skipMain = postOnly || args.has("--skip-main");
const skipTracker = postOnly || args.has("--skip-tracker");
const noPost = args.has("--no-post");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (message) => console.log(`[demo ${new Date().toISOString().slice(11, 19)}] ${message}`);

function chromeExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ].filter(Boolean);
  return candidates.find((candidate) => existsSync(candidate));
}

// Visible cursor dot + tap ripple + "sped up" tag, injected into every page.
const OVERLAY_SCRIPT = `(() => {
  const install = () => {
    if (document.getElementById("__demo-cursor")) return;
    const style = document.createElement("style");
    style.textContent = [
      "#__demo-cursor{position:fixed;left:0;top:0;z-index:2147483646;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;background:rgba(200,255,26,.95);border:2px solid #0a0a0a;box-shadow:0 2px 8px rgba(0,0,0,.5);pointer-events:none;opacity:0;transition:opacity .1s;}",
      "#__demo-cursor.is-on{opacity:1;}",
      "#__demo-cursor::after{content:'';position:absolute;left:50%;top:50%;width:6px;height:6px;margin:-3px 0 0 -3px;border-radius:50%;background:#0a0a0a;}",
      "#__demo-speed{position:fixed;left:50%;bottom:12px;z-index:2147483647;transform:translateX(-50%);display:none;padding:7px 13px;border:2px solid #0a0a0a;border-radius:999px;background:#ffe600;color:#0a0a0a;font:800 11px/1 Archivo,Arial,sans-serif;letter-spacing:.08em;text-transform:uppercase;box-shadow:3px 3px 0 #0a0a0a;pointer-events:none;white-space:nowrap;}",
      "#__demo-speed.is-on{display:block;}",
      "#__demo-flash{position:fixed;left:0;top:0;z-index:2147483647;width:12px;height:12px;background:#ff00ff;display:none;pointer-events:none;}",
      "#__demo-flash.is-on{display:block;}",
    ].join("");
    document.head.appendChild(style);
    const cursor = document.createElement("div");
    cursor.id = "__demo-cursor";
    document.documentElement.appendChild(cursor);
    const tag = document.createElement("div");
    tag.id = "__demo-speed";
    tag.textContent = "Sped up";
    document.documentElement.appendChild(tag);
    const flash = document.createElement("div");
    flash.id = "__demo-flash";
    document.documentElement.appendChild(flash);
    window.__demoFlash = (on) => flash.classList.toggle("is-on", Boolean(on));
    let visible = true;
    const setPos = (x, y) => {
      cursor.style.left = x + "px";
      cursor.style.top = y + "px";
      if (visible) cursor.classList.add("is-on");
    };
    const ripple = (x, y) => {
      const ring = document.createElement("span");
      ring.style.cssText = "position:fixed;left:" + x + "px;top:" + y + "px;z-index:2147483645;width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:50%;border:2px solid #0a0a0a;background:rgba(200,255,26,.35);pointer-events:none;";
      document.documentElement.appendChild(ring);
      if (ring.animate) {
        const anim = ring.animate(
          [{ transform: "scale(.6)", opacity: .9 }, { transform: "scale(4.2)", opacity: 0 }],
          { duration: 520, easing: "cubic-bezier(.2,.8,.2,1)" }
        );
        anim.onfinish = () => ring.remove();
      } else {
        setTimeout(() => ring.remove(), 520);
      }
    };
    window.addEventListener("pointermove", (e) => setPos(e.clientX, e.clientY), true);
    window.addEventListener("pointerdown", (e) => { setPos(e.clientX, e.clientY); ripple(e.clientX, e.clientY); }, true);
    window.__demoPulse = (x, y) => { setPos(x, y); ripple(x, y); };
    window.__demoSpeedTag = (on, label) => {
      tag.textContent = label || "Sped up";
      tag.classList.toggle("is-on", Boolean(on));
    };
    window.__demoHideCursor = (hidden) => {
      visible = !hidden;
      cursor.classList.toggle("is-on", visible);
    };
    setPos(-50, -50);
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", install);
  else install();
})();`;

async function warmBackend(apiBase, label) {
  const deadline = Date.now() + 180000;
  let healthOk = false;
  while (Date.now() < deadline) {
    try {
      const health = await fetch(`${apiBase}/healthz`);
      if (health.ok) {
        if (!healthOk) log(`[warm] ${label} /healthz ok`);
        healthOk = true;
        const ready = await fetch(`${apiBase}/readyz`);
        if (ready.ok) {
          log(`[warm] ${label} /readyz ok`);
          return;
        }
        log(`[warm] ${label} /readyz ${ready.status}`);
      } else {
        log(`[warm] ${label} /healthz ${health.status}`);
      }
    } catch (error) {
      log(`[warm] ${label} unreachable: ${error.message}`);
    }
    await sleep(3000);
  }
  throw new Error(`Backend did not warm up: ${apiBase}`);
}

async function createMobileContext(browser, videoDir) {
  await rm(videoDir, { recursive: true, force: true });
  await mkdir(videoDir, { recursive: true });
  return browser.newContext({
    viewport: VIEWPORT,
    screen: VIEWPORT,
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    userAgent: MOBILE_UA,
    locale: "en-IN",
    reducedMotion: "no-preference",
    recordVideo: { dir: videoDir, size: VIEWPORT },
  });
}

function makeRecorder(page) {
  const markers = [];
  const mark = (name, meta) => {
    markers.push({ name, ...(meta ? { meta } : {}), t: Date.now() });
    log(`mark ${name}`);
  };
  let mouse = { x: VIEWPORT.width / 2, y: VIEWPORT.height / 2 };
  const moveTo = async (x, y, steps = 12, stepMs = 15) => {
    const from = { ...mouse };
    for (let i = 1; i <= steps; i += 1) {
      const nx = from.x + ((x - from.x) * i) / steps;
      const ny = from.y + ((y - from.y) * i) / steps;
      await page.mouse.move(nx, ny);
      await sleep(stepMs);
    }
    mouse = { x, y };
  };
  const tap = async (locator, { post = 320, pre = 50, steps = 12 } = {}) => {
    await locator.waitFor({ state: "visible" });
    await locator.scrollIntoViewIfNeeded();
    await sleep(120);
    const box = await locator.boundingBox();
    if (!box) throw new Error("tap target has no bounding box");
    const x = Math.round(box.x + box.width / 2);
    const y = Math.round(box.y + box.height / 2);
    await moveTo(x, y, steps);
    await sleep(pre);
    await page.touchscreen.tap(x, y);
    await sleep(post);
  };
  const pulseAt = async (x, y) => {
    await page.evaluate(([px, py]) => window.__demoPulse?.(px, py), [x, y]);
  };
  const setSpeedTag = async (on, label) => {
    await page
      .evaluate(([flag, text]) => window.__demoSpeedTag?.(flag, text), [on, label || "Sped up"])
      .catch(() => undefined);
  };
  return { markers, mark, moveTo, tap, pulseAt, setSpeedTag };
}

async function typeInComposer(page, text, delay = 55) {
  const input = page.locator("#composer-input");
  const box = await input.boundingBox();
  if (!box) throw new Error("composer input not visible");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 10 });
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  await sleep(220);
  await input.pressSequentially(text, { delay });
  await sleep(280);
}

async function waitTurnDone(page, timeout = 240000) {
  await page.locator(".message.assistant").last().waitFor({ timeout });
  await page.waitForFunction(
    () => {
      const all = document.querySelectorAll(".message.assistant");
      const last = all[all.length - 1];
      return last && !last.querySelector(".bubble-pending") && !last.querySelector(".stream-caret");
    },
    null,
    { timeout },
  );
  await sleep(150);
}

async function scrollBlock(page, locator, block = "start") {
  await locator.evaluate((el, where) => el.scrollIntoView({ block: where }), block);
  await sleep(350);
}

async function scrollChatTo(page, locator, offset = 6, { stableChecks = 4, maxChecks = 30 } = {}) {
  let stable = 0;
  for (let i = 0; i < maxChecks && stable < stableChecks; i += 1) {
    const aligned = await locator.evaluate((el, off) => {
      const scroller = el.closest(".messages");
      if (!scroller) {
        el.scrollIntoView({ block: "start" });
        return true;
      }
      const top =
        el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
      const desired = Math.max(0, top - off);
      if (Math.abs(scroller.scrollTop - desired) > 2) {
        scroller.scrollTop = desired;
        return false;
      }
      return true;
    }, offset);
    await sleep(110);
    stable = aligned ? stable + 1 : 0;
  }
}

async function selectViaTap(page, recorder, selectLocator, value) {
  const box = await selectLocator.boundingBox();
  if (!box) throw new Error("select not visible");
  const x = Math.round(box.x + box.width / 2);
  const y = Math.round(box.y + box.height / 2);
  await recorder.moveTo(x, y, 10);
  await recorder.pulseAt(x, y);
  await sleep(140);
  await selectLocator.selectOption(value);
  await sleep(320);
}

async function closeAndSave(context, page, video, dest, wallEndRef) {
  const videoObj = page.video() || video;
  wallEndRef.value = Date.now();
  await context.close();
  if (videoObj) await videoObj.saveAs(dest);
  else throw new Error("Playwright did not record a video");
}

async function recordMain(browser) {
  log(`recording main flow against ${MAIN_BASE}`);
  await warmBackend(MAIN_API, "main");
  const videoDir = path.join(rawDir, "tmp-main");
  const context = await createMobileContext(browser, videoDir);
  await context.addInitScript(OVERLAY_SCRIPT);
  const wallStart = Date.now();
  const page = await context.newPage();
  const video = page.video();
  const rec = makeRecorder(page);
  const { mark, tap, moveTo, setSpeedTag } = rec;
  const wallEndRef = { value: 0 };
  let waitCount = 0;
  let addedDishMessage = null;
  let addedDishName = null;

  const withWait = async (fn) => {
    waitCount += 1;
    const idx = waitCount;
    mark(`wait-start-${idx}`);
    await setSpeedTag(true, "Sped up");
    await fn();
    mark(`wait-end-${idx}`);
    await setSpeedTag(false);
  };
  const sendAndWait = async (text, waitFn) => {
    await typeInComposer(page, text);
    await tap(page.locator(".send-btn"));
    await withWait(waitFn);
  };

  try {
    page.setDefaultTimeout(240000);
    await page.goto(`${MAIN_BASE}/`, { waitUntil: "load", timeout: 240000 });
    await page.locator('main[data-hydrated="true"]').waitFor({ timeout: 240000 });
    await page.evaluate(() => document.fonts.ready);
    await page
      .waitForFunction(() => Array.from(document.images).every((img) => img.complete), null, {
        timeout: 20000,
      })
      .catch(() => undefined);
    await sleep(650);
    mark("landing-ready");

    const chip = page.locator(".cuisine-chip").filter({ hasText: "South Indian" }).first();
    await tap(chip, { post: 520 });
    await page.locator(".onboarding-sheet").waitFor({ state: "visible" });
    await sleep(280);
    mark("sheet-open");

    const sheet = page.locator(".onboarding-sheet");
    await tap(sheet.locator('label.chip:has(input[value="nonveg"])'), { post: 260 });
    await tap(sheet.locator('label.chip:has(input[value="shellfish"])'), { post: 260 });
    await selectViaTap(page, rec, sheet.locator("#guest-city"), "Chennai");
    await sleep(200);
    await tap(sheet.getByRole("button", { name: /Start chatting/i }), { post: 450 });

    await page.waitForURL("**/home", { timeout: 240000 });
    await page.getByRole("heading", { name: /Namaste, Guest/i }).waitFor({ timeout: 240000 });
    await page.locator(".restaurant-card").first().waitFor({ timeout: 240000 });
    await page.evaluate(() => document.fonts.ready);
    await sleep(700);
    mark("home-ready");
    await sleep(900);

    await tap(page.locator(".home-ask-btn"), { post: 250 });
    await page.waitForURL("**/chat", { timeout: 60000 });
    await page.getByRole("heading", { name: /What are you hungry for/i }).waitFor({ timeout: 240000 });
    await page.locator("#composer-input").waitFor({ state: "visible" });
    await page.waitForFunction(() => {
      const el = document.querySelector("#composer-input");
      return el && !el.disabled;
    });
    await sleep(450);
    mark("chat-open");

    await sendAndWait("something spicy under 300", async () => {
      await waitTurnDone(page);
    });
    mark("cards-shown");

    const confirmCard = page.locator(".confirm-card").last();
    const hasConfirm = (await confirmCard.count()) > 0 && (await confirmCard.isVisible());
    const firstAdd = page
      .locator(".message .dish-card:not(.is-blocked) .dish-add-btn, .message .mini-add-btn")
      .first();

    if (!hasConfirm) {
      if ((await firstAdd.count()) === 0) {
        const menuBtn = page.locator(".message .restaurant-menu-btn").first();
        if ((await menuBtn.count()) > 0) {
          await tap(menuBtn);
          await withWait(async () => {
            await waitTurnDone(page);
          });
        }
      }
      const addBtn = page
        .locator(".message .dish-card:not(.is-blocked) .dish-add-btn, .message .mini-add-btn")
        .first();
      await addBtn.waitFor({ state: "visible", timeout: 60000 });
      await scrollBlock(page, addBtn, "center");
      await sleep(1300);
      const aria = (await addBtn.getAttribute("aria-label")) || "";
      const match = aria.match(/Add (.+?) \((D\d{4})\)/);
      if (match) addedDishMessage = `Add ${match[1]} (${match[2]})`;
      await tap(addBtn, { post: 250 });
      await withWait(async () => {
        await waitTurnDone(page);
      });
    } else {
      const shelf = page.locator(".message .result-shelf").last();
      if ((await shelf.count()) > 0) {
        await scrollBlock(page, shelf, "start");
        await sleep(1200);
      }
    }

    if (!addedDishMessage) {
      const userBubbles = await page.locator(".message.user .bubble").allInnerTexts();
      const match = [...userBubbles].reverse().find((text) => /^Add .+\(D\d{4}\)/.test(text.trim()));
      if (match) addedDishMessage = match.trim();
    }
    log(`added dish message: ${addedDishMessage || "(not captured)"}`);

    await page.locator(".confirm-card").last().waitFor({ state: "visible", timeout: 60000 });
    const confirmDishName = (await page
      .locator(".confirm-card .confirm-item-name")
      .first()
      .innerText()
      .catch(() => "")) || null;
    if (confirmDishName) addedDishName = confirmDishName.trim();
    await scrollBlock(page, page.locator(".confirm-card").last(), "center");
    await sleep(350);
    const yesBtn = page.locator(".confirm-card:not(:has(.confirm-resolved)) .confirm-yes").last();
    const yesBox = await yesBtn.boundingBox();
    if (yesBox) await moveTo(yesBox.x + yesBox.width / 2 - 30, yesBox.y + yesBox.height / 2 + 6, 10);
    await sleep(600);
    await tap(yesBtn, { post: 250 });
    await withWait(async () => {
      await page.locator(".tracker-card").first().waitFor({ state: "visible", timeout: 60000 });
      await waitTurnDone(page);
    });
    const mainTracker = page.locator(".tracker-card").first();
    await mainTracker.waitFor({ state: "visible", timeout: 60000 });
    log(`main tracker status: ${await mainTracker.getAttribute("data-order-status")}`);
    await sleep(250);
    await scrollChatTo(page, mainTracker, 6);

    // Clean order-confirmed poster frame (cursor hidden for two frames).
    await page.evaluate(() => window.__demoHideCursor?.(true));
    await sleep(160);
    mark("poster");
    await sleep(160);
    await page.evaluate(() => window.__demoHideCursor?.(false));
    await sleep(400);
    mark("insert-tracker");
    await sleep(250);

    const waitForPrawn = async () => {
      let toastMarked = false;
      const deadline = Date.now() + 240000;
      while (Date.now() < deadline) {
        if (!toastMarked && (await page.locator(".safety-toast").count()) > 0) {
          toastMarked = true;
          mark("toast-at");
        }
        const done = await page.evaluate(() => {
          const all = document.querySelectorAll(".message.assistant");
          const last = all[all.length - 1];
          return Boolean(
            last && !last.querySelector(".bubble-pending") && !last.querySelector(".stream-caret"),
          );
        });
        if (done) break;
        await sleep(150);
      }
      await sleep(150);
    };

    await sendAndWait("add prawn curry", waitForPrawn);
    if ((await page.locator(".safety-log-item").count()) === 0) {
      log("no safety toast yet; trying follow-up 'add prawn curry to my cart'");
      await sendAndWait("add prawn curry to my cart", waitForPrawn);
    }
    if ((await page.locator(".safety-log-item").count()) === 0) {
      log("still no safety shield; trying explicit dish id");
      await sendAndWait("Add Prawn Curry (Regular) (D0357)", waitForPrawn);
    }
    await page.locator(".safety-toast").waitFor({ state: "visible", timeout: 15000 }).catch(() => {
      log("WARN: safety toast was not visible after the prawn curry turn");
    });
    log(`safety log items: ${await page.locator(".safety-log-item").count()}`);
    await sleep(420);
    const logCard = page.locator(".safety-log-card");
    await logCard.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await sleep(1250);
    mark("safety-done");

    await page.goto(`${MAIN_BASE}/how-it-works`, { waitUntil: "load", timeout: 120000 });
    await page.locator("main.how-main").waitFor({ timeout: 120000 });
    await page.evaluate(() => document.fonts.ready);
    await sleep(400);
    await page.locator(".genie-graph").evaluate((el) => el.scrollIntoView({ block: "center" }));
    await sleep(450);
    mark("how-ready");
    const graphStart = Date.now();
    await moveTo(150, 430, 14, 20);
    await sleep(600);
    await moveTo(250, 505, 16, 22);
    await sleep(650);
    await moveTo(165, 560, 12, 22);
    await sleep(Math.max(0, 3000 - (Date.now() - graphStart)));
    mark("clip-end");
    await sleep(150);
    mark("flash");
    await page.evaluate(() => window.__demoFlash?.(true));
    await sleep(400);
    await page.evaluate(() => window.__demoFlash?.(false));
    await sleep(250);
  } catch (error) {
    log(`main recording failed: ${error.message}`);
    await page.screenshot({ path: path.join(rawDir, "main-error.png") }).catch(() => undefined);
    throw error;
  } finally {
    await closeAndSave(context, page, video, mainRaw, wallEndRef);
    await rm(videoDir, { recursive: true, force: true });
  }

  await writeFile(
    mainJson,
    JSON.stringify(
      { markers: rec.markers, wallStart, wallEnd: wallEndRef.value, addedDishMessage, addedDishName },
      null,
      2,
    ),
  );
  log(`saved raw-demo/main.webm and raw-demo/main.json`);
  return addedDishMessage;
}

async function createEvalToken(apiBase, label) {
  const res = await fetch(`${apiBase}/api/eval/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ diet: "nonveg", allergens: ["shellfish"], city: "Chennai" }),
  });
  if (!res.ok) throw new Error(`eval token failed (${label}): ${res.status} ${await res.text()}`);
  const body = await res.json();
  return body.token;
}

async function findDishMessageByName(apiBase, token, name) {
  const headers = { Authorization: `Bearer ${token}` };
  try {
    const searchRes = await fetch(
      `${apiBase}/api/restaurants?city=Chennai&query=${encodeURIComponent(name)}&limit=20`,
      { headers },
    );
    if (!searchRes.ok) return null;
    const search = await searchRes.json();
    for (const restaurant of search.restaurants || []) {
      const menuRes = await fetch(`${apiBase}/api/restaurants/${restaurant.id}/menu`, { headers });
      if (!menuRes.ok) continue;
      const menu = await menuRes.json();
      const dish = (menu.dishes || []).find(
        (item) => item.name === name && !item.blocked && item.available !== false,
      );
      if (dish) return `Add ${dish.name} (${dish.id})`;
    }
  } catch {
    // fall through to default picker
  }
  return null;
}

async function pickSafeDishMessage(apiBase, token) {
  const headers = { Authorization: `Bearer ${token}` };
  try {
    const searchRes = await fetch(`${apiBase}/api/restaurants?city=Chennai&limit=8&open_now=true`, {
      headers,
    });
    if (!searchRes.ok) return null;
    const search = await searchRes.json();
    for (const restaurant of search.restaurants || []) {
      const menuRes = await fetch(`${apiBase}/api/restaurants/${restaurant.id}/menu`, { headers });
      if (!menuRes.ok) continue;
      const menu = await menuRes.json();
      const dish = (menu.dishes || []).find(
        (item) => !item.blocked && item.available !== false && typeof item.id === "string",
      );
      if (dish) return `Add ${dish.name} (${dish.id})`;
    }
  } catch {
    // fall through to default message
  }
  return null;
}

async function recordTracker(browser, dishMessage, dishName) {
  log(`recording tracker clip against ${TRACKER_BASE}`);
  await warmBackend(TRACKER_API, "tracker");
  const token = await createEvalToken(TRACKER_API, "tracker");
  let message = dishMessage || process.env.DEMO_TRACKER_DISH || null;
  if (!message && dishName) {
    message = await findDishMessageByName(TRACKER_API, token, dishName);
    if (message) log(`tracker dish matched from main flow: ${message}`);
  }
  if (!message) {
    message = await pickSafeDishMessage(TRACKER_API, token);
    if (message) log(`tracker dish picked from local API: ${message}`);
  }
  if (!message) message = "Add Mysore Masala Dosa (D0001)";
  const sessionId = `web-demo-tracker-${Date.now()}`.slice(0, 64);

  const videoDir = path.join(rawDir, "tmp-tracker");
  const context = await createMobileContext(browser, videoDir);
  await context.addInitScript(OVERLAY_SCRIPT);
  await context.addInitScript(
    ({ auth }) => {
      try {
        window.localStorage.setItem("twiggy.auth.v1", JSON.stringify(auth));
      } catch {
        // ignore
      }
    },
    { auth: { token, sessionId } },
  );
  const wallStart = Date.now();
  const page = await context.newPage();
  const video = page.video();
  const rec = makeRecorder(page);
  const { mark, tap, setSpeedTag } = rec;
  const wallEndRef = { value: 0 };

  try {
    page.setDefaultTimeout(240000);
    await page.goto(`${TRACKER_BASE}/chat`, { waitUntil: "load", timeout: 240000 });
    await page.getByRole("heading", { name: /What are you hungry for/i }).waitFor({ timeout: 240000 });
    await page.locator("#composer-input").waitFor({ state: "visible" });
    await page.waitForFunction(() => {
      const el = document.querySelector("#composer-input");
      return el && !el.disabled;
    });
    await sleep(300);

    await typeInComposer(page, message);
    await tap(page.locator(".send-btn"));
    await waitTurnDone(page);
    const yesBtn = page.locator(".confirm-card:not(:has(.confirm-resolved)) .confirm-yes").last();
    await yesBtn.waitFor({ state: "visible", timeout: 60000 });
    await tap(yesBtn, { post: 200 });

    const tracker = page.locator(".tracker-card").first();
    await tracker.waitFor({ state: "visible", timeout: 120000 });
    await waitTurnDone(page).catch(() => undefined);
    await sleep(200);
    await scrollChatTo(page, tracker, 6);
    await setSpeedTag(true, "Tracker sped up (simulator)");
    await page.mouse.move(30, 800, { steps: 6 });
    mark("tracker-start");

    const seen = new Map();
    const deadline = Date.now() + 240000;
    let deliveredAt = null;
    while (Date.now() < deadline) {
      const status = await tracker.getAttribute("data-order-status").catch(() => null);
      if (status && !seen.has(status)) {
        seen.set(status, Date.now());
        if (status === "DELIVERED") {
          deliveredAt = Date.now();
          mark("delivered-at");
        } else if (status !== "PLACED") {
          mark(`status-${status}`);
        }
      }
      if (status === "DELIVERED") break;
      await sleep(80);
    }
    if (![...seen.keys()].includes("PLACED")) {
      log("WARN: tracker PLACED state was not observed before the clip started");
    }
    if (!deliveredAt) throw new Error("tracker did not reach DELIVERED in time");
    await sleep(1900);
    mark("tracker-end");
    log(`tracker statuses: ${[...seen.keys()].join(" -> ")}`);
    await sleep(150);
    mark("flash");
    await page.evaluate(() => window.__demoFlash?.(true));
    await sleep(400);
    await page.evaluate(() => window.__demoFlash?.(false));
    await sleep(250);
  } catch (error) {
    log(`tracker recording failed: ${error.message}`);
    await page.screenshot({ path: path.join(rawDir, "tracker-error.png") }).catch(() => undefined);
    throw error;
  } finally {
    await closeAndSave(context, page, video, trackerRaw, wallEndRef);
    await rm(videoDir, { recursive: true, force: true });
  }

  await writeFile(
    trackerJson,
    JSON.stringify(
      { markers: rec.markers, wallStart, wallEnd: wallEndRef.value, message },
      null,
      2,
    ),
  );
  log(`saved raw-demo/tracker.webm and raw-demo/tracker.json`);
}

// --- post-processing ---------------------------------------------------------

function runFfmpeg(ffmpegArgs, label) {
  log(`ffmpeg: ${label}`);
  const result = spawnSync(ffmpegPath, ["-hide_banner", "-loglevel", "error", "-y", ...ffmpegArgs], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(`ffmpeg failed (${label}):\n${result.stderr || result.stdout}`);
  }
}

function probeVideo(file) {
  const result = spawnSync(ffmpegPath, ["-hide_banner", "-i", file], { encoding: "utf8" });
  const text = `${result.stderr || ""}`;
  const durationMatch = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const sizeMatch = text.match(/Video:.*?(\d{2,5})x(\d{2,5})/);
  const fpsMatch = text.match(/(\d+(?:\.\d+)?)\s*fps/);
  if (!durationMatch) throw new Error(`Could not probe duration of ${file}:\n${text}`);
  return {
    duration: Number(durationMatch[1]) * 3600 + Number(durationMatch[2]) * 60 + Number(durationMatch[3]),
    width: sizeMatch ? Number(sizeMatch[1]) : null,
    height: sizeMatch ? Number(sizeMatch[2]) : null,
    fps: fpsMatch ? Number(fpsMatch[1]) : 25,
  };
}

/** Finds the first frame where the top-left calibration flash is magenta. */
function detectFlashTime(file, fps) {
  const result = spawnSync(
    ffmpegPath,
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-i",
      file,
      "-vsync",
      "0",
      "-vf",
      "crop=8:8:0:0,format=rgb24",
      "-f",
      "rawvideo",
      "-",
    ],
    { maxBuffer: 128 * 1024 * 1024 },
  );
  const buf = result.stdout;
  if (!buf || buf.length === 0) return null;
  const frameBytes = 8 * 8 * 3;
  const frames = Math.floor(buf.length / frameBytes);
  for (let i = 0; i < frames; i += 1) {
    const p = i * frameBytes + (4 * 8 + 4) * 3;
    if (buf[p] > 150 && buf[p + 2] > 150 && buf[p + 1] < 120) return i / fps;
  }
  return null;
}

async function loadClip(rawFile, jsonFile) {
  const [meta, raw] = await Promise.all([
    readFile(jsonFile, "utf8"),
    readFile(rawFile).catch(() => null),
  ]);
  if (!raw) throw new Error(`Missing ${rawFile}`);
  const parsed = JSON.parse(meta);
  const { markers, wallStart, wallEnd, flashMs } = parsed;
  const { duration, fps } = probeVideo(rawFile);
  const flashMarker = markers.find((m) => m.name === "flash");
  let startWall = typeof wallStart === "number" ? wallStart : wallEnd - duration * 1000;
  let calibration = "wallStart";
  if (flashMarker) {
    const flashVideo = detectFlashTime(rawFile, fps);
    if (flashVideo != null) {
      // marker video time = flashVideo + (markerWall - flashWall)
      startWall = flashMarker.t - flashVideo * 1000;
      calibration = `flash@${flashVideo.toFixed(2)}s`;
    } else {
      log(`WARN: flash not found in ${path.basename(rawFile)}; using wall clock fallback`);
    }
  }
  const times = {};
  for (const marker of markers) {
    const sec = Math.max(0, Math.min(duration, (marker.t - startWall) / 1000));
    if (!(marker.name in times)) times[marker.name] = sec;
  }
  log(`[clip] ${path.basename(rawFile)} ${duration.toFixed(1)}s calibrated via ${calibration}`);
  return { file: rawFile, duration, times, markers, startWall, flashMs };
}

function waitPieces(clipName, rangeStart, rangeEnd, waits, specialToastAt, normalSpeed = 1) {
  const out = [];
  let cursor = rangeStart;
  const overlapping = waits
    .filter((w) => w.end > rangeStart && w.start < rangeEnd)
    .sort((a, b) => a.start - b.start);
  for (const wait of overlapping) {
    const ws = Math.max(wait.start, rangeStart);
    const we = Math.min(wait.end, rangeEnd);
    if (ws > cursor + 0.05) {
      out.push({ clip: clipName, start: cursor, end: ws, speed: normalSpeed });
    }
    const d = we - ws;
    if (d > 0.1) {
      if (specialToastAt && specialToastAt > ws + 0.15 && specialToastAt < we - 0.15) {
        out.push(...splitSped(clipName, ws, specialToastAt, Math.min(6, Math.max(4, (specialToastAt - ws) / 0.8))));
        out.push(...splitSped(clipName, specialToastAt, we, 2));
      } else {
        const speed = Math.min(6, Math.max(2, d / 1.7));
        out.push(...splitSped(clipName, ws, we, speed));
      }
    }
    cursor = Math.max(cursor, we);
  }
  if (rangeEnd > cursor + 0.05) {
    out.push({ clip: clipName, start: cursor, end: rangeEnd, speed: normalSpeed });
  }
  return out;
}

function splitSped(clipName, start, end, speed) {
  const d = end - start;
  if (d / speed <= 2.2) return [{ clip: clipName, start, end, speed }];
  // Very long wait: cut the dead middle, keep a short head and tail.
  const keep = speed * 1.1;
  return [
    { clip: clipName, start, end: start + keep, speed },
    { clip: clipName, start: end - keep, end, speed },
  ];
}

function buildTrackerPieces(tracker) {
  const t = tracker.times;
  const start = t["tracker-start"];
  const delivered = t["delivered-at"] ?? t["tracker-end"];
  const end = t["tracker-end"];
  const statusMarkers = tracker.markers
    .filter((m) => m.name.startsWith("status-"))
    .map((m) => ({
      status: m.name.slice("status-".length),
      t: Math.max(0, Math.min(tracker.duration, (m.t - tracker.startWall) / 1000)),
    }))
    .sort((a, b) => a.t - b.t);
  const intervals = [];
  let cursor = start;
  for (const change of statusMarkers) {
    if (change.t > cursor + 0.08 && change.t < delivered) {
      intervals.push({ start: cursor, end: change.t });
      cursor = change.t;
    }
  }
  if (delivered > cursor + 0.08) intervals.push({ start: cursor, end: delivered });

  const pieces = [];
  for (const interval of intervals) {
    const d = interval.end - interval.start;
    if (d <= 1.6) {
      pieces.push({ clip: "tracker", start: interval.start, end: interval.end, speed: 1 });
      continue;
    }
    const speed = Math.min(6, Math.max(1.5, d / 1.4));
    const outDuration = d / speed;
    if (outDuration <= 1.6) {
      pieces.push({ clip: "tracker", start: interval.start, end: interval.end, speed });
    } else {
      const keep = speed * 1.4;
      pieces.push({ clip: "tracker", start: interval.start, end: interval.start + keep, speed });
    }
  }
  if (end > delivered + 0.05) {
    pieces.push({ clip: "tracker", start: delivered, end, speed: 1 });
  }
  return pieces;
}

function buildEdits(main, tracker) {
  const t = main.times;
  const waits = [];
  for (const marker of main.markers) {
    const match = marker.name.match(/^wait-start-(\d+)$/);
    if (!match) continue;
    const idx = match[1];
    if (t[`wait-end-${idx}`] == null) continue;
    waits.push({ start: t[`wait-start-${idx}`], end: t[`wait-end-${idx}`] });
  }
  waits.sort((a, b) => a.start - b.start);
  const toastAt = t["toast-at"] ?? null;

  const start = Math.max(0, (t["landing-ready"] ?? 0) - 0.2);
  const insert = t["insert-tracker"] ?? t["safety-done"];
  const safetyDone = t["safety-done"] ?? t["clip-end"];
  const howStart = Math.max(0, (t["how-ready"] ?? t["clip-end"]) - 0.2);
  const clipEnd = Math.min(main.duration, (t["clip-end"] ?? main.duration) + 0.05);

  const UI_SPEED = 1.4;
  const beforeInsert = waitPieces("main", start, insert, waits, toastAt, UI_SPEED);
  const afterInsert = waitPieces("main", insert, safetyDone, waits, toastAt, UI_SPEED);
  const howPieces = waitPieces("main", howStart, clipEnd, waits, toastAt, 1);
  const trackerPieces = tracker ? buildTrackerPieces(tracker) : [];
  return {
    pieces: [...beforeInsert, ...trackerPieces, ...afterInsert, ...howPieces],
    posterTime: t["poster"] ?? t["insert-tracker"] ?? 1,
  };
}

async function postProcess() {
  await mkdir(outDir, { recursive: true });
  await mkdir(shotsDir, { recursive: true });
  const main = await loadClip(mainRaw, mainJson);
  const tracker = existsSync(trackerRaw) && existsSync(trackerJson) ? await loadClip(trackerRaw, trackerJson) : null;

  const { pieces, posterTime } = buildEdits(main, tracker);
  const total = pieces.reduce((sum, p) => sum + (p.end - p.start) / p.speed, 0);
  log(
    `edit: ${pieces.length} pieces, estimated ${total.toFixed(1)}s ` +
      `(main ${main.duration.toFixed(1)}s raw` +
      `${tracker ? `, tracker ${tracker.duration.toFixed(1)}s raw` : ""})`,
  );
  for (const piece of pieces) {
    log(
      `  ${piece.clip.padEnd(7)} ${piece.start.toFixed(2)}-${piece.end.toFixed(2)}s @ ${piece.speed.toFixed(2)}x`,
    );
  }

  const editDir = path.join(rawDir, "edit");
  await rm(editDir, { recursive: true, force: true });
  await mkdir(editDir, { recursive: true });
  const listLines = [];
  let index = 0;
  for (const piece of pieces) {
    const source = piece.clip === "tracker" ? trackerRaw : mainRaw;
    const segPath = path.join(editDir, `seg-${String(index).padStart(2, "0")}.mp4`);
    const duration = Math.max(0.05, piece.end - piece.start);
    runFfmpeg(
      [
        "-ss",
        piece.start.toFixed(3),
        "-t",
        duration.toFixed(3),
        "-i",
        source,
        "-an",
        "-vf",
        `setpts=PTS/${piece.speed},fps=${FPS},scale=${OUT_WIDTH}:-2:flags=lanczos,format=yuv420p`,
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "16",
        segPath,
      ],
      `segment ${index}`,
    );
    listLines.push(`file '${segPath.replace(/\\/g, "/")}'`);
    index += 1;
  }
  const listPath = path.join(editDir, "list.txt");
  await writeFile(listPath, `${listLines.join("\n")}\n`);

  const mp4 = path.join(outDir, "twiggy-demo.mp4");
  const webm = path.join(outDir, "twiggy-demo.webm");
  runFfmpeg(
    [
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      listPath,
      "-an",
      "-c:v",
      "libx264",
      "-preset",
      "slow",
      "-crf",
      "28",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      mp4,
    ],
    "encode mp4 (H.264 crf 28)",
  );
  runFfmpeg(
    [
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      listPath,
      "-an",
      "-c:v",
      "libvpx-vp9",
      "-crf",
      "36",
      "-b:v",
      "0",
      "-row-mt",
      "1",
      "-threads",
      "4",
      "-deadline",
      "realtime",
      "-cpu-used",
      "5",
      "-pix_fmt",
      "yuv420p",
      webm,
    ],
    "encode webm (VP9 crf 36)",
  );

  runFfmpeg(
    [
      "-ss",
      posterTime.toFixed(3),
      "-i",
      mainRaw,
      "-frames:v",
      "1",
      "-vf",
      `scale=${OUT_WIDTH}:-2:flags=lanczos`,
      "-q:v",
      "2",
      posterPath,
    ],
    "poster frame",
  );

  const mp4Info = probeVideo(mp4);
  const webmInfo = probeVideo(webm);

  const finalTimeFor = (clip, rawTime) => {
    let acc = 0;
    let fallback = null;
    for (const piece of pieces) {
      const outDur = (piece.end - piece.start) / piece.speed;
      if (
        piece.clip === clip &&
        rawTime >= piece.start - 0.02 &&
        rawTime <= piece.end + 0.02
      ) {
        const within = Math.max(0, Math.min(piece.end - piece.start, rawTime - piece.start));
        return acc + within / piece.speed;
      }
      if (piece.clip === clip && fallback == null) fallback = acc;
      acc += outDur;
    }
    return fallback ?? acc / 2;
  };

  const mt = main.times;
  const insertTime = mt["insert-tracker"] ?? mt["safety-done"] ?? main.duration;
  let lastWaitBeforeYes = 0;
  for (const marker of main.markers) {
    if (!/^wait-start-\d+$/.test(marker.name)) continue;
    const raw = mt[marker.name];
    if (raw != null && raw < insertTime && raw > lastWaitBeforeYes) lastWaitBeforeYes = raw;
  }
  const tt = tracker?.times ?? {};
  const keyFrames = [
    ["landing", "main", (mt["landing-ready"] ?? 0) + 0.15],
    ["onboarding", "main", (mt["sheet-open"] ?? 0) + 0.25],
    ["home", "main", (mt["home-ready"] ?? 0) + 0.45],
    ["confirm", "main", Math.max(0, lastWaitBeforeYes - 0.9)],
    ["placed", "main", posterTime],
    [
      "shield",
      "main",
      mt["safety-done"] != null
        ? Math.max(0, mt["safety-done"] - 0.25)
        : (mt["toast-at"] ?? 0) + 0.25,
    ],
    ["delivered", tracker ? "tracker" : "main", tracker ? (tt["delivered-at"] ?? 0) + 0.55 : posterTime],
    ["how-it-works", "main", (mt["how-ready"] ?? 0) + 1.2],
  ].map(([label, clip, raw]) => {
    const time = Math.max(0, Math.min(mp4Info.duration - 0.05, finalTimeFor(clip, raw)));
    return { label, time };
  });
  log(`contact sheet frames: ${keyFrames.map((f) => `${f.label}@${f.time.toFixed(1)}s`).join(", ")}`);

  const sheet = path.join(shotsDir, "demo-contact-sheet.png");
  const thumbWidth = 200;
  const frameDir = path.join(editDir, "sheet");
  await mkdir(frameDir, { recursive: true });
  keyFrames.forEach((frame, index) => {
    runFfmpeg(
      [
        "-ss",
        frame.time.toFixed(3),
        "-i",
        mp4,
        "-frames:v",
        "1",
        "-vf",
        `scale=${thumbWidth}:-2`,
        path.join(frameDir, `frame-${String(index).padStart(2, "0")}.png`),
      ],
      `contact frame ${frame.label}`,
    );
  });
  runFfmpeg(
    [
      "-framerate",
      "1",
      "-i",
      path.join(frameDir, "frame-%02d.png"),
      "-frames:v",
      "1",
      "-vf",
      "tile=4x2:padding=6:margin=6:color=0xf3f0e8",
      sheet,
    ],
    "contact sheet (8 key frames)",
  );

  const [mp4Stat, webmStat, posterStat] = await Promise.all([
    stat(mp4),
    stat(webm),
    stat(posterPath),
  ]);
  const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(2)} MB`;
  log("=== demo video output ===");
  log(
    `twiggy-demo.mp4:  ${mp4Info.width}x${mp4Info.height}, ${mp4Info.duration.toFixed(2)}s, ${mb(mp4Stat.size)}`,
  );
  log(
    `twiggy-demo.webm: ${webmInfo.width}x${webmInfo.height}, ${webmInfo.duration.toFixed(2)}s, ${mb(webmStat.size)}`,
  );
  log(`poster: ${posterPath} (${mb(posterStat.size)})`);
  log(`contact sheet: ${sheet}`);
  if (mp4Info.duration < 35 || mp4Info.duration > 45) {
    log(`WARN: final duration ${mp4Info.duration.toFixed(1)}s is outside the 35-45s target`);
  }
  if (mp4Stat.size > 5 * 1024 * 1024) log("WARN: mp4 exceeds 5 MB");
  if (webmStat.size > 5 * 1024 * 1024) log("WARN: webm exceeds 5 MB");
}

async function main() {
  await mkdir(rawDir, { recursive: true });
  const executablePath = chromeExecutable();
  const browser = await chromium.launch({
    headless: true,
    executablePath,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--autoplay-policy=no-user-gesture-required"],
  });
  let dishMessage = process.env.DEMO_TRACKER_DISH || null;
  let dishName = null;
  try {
    if (!skipMain) {
      dishMessage = await recordMain(browser);
    }
    if (existsSync(mainJson)) {
      const mainMeta = JSON.parse(await readFile(mainJson, "utf8"));
      dishName = mainMeta.addedDishName || dishName;
      if (!dishMessage) dishMessage = mainMeta.addedDishMessage || dishMessage;
    }
    if (!skipTracker) {
      await recordTracker(browser, dishMessage, dishName);
    }
  } finally {
    await browser.close();
  }
  if (!noPost && !process.argv.includes("--record-only")) await postProcess();
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
