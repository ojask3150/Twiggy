import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const outFile = path.join(__dirname, "pexels-candidates.json");

const dishes = [
  ["Egg Biryani", "egg biryani"],
  ["Hyderabadi Chicken Biryani", "hyderabadi chicken biryani"],
  ["Mutton Biryani", "mutton biryani"],
  ["Paneer Biryani", "paneer biryani"],
  ["Veg Dum Biryani", "veg dum biryani"],
  ["Chilli Paneer", "chilli paneer"],
  ["Egg Fried Rice", "egg fried rice"],
  ["Kung Pao Chicken", "kung pao chicken"],
  ["Schezwan Fried Rice", "schezwan fried rice"],
  ["Veg Hakka Noodles", "hakka noodles"],
  ["Veg Manchurian", "veg manchurian"],
  ["Chocolate Brownie", "chocolate brownie"],
  ["Fruit Custard", "fruit custard"],
  ["Gulab Jamun", "gulab jamun"],
  ["Peanut Chikki", "peanut chikki"],
  ["Rasmalai", "rasmalai"],
  ["Grilled Chicken Bowl", "grilled chicken bowl"],
  ["Millet Khichdi", "khichdi"],
  ["Paneer Tikka Salad", "paneer tikka salad"],
  ["Quinoa Salad", "quinoa salad"],
  ["Sprouts Chaat", "sprouts chaat"],
  ["Aloo Paratha", "aloo paratha"],
  ["Butter Chicken", "butter chicken"],
  ["Chole Bhature", "chole bhature"],
  ["Dal Makhani", "dal makhani"],
  ["Jeera Rice", "jeera rice"],
  ["Kadai Paneer", "kadai paneer"],
  ["Paneer Butter Masala", "paneer butter masala"],
  ["Rogan Josh", "rogan josh"],
  ["Crab Masala", "crab masala"],
  ["Fish Fry", "fish fry"],
  ["Prawn Curry", "prawn curry"],
  ["Veg Thali", "veg thali"],
  ["Chettinad Chicken", "chettinad chicken"],
  ["Idli Sambar", "idli sambar"],
  ["Lemon Rice", "lemon rice"],
  ["Masala Dosa", "masala dosa"],
  ["Medu Vada", "medu vada"],
  ["Mysore Masala Dosa", "mysore masala dosa"],
  ["Rava Upma", "upma"],
  ["Bhel Puri", "bhel puri"],
  ["Chicken Kathi Roll", "chicken kathi roll"],
  ["Dabeli", "dabeli"],
  ["Pani Puri", "pani puri"],
  ["Pav Bhaji", "pav bhaji"],
  ["Vada Pav", "vada pav"],
];

const userAgent =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  args: ["--no-sandbox", "--disable-blink-features=AutomationControlled"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, userAgent });
const results = {};

async function scrape(query) {
  const url = `https://www.pexels.com/search/${encodeURIComponent(query)}/`;
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.locator('a[href*="/photo/"] img').first().waitFor({ timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(800);
  return page.evaluate(() => {
    const links = Array.from(document.querySelectorAll('a[href*="/photo/"]'));
    const seen = new Set();
    const out = [];
    for (const a of links) {
      const href = a.getAttribute("href");
      if (!href || seen.has(href)) continue;
      const img = a.querySelector("img");
      if (!img) continue;
      seen.add(href);
      let container = a;
      for (let i = 0; i < 4 && container.parentElement; i++) container = container.parentElement;
      const dl = container.querySelector('a[href*="dl=pexels-"]')?.getAttribute("href") || "";
      out.push({ href: `https://www.pexels.com${href}`, img: img.src, alt: img.alt || "", dl });
      if (out.length >= 6) break;
    }
    return out;
  });
}

try {
  for (const [dish, query] of dishes) {
    let items = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        items = await scrape(query);
        if (items.length > 0) break;
      } catch (error) {
        console.log(`retry ${dish}: ${error.message}`);
      }
      await page.waitForTimeout(1500);
    }
    results[dish] = { query, items };
    console.log(`${dish}: ${items.length} candidates`);
    await page.waitForTimeout(500);
  }
  await mkdir(path.dirname(outFile), { recursive: true });
  await writeFile(outFile, JSON.stringify(results, null, 2), "utf8");
  console.log(`saved ${outFile}`);
} finally {
  await browser.close();
}
