import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  createOpenApiValidator,
  resolveReference as resolveDocumentReference,
} from "./openapi-validation.mjs";

const coverage = JSON.parse(readFileSync("openapi-coverage.json", "utf8"));
export const openapi = JSON.parse(readFileSync("openapi.json", "utf8"));
export const openApiValidator = createOpenApiValidator(openapi);

export const resolveReference = (value) =>
  resolveDocumentReference(openapi, value);

export function openApiOperation(method, path) {
  const pathItem = openapi.paths[path];
  assert.ok(pathItem, `Missing OpenAPI path ${path}`);
  const operation = pathItem[method];
  assert.ok(operation, `Missing OpenAPI operation ${method.toUpperCase()} ${path}`);
  return operation;
}

export function coverageOperation(method, path) {
  const matches = coverage.operations.filter(
    (candidate) => candidate.method === method && candidate.path === path,
  );
  assert.equal(
    matches.length,
    1,
    `Expected one coverage entry for ${method.toUpperCase()} ${path}`,
  );
  assert.equal(openApiOperation(method, path)["x-mint"]?.href, matches[0].href);
  return matches[0];
}

export function operationLinks(text) {
  return [...text.matchAll(/\[`([A-Z]+) ([^`]+)`\]\((\/api-reference\/[^)]+)\)/g)].map(
    (match) => ({
      method: match[1].toLowerCase(),
      path: match[2],
      href: match[3],
    }),
  );
}

export function assertHeadingOrder(text, headings) {
  const indexes = headings.map((heading) => text.indexOf(`## ${heading}`));
  assert.ok(
    indexes.every((index) => index >= 0),
    `Missing heading from ${headings.join(", ")}`,
  );
  assert.deepEqual(indexes, indexes.toSorted((left, right) => left - right));
}

export function hasCard(text, title, href) {
  return new RegExp(
    `<Card\\b(?=[^>]*\\btitle=["']${title}["'])(?=[^>]*\\bhref=["']${href}["'])[^>]*>`,
  ).test(text);
}
