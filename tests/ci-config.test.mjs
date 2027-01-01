import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { parseDocument } from "yaml";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const workflowPath = resolve(projectRoot, ".github/workflows/docs.yml");
const read = (path) => readFileSync(resolve(projectRoot, path), "utf8");
const redirectInventory = JSON.parse(read("docs/redirect-inventory.json"));

function loadWorkflow() {
  assert.ok(existsSync(workflowPath), ".github/workflows/docs.yml must exist");

  const document = parseDocument(read(".github/workflows/docs.yml"), {
    uniqueKeys: true,
  });
  assert.deepEqual(
    document.errors.map(({ message }) => message),
    [],
    "docs workflow must be valid YAML without duplicate keys",
  );
  return document.toJS();
}

function collectProperties(value, property, matches = []) {
  if (Array.isArray(value)) {
    value.forEach((item) => collectProperties(item, property, matches));
    return matches;
  }
  if (!value || typeof value !== "object") return matches;
  if (Object.hasOwn(value, property)) matches.push(value[property]);
  Object.values(value).forEach((item) =>
    collectProperties(item, property, matches),
  );
  return matches;
}

test("runs one least-privilege documentation verification job", () => {
  const workflow = loadWorkflow();

  assert.deepEqual(Object.keys(workflow).sort(), [
    "jobs",
    "name",
    "on",
    "permissions",
  ]);
  assert.equal(workflow.name, "Docs");
  assert.deepEqual(workflow.on, {
    pull_request: null,
    push: { branches: ["main"] },
  });
  assert.deepEqual(workflow.permissions, { contents: "read" });
  assert.deepEqual(collectProperties(workflow, "permissions"), [
    { contents: "read" },
  ]);

  assert.deepEqual(Object.keys(workflow.jobs), ["verify"]);
  const verify = workflow.jobs.verify;
  assert.deepEqual(Object.keys(verify).sort(), ["runs-on", "steps"]);
  assert.equal(verify["runs-on"], "ubuntu-latest");
  assert.equal(verify.steps.length, 4);

  const [checkout, setupNode, install, check] = verify.steps;
  assert.equal(checkout.uses, "actions/checkout@v4");
  assert.equal(setupNode.uses, "actions/setup-node@v4");
  assert.deepEqual(setupNode.with, {
    "node-version-file": ".nvmrc",
    cache: "npm",
  });
  assert.equal(install.run.trim(), "npm ci");
  assert.equal(check.run.trim(), "npm run check");

  assert.deepEqual(collectProperties(workflow, "secrets"), []);
  assert.deepEqual(collectProperties(workflow, "environment"), []);

  const workflowText = JSON.stringify(workflow);
  assert.doesNotMatch(workflowText, /\$\{\{\s*secrets\.|\bwrite\b/i);
  assert.doesNotMatch(
    workflowText,
    /\b(?:curl|wget)\b|https?:\/\/|\bdeploy(?:ment)?\b/i,
  );
});

test("documents redirect verification and policy release gates", () => {
  const readme = read("README.md");

  assert.match(
    readme,
    new RegExp(`${redirectInventory.length} redirects[^\\n]*verified`, "i"),
  );
  assert.match(
    readme,
    /`review-required`[^\n]*accountable legal\/compliance approval/i,
  );
  assert.match(
    readme,
    /jurisdiction-source contradictions[^\n]*production-release blocker[^\n]*until resolved/i,
  );
});
