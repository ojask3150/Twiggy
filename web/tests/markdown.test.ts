import { describe, expect, it } from "vitest";
import { parseMarkdown } from "../lib/markdown";

describe("parseMarkdown", () => {
  it("parses bold, italic and bold-italic", () => {
    expect(parseMarkdown("**bold** and *italic* and ***both***")).toEqual([
      {
        type: "paragraph",
        children: [
          { type: "strong", children: [{ type: "text", value: "bold" }] },
          { type: "text", value: " and " },
          { type: "em", children: [{ type: "text", value: "italic" }] },
          { type: "text", value: " and " },
          {
            type: "strong",
            children: [{ type: "em", children: [{ type: "text", value: "both" }] }],
          },
        ],
      },
    ]);
  });

  it("parses a GFM table with inline formatting in cells", () => {
    const source = [
      "**Light & Veg Dinner (ready ≤30 minutes, under ₹300)**",
      "",
      "| Restaurant | Dish | Price | Spice Level | Prep time | Dish ID |",
      "|---|---|---|---|---|---|",
      "| **Urban Junction 109** (Street Food) | Bhel Puri - Regular | ₹92 | 2 | 10 min | D2701 |",
      "| Sweet Corner 85 (South Indian) | Mysore Masala Dosa - Regular | ₹272 | 4 | ~20 min | D2114 |",
      "",
      "**What to do next**",
      "",
      "- If you pick any dish **from a different restaurant**, your cart clears.",
      "",
      "* **Veg Manchurian (Large)** from Royal Co 19 - ₹286",
    ].join("\n");

    const blocks = parseMarkdown(source);
    expect(blocks.map((block) => block.type)).toEqual(["paragraph", "table", "paragraph", "list"]);

    const table = blocks[1];
    if (table.type !== "table") throw new Error("expected a table block");
    expect(table.header).toHaveLength(6);
    expect(table.align).toEqual([null, null, null, null, null, null]);
    expect(table.rows).toHaveLength(2);
    expect(table.rows[0][0]).toEqual([
      { type: "strong", children: [{ type: "text", value: "Urban Junction 109" }] },
      { type: "text", value: " (Street Food)" },
    ]);
    expect(table.rows[1][5]).toEqual([{ type: "text", value: "D2114" }]);

    const list = blocks[3];
    if (list.type !== "list") throw new Error("expected a list block");
    expect(list.ordered).toBe(false);
    expect(list.items).toHaveLength(2);
    expect(list.items[1][0]).toEqual({
      type: "strong",
      children: [{ type: "text", value: "Veg Manchurian (Large)" }],
    });
  });

  it("parses ordered lists, headings, inline code and safe links", () => {
    const blocks = parseMarkdown(
      "## What to do next\n\n1. Use `dish_id`\n2. Open [menu](https://example.com)\n3. Skip [bad](javascript:alert(1))",
    );
    expect(blocks[0]).toEqual({
      type: "heading",
      level: 2,
      children: [{ type: "text", value: "What to do next" }],
    });

    const list = blocks[1];
    if (list.type !== "list") throw new Error("expected a list block");
    expect(list.ordered).toBe(true);
    expect(list.items[0]).toEqual([
      { type: "text", value: "Use " },
      { type: "code", value: "dish_id" },
    ]);
    expect(list.items[1]).toEqual([
      { type: "text", value: "Open " },
      {
        type: "link",
        href: "https://example.com",
        children: [{ type: "text", value: "menu" }],
      },
    ]);
    expect(JSON.stringify(list.items[2])).not.toContain('"type":"link"');
    expect(JSON.stringify(list.items[2])).toContain("javascript:alert(1)");
  });

  it("keeps streaming fragments literal and ignores underscores inside words", () => {
    expect(parseMarkdown("**Light & Veg")).toEqual([
      { type: "paragraph", children: [{ type: "text", value: "**Light & Veg" }] },
    ]);
    expect(parseMarkdown("dish_id and __bold__")).toEqual([
      {
        type: "paragraph",
        children: [
          { type: "text", value: "dish_id and " },
          { type: "strong", children: [{ type: "text", value: "bold" }] },
        ],
      },
    ]);
  });

  it("parses fenced code, blockquotes, horizontal rules and column alignment", () => {
    const blocks = parseMarkdown(
      "```\na | b\n```\n\n> quoted **text**\n\n---\n\n| A | B |\n|:---|:---:|\n| 1 | 2 |",
    );
    expect(blocks.map((block) => block.type)).toEqual([
      "code",
      "quote",
      "hr",
      "table",
    ]);
    expect(blocks[0]).toEqual({ type: "code", value: "a | b" });
    const table = blocks[3];
    if (table.type !== "table") throw new Error("expected a table block");
    expect(table.align).toEqual(["left", "center"]);
  });
});
