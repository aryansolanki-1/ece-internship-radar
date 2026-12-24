
import { mkdir, writeFile } from "node:fs/promises";

import {
  ECE_RULESET_VERSION,
  MIN_ECE_SCORE,
  scoreEceRole
} from "../src/matching.js";

const SOURCE_KEY = "vanshb03-summer2027";

const LISTINGS_URL =
  "https://raw.githubusercontent.com/vanshb03/Summer2027-Internships/dev/.github/scripts/listings.json";

function asArray(value) {
  if (Array.isArray(value)) return value;
  if (value === null || value === undefined || value === "") return [];
  return [String(value)];
}

function safeHttpUrl(value) {
  try {
    const parsed = new URL(String(value ?? "").trim());

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return "";
    }

    return parsed.href;
  } catch {
    return "";
  }
}

function asBoolean(value, fallback = true) {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;

  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();

    if (["false", "0", "no", "closed", "inactive"].includes(normalized)) {
      return false;
    }

    if (["true", "1", "yes", "open", "active"].includes(normalized)) {
      return true;
    }
  }

  return fallback;
}

function normalizeJob(record, checkedAt) {
  const company = String(
    record.company_name ?? record.company ?? "Unknown company"
  ).trim();

  const title = String(
    record.title ?? record.job_title ?? "Untitled internship"
  ).trim();

  const url = safeHttpUrl(record.url ?? record.application_url ?? "");

  const externalId = String(
    record.id || record.job_id || url || `${company}:${title}`
  ).trim();

  const match = scoreEceRole(record);

  return {
    source: SOURCE_KEY,
    externalId,
    company,
    title,
    locations: asArray(record.locations ?? record.location),
    terms: asArray(record.terms ?? record.season),
    url,
    posted: Number(record.date_posted ?? record.posted_at ?? 0) || null,
    updated: Number(record.date_updated ?? 0) || null,
    active: asBoolean(record.active, true),
    visible: asBoolean(record.is_visible, true),
    score: match.score,
    tags: match.tags,
    checkedAt
  };
}

async function main() {
  console.log("Fetching internship feed...");

  const response = await fetch(LISTINGS_URL, {
    headers: {
      accept: "application/json",
      "user-agent": "ece-internship-radar/0.3"
    }
  });

  if (!response.ok) {
    throw new Error(`Feed returned HTTP ${response.status}`);
  }

  const records = await response.json();

  if (!Array.isArray(records) || records.length === 0) {
    throw new Error("Feed is not a valid, nonempty JSON array.");
  }

  if (
    records.some(
      (record) =>
        !record ||
        typeof record !== "object" ||
        Array.isArray(record)
    )
  ) {
    throw new Error("Feed contains an invalid listing record.");
  }

  const checkedAt = new Date().toISOString();

  console.log(`Received ${records.length} source listings.`);
  console.log("Applying ECE matching rules...");

  const normalized = records.map((record) =>
    normalizeJob(record, checkedAt)
  );

  const activeVisible = normalized.filter(
    (job) => job.active && job.visible
  );

const candidates = normalized.filter(
  (job) =>
    job.visible &&
    job.score >= MIN_ECE_SCORE
);

  if (candidates.length === 0) {
    throw new Error(
      "No ECE candidates found. Refusing to generate an empty snapshot."
    );
  }

  const snapshot = {
    source: SOURCE_KEY,
    checkedAt,
    etag: response.headers.get("etag"),
    rulesetVersion: ECE_RULESET_VERSION,
    itemsSeen: normalized.length,
    activeVisible: activeVisible.length,
    candidateCount: candidates.length,
    jobs: candidates
  };

  await mkdir(".tmp", { recursive: true });

  await writeFile(
    ".tmp/processed-snapshot.json",
    JSON.stringify(snapshot, null, 2),
    "utf8"
  );

  console.log("\nPreprocessing complete.");
  console.log(`All source listings: ${normalized.length}`);
  console.log(`Active and visible: ${activeVisible.length}`);
  console.log(`ECE candidates: ${candidates.length}`);
  console.log(`Ruleset: ${ECE_RULESET_VERSION}`);

  console.log("\nSample matches:");

  for (const job of candidates.slice(0, 8)) {
    console.log(
      `${job.score} | ${job.title} | ${job.company}`
    );
  }

  console.log("\nSaved: .tmp/processed-snapshot.json");
}

main().catch((error) => {
  console.error("Feed preprocessing failed:", error);
  process.exitCode = 1;
});
