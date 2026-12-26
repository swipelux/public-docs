import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { collectNavigationPages } from "../scripts/lib/docs-validation.mjs";
import {
  assertFrontmatter,
  assertNoBannedText,
  readPage,
} from "./helpers/content.mjs";
import { assertCurlMatchesOpenApi, curlExamples } from "./helpers/curl.mjs";
import {
  coverageOperation,
  openapi,
  operationLinks,
} from "./helpers/operations.mjs";

const PAGES = [
  "api-reference/introduction",
  "integration/webhooks",
  "integration/sandbox",
  "integration/go-live",
];

const config = JSON.parse(readFileSync("docs.json", "utf8"));

function requiredPage(page) {
  const text = readPage(page);
  assertFrontmatter(page, text);
  assertNoBannedText(page, text);
  return text;
}

test("publishes the operational pages once", () => {
  const navigation = collectNavigationPages(config.navigation);
  for (const page of PAGES) {
    requiredPage(page);
    assert.equal(navigation.filter((candidate) => candidate === page).length, 1);
  }
});

test("API Reference introduction owns write and problem conventions", () => {
  const text = requiredPage("api-reference/introduction");
  for (const value of [
    "Idempotency-Key",
    "Idempotency-Replayed",
    "application/problem+json",
    "errors[].pointer",
    "X-Request-Id",
    "correlationId",
  ]) {
    assert.ok(text.includes(value), `Missing ${value}`);
  }
  assert.match(text, /^## Make writes safe to retry$/m);
  assert.match(text, /^## Handle errors$/m);
  assert.match(text, /retry the identical method, path, and body with the same key/i);
  assert.match(text, /Do not reuse that key for a different operation or changed body/i);

  const links = operationLinks(text);
  assert.deepEqual(links, [
    {
      method: "post",
      path: "/v3/customers",
      href: coverageOperation("post", "/v3/customers").href,
    },
  ]);
  const examples = curlExamples("api-reference/introduction", text);
  assert.equal(examples.length, 1);
  assertCurlMatchesOpenApi(
    examples[0],
    "api-reference/introduction.mdx curl",
    /^YOUR_API_KEY$/,
  );
});

test("webhooks verify, persist, acknowledge, and refetch safely", () => {
  const text = requiredPage("integration/webhooks");
  const headings = [
    "Register only the events you need",
    "Verify before parsing",
    "Persist, acknowledge, then process",
    "Refetch current state",
    "Recover deliveries",
  ];
  const positions = headings.map((heading) => text.indexOf(`## ${heading}`));
  assert.ok(positions.every((position) => position >= 0));
  assert.deepEqual(positions, positions.toSorted((left, right) => left - right));

  const examples = curlExamples("integration/webhooks", text);
  assert.deepEqual(
    examples.map(({ method, path }) => `${method} ${path}`),
    ["post /v3/webhooks", "get /v3/transfers/{transferId}"],
  );
  for (const example of examples) {
    assertCurlMatchesOpenApi(example, "integration/webhooks.mdx curl");
  }
  const eventHref =
    openapi.webhooks["transfer.state_changed"].post["x-mint"].href;
  assert.ok(text.includes("[`transfer.state_changed`](" + eventHref + ")"));

  for (const header of ["svix-id", "svix-timestamp", "svix-signature"]) {
    assert.ok(text.includes(header));
  }
  const rawBody = text.indexOf("const rawBody = await request.text()");
  const verify = text.indexOf("verifier.verify(rawBody");
  const persist = text.indexOf("webhookInbox.insertIfAbsent");
  const response = text.indexOf("status: 204");
  assert.ok(rawBody >= 0 && rawBody < verify && verify < persist && persist < response);

  assert.match(text, /Delivery is at least once/i);
  assert.match(text, /duplicate, delayed, and out-of-order/i);
  assert.match(text, /uniqueness constraint on the envelope `id`/i);
  assert.match(text, /return `2xx` promptly[\s\S]{0,100}process it asynchronously/i);
  assert.match(text, /Do not use the envelope `attempt` field as a deduplication key/i);
  assert.match(text, /fetch its current state before updating your system/i);
  assert.match(text, /delivery logs[\s\S]{0,100}retry failed deliveries[\s\S]{0,100}manual replay/i);
  assert.doesNotMatch(text, /api\.deprecation|transfer\.created|contact Swipelux/i);
  assert.doesNotMatch(text, /exactly[- ]once|strictly ordered|retry after \d+/i);
});

test("Go live separates business activation from API customer onboarding", () => {
  const text = requiredPage("integration/go-live");
  assert.match(text, /integrating business[\s\S]{0,120}separate from the API customers/i);
  assert.match(text, /Create a production space/);
  assert.match(text, /KYB tab/i);
  assert.match(text, /https:\/\/www\.swipelux\.app\/kyb/);
  assert.match(text, /Only after[\s\S]{0,140}approved[\s\S]{0,140}create production API customers and transactions/i);
  for (const value of [
    "production credentials",
    "deployment configuration",
    "resource IDs",
    "production webhook endpoint",
  ]) {
    assert.match(text, new RegExp(value, "i"));
  }
  assert.match(text, /known customer and one low-value transaction/i);
  assert.match(text, /Expected result/);
  assert.match(text, /Owner/);
  assert.match(text, /Stop condition/);
  assert.match(text, /increase volume gradually/i);
  assert.doesNotMatch(
    text,
    /\/integration\/(?:api-reliability|sync-and-reconciliation|production-readiness|starter-kit|rules)/,
  );
});
