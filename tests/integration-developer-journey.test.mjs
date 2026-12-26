import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(path, "utf8");

function page(route) {
  return read(`${route}.mdx`);
}

test("homepage and overview lead with outcomes and the product demo", () => {
  const homepage = read("index.mdx");
  assert.match(homepage, /^title: "Build with Swipelux"$/m);
  for (const title of [
    "Start integrating",
    "Explore API",
    "Compliance and onboarding",
    "Receive funds",
    "Send funds",
    "Issue a bank account",
  ]) {
    assert.match(homepage, new RegExp(`title=["']${title}["']`));
  }
  assert.match(
    homepage,
    /<Card\b(?=[^>]*title=["']Issue a bank account["'])(?=[^>]*icon=["']building-columns["'])[^>]*>/,
  );
  assert.match(homepage, /https:\/\/demo\.swipelux\.com/);
  assert.match(homepage, /https:\/\/github\.com\/swipelux\/neobank-starter/);

  assert.match(page("integration/overview"), /```mermaid/);
});

test("onboarding and sandbox use capability and task readiness only", () => {
  const onboarding = [
    page("integration/onboarding/customers"),
    page("integration/onboarding/capabilities-and-requirements"),
    page("integration/sandbox"),
  ].join("\n");

  assert.match(
    page("integration/onboarding/capabilities-and-requirements"),
    /^title: "Capabilities and tasks"$/m,
  );
  assert.match(onboarding, /openTaskIds|open tasks/i);
  assert.doesNotMatch(onboarding, /customer verification state/i);
  assert.doesNotMatch(
    page("integration/sandbox"),
    /\/v3\/sandbox\/customers\/\{customerId\}\/verification/,
  );
});

test("webhooks document authenticated at-least-once processing", () => {
  const text = page("integration/webhooks");
  for (const value of [
    "svix-id",
    "svix-timestamp",
    "svix-signature",
    "raw request body",
    "at least once",
    "duplicate",
    "delayed",
    "out-of-order",
    "durable inbox",
    "return `2xx`",
    "refetch",
    "manual replay",
  ]) {
    assert.match(text, new RegExp(value, "i"));
  }
  assert.doesNotMatch(text, /contact Swipelux before subscribing/i);
  assert.doesNotMatch(text, /\/integration\/sync-and-reconciliation/);
});
