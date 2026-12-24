import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const candidates = JSON.parse(await readFile(path.join(__dirname, "pexels-candidates.json"), "utf8"));

export const selections = [
  ["Egg Biryani", "35071825"],
  ["Hyderabadi Chicken Biryani", "23830980"],
  ["Mutton Biryani", "9609856"],
  ["Paneer Biryani", "9609859"],
  ["Veg Dum Biryani", "7593267"],
  ["Chilli Paneer", "29631468"],
  ["Egg Fried Rice", "28503583"],
  ["Kung Pao Chicken", "30708204"],
  ["Schezwan Fried Rice", "35071826"],
  ["Veg Hakka Noodles", "14457500"],
  ["Veg Manchurian", "29631489"],
  ["Chocolate Brownie", "33312981"],
  ["Fruit Custard", "40288986"],
  ["Gulab Jamun", "7406888"],
  ["Peanut Chikki", "5865648"],
  ["Rasmalai", "8788869"],
  ["Grilled Chicken Bowl", "27969809"],
  ["Millet Khichdi", "6363501"],
  ["Paneer Tikka Salad", "20395267"],
  ["Quinoa Salad", "5175508"],
  ["Sprouts Chaat", "6613054"],
  ["Aloo Paratha", "20408462"],
  ["Butter Chicken", "29685054"],
  ["Chole Bhature", "11818239"],
  ["Dal Makhani", "37182514"],
  ["Jeera Rice", "28674713"],
  ["Kadai Paneer", "29684990"],
  ["Paneer Butter Masala", "9609838"],
  ["Rogan Josh", "30203309"],
  ["Crab Masala", "35267288"],
  ["Fish Fry", "37316378"],
  ["Prawn Curry", "15059057"],
  ["Veg Thali", "36885763"],
  ["Chettinad Chicken", "29684985"],
  ["Idli Sambar", "35514447"],
  ["Lemon Rice", "4595312"],
  ["Masala Dosa", "12392915"],
  ["Medu Vada", "38201889"],
  ["Mysore Masala Dosa", "32229637"],
  ["Rava Upma", "20408455"],
  ["Bhel Puri", "35213277"],
  ["Chicken Kathi Roll", "29173104"],
  ["Dabeli", "10675801"],
  ["Pani Puri", "13063312"],
  ["Pav Bhaji", "7625089"],
  ["Vada Pav", "17433353"],
];

function slugify(name) {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

const out = [];
for (const [dish, id] of selections) {
  const entry = candidates[dish];
  if (!entry) throw new Error(`No candidate group for ${dish}`);
  const item = entry.items.find((it) => it.href.includes(`-${id}/`) || it.href.includes(`-${id}`));
  if (!item) throw new Error(`No candidate ${id} for ${dish}`);
  const dl = item.dl.match(/dl=pexels-(.+?)-\d+\./);
  const photographer = dl ? dl[1] : "pexels-contributor";
  const base = `https://images.pexels.com/photos/${id}/pexels-photo-${id}.jpeg?auto=compress&cs=tinysrgb&w=900`;
  out.push({
    dish,
    slug: slugify(dish),
    id,
    photographer,
    page: item.href,
    image: base,
    originalImage: item.img,
    alt: item.alt.replace(/^Free /, "").replace(/ Stock Photo$/, ""),
  });
}

await mkdir(path.join(__dirname), { recursive: true });
await writeFile(path.join(__dirname, "dish-selection.json"), JSON.stringify(out, null, 2), "utf8");
console.log(`selected ${out.length} dishes`);
