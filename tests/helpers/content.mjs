import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  parseFrontmatter,
  validateFrontmatter,
  validatePublishedText,
} from "../../scripts/lib/docs-validation.mjs";

const projectRoot = fileURLToPath(new URL("../../", import.meta.url));

export function pageFile(page) {
  const normalized = page.replace(/^\//, "").replace(/\.mdx$/, "");
  return normalized === "" || normalized === "index"
    ? "index.mdx"
    : `${normalized}.mdx`;
}

export function readPage(page) {
  return readFileSync(resolve(projectRoot, pageFile(page)), "utf8");
}

export function assertFrontmatter(page, text = readPage(page)) {
  assert.deepEqual(validateFrontmatter(pageFile(page), text), []);
}

export function assertNoBannedText(page, text = readPage(page)) {
  assert.deepEqual(validatePublishedText(pageFile(page), text), []);
}

export function assertPages(pages) {
  for (const page of pages) {
    const path = resolve(projectRoot, pageFile(page));
    assert.ok(existsSync(path), `Missing page: ${pageFile(page)}`);
    const text = readFileSync(path, "utf8");
    assertFrontmatter(page, text);
    assertNoBannedText(page, text);
  }
}

export function headingHierarchy(text) {
  const { body } = parseFrontmatter(text);
  return [...body.matchAll(/^(#{1,6})\s+(.+?)\s*$/gm)].map((match) => [
    match[1].length,
    match[2],
  ]);
}

export function sectionBody(text, heading) {
  const { body } = parseFrontmatter(text);
  const lines = body.replaceAll("\r\n", "\n").split("\n");
  const index = lines.findIndex((line) => {
    const match = /^(#{1,6})\s+(.+?)\s*$/.exec(line);
    return match?.[2] === heading;
  });
  assert.notEqual(index, -1, `Missing section: ${heading}`);

  const level = /^#+/.exec(lines[index])[0].length;
  let end = lines.length;
  for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
    const match = /^(#{1,6})\s+/.exec(lines[cursor]);
    if (match && match[1].length <= level) {
      end = cursor;
      break;
    }
  }
  return lines.slice(index + 1, end).join("\n").trim();
}

export function assertContainsExactLines(label, text, expectedLines) {
  const lines = new Set(text.replaceAll("\r\n", "\n").split("\n"));
  for (const line of expectedLines) {
    assert.ok(lines.has(line), `${label} is missing exact source line: ${line}`);
  }
}
