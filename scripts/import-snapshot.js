import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  formatValidationReport,
  validateSnapshot
} from "./validate-feed.js";

const DEFAULT_SNAPSHOT_PATH = ".tmp/processed-snapshot.json";
const DEFAULT_BASE_URL = "http://127.0.0.1:8790";
const DEFAULT_SECRET_FILE = ".dev.vars";
const CHUNK_SIZE = 25; // Must match MAX_CHUNK_SIZE in src/import.js.
const MAX_ATTEMPTS = 4;

function parseArgs(argv) {
  const options = {
    snapshotPath: DEFAULT_SNAPSHOT_PATH,
    baseUrl: DEFAULT_BASE_URL,
    secretFile: DEFAULT_SECRET_FILE,
    runId: null,
    apply: false
  };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];

    if (argument === "--apply") {
      options.apply = true;
      continue;
    }

    const valueOptions = new Map([
      ["--snapshot", "snapshotPath"],
      ["--base-url", "baseUrl"],
      ["--secret-file", "secretFile"],
      ["--run-id", "runId"]
    ]);
    const optionName = valueOptions.get(argument);

    if (optionName) {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) {
        throw new Error(`${argument} requires a value.`);
      }
      options[optionName] = value;
      index += 1;
      continue;
    }

    if (argument === "--help" || argument === "-h") {
      options.help = true;
      continue;
    }

    throw new Error(`Unknown argument: ${argument}`);
  }

  return options;
}

function printHelp() {
  console.log(`Usage:
  node scripts/import-snapshot.js                 Validate and show a dry-run plan
  node scripts/import-snapshot.js --apply         Upload to the local Worker

Options:
  --snapshot <path>       Snapshot JSON (default: ${DEFAULT_SNAPSHOT_PATH})
  --base-url <url>        Worker origin (default: ${DEFAULT_BASE_URL})
  --secret-file <path>    Local secret file (default: ${DEFAULT_SECRET_FILE})
  --run-id <id>           Reuse an existing run ID to resume a staging import
  --apply                 Actually call the import API; without this, no network calls occur
  --help                  Show this help

For non-local Worker URLs, HTTPS is required. The secret is never printed.`);
}

function parseEnvFile(contents, name) {
  for (const line of contents.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const separator = trimmed.indexOf("=");
    if (separator < 0) continue;

    const key = trimmed.slice(0, separator).trim();
    if (key !== name) continue;

    let value = trimmed.slice(separator + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    return value;
  }

  return "";
}

function normalizeBaseUrl(value) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`Invalid Worker base URL: ${value}`);
  }

  const isLocalHost = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLocalHost)) {
    throw new Error("Worker URL must use HTTPS unless it points to localhost/127.0.0.1/::1.");
  }

  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("Worker base URL must not contain credentials, a query string, or a fragment.");
  }

  return parsed.href.replace(/\/$/, "");
}

function makeRunId() {
  return `snapshot-${Date.now()}-${randomUUID().replaceAll("-", "").slice(0, 12)}`;
}

function splitIntoChunks(items, chunkSize = CHUNK_SIZE) {
  const chunks = [];
  for (let index = 0; index < items.length; index += chunkSize) {
    chunks.push(items.slice(index, index + chunkSize));
  }
  return chunks;
}

async function readSnapshot(snapshotPath) {
  const absolutePath = resolve(snapshotPath);
  let parsed;
  try {
    parsed = JSON.parse(await readFile(absolutePath, "utf8"));
  } catch (error) {
    throw new Error(`Unable to read a valid JSON snapshot at ${absolutePath}: ${error.message}`);
  }
  return { absolutePath, snapshot: parsed };
}

async function readSecret(secretFile) {
  if (process.env.SYNC_SECRET?.trim()) return process.env.SYNC_SECRET.trim();

  let contents;
  try {
    contents = await readFile(resolve(secretFile), "utf8");
  } catch {
    throw new Error(
      `SYNC_SECRET was not found in the environment or ${secretFile}. ` +
      "Create the local .dev.vars file or set SYNC_SECRET in the process environment."
    );
  }

  const secret = parseEnvFile(contents, "SYNC_SECRET").trim();
  if (!secret) {
    throw new Error(`SYNC_SECRET is missing or empty in ${secretFile}.`);
  }
  return secret;
}

async function postJson(fetchImpl, url, body, secret) {
  const response = await fetchImpl(url, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      authorization: `Bearer ${secret}`
    },
    body: JSON.stringify(body)
  });

  let payload;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const message = payload?.error || response.statusText || "Unknown API error";
    const error = new Error(`POST ${new URL(url).pathname} failed (${response.status}): ${message}`);
    error.status = response.status;
    error.retryable = response.status === 408 || response.status === 429 || response.status >= 500;
    throw error;
  }

  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error(`POST ${new URL(url).pathname} returned an invalid JSON response.`);
  }

  return payload;
}

async function withRetry(operation, description, sleep = (milliseconds) => new Promise((resolvePromise) => setTimeout(resolvePromise, milliseconds))) {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      const retryable = error.retryable === true || error.status === undefined;
      if (!retryable || attempt === MAX_ATTEMPTS) {
        throw new Error(`${description} failed after ${attempt} attempt(s): ${error.message}`, { cause: error });
      }

      const delay = 500 * (2 ** (attempt - 1));
      console.warn(`${description} failed (attempt ${attempt}/${MAX_ATTEMPTS}); retrying in ${delay} ms.`);
      await sleep(delay);
    }
  }

  throw new Error(`${description} failed unexpectedly.`);
}

/**
 * Validate and upload one complete snapshot through the staged import API.
 * The default CLI mode is dry-run; callers must explicitly opt into apply.
 */
export async function importSnapshot(snapshot, {
  baseUrl = DEFAULT_BASE_URL,
  secret,
  runId = makeRunId(),
  apply = false,
  fetchImpl = globalThis.fetch,
  sleep
} = {}) {
  const report = validateSnapshot(snapshot);
  if (!report.valid) {
    return { ok: false, dryRun: !apply, report, runId, uploadedChunks: 0 };
  }

  const chunks = splitIntoChunks(snapshot.jobs);
  const plan = {
    source: snapshot.source,
    itemsSeen: snapshot.itemsSeen,
    activeVisible: snapshot.activeVisible,
    candidateCount: snapshot.candidateCount,
    chunkSize: CHUNK_SIZE,
    chunkCount: chunks.length,
    runId
  };

  if (!apply) {
    return { ok: true, dryRun: true, report, plan, uploadedChunks: 0 };
  }

  if (typeof secret !== "string" || !secret.trim()) {
    throw new Error("A non-empty SYNC_SECRET is required when --apply is used.");
  }
  if (typeof fetchImpl !== "function") {
    throw new Error("Fetch is unavailable in this Node.js runtime.");
  }
  if (!/^[a-zA-Z0-9_-]{8,100}$/.test(runId)) {
    throw new Error("runId must contain 8–100 letters, numbers, underscores, or hyphens.");
  }

  const apiBase = normalizeBaseUrl(baseUrl);
  const request = (path, body) => withRetry(
    () => postJson(fetchImpl, `${apiBase}${path}`, body, secret),
    path,
    sleep
  );

  const start = await request("/api/import/start", {
    runId,
    source: snapshot.source,
    checkedAt: snapshot.checkedAt,
    rulesetVersion: snapshot.rulesetVersion,
    etag: snapshot.etag ?? null,
    itemsSeen: snapshot.itemsSeen,
    activeVisible: snapshot.activeVisible,
    candidateCount: snapshot.candidateCount
  });

  if (start.status === "complete") {
    return {
      ok: true,
      dryRun: false,
      alreadyCompleted: true,
      plan,
      start,
      uploadedChunks: 0,
      finalize: start
    };
  }
  if (start.status !== "staging") {
    throw new Error(`Import start returned unexpected status: ${String(start.status)}`);
  }

  let uploadedChunks = 0;
  for (let index = 0; index < chunks.length; index += 1) {
    const response = await request("/api/import/chunk", {
      runId,
      jobs: chunks[index]
    });

    if (response.status !== "staging") {
      throw new Error(`Chunk ${index + 1}/${chunks.length} returned unexpected status: ${String(response.status)}`);
    }

    uploadedChunks += 1;
    console.log(
      `Uploaded chunk ${uploadedChunks}/${chunks.length}: ` +
      `${response.stagedCount}/${response.expectedCount} unique candidates staged.`
    );
  }

  const finalize = await request("/api/import/finalize", { runId });
  if (finalize.status !== "complete") {
    throw new Error(`Import finalization returned unexpected status: ${String(finalize.status)}`);
  }

  return {
    ok: true,
    dryRun: false,
    alreadyCompleted: false,
    plan,
    start,
    uploadedChunks,
    finalize
  };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }

  const { absolutePath, snapshot } = await readSnapshot(options.snapshotPath);
  const report = validateSnapshot(snapshot);
  console.log(formatValidationReport(report, absolutePath));

  if (!report.valid) {
    process.exitCode = 1;
    return;
  }

  const runId = options.runId || makeRunId();
  const chunks = splitIntoChunks(snapshot.jobs);
  console.log("\nImport plan:");
  console.log(`- Source: ${snapshot.source}`);
  console.log(`- Candidates: ${snapshot.candidateCount}`);
  console.log(`- Chunk size: ${CHUNK_SIZE}`);
  console.log(`- Chunks: ${chunks.length}`);
  console.log(`- Run ID: ${runId}`);

  if (!options.apply) {
    console.log("\nDRY RUN: no network requests were made and the database was not changed.");
    console.log("Review the plan, then rerun with --apply to upload to the selected Worker.");
    return;
  }

  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const secret = await readSecret(options.secretFile);
  console.log(`\nUploading to ${baseUrl} ...`);

  const result = await importSnapshot(snapshot, {
    baseUrl,
    secret,
    runId,
    apply: true
  });

  console.log("\nImport completed successfully.");
  console.log(`Run ID: ${runId}`);
  console.log(`Chunks uploaded: ${result.uploadedChunks}/${chunks.length}`);
  console.log(`Candidates finalized: ${result.finalize.candidateCount}`);
  console.log(`Source listings seen: ${result.finalize.itemsSeen}`);
  console.log(`Source active and visible: ${result.finalize.activeVisible}`);
  console.log(`Checked at: ${result.finalize.checkedAt}`);
}

const invokedPath = process.argv[1]
  ? pathToFileURL(resolve(process.argv[1])).href
  : "";

if (import.meta.url === invokedPath) {
  main().catch((error) => {
    console.error(`Snapshot import failed: ${error.message}`);
    process.exitCode = 1;
  });
}
