import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";

import {
  openApiOperation,
  openApiValidator,
  resolveReference,
} from "./operations.mjs";

const PATH_VARIABLES = new Map([
  ["CUSTOMER_ID", "customerId"],
  ["CAPABILITY_ID", "capabilityId"],
  ["TASK_ID", "taskId"],
  ["ACCOUNT_ID", "accountId"],
  ["FLOW_WALLET_ID", "accountId"],
  ["PAYOUT_ACCOUNT_ID", "accountId"],
  ["BANK_ACCOUNT_ID", "accountId"],
  ["TRANSFER_ID", "transferId"],
  ["RELATED_PARTY_ID", "relatedPartyId"],
  ["DOCUMENT_ID", "documentId"],
]);

const BODY_VARIABLES = Object.freeze({
  CUSTOMER_ID: "cus_01JTESTCUSTOMER",
  CAPABILITY_ID: "ach_pooled",
  ACCOUNT_ID: "acc_01JTESTACCOUNT",
  FLOW_WALLET_ID: "acc_01JTESTFLOW",
  PAYOUT_ACCOUNT_ID: "acc_01JTESTPAYOUT",
  BANK_ACCOUNT_ID: "acc_01JTESTBANK",
  QUOTE_ID: "quo_01JTESTQUOTE",
  REQUIREMENT_ID: "req_01JTESTREQUIREMENT",
  DOCUMENT_ID: "doc_01JTESTDOCUMENT",
  TASK_REVISION: 1,
  TRANSFER_ID: "tr_01JTESTTRANSFER",
  STABLECOIN_CAPABILITY_ID: "stablecoin_transfers",
  SETTLEMENT_WALLET_ID: "acc_01JTESTSETTLEMENT",
  SOURCE_WALLET_ID: "acc_01JTESTSOURCE",
  PAYOUT_DESTINATION_ID: "acc_01JTESTDESTINATION",
  RECIPIENT_DESTINATION_ID: "dst_01JTESTRECIPIENT",
  WALLET_DESTINATION_ID: "dst_01JTESTWALLET",
});

export function bashBlocks(text) {
  return [...text.matchAll(/```bash(?:[ \t][^\n]*)?\n([\s\S]*?)```/g)].map((match) => match[1]);
}

function normalizePath(url) {
  let path = url
    .replace(/^https:\/\/platform\.swipelux\.com/, "")
    .replace(/^\$\{API_BASE\}/, "");

  for (const [variable, parameter] of PATH_VARIABLES) {
    path = path.replaceAll(`\${${variable}}`, `{${parameter}}`);
  }

  return path;
}

function parseJsonBody(block) {
  const heredoc = block.match(/--data\s+@-\s+<<'?JSON'?\n([\s\S]*?)\n\s*JSON(?:\n|$)/);
  if (heredoc) {
    const materializedNumbers = heredoc[1].replace(
      /\$\{([A-Z_][A-Z0-9_]*)\}/g,
      (value, name) =>
        typeof BODY_VARIABLES[name] === "number"
          ? String(BODY_VARIABLES[name])
          : value,
    );
    return JSON.parse(materializedNumbers);
  }

  const quoted = block.match(/--data\s+'([^']*)'/);
  if (quoted) return JSON.parse(quoted[1]);

  return undefined;
}

function parseCurl(block, label) {
  const methodMatch = block.match(/--request\s+([A-Z]+)/i);
  assert.ok(methodMatch, `${label} must declare an HTTP method`);

  const urlMatch = block.match(
    /["']((?:https:\/\/platform\.swipelux\.com|\$\{API_BASE\})\/v3\/[^"']+)["']/,
  );
  assert.ok(urlMatch, `${label} must use the shared base URL or API_BASE`);

  const headers = [...block.matchAll(/--header\s+["']([^"']+)["']/g)].map(
    (match) => match[1],
  );
  const forms = [...block.matchAll(/--form\s+["']([^"']+)["']/g)].map(
    (match) => match[1],
  );

  return {
    method: methodMatch[1].toLowerCase(),
    path: normalizePath(urlMatch[1]),
    headers,
    forms,
    body: parseJsonBody(block),
  };
}

function headerValues(example, name) {
  return example.headers
    .filter((header) => header.slice(0, header.indexOf(":")) === name)
    .map((header) => header.slice(header.indexOf(":") + 1).trim());
}

export function materializeBody(value) {
  if (Array.isArray(value)) return value.map(materializeBody);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, materializeBody(item)]),
    );
  }
  if (typeof value === "string") {
    const match = value.match(/^\$\{([A-Z_][A-Z0-9_]*)\}$/);
    if (match && Object.hasOwn(BODY_VARIABLES, match[1])) {
      return BODY_VARIABLES[match[1]];
    }
  }
  return value;
}

export function assertCurlMatchesOpenApi(
  example,
  label,
  apiKey = /^\$\{SWIPELUX_(?:SANDBOX_)?API_KEY\}$/,
) {
  const { method, path } = example;
  const { requestBody } = openApiOperation(method, path);

  assert.equal(headerValues(example, "X-API-Key").length, 1, `${label} needs X-API-Key`);
  assert.match(
    headerValues(example, "X-API-Key")[0],
    apiKey,
    `${label} must send the expected X-API-Key`,
  );

  const requiredHeaders = openApiValidator.requiredParameterNames(
    method,
    path,
    "header",
  );
  for (const name of requiredHeaders) {
    const values = headerValues(example, name);
    assert.equal(values.length, 1, `${label} requires one ${name} header`);
    const validation = openApiValidator.validateParameter(
      method,
      path,
      "header",
      name,
      values[0],
    );
    assert.equal(
      validation.valid,
      true,
      `${label} has an invalid ${name}: ${JSON.stringify(validation.errors)}`,
    );
  }
  assert.equal(
    headerValues(example, "Idempotency-Key").length,
    requiredHeaders.includes("Idempotency-Key") ? 1 : 0,
    `${label} must follow the operation's Idempotency-Key requirement`,
  );

  if (!requestBody) {
    assert.equal(example.body, undefined, `${label} must not send a JSON body`);
    assert.deepEqual(example.forms, [], `${label} must not send multipart fields`);
    return;
  }

  const { content } = resolveReference(requestBody);
  const multipart = content?.["multipart/form-data"];
  const sendsMultipart =
    multipart !== undefined && example.body === undefined && example.forms.length > 0;
  if (content?.["application/json"] && !sendsMultipart) {
    assert.notEqual(example.body, undefined, `${label} must send a JSON body`);
    assert.deepEqual(
      headerValues(example, "Content-Type"),
      ["application/json"],
      `${label} must send JSON as application/json`,
    );
    const validation = openApiValidator.validateRequestBody(
      method,
      path,
      materializeBody(example.body),
    );
    assert.equal(
      validation.valid,
      true,
      `${label} request body must match OpenAPI: ${JSON.stringify(validation.errors)}`,
    );
  } else if (multipart) {
    const fields = Object.fromEntries(
      example.forms.map((form) => {
        const separator = form.indexOf("=");
        return [form.slice(0, separator), form.slice(separator + 1)];
      }),
    );
    const validation = openApiValidator.validateRequestBody(
      method,
      path,
      fields,
      "multipart/form-data",
    );
    assert.equal(
      validation.valid,
      true,
      `${label} multipart body must match OpenAPI: ${JSON.stringify(validation.errors)}`,
    );
  } else {
    assert.fail(`${label} uses an unsupported request media type`);
  }
}

export function curlExamples(page, text) {
  return bashBlocks(text)
    .filter((block) => /(^|\n)\s*curl\s/.test(block))
    .map((block, index) => parseCurl(block, `${page}.mdx curl ${index + 1}`));
}

export function examplesFor(examples, method, path) {
  return examples.filter((example) => example.method === method && example.path === path);
}

export function containsBody(examples, expected) {
  return examples.some(({ body }) => isDeepStrictEqual(body, expected));
}
