// Minimal, dependency-free Markdown for assistant replies: paragraphs, headings,
// emphasis, inline code, links, lists, blockquotes, rules, fenced code and GFM tables.

export type Align = "left" | "center" | "right" | null;

export type Inline =
  | { type: "text"; value: string }
  | { type: "strong"; children: Inline[] }
  | { type: "em"; children: Inline[] }
  | { type: "code"; value: string }
  | { type: "link"; href: string; children: Inline[] };

export type Block =
  | { type: "paragraph"; children: Inline[] }
  | { type: "heading"; level: number; children: Inline[] }
  | { type: "list"; ordered: boolean; items: Inline[][] }
  | { type: "table"; align: Align[]; header: Inline[][]; rows: Inline[][][] }
  | { type: "code"; value: string }
  | { type: "quote"; blocks: Block[] }
  | { type: "hr" };

const LIST_RE = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/;
const SAFE_URL = /^(https?:\/\/|mailto:|\/)/i;

function isSpace(char: string | undefined): boolean {
  return char === undefined || /\s/.test(char);
}

function isWord(char: string | undefined): boolean {
  return char !== undefined && /\w/.test(char);
}

function findClosing(text: string, marker: string, from: number): number {
  const mark = marker[0];
  let i = from;
  while (i <= text.length - marker.length) {
    if (text.startsWith(marker, i)) {
      const prev = text[i - 1];
      const next = text[i + marker.length];
      const partOfLonger = text[i - 1] === mark || next === mark;
      const badUnderscore = mark === "_" && isWord(next);
      if (!partOfLonger && !badUnderscore && !isSpace(prev)) return i;
      if (partOfLonger) {
        while (text[i + marker.length] === mark) i++;
      }
    }
    i++;
  }
  return -1;
}

function parseInline(text: string): Inline[] {
  const nodes: Inline[] = [];
  let buffer = "";
  let i = 0;

  const flush = () => {
    if (buffer) {
      nodes.push({ type: "text", value: buffer });
      buffer = "";
    }
  };

  while (i < text.length) {
    const char = text[i];

    if (char === "`") {
      const end = text.indexOf("`", i + 1);
      if (end > i + 1) {
        flush();
        nodes.push({ type: "code", value: text.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }

    if (char === "[") {
      const middle = text.indexOf("](", i + 1);
      const end = middle === -1 ? -1 : text.indexOf(")", middle + 2);
      if (middle !== -1 && end > middle + 2) {
        const href = text.slice(middle + 2, end).trim();
        if (SAFE_URL.test(href)) {
          flush();
          nodes.push({ type: "link", href, children: parseInline(text.slice(i + 1, middle)) });
          i = end + 1;
          continue;
        }
      }
    }

    if (char === "*" || char === "_") {
      const marker = text.startsWith(char.repeat(3), i)
        ? char.repeat(3)
        : text.startsWith(char.repeat(2), i)
          ? char.repeat(2)
          : char;
      const next = text[i + marker.length];
      const canOpen = !isSpace(next) && (char !== "_" || !isWord(text[i - 1]));
      if (canOpen) {
        const end = findClosing(text, marker, i + marker.length + 1);
        if (end !== -1) {
          flush();
          const children = parseInline(text.slice(i + marker.length, end));
          if (marker.length === 3) {
            nodes.push({ type: "strong", children: [{ type: "em", children }] });
          } else {
            nodes.push({ type: marker.length === 2 ? "strong" : "em", children });
          }
          i = end + marker.length;
          continue;
        }
      }
    }

    buffer += char;
    i++;
  }

  flush();
  return nodes;
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
  return trimmed.split("|").map((cell) => cell.trim());
}

function tableAlignments(line: string, columns: number): Align[] | null {
  const cells = splitTableRow(line);
  if (cells.length !== columns) return null;
  const align: Align[] = [];
  for (const cell of cells) {
    if (!/^:?-+:?$/.test(cell)) return null;
    align.push(
      cell.startsWith(":") && cell.endsWith(":")
        ? "center"
        : cell.endsWith(":")
          ? "right"
          : cell.startsWith(":")
            ? "left"
            : null,
    );
  }
  return align;
}

function isHr(line: string): boolean {
  return /^(?:-{3,}|\*{3,}|_{3,})$/.test(line);
}

function isTableStart(lines: string[], index: number): boolean {
  const line = lines[index];
  const next = lines[index + 1];
  if (!line.includes("|") || next === undefined || !next.includes("|")) return false;
  return tableAlignments(next, splitTableRow(line).length) !== null;
}

function isBlockStart(lines: string[], index: number): boolean {
  const trimmed = lines[index].trim();
  if (!trimmed) return true;
  if (/^```/.test(trimmed) || /^#{1,6}\s+/.test(trimmed) || isHr(trimmed)) return true;
  if (/^>\s?/.test(lines[index]) || LIST_RE.test(lines[index])) return true;
  return isTableStart(lines, index);
}

function parseBlocks(lines: string[]): Block[] {
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      i++;
      continue;
    }

    if (/^```/.test(trimmed)) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i].trim())) {
        code.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ type: "code", value: code.join("\n") });
      continue;
    }

    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(trimmed);
    if (heading) {
      blocks.push({
        type: "heading",
        level: heading[1].length,
        children: parseInline(heading[2]),
      });
      i++;
      continue;
    }

    if (isHr(trimmed)) {
      blocks.push({ type: "hr" });
      i++;
      continue;
    }

    if (/^>\s?/.test(line)) {
      const quote: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        quote.push(lines[i].replace(/^>\s?/, ""));
        i++;
      }
      blocks.push({ type: "quote", blocks: parseBlocks(quote) });
      continue;
    }

    if (isTableStart(lines, i)) {
      const header = splitTableRow(line).map((cell) => parseInline(cell));
      const align = tableAlignments(lines[i + 1], header.length) ?? header.map(() => null);
      i += 2;
      const rows: Inline[][][] = [];
      while (i < lines.length) {
        const rowLine = lines[i];
        if (!rowLine.trim() || !rowLine.includes("|") || isBlockStart(lines, i)) break;
        const cells = splitTableRow(rowLine);
        rows.push(
          Array.from({ length: header.length }, (_, column) =>
            parseInline(cells[column] ?? ""),
          ),
        );
        i++;
      }
      blocks.push({ type: "table", align, header, rows });
      continue;
    }

    const listMatch = LIST_RE.exec(line);
    if (listMatch) {
      const ordered = /\d/.test(listMatch[2]);
      const rawItems: string[] = [];
      while (i < lines.length) {
        const match = LIST_RE.exec(lines[i]);
        if (match) {
          if (/\d/.test(match[2]) !== ordered) break;
          rawItems.push(match[3].trim());
          i++;
          continue;
        }
        if (!lines[i].trim()) {
          let next = i + 1;
          while (next < lines.length && !lines[next].trim()) next++;
          const nextMatch = next < lines.length ? LIST_RE.exec(lines[next]) : null;
          if (nextMatch && /\d/.test(nextMatch[2]) === ordered) {
            i = next;
            continue;
          }
          break;
        }
        if (/^\s{2,}/.test(lines[i]) && !isBlockStart(lines, i) && rawItems.length > 0) {
          rawItems[rawItems.length - 1] += ` ${lines[i].trim()}`;
          i++;
          continue;
        }
        break;
      }
      blocks.push({ type: "list", ordered, items: rawItems.map((item) => parseInline(item)) });
      continue;
    }

    const paragraph: string[] = [trimmed];
    i++;
    while (i < lines.length && !isBlockStart(lines, i)) {
      paragraph.push(lines[i].trim());
      i++;
    }
    blocks.push({ type: "paragraph", children: parseInline(paragraph.join("\n")) });
  }

  return blocks;
}

export function parseMarkdown(source: string): Block[] {
  return parseBlocks(source.replace(/\r\n?/g, "\n").split("\n"));
}
