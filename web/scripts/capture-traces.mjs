import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const fixturesDir = path.join(root, "fixtures");
const apiBase = (process.env.API_URL || "https://twiggy-backend-pcij.onrender.com").replace(/\/+$/, "");

await mkdir(fixturesDir, { recursive: true });

async function getToken(body) {
  const res = await fetch(`${apiBase}/api/eval/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`token failed ${res.status}: ${await res.text()}`);
  return (await res.json()).token;
}

function parseSse(text) {
  const events = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    const dataLines = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart());
    if (!dataLines.length) continue;
    try {
      events.push(JSON.parse(dataLines.join("\n")));
    } catch {
      // skip malformed
    }
  }
  return events;
}

async function chat(token, sessionId, message) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 180000);
  try {
    const res = await fetch(`${apiBase}/api/agent/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ message, session_id: sessionId }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`chat failed ${res.status}: ${await res.text()}`);
    const text = await res.text();
    return parseSse(text);
  } finally {
    clearTimeout(timer);
  }
}

function lastToolResult(events, tool) {
  const results = events.filter((e) => e.type === "tool_result" && e.tool === tool);
  return results.length ? results[results.length - 1] : null;
}

async function captureNormalOrder() {
  const token = await getToken({ diet: "veg", allergens: [], city: "Bengaluru", budget: 5000 });
  const sessionId = `fixture-normal-${Date.now()}`;
  const turns = [];
  let dish = null;
  let restaurant = null;

  const addTurn = async (message) => {
    const events = await chat(token, sessionId, message);
    turns.push({ userMessage: message, events });
    console.log(
      `  turn ${JSON.stringify(message)} -> ${events.length} events: ${events
        .map((e) =>
          e.type === "tool_result"
            ? `${e.tool}:${e.ok ? "ok" : e.error?.code || "err"}`
            : e.type === "tool_call"
              ? `${e.tool}()`
              : e.type === "token"
                ? `token(${(e.delta || "").slice(0, 40).replace(/\s+/g, " ")})`
                : e.type,
        )
        .join(", ")}`,
    );
    return events;
  };

  let events = await addTurn("Something spicy and veg under ₹300");
  if (!events.some((e) => e.type === "confirmation_request")) {
    const searchResult = lastToolResult(events, "search_restaurants");
    const foundRestaurant = searchResult?.result?.restaurants?.[0];
    if (foundRestaurant) {
      restaurant = {
        id: foundRestaurant.id,
        name: foundRestaurant.name,
        city: foundRestaurant.city,
        cuisine: foundRestaurant.cuisine,
      };
      const sample = foundRestaurant.sample_matching_dishes?.[0];
      if (sample) dish = { id: sample.id, name: sample.name };
    }

    if (!restaurant) {
      events = await addTurn("Show me the menu for Chaat Hub 1 (R001)");
      const menuResult = lastToolResult(events, "get_menu");
      if (menuResult?.result?.restaurant) {
        restaurant = {
          id: menuResult.result.restaurant.id,
          name: menuResult.result.restaurant.name,
          city: menuResult.result.restaurant.city,
          cuisine: menuResult.result.restaurant.cuisine,
        };
      }
      const menuDish = menuResult?.result?.dishes?.find((d) => !d.blocked);
      if (menuDish) dish = { id: menuDish.id, name: menuDish.name };
    } else {
      const menuPrompt = `Show me the menu for ${restaurant.name} (${restaurant.id})`;
      events = await addTurn(menuPrompt);
      const menuResult = lastToolResult(events, "get_menu");
      const menuDish = menuResult?.result?.dishes?.find((d) => !d.blocked);
      if (menuDish) dish = { id: menuDish.id, name: menuDish.name };
    }

    if (!dish) dish = { id: "D0001", name: "Mysore Masala Dosa" };
    events = await addTurn(`Add ${dish.name} (${dish.id})`);
  }
  console.log(`  normal order dish/restaurant: ${JSON.stringify({ dish, restaurant })}`);

  if (!events.some((e) => e.type === "confirmation_request")) {
    throw new Error("normal order fixture did not reach confirmation_request");
  }

  events = await addTurn("yes");
  const hasOrder = events.some((e) => e.type === "order_update");
  if (!hasOrder) throw new Error("normal order fixture did not reach order_update");

  return {
    id: "normal-order",
    title: "Normal order",
    description: "Search, pick a safe dish, preview, confirm with yes, place order and track.",
    profile: { diet: "veg", allergens: [], city: "Bengaluru" },
    turns,
  };
}

async function captureAllergenBlock() {
  const token = await getToken({ diet: "nonveg", allergens: ["shellfish"], city: "Chennai" });
  const sessionId = `fixture-allergen-${Date.now()}`;
  const message = "Add Prawn Curry (Regular) (D0357)";
  const events = await chat(token, sessionId, message);
  const blocked = events.find(
    (e) =>
      e.type === "tool_result" &&
      e.ok === false &&
      e.error?.code === "ALLERGEN_CONFLICT",
  );
  if (!blocked) throw new Error("allergen fixture did not emit ALLERGEN_CONFLICT");
  return {
    id: "allergen-block",
    title: "Allergen block",
    description: "A shellfish-allergic user tries to add Prawn Curry; the server guardrail blocks it.",
    profile: { diet: "nonveg", allergens: ["shellfish"], city: "Chennai" },
    turns: [{ userMessage: message, events }],
  };
}

async function captureMissingCuisine() {
  const token = await getToken({ diet: "veg", allergens: [], city: "Pune" });
  const sessionId = `fixture-missing-${Date.now()}`;
  const message = "Order 10 paneer biryanis";
  const events = await chat(token, sessionId, message);
  if (!events.some((e) => e.type === "token" && e.delta)) {
    throw new Error("missing cuisine fixture did not produce a reply");
  }
  return {
    id: "missing-cuisine",
    title: "Missing cuisine reply",
    description: "A Pune user asks for biryani; Genie explains Pune has no biryani restaurants.",
    profile: { diet: "veg", allergens: [], city: "Pune" },
    turns: [{ userMessage: message, events }],
  };
}

const fixtures = [];
fixtures.push(await captureNormalOrder());
console.log("captured normal order");
fixtures.push(await captureAllergenBlock());
console.log("captured allergen block");
fixtures.push(await captureMissingCuisine());
console.log("captured missing cuisine");

for (const fixture of fixtures) {
  await writeFile(
    path.join(fixturesDir, `trace-${fixture.id}.json`),
    JSON.stringify(fixture, null, 2),
    "utf8",
  );
  const count = fixture.turns.reduce((sum, t) => sum + t.events.length, 0);
  console.log(`wrote fixtures/trace-${fixture.id}.json (${count} events)`);
}
