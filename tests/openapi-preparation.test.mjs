import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  SOURCE_SHA256,
  buildCoverage,
  canonicalHash,
  compareCoverage,
  compareSourceToPrepared,
  operationSlug,
  prepareOpenApi,
  verifyPreparedTransformations,
} from "../scripts/lib/openapi.mjs";
import { syntheticExampleChanges } from "../scripts/lib/synthetic-examples.mjs";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const artifactNames = [
  "openapi.json",
  "openapi-coverage.json",
  "openapi-provenance.json",
];
const fixtureExpectations = Object.freeze({
  sourceSha256:
    "54f644dd824b55a23c5628a5314ec4c6cd6402476405b63d1cc3c09b9fad20c9",
  outputSha256:
    "a2851d9c689006824281d163e15176a6f2c3033e8d6310f8a452bc123a929714",
  coverageSha256:
    "0c54987a452088b39eb2f0450738a3cd738a0f0080efd3cfd7cd7c4bd1b00ec3",
  transformationsSha256:
    "6d074aa8b617bcd521d62aec91b4ad9124b4610d0f39c5554eec6e1abb48eb01",
  generatedAt: "2026-08-05T00:00:00.000Z",
  counts: Object.freeze({
    paths: 2,
    operations: 2,
    schemas: 2,
    webhooks: 2,
  }),
});

function byteHash(value) {
  return createHash("sha256").update(value).digest("hex");
}

function copyTrackedArtifacts(directory) {
  for (const name of artifactNames) {
    copyFileSync(join(projectRoot, name), join(directory, name));
  }
}

function writeFixtureSource(directory) {
  const sourcePath = join(directory, "fixture-source.json");
  const sourceText = `${JSON.stringify(makeFixture(), null, 2)}\n`;
  assert.equal(byteHash(sourceText), fixtureExpectations.sourceSha256);
  writeFileSync(sourcePath, sourceText);
  return sourcePath;
}

function fixtureArtifactOptions(sourcePath, outputDirectory) {
  return {
    sourcePath,
    outputDirectory,
    expectedSourceSha256: fixtureExpectations.sourceSha256,
    expectedSourceBasename: basename(sourcePath),
    deterministicTimestamp: fixtureExpectations.generatedAt,
    expectedOutputSha256: fixtureExpectations.outputSha256,
    expectedCoverageSha256: fixtureExpectations.coverageSha256,
    expectedTransformationsSha256:
      fixtureExpectations.transformationsSha256,
    expectedCounts: fixtureExpectations.counts,
  };
}

function operation(operationId, tag, responses = { "200": { description: "OK" } }) {
  return {
    operationId,
    tags: [tag],
    parameters: [
      {
        name: "limit",
        in: "query",
        schema: { type: "integer" },
      },
    ],
    responses,
  };
}

function webhook(name) {
  const legacy = {
    type: "object",
    required: ["type", "data", "createdAt"],
    properties: {
      type: { type: "string", const: name },
      data: { $ref: "#/components/schemas/Customer" },
      createdAt: { type: "integer" },
    },
  };
  const v3 = {
    type: "object",
    required: ["id", "type", "resource", "data"],
    properties: {
      id: { type: "string" },
      type: { type: "string", const: name },
      resource: {
        type: "object",
        properties: {
          id: { type: "string" },
          type: { type: "string", const: "customer" },
        },
      },
      data: {
        type: "object",
        properties: {
          object: { $ref: "#/components/schemas/Customer" },
        },
      },
    },
  };

  return {
    post: {
      operationId: name,
      summary: name,
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: { oneOf: [legacy, v3] },
            examples: {
              legacy: { value: { type: name, createdAt: 1 } },
              v3: { value: { id: "evt_123", type: name } },
            },
          },
        },
      },
      responses: {
        "200": { description: "Accepted" },
      },
    },
  };
}

function makeFixture() {
  return {
    openapi: "3.1.0",
    info: { title: "Swipelux API v3 [Beta]", version: "3.0.0" },
    servers: [{ url: "https://platform.example.com" }],
    security: [{ apiKey: [] }],
    "x-tagGroups": [
      {
        name: "API v3",
        tags: ["Customer Profiles", "Task submissions"],
      },
    ],
    paths: {
      "/v3/customers": {
        parameters: [
          {
            name: "X-Tenant",
            in: "header",
            schema: { type: "string" },
          },
        ],
        get: operation("listCustomerProfiles", "Customer Profiles", {
          "200": {
            description: "OK",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Customer" },
              },
            },
          },
          "400": {
            description: "Bad request",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Error" },
              },
            },
          },
        }),
      },
      "/v3/customers/{customerId}/tasks": {
        post: operation(
          "createCustomerTaskSubmission",
          "Task submissions",
          { "201": { description: "Created" } },
        ),
      },
    },
    webhooks: {
      "customer.created": webhook("customer.created"),
      "customer.updated": webhook("customer.updated"),
    },
    components: {
      securitySchemes: {
        apiKey: { type: "apiKey", in: "header", name: "X-API-Key" },
        serviceToken: { type: "http", scheme: "bearer" },
        uploadToken: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
      },
      schemas: {
        Customer: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string" } },
        },
        Error: {
          type: "object",
          properties: { message: { type: "string" } },
        },
      },
    },
  };
}

test("replaces company emails only inside public examples", () => {
  const source = makeFixture();
  source.info.description = "Contact support@swipelux.com";
  source.components.schemas.Customer.properties.email = {
    type: "string",
    example: "developer@swipelux.com",
  };
  const content =
    source.paths["/v3/customers"].get.responses["200"].content["application/json"];
  content.examples = {
    customer: {
      summary: "Sample customer",
      value: {
        id: "cus_Qs4Eat0pmv5FPfvGlf",
        email: "developer@swipelux.com",
        nested: [{ email: "customer@example.com" }],
      },
    },
  };

  const { spec, transformations } = prepareOpenApi(source, SOURCE_SHA256);
  const prepared =
    spec.paths["/v3/customers"].get.responses["200"].content["application/json"];
  assert.deepEqual(prepared.examples["Sample customer"].value, {
    id: "cus_Qs4Eat0pmv5FPfvGlf",
    email: "developer@example.com",
    nested: [{ email: "customer@example.com" }],
  });
  assert.equal(
    spec.components.schemas.Customer.properties.email.example,
    "developer@example.com",
  );
  assert.equal(spec.info.description, "Contact support@swipelux.com");
  assert.equal(content.examples.customer.value.email, "developer@swipelux.com");
  compareSourceToPrepared(source, spec, transformations);
  verifyPreparedTransformations(spec, transformations);
});

test("replaces fingerprinted values only inside public examples", () => {
  const retired = "cus_Qs4Eat0pmv5FPfvGlf";
  const synthetic = "cus_4mT8xN2pQ7rV6sL1dZ9y";
  const replacements = new Map([
    [createHash("sha256").update(retired).digest("hex"), synthetic],
  ]);
  const spec = {
    info: { description: retired },
    components: {
      schemas: {
        Customer: { properties: { id: { type: "string", example: retired } } },
      },
    },
    paths: {
      "/v3/customers": {
        get: {
          responses: {
            200: {
              content: {
                "application/json": {
                  examples: {
                    customer: { value: { id: retired, nested: [{ id: retired }] } },
                  },
                },
              },
            },
          },
        },
      },
    },
  };

  assert.deepEqual(syntheticExampleChanges(spec, replacements), [
    {
      pointer: "/components/schemas/Customer/properties/id/example",
      value: synthetic,
    },
    {
      pointer:
        "/paths/~1v3~1customers/get/responses/200/content/application~1json/examples",
      value: {
        customer: { value: { id: synthetic, nested: [{ id: synthetic }] } },
      },
    },
  ]);
  assert.deepEqual(syntheticExampleChanges(spec), []);
});

test("canonicalHash sorts object keys recursively but preserves array order", () => {
  const left = {
    z: 1,
    nested: { b: 2, a: [{ y: 2, x: 1 }, "second"] },
  };
  const right = {
    nested: { a: [{ x: 1, y: 2 }, "second"], b: 2 },
    z: 1,
  };
  const reorderedArray = {
    nested: { a: ["second", { x: 1, y: 2 }], b: 2 },
    z: 1,
  };

  assert.equal(canonicalHash(left), canonicalHash(right));
  assert.notEqual(canonicalHash(left), canonicalHash(reorderedArray));
  assert.match(canonicalHash(left), /^[a-f0-9]{64}$/);
});

test("operationSlug creates stable tag and operation path segments", () => {
  assert.equal(
    operationSlug("Task submissions", "createCustomerTaskSubmission"),
    "task-submissions/create-customer-task-submission",
  );
  assert.equal(operationSlug("customer.created"), "customer-created");
});

test("rejects a source hash mismatch", () => {
  assert.throws(
    () => prepareOpenApi(makeFixture(), "wrong"),
    /source SHA-256/i,
  );
});

test("rejects non-v3 HTTP paths", () => {
  const bad = makeFixture();
  bad.paths["/v2/customers"] = {
    get: operation("legacyCustomers", "Customers"),
  };

  assert.throws(
    () => prepareOpenApi(bad, SOURCE_SHA256),
    /non-v3 path/i,
  );
});

test("rejects missing and duplicate operationIds", () => {
  const missing = makeFixture();
  delete missing.paths["/v3/customers"].get.operationId;
  assert.throws(
    () => prepareOpenApi(missing, SOURCE_SHA256),
    /missing operationId/i,
  );

  const duplicate = makeFixture();
  duplicate.paths["/v3/customers/{customerId}/tasks"].post.operationId =
    "listCustomerProfiles";
  assert.throws(
    () => prepareOpenApi(duplicate, SOURCE_SHA256),
    /duplicate operationId/i,
  );
});

test("removes only legacy customer webhook branches and keeps v3 examples", () => {
  const source = makeFixture();
  const original = structuredClone(source);
  const { spec, transformations } = prepareOpenApi(source, SOURCE_SHA256);

  for (const name of ["customer.created", "customer.updated"]) {
    const media =
      spec.webhooks[name].post.requestBody.content["application/json"];
    assert.equal(media.schema.oneOf, undefined);
    assert.equal(media.examples.legacy, undefined);
    assert.ok(media.examples.v3);
    assert.equal(media.schema.properties.type.const, name);
  }

  assert.deepEqual(source, original, "prepareOpenApi must not mutate the source");
  assert.deepEqual(
    transformations
      .filter(
        (item) =>
          item.pointer.startsWith("/webhooks/") &&
          item.pointer.includes("/requestBody/"),
      )
      .map(({ pointer, reason }) => ({ pointer, reason })),
    [
      {
        pointer:
          "/webhooks/customer.created/post/requestBody/content/application~1json/examples/legacy",
        reason: "Remove the legacy customer.created webhook example.",
      },
      {
        pointer:
          "/webhooks/customer.created/post/requestBody/content/application~1json/schema",
        reason: "Publish only the v3 customer.created webhook envelope.",
      },
      {
        pointer:
          "/webhooks/customer.updated/post/requestBody/content/application~1json/examples/legacy",
        reason: "Remove the legacy customer.updated webhook example.",
      },
      {
        pointer:
          "/webhooks/customer.updated/post/requestBody/content/application~1json/schema",
        reason: "Publish only the v3 customer.updated webhook envelope.",
      },
    ],
  );
  assert.deepEqual(
    transformations
      .filter(
        (item) =>
          item.pointer.startsWith("/webhooks/") &&
          item.pointer.endsWith("/x-mint/href"),
      )
      .map(({ pointer, reason }) => ({ pointer, reason })),
    [
      {
        pointer: "/webhooks/customer.created/post/x-mint/href",
        reason: "Assign a stable Mintlify URL to the webhook operation.",
      },
      {
        pointer: "/webhooks/customer.updated/post/x-mint/href",
        reason: "Assign a stable Mintlify URL to the webhook operation.",
      },
    ],
  );
});

test("rewrites legacy version references in the documents upload contract", () => {
  const reason = "Remove legacy API version references from the public contract.";
  const source = makeFixture();
  source.paths["/v3/customers/{customerId}/documents"] = {
    post: {
      ...operation("uploadCustomerDocument", "Documents", {
        "201": { description: "Created" },
      }),
      description: "Consume a storageKey returned by the V2 direct-upload flow.",
      requestBody: {
        content: {
          "application/json": {
            schema: {
              type: "object",
              properties: {
                storageKey: {
                  type: "string",
                  description:
                    "Opaque storageKey returned by POST /v2/documents/direct-upload.",
                },
              },
            },
          },
        },
      },
    },
  };

  const { spec, transformations } = prepareOpenApi(source, SOURCE_SHA256);
  const upload = spec.paths["/v3/customers/{customerId}/documents"].post;
  assert.doesNotMatch(upload.description, /v2/i);
  assert.doesNotMatch(
    upload.requestBody.content["application/json"].schema.properties.storageKey
      .description,
    /v2/i,
  );
  assert.equal(
    transformations.filter((item) => item.reason === reason).length,
    2,
  );
  assert.doesNotThrow(() =>
    compareSourceToPrepared(source, spec, transformations),
  );

  const clean = prepareOpenApi(makeFixture(), SOURCE_SHA256);
  assert.equal(
    clean.transformations.some((item) => item.reason === reason),
    false,
  );
});

test("publishes X-API-Key and upload-token authentication only", () => {
  const { spec } = prepareOpenApi(makeFixture(), SOURCE_SHA256);
  assert.deepEqual(Object.keys(spec.components.securitySchemes), [
    "apiKey",
    "uploadToken",
  ]);
  assert.deepEqual(spec.security, [{ apiKey: [] }]);
});

test("uses product-facing labels in the generated API Reference", () => {
  const { spec } = prepareOpenApi(makeFixture(), SOURCE_SHA256);
  assert.equal(spec.info.title, "Swipelux API");
  assert.equal(spec["x-tagGroups"][0].name, "API");
});

test("rejects deleting security schemes referenced globally or by operations", () => {
  const globalReference = makeFixture();
  globalReference.security = [{ serviceToken: [] }];
  assert.throws(
    () => prepareOpenApi(globalReference, SOURCE_SHA256),
    /serviceToken.*global security requirement/i,
  );

  const operationReference = makeFixture();
  operationReference.paths["/v3/customers"].get.security = [
    { serviceToken: [] },
  ];
  assert.throws(
    () => prepareOpenApi(operationReference, SOURCE_SHA256),
    /serviceToken.*GET \/v3\/customers/i,
  );
});

test("assigns stable unique endpoint and webhook hrefs", () => {
  const { spec, preparedCoverage } = prepareOpenApi(
    makeFixture(),
    SOURCE_SHA256,
  );

  assert.equal(
    spec.paths["/v3/customers"].get["x-mint"].href,
    "/api-reference/customer-profiles/list-customer-profiles",
  );
  assert.equal(
    spec.paths["/v3/customers/{customerId}/tasks"].post["x-mint"].href,
    "/api-reference/task-submissions/create-customer-task-submission",
  );
  assert.equal(
    spec.webhooks["customer.created"].post["x-mint"].href,
    "/api-reference/webhooks/customer-created",
  );
  assert.deepEqual(
    preparedCoverage.webhooks.map(({ name, href }) => ({ name, href })),
    [
      {
        name: "customer.created",
        href: "/api-reference/webhooks/customer-created",
      },
      {
        name: "customer.updated",
        href: "/api-reference/webhooks/customer-updated",
      },
    ],
  );

  const hrefs = [
    ...preparedCoverage.operations.map((entry) => entry.href),
    ...preparedCoverage.webhooks.map((entry) => entry.href),
  ];
  assert.equal(new Set(hrefs).size, hrefs.length);
  for (const { name, href } of preparedCoverage.webhooks) {
    assert.equal(spec.webhooks[name].post["x-mint"].href, href);
  }
  assert.doesNotThrow(() =>
    compareCoverage(preparedCoverage, buildCoverage(spec)),
  );
});

test("preserves existing webhook x-mint fields while assigning hrefs", () => {
  const source = makeFixture();
  source.webhooks["customer.created"].post["x-mint"] = {
    metadata: { title: "Customer created event" },
    content: "Webhook-specific guidance",
  };

  const { spec } = prepareOpenApi(source, SOURCE_SHA256);
  const xMint = spec.webhooks["customer.created"].post["x-mint"];
  assert.deepEqual(xMint.metadata, { title: "Customer created event" });
  assert.equal(xMint.href, "/api-reference/webhooks/customer-created");
  assert.match(
    xMint.content,
    /^Verify the raw request body[\s\S]*`svix-signature`[\s\S]*\n\nWebhook-specific guidance$/,
  );
});

test("publishes webhook events without API key authentication", () => {
  const { spec } = prepareOpenApi(makeFixture(), SOURCE_SHA256);
  for (const name of ["customer.created", "customer.updated"]) {
    assert.deepEqual(spec.webhooks[name].post.security, []);
  }
  assert.deepEqual(spec.paths["/v3/customers"].get.security, undefined);
  assert.deepEqual(spec.security, [{ apiKey: [] }]);
});

test("rewrites internal descriptions only while the upstream text is unchanged", () => {
  const reason = "Describe the operation without internal implementation terms.";
  const withDescription = (description) => {
    const source = makeFixture();
    source.paths["/v3/sandbox/tasks"] = {
      post: {
        ...operation("createSandboxTask", "sandbox", {
          "201": { description: "Created" },
        }),
        description,
      },
    };
    return source;
  };

  const current = prepareOpenApi(
    withDescription(
      "Creates a canonical sandbox task scoped to a customer, capability, or transfer.",
    ),
    SOURCE_SHA256,
  );
  assert.equal(
    current.spec.paths["/v3/sandbox/tasks"].post.description,
    "Creates a sandbox task for a customer, capability, or transfer.",
  );
  assert.equal(
    current.transformations.filter((item) => item.reason === reason).length,
    1,
  );

  const changedUpstream = prepareOpenApi(
    withDescription("Creates a sandbox task with a new upstream description."),
    SOURCE_SHA256,
  );
  assert.equal(
    changedUpstream.spec.paths["/v3/sandbox/tasks"].post.description,
    "Creates a sandbox task with a new upstream description.",
  );
  assert.equal(
    changedUpstream.transformations.some((item) => item.reason === reason),
    false,
  );
});

test("labels union options and names examples without reordering them", () => {
  const source = makeFixture();
  const errorBranch = (code) => ({
    type: "object",
    properties: {
      type: {
        type: "string",
        enum: [`https://docs.swipelux.com/errors/${code.replaceAll("_", "-")}`],
      },
      code: { type: "string", enum: [code] },
    },
  });
  const createTask = source.paths["/v3/customers/{customerId}/tasks"].post;
  createTask.requestBody = {
    content: {
      "application/json": {
        schema: {
          oneOf: [
            { type: "object", properties: { type: { const: "individual" } } },
            { type: "object", properties: { type: { const: "business" } } },
          ],
        },
        examples: {
          minimalIndividual: {
            summary: "Minimal individual",
            value: { type: "individual" },
          },
          minimalBusiness: {
            summary: "Minimal business",
            value: { type: "business" },
          },
          unnamed: { value: { type: "individual" } },
        },
      },
    },
  };
  createTask.responses["409"] = {
    description: "Conflict",
    content: {
      "application/problem+json": {
        schema: {
          oneOf: [
            errorBranch("duplicate_external_id"),
            errorBranch("idempotency_conflict"),
          ],
        },
      },
    },
  };

  const { spec, transformations } = prepareOpenApi(source, SOURCE_SHA256);
  const prepared = spec.paths["/v3/customers/{customerId}/tasks"].post;
  const media = prepared.requestBody.content["application/json"];
  assert.deepEqual(
    media.schema.oneOf.map(({ title }) => title),
    ["individual", "business"],
  );
  assert.deepEqual(Object.keys(media.examples), [
    "Minimal individual",
    "Minimal business",
    "unnamed",
  ]);
  assert.deepEqual(
    prepared.responses["409"].content["application/problem+json"].schema.oneOf.map(
      ({ title }) => title,
    ),
    ["duplicate_external_id", "idempotency_conflict"],
  );
  assert.doesNotThrow(() =>
    compareSourceToPrepared(source, spec, transformations),
  );
});

test("published destination examples use the payout currency of each local rail", () => {
  const spec = JSON.parse(readFileSync(join(projectRoot, "openapi.json"), "utf8"));
  const create = spec.paths["/v3/customers/{customerId}/recipients/{recipientId}/destinations"].post;
  const options = create.requestBody.content["application/json"].schema.oneOf;
  const examples = new Map(options.map(({ properties }) => [
    properties.type.enum[0], properties.currency.example,
  ]));
  for (const [type, currency] of Object.entries({
    sepa: "EUR", spei: "MXN", pse: "COP", transfers_3_0: "ARS",
    pix: "BRL", pix_safe: "BRL", ach: "USD", swift: "USD",
  })) {
    assert.equal(examples.get(type), currency, type);
  }
  assert.equal(examples.has("ted"), false);
});

test("holds back unreleased destination types from unions and type enums", () => {
  const reason =
    "Hold back a destination type that is not yet available to developers.";
  const destination = (type) => ({
    type: "object",
    properties: { type: { type: "string", enum: [type] } },
  });
  const source = makeFixture();
  const createTask = source.paths["/v3/customers/{customerId}/tasks"].post;
  createTask.requestBody = {
    content: {
      "application/json": {
        schema: {
          oneOf: [
            destination("pix_safe"),
            // A title where wallet's label lands once ted is held back.
            { ...destination("ted"), title: "TED" },
            destination("wallet"),
          ],
        },
      },
    },
  };
  createTask.responses["201"] = {
    description: "Created",
    content: {
      "application/json": {
        schema: {
          anyOf: [
            { anyOf: [destination("pix_safe"), destination("wallet")] },
            { anyOf: [destination("ted"), destination("ted")] },
          ],
        },
      },
    },
  };
  source.components.schemas.Destination = {
    type: "object",
    properties: {
      type: { type: "string", enum: ["pix", "pix_safe", "ted", "wallet"] },
      destinationTypes: {
        type: "array",
        items: { type: "string", enum: ["pix", "pix_safe", "ted"] },
      },
    },
  };
  source["x-swipelux-payment-methods"] = [
    { id: "pix_pooled", destinationTypes: ["pix", "pix_safe", "ted"] },
    { id: "ach_pooled", destinationTypes: ["ach"] },
  ];

  const { spec, transformations } = prepareOpenApi(source, SOURCE_SHA256);
  const prepared = spec.paths["/v3/customers/{customerId}/tasks"].post;
  assert.deepEqual(
    prepared.requestBody.content["application/json"].schema.oneOf.map(
      ({ properties }) => properties.type.enum[0],
    ),
    ["pix_safe", "wallet"],
  );
  assert.deepEqual(
    prepared.responses["201"].content["application/json"].schema.anyOf.map(
      ({ anyOf }) => anyOf.map(({ properties }) => properties.type.enum[0]),
    ),
    [["pix_safe", "wallet"]],
  );
  assert.deepEqual(spec.components.schemas.Destination.properties.type.enum, [
    "pix",
    "pix_safe",
    "wallet",
  ]);
  assert.deepEqual(
    spec.components.schemas.Destination.properties.destinationTypes.items.enum,
    ["pix", "pix_safe"],
  );
  assert.deepEqual(
    spec["x-swipelux-payment-methods"].map(
      ({ destinationTypes }) => destinationTypes,
    ),
    [["pix", "pix_safe"], ["ach"]],
  );
  assert.equal(JSON.stringify(spec).includes('"ted"'), false);
  assert.equal(
    transformations.filter((item) => item.reason === reason).length,
    5,
  );
  assert.doesNotThrow(() =>
    compareSourceToPrepared(source, spec, transformations),
  );
  assert.doesNotThrow(() => verifyPreparedTransformations(spec, transformations));

  // A hold-back record may only remove unreleased options.
  const unionPointer =
    "/paths/~1v3~1customers~1{customerId}~1tasks/post/requestBody/content/application~1json/schema/oneOf";
  const altered = structuredClone(spec);
  const alteredUnion =
    altered.paths["/v3/customers/{customerId}/tasks"].post.requestBody.content[
      "application/json"
    ].schema.oneOf;
  alteredUnion[1].properties.label = { type: "string" };
  const alteredRecords = transformations.map((item) =>
    item.pointer === unionPointer
      ? { ...item, afterHash: canonicalHash(alteredUnion) }
      : item,
  );
  assert.throws(
    () => compareSourceToPrepared(source, altered, alteredRecords),
    /outside recorded transformation pointers/,
  );
  const unheld = structuredClone(source);
  const unheldTask = unheld.paths["/v3/customers/{customerId}/tasks"].post;
  unheldTask.requestBody.content["application/json"].schema.oneOf.splice(1, 1);
  unheldTask.responses["201"].content["application/json"].schema.anyOf.pop();
  unheld.components.schemas.Destination.properties.type.enum.splice(2, 1);
  assert.throws(
    () => compareSourceToPrepared(unheld, spec, transformations),
    /unreleased destination pointers changed/i,
  );

  const leaked = structuredClone(spec);
  leaked.components.schemas.Destination.properties.type.enum.push("ted");
  assert.throws(
    () => verifyPreparedTransformations(leaked, transformations),
    /unreleased destination type ted/,
  );

  const released = prepareOpenApi(makeFixture(), SOURCE_SHA256);
  assert.equal(
    released.transformations.some((item) => item.reason === reason),
    false,
  );
});

test("fails closed on unreleased destination shapes it cannot hold back", () => {
  const destination = (type) => ({
    type: "object",
    properties: { type: { type: "string", enum: [type] } },
  });
  const withRequestSchema = (schema) => {
    const source = makeFixture();
    source.paths["/v3/customers/{customerId}/tasks"].post.requestBody = {
      content: { "application/json": { schema } },
    };
    return source;
  };
  const cases = [
    {
      message: /every union option is unreleased/i,
      schema: { oneOf: [destination("ted"), destination("ted")] },
    },
    {
      message: /every enum value is unreleased/i,
      schema: {
        type: "object",
        properties: { type: { type: "string", enum: ["ted", "ted"] } },
      },
    },
    {
      message: /unsupported discriminator mapping/i,
      schema: {
        oneOf: [destination("pix"), destination("ted")],
        discriminator: {
          propertyName: "type",
          mapping: { pix: "#/components/schemas/Customer", ted: "#/components/schemas/Error" },
        },
      },
    },
    {
      message: /nested unreleased destination transformations/i,
      schema: {
        oneOf: [
          destination("ted"),
          {
            type: "object",
            properties: { type: { type: "string", enum: ["pix", "ted"] } },
          },
        ],
      },
    },
    {
      message: /unreleased destination type ted/i,
      schema: { type: "string", examples: ["ted"] },
    },
  ];

  for (const { message, schema } of cases) {
    assert.throws(
      () => prepareOpenApi(withRequestSchema(schema), SOURCE_SHA256),
      message,
    );
  }
});

test("rejects non-object webhook x-mint containers", () => {
  for (const invalid of [null, [], "invalid"]) {
    const source = makeFixture();
    source.webhooks["customer.created"].post["x-mint"] = invalid;
    assert.throws(
      () => prepareOpenApi(source, SOURCE_SHA256),
      /x-mint must be an object for webhook customer\.created/i,
    );
  }
});

test("rejects non-object x-mint metadata", () => {
  for (const invalid of [null, [], "invalid", 42, true]) {
    const webhookSource = makeFixture();
    webhookSource.webhooks["customer.created"].post["x-mint"] = {
      metadata: invalid,
    };
    assert.throws(
      () => prepareOpenApi(webhookSource, SOURCE_SHA256),
      /x-mint\.metadata must be an object for webhook customer\.created/i,
    );

    const operationSource = makeFixture();
    operationSource.paths["/v3/customers"].get["x-mint"] = {
      metadata: invalid,
    };
    assert.throws(
      () => prepareOpenApi(operationSource, SOURCE_SHA256),
      /x-mint\.metadata must be an object for GET \/v3\/customers/i,
    );
  }
});

test("assigns href groups independently of source tag order", () => {
  const first = makeFixture();
  first.paths["/v3/customers"].get.tags = ["Zeta group", "Alpha group"];
  const second = structuredClone(first);
  second.paths["/v3/customers"].get.tags.reverse();

  const firstHref = prepareOpenApi(first, SOURCE_SHA256).spec.paths[
    "/v3/customers"
  ].get["x-mint"].href;
  const secondHref = prepareOpenApi(second, SOURCE_SHA256).spec.paths[
    "/v3/customers"
  ].get["x-mint"].href;

  assert.equal(firstHref, secondHref);
  assert.equal(
    firstHref,
    "/api-reference/alpha-group/list-customer-profiles",
  );
});

test("rejects duplicate generated hrefs", () => {
  const bad = makeFixture();
  bad.paths["/v3/customers/{customerId}/tasks"].post.tags = [
    "Customer Profiles",
  ];
  bad.paths["/v3/customers/{customerId}/tasks"].post.operationId =
    "list-customer-profiles";

  assert.throws(
    () => prepareOpenApi(bad, SOURCE_SHA256),
    /duplicate generated href/i,
  );
});

test("rejects dangling internal refs", () => {
  const bad = makeFixture();
  bad.paths["/v3/customers"].get.responses["200"].content[
    "application/json"
  ].schema.$ref = "#/components/schemas/Missing";

  assert.throws(
    () => prepareOpenApi(bad, SOURCE_SHA256),
    /dangling internal.*ref/i,
  );
});

test("resolves percent-encoded internal JSON Pointer fragments", () => {
  const source = makeFixture();
  source.components.schemas["Customer Record"] = {
    type: "object",
    properties: { id: { type: "string" } },
  };
  source.paths["/v3/customers"].get.responses["200"].content[
    "application/json"
  ].schema.$ref =
    "#%2Fcomponents%2Fschemas%2FCustomer%20Record";

  assert.doesNotThrow(() => prepareOpenApi(source, SOURCE_SHA256));

  source.paths["/v3/customers"].get.responses["200"].content[
    "application/json"
  ].schema.$ref = "#%2Fcomponents%2Fschemas%2FMissing";
  assert.throws(
    () => prepareOpenApi(source, SOURCE_SHA256),
    /dangling internal.*ref/i,
  );
});

test("rejects invalid JSON Pointer tilde escapes in internal refs", () => {
  const source = makeFixture();
  source.paths["/v3/customers"].get.responses["200"].content[
    "application/json"
  ].schema.$ref = "#/components/schemas/Customer~2Record";

  assert.throws(
    () => prepareOpenApi(source, SOURCE_SHA256),
    /invalid JSON pointer escape.*~2/i,
  );
});

test("buildCoverage returns sorted exact operation, webhook, and schema entries", () => {
  const { spec } = prepareOpenApi(makeFixture(), SOURCE_SHA256);
  const coverage = buildCoverage(spec);

  assert.deepEqual(
    coverage.operations.map(({ method, path, operationId, href }) => ({
      method,
      path,
      operationId,
      href,
    })),
    [
      {
        method: "get",
        path: "/v3/customers",
        operationId: "listCustomerProfiles",
        href: "/api-reference/customer-profiles/list-customer-profiles",
      },
      {
        method: "post",
        path: "/v3/customers/{customerId}/tasks",
        operationId: "createCustomerTaskSubmission",
        href: "/api-reference/task-submissions/create-customer-task-submission",
      },
    ],
  );
  assert.deepEqual(
    coverage.components.map((entry) => entry.name),
    ["Customer", "Error"],
  );
  assert.equal(coverage.webhooks.length, 2);
  for (const collection of Object.values(coverage)) {
    for (const entry of collection) assert.match(entry.hash, /^[a-f0-9]{64}$/);
  }
});

test("buildCoverage uses locale-independent lexical sorting", () => {
  const { spec } = prepareOpenApi(makeFixture(), SOURCE_SHA256);
  spec.components.schemas = {
    alpha: { type: "string" },
    Zed: { type: "string" },
  };

  assert.deepEqual(
    buildCoverage(spec).components.map((entry) => entry.name),
    ["Zed", "alpha"],
  );
});

test("compareCoverage names the changed canonical collection", () => {
  const coverage = buildCoverage(
    prepareOpenApi(makeFixture(), SOURCE_SHA256).spec,
  );

  for (const collection of ["operations", "webhooks", "components"]) {
    const changed = structuredClone(coverage);
    changed[collection][0].hash = "0".repeat(64);
    assert.throws(
      () => compareCoverage(coverage, changed),
      new RegExp(`${collection} coverage changed`, "i"),
    );
  }

  const missingOperations = structuredClone(coverage);
  delete missingOperations.operations;
  assert.throws(
    () => compareCoverage(coverage, missingOperations),
    /operations coverage changed/i,
  );
});

test("compareSourceToPrepared enforces exact retained semantics", () => {
  const source = makeFixture();
  const { spec, transformations } = prepareOpenApi(source, SOURCE_SHA256);

  assert.doesNotThrow(() =>
    compareSourceToPrepared(source, spec, transformations),
  );

  const cases = [
    {
      message: /path-method-operationId set changed/i,
      mutate(value) {
        value.paths["/v3/customers"].get.operationId = "renamedOperation";
      },
    },
    {
      message: /servers changed/i,
      mutate(value) {
        value.servers[0].url = "https://other.example.com";
      },
    },
    {
      message: /parameters changed/i,
      mutate(value) {
        value.paths["/v3/customers"].parameters[0].name = "X-Other";
      },
    },
    {
      message: /response codes changed/i,
      mutate(value) {
        delete value.paths["/v3/customers"].get.responses["400"];
      },
    },
    {
      message: /component schema names changed/i,
      mutate(value) {
        delete value.components.schemas.Error;
      },
    },
    {
      message: /internal refs changed/i,
      mutate(value) {
        value.paths["/v3/customers"].get.responses["200"].content[
          "application/json"
        ].schema.$ref = "#/components/schemas/Error";
      },
    },
    {
      message: /outside recorded transformation pointers/i,
      mutate(value) {
        value.paths["/v3/customers"].get.summary = "Unexpected rewrite";
      },
    },
  ];

  for (const { message, mutate } of cases) {
    const changed = structuredClone(spec);
    mutate(changed);
    assert.throws(
      () => compareSourceToPrepared(source, changed, transformations),
      message,
    );
  }
});

test("compareSourceToPrepared rejects unexpected transformation pointers", () => {
  const source = makeFixture();
  const { spec, transformations } = prepareOpenApi(source, SOURCE_SHA256);
  const unexpected = [
    ...transformations,
    {
      pointer: "/info/version",
      reason: "Unexpected rewrite",
      beforeHash: canonicalHash(source.info.version),
      afterHash: canonicalHash(spec.info.version),
    },
  ];

  assert.throws(
    () => compareSourceToPrepared(source, spec, unexpected),
    /unexpected transformation pointer/i,
  );
});

test("verification rejects a mutated OpenAPI artifact with an updated self-hash", () => {
  const directory = mkdtempSync(join(tmpdir(), "swipelux-openapi-tamper-"));

  try {
    copyTrackedArtifacts(directory);
    const openApiPath = join(directory, "openapi.json");
    const provenancePath = join(directory, "openapi-provenance.json");
    const openApi = JSON.parse(readFileSync(openApiPath, "utf8"));
    const provenance = JSON.parse(readFileSync(provenancePath, "utf8"));

    openApi.info.description = "Self-attested mutation";
    const openApiText = `${JSON.stringify(openApi, null, 2)}\n`;
    provenance.output.sha256 = byteHash(openApiText);
    writeFileSync(openApiPath, openApiText);
    writeFileSync(
      provenancePath,
      `${JSON.stringify(provenance, null, 2)}\n`,
    );

    const verifyResult = spawnSync(
      process.execPath,
      [join(projectRoot, "scripts/verify-openapi.mjs")],
      { cwd: directory, encoding: "utf8" },
    );
    assert.notEqual(verifyResult.status, 0, verifyResult.stdout);
    assert.match(verifyResult.stderr, /trusted OpenAPI output SHA-256/i);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("verification rejects self-attested transformation metadata", () => {
  const directory = mkdtempSync(join(tmpdir(), "swipelux-openapi-transform-"));

  try {
    copyTrackedArtifacts(directory);
    const provenancePath = join(directory, "openapi-provenance.json");
    const provenance = JSON.parse(readFileSync(provenancePath, "utf8"));
    provenance.transformations[0].beforeHash = "0".repeat(64);
    provenance.transformationsSha256 = canonicalHash(
      provenance.transformations,
    );
    writeFileSync(
      provenancePath,
      `${JSON.stringify(provenance, null, 2)}\n`,
    );

    const verifyResult = spawnSync(
      process.execPath,
      [join(projectRoot, "scripts/verify-openapi.mjs")],
      { cwd: directory, encoding: "utf8" },
    );
    assert.notEqual(verifyResult.status, 0, verifyResult.stdout);
    assert.match(verifyResult.stderr, /trusted transformation digest/i);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("verification rejects an untrusted coverage artifact encoding", () => {
  const directory = mkdtempSync(join(tmpdir(), "swipelux-openapi-coverage-"));

  try {
    copyTrackedArtifacts(directory);
    const coveragePath = join(directory, "openapi-coverage.json");
    const provenancePath = join(directory, "openapi-provenance.json");
    const coverage = JSON.parse(readFileSync(coveragePath, "utf8"));
    const coverageText = `${JSON.stringify(coverage)}\n`;
    const provenance = JSON.parse(readFileSync(provenancePath, "utf8"));
    provenance.coverage.sha256 = byteHash(coverageText);
    writeFileSync(coveragePath, coverageText);
    writeFileSync(
      provenancePath,
      `${JSON.stringify(provenance, null, 2)}\n`,
    );

    const verifyResult = spawnSync(
      process.execPath,
      [join(projectRoot, "scripts/verify-openapi.mjs")],
      { cwd: directory, encoding: "utf8" },
    );
    assert.notEqual(verifyResult.status, 0, verifyResult.stdout);
    assert.match(verifyResult.stderr, /trusted coverage SHA-256/i);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("prepares, verifies, and replays deterministic fixture artifacts", async () => {
  const { prepareOpenApiArtifacts, verifyOpenApiArtifacts } = await import(
    "../scripts/lib/openapi-artifacts.mjs"
  );
  const directory = mkdtempSync(join(tmpdir(), "swipelux-openapi-e2e-"));

  try {
    const sourcePath = writeFixtureSource(directory);
    const firstOutput = join(directory, "first");
    const secondOutput = join(directory, "second");
    mkdirSync(firstOutput);
    mkdirSync(secondOutput);

    const first = prepareOpenApiArtifacts(
      fixtureArtifactOptions(sourcePath, firstOutput),
    );
    const second = prepareOpenApiArtifacts(
      fixtureArtifactOptions(sourcePath, secondOutput),
    );
    assert.deepEqual(first.counts, fixtureExpectations.counts);
    assert.deepEqual(second.counts, fixtureExpectations.counts);

    const verified = verifyOpenApiArtifacts({
      ...fixtureArtifactOptions(sourcePath, firstOutput),
      directory: firstOutput,
      sourcePath,
      expectedGeneratedAt: fixtureExpectations.generatedAt,
    });
    assert.deepEqual(verified.counts, fixtureExpectations.counts);

    for (const name of artifactNames) {
      assert.deepEqual(
        readFileSync(join(firstOutput, name)),
        readFileSync(join(secondOutput, name)),
        `${name} must regenerate byte-identically`,
      );
    }

    const provenanceText = readFileSync(
      join(firstOutput, "openapi-provenance.json"),
      "utf8",
    );
    const provenance = JSON.parse(provenanceText);
    assert.equal(provenance.generatedAt, fixtureExpectations.generatedAt);
    assert.equal(provenance.source.basename, basename(sourcePath));
    assert.equal(provenanceText.includes(sourcePath), false);

    writeFileSync(
      sourcePath,
      `${readFileSync(sourcePath, "utf8")} `,
    );
    assert.throws(
      () =>
        verifyOpenApiArtifacts({
          ...fixtureArtifactOptions(sourcePath, firstOutput),
          directory: firstOutput,
          sourcePath,
          expectedGeneratedAt: fixtureExpectations.generatedAt,
        }),
      /source SHA-256 mismatch/i,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("artifact preparation requires an explicit whole-second timestamp", async () => {
  const { prepareOpenApiArtifacts } = await import(
    "../scripts/lib/openapi-artifacts.mjs"
  );
  const directory = mkdtempSync(join(tmpdir(), "swipelux-openapi-time-"));

  try {
    const sourcePath = writeFixtureSource(directory);
    const outputDirectory = join(directory, "artifacts");
    const options = fixtureArtifactOptions(sourcePath, outputDirectory);

    assert.throws(
      () =>
        prepareOpenApiArtifacts({
          ...options,
          deterministicTimestamp: undefined,
        }),
      /whole-second ISO-8601 timestamp/i,
    );
    assert.throws(
      () =>
        prepareOpenApiArtifacts({
          ...options,
          deterministicTimestamp: "2026-08-05T00:00:00.123Z",
        }),
      /whole-second ISO-8601 timestamp/i,
    );
    assert.equal(existsSync(outputDirectory), false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("production preparation CLI rejects a wrong-hash fixture", () => {
  const directory = mkdtempSync(join(tmpdir(), "swipelux-openapi-cli-"));

  try {
    const sourcePath = writeFixtureSource(directory);
    const prepareResult = spawnSync(
      process.execPath,
      [join(projectRoot, "scripts/prepare-openapi.mjs"), sourcePath],
      { cwd: directory, encoding: "utf8" },
    );
    assert.notEqual(prepareResult.status, 0, prepareResult.stdout);
    assert.match(prepareResult.stderr, /source SHA-256 mismatch/i);
    for (const name of artifactNames) {
      assert.equal(existsSync(join(directory, name)), false);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("mid-install failure rolls back the complete tracked artifact set", async () => {
  const { prepareOpenApiArtifacts } = await import(
    "../scripts/lib/openapi-artifacts.mjs"
  );
  const directory = mkdtempSync(join(tmpdir(), "swipelux-openapi-rollback-"));

  try {
    const sourcePath = writeFixtureSource(directory);
    const outputDirectory = join(directory, "artifacts");
    mkdirSync(outputDirectory);
    copyTrackedArtifacts(outputDirectory);
    const original = Object.fromEntries(
      artifactNames.map((name) => [
        name,
        readFileSync(join(outputDirectory, name)),
      ]),
    );
    let injected = false;

    assert.throws(
      () =>
        prepareOpenApiArtifacts({
          ...fixtureArtifactOptions(sourcePath, outputDirectory),
          installFile(stagedPath, destinationPath) {
            if (
              !injected &&
              basename(destinationPath) === "openapi-coverage.json"
            ) {
              injected = true;
              throw new Error("injected mid-install failure");
            }
            renameSync(stagedPath, destinationPath);
          },
        }),
      /injected mid-install failure/i,
    );
    assert.equal(injected, true);

    for (const name of artifactNames) {
      assert.deepEqual(readFileSync(join(outputDirectory, name)), original[name]);
    }

    const verifyResult = spawnSync(
      process.execPath,
      [join(projectRoot, "scripts/verify-openapi.mjs")],
      { cwd: outputDirectory, encoding: "utf8" },
    );
    assert.equal(verifyResult.status, 0, verifyResult.stderr);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
