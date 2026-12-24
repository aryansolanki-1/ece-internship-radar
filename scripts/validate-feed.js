import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { ECE_RULESET_VERSION, MIN_ECE_SCORE } from "../src/matching.js";

// Keep these limits aligned with src/import.js. If the API limits change,
// update this object and the corresponding regression tests together.
export const IMPORT_LIMITS = Object.freeze({
  maxItemsSeen: 100000,
  maxCandidates: 10000,
  maxExternalIdLength: 512,
  maxCompanyLength: 300,
  maxTitleLength: 500,
  maxArrayItems: 30,
  maxArrayItemLength: 200,
  maxTags: 50,
  maxTagLength: 200,
  maxEtagLength: 1024
});

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isCanonicalIsoTimestamp(value) {
  if (typeof value !== "string") return false;

  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value;
}

function isValidHttpUrl(value) {
  if (value === "") return true;
  if (typeof value !== "string") return false;

  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function validateStringArray(value, field, maxItems, maxLength, errors, jobLabel) {
  if (!Array.isArray(value)) {
    errors.push(`${jobLabel}: ${field} must be an array.`);
    return;
  }

  if (value.length > maxItems) {
    errors.push(`${jobLabel}: ${field} has ${value.length} entries; maximum is ${maxItems}.`);
  }

  value.forEach((item, index) => {
    if (typeof item !== "string") {
      errors.push(`${jobLabel}: ${field}[${index}] must be a string.`);
    } else if (item.length > maxLength) {
      errors.push(`${jobLabel}: ${field}[${index}] is ${item.length} characters; maximum is ${maxLength}.`);
    }
  });
}

function validateDateValue(value, field, errors, jobLabel) {
  if (value === null) return;

  if (!Number.isSafeInteger(value) || value < 0) {
    errors.push(`${jobLabel}: ${field} must be null or a non-negative safe integer Unix timestamp.`);
  }
}

/**
 * Validate a processed snapshot against the metadata and job constraints
 * enforced by the current staged import API.
 *
 * This function is exported so the uploader can call it before making any
 * network requests, and so the rules can be covered by node:test.
 */
export function validateSnapshot(snapshot) {
  const errors = [];
  const warnings = [];

  if (!isPlainObject(snapshot)) {
    return {
      valid: false,
      errors: ["Snapshot must be a JSON object."],
      warnings,
      summary: null
    };
  }

  const source = typeof snapshot.source === "string" ? snapshot.source.trim() : "";
  if (!source) errors.push("source must be a non-empty string.");

  if (!isCanonicalIsoTimestamp(snapshot.checkedAt)) {
    errors.push("checkedAt must be a canonical ISO timestamp, such as 2026-12-22T07:16:00.819Z.");
  }

  if (snapshot.rulesetVersion !== ECE_RULESET_VERSION) {
    errors.push(`rulesetVersion must equal the current version (${ECE_RULESET_VERSION}).`);
  }

  if (
    snapshot.etag !== null &&
    snapshot.etag !== undefined &&
    (typeof snapshot.etag !== "string" || snapshot.etag.length > IMPORT_LIMITS.maxEtagLength)
  ) {
    errors.push(`etag must be null or a string of at most ${IMPORT_LIMITS.maxEtagLength} characters.`);
  }

  const itemsSeenValid =
    Number.isInteger(snapshot.itemsSeen) &&
    snapshot.itemsSeen >= 1 &&
    snapshot.itemsSeen <= IMPORT_LIMITS.maxItemsSeen;
  if (!itemsSeenValid) {
    errors.push(`itemsSeen must be an integer from 1 to ${IMPORT_LIMITS.maxItemsSeen}.`);
  }

  const activeVisibleValid =
    Number.isInteger(snapshot.activeVisible) &&
    snapshot.activeVisible >= 0 &&
    itemsSeenValid &&
    snapshot.activeVisible <= snapshot.itemsSeen;
  if (!activeVisibleValid) {
    errors.push("activeVisible must be an integer from 0 through itemsSeen.");
  }

  const candidateCountValid =
    Number.isInteger(snapshot.candidateCount) &&
    snapshot.candidateCount >= 1 &&
    snapshot.candidateCount <= IMPORT_LIMITS.maxCandidates;
  if (!candidateCountValid) {
    errors.push(`candidateCount must be an integer from 1 to ${IMPORT_LIMITS.maxCandidates}.`);
  }

  if (itemsSeenValid && candidateCountValid && snapshot.candidateCount > snapshot.itemsSeen) {
    errors.push("candidateCount cannot exceed itemsSeen.");
  }

  if (!Array.isArray(snapshot.jobs)) {
    errors.push("jobs must be an array.");
    return {
      valid: false,
      errors,
      warnings,
      summary: {
        source,
        itemsSeen: snapshot.itemsSeen ?? null,
        activeVisible: snapshot.activeVisible ?? null,
        candidateCount: snapshot.candidateCount ?? null,
        jobsProvided: null,
        uniqueCandidates: 0
      }
    };
  }

  if (snapshot.jobs.length === 0) {
    errors.push("jobs is empty; refusing to validate an empty snapshot.");
  }

  if (snapshot.jobs.length > IMPORT_LIMITS.maxCandidates) {
    errors.push(`jobs contains ${snapshot.jobs.length} records; maximum is ${IMPORT_LIMITS.maxCandidates}.`);
  }

  if (candidateCountValid && snapshot.jobs.length !== snapshot.candidateCount) {
    errors.push(`candidateCount is ${snapshot.candidateCount}, but jobs contains ${snapshot.jobs.length} records.`);
  }

  const firstIndexById = new Map();
  let uniqueCandidates = 0;

  snapshot.jobs.forEach((job, index) => {
    const fallbackLabel = `jobs[${index}]`;
    if (!isPlainObject(job)) {
      errors.push(`${fallbackLabel}: record must be a JSON object.`);
      return;
    }

    const companyForLabel = typeof job.company === "string" ? job.company.trim() : "";
    const titleForLabel = typeof job.title === "string" ? job.title.trim() : "";
    const jobLabel = `${fallbackLabel} (${companyForLabel || "unknown company"} — ${titleForLabel || "untitled"})`;

    if (job.source !== source) {
      errors.push(`${jobLabel}: source must match snapshot.source (${source || "missing"}).`);
    }

    if (typeof job.externalId !== "string") {
      errors.push(`${jobLabel}: externalId must be a string.`);
    } else {
      const externalId = job.externalId.trim();
      if (!externalId || externalId.length > IMPORT_LIMITS.maxExternalIdLength) {
        errors.push(`${jobLabel}: externalId must contain 1–${IMPORT_LIMITS.maxExternalIdLength} characters after trimming.`);
      } else {
        const key = `${source}\u0000${externalId}`;
        if (firstIndexById.has(key)) {
          errors.push(`${jobLabel}: duplicate externalId "${externalId}"; first seen at jobs[${firstIndexById.get(key)}].`);
        } else {
          firstIndexById.set(key, index);
          uniqueCandidates += 1;
        }
      }
    }

    if (typeof job.company !== "string" || !job.company.trim() || job.company.trim().length > IMPORT_LIMITS.maxCompanyLength) {
      errors.push(`${jobLabel}: company must contain 1–${IMPORT_LIMITS.maxCompanyLength} characters after trimming.`);
    }

    if (typeof job.title !== "string" || !job.title.trim() || job.title.trim().length > IMPORT_LIMITS.maxTitleLength) {
      errors.push(`${jobLabel}: title must contain 1–${IMPORT_LIMITS.maxTitleLength} characters after trimming.`);
    }

    validateStringArray(
      job.locations,
      "locations",
      IMPORT_LIMITS.maxArrayItems,
      IMPORT_LIMITS.maxArrayItemLength,
      errors,
      jobLabel
    );
    validateStringArray(
      job.terms,
      "terms",
      IMPORT_LIMITS.maxArrayItems,
      IMPORT_LIMITS.maxArrayItemLength,
      errors,
      jobLabel
    );
    validateStringArray(
      job.tags,
      "tags",
      IMPORT_LIMITS.maxTags,
      IMPORT_LIMITS.maxTagLength,
      errors,
      jobLabel
    );

    if (!isValidHttpUrl(job.url)) {
      errors.push(`${jobLabel}: url must be blank or a valid HTTP(S) URL.`);
    } else if (job.url === "") {
      warnings.push(`${jobLabel}: no application URL is available.`);
    }

    if (typeof job.active !== "boolean") {
      errors.push(`${jobLabel}: active must be a boolean.`);
    }

    if (job.visible !== true) {
      errors.push(`${jobLabel}: visible must be true for imported candidates.`);
    }

    if (!Number.isInteger(job.score) || job.score < MIN_ECE_SCORE || job.score > 100) {
      errors.push(`${jobLabel}: score must be an integer from ${MIN_ECE_SCORE} to 100.`);
    }

    validateDateValue(job.posted, "posted", errors, jobLabel);
    validateDateValue(job.updated, "updated", errors, jobLabel);
  });

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    summary: {
      source,
      itemsSeen: snapshot.itemsSeen ?? null,
      activeVisible: snapshot.activeVisible ?? null,
      candidateCount: snapshot.candidateCount ?? null,
      jobsProvided: snapshot.jobs.length,
      uniqueCandidates
    }
  };
}

export function formatValidationReport(report, filePath) {
  const lines = [
    "Feed snapshot validation",
    `File: ${filePath}`,
    `Result: ${report.valid ? "PASS" : "FAIL"}`
  ];

  if (report.summary) {
    lines.push(
      `Source: ${report.summary.source || "(missing)"}`,
      `Source listings seen: ${report.summary.itemsSeen}`,
      `Source listings active and visible: ${report.summary.activeVisible}`,
      `Candidates declared: ${report.summary.candidateCount}`,
      `Candidate records provided: ${report.summary.jobsProvided}`,
      `Unique candidate IDs: ${report.summary.uniqueCandidates}`
    );
  }

  lines.push(`Errors: ${report.errors.length}`, `Warnings: ${report.warnings.length}`);

  if (report.errors.length) {
    lines.push("", "Errors:", ...report.errors.map((message) => `- ${message}`));
  }

  if (report.warnings.length) {
    lines.push("", "Warnings:", ...report.warnings.map((message) => `- ${message}`));
  }

  return lines.join("\n");
}

async function main() {
  const filePath = resolve(process.argv[2] || ".tmp/processed-snapshot.json");

  let snapshot;
  try {
    const contents = await readFile(filePath, "utf8");
    snapshot = JSON.parse(contents);
  } catch (error) {
    console.error(`Unable to read a valid JSON snapshot at ${filePath}: ${error.message}`);
    process.exitCode = 1;
    return;
  }

  const report = validateSnapshot(snapshot);
  console.log(formatValidationReport(report, filePath));

  if (!report.valid) process.exitCode = 1;
}

const invokedPath = process.argv[1]
  ? pathToFileURL(resolve(process.argv[1])).href
  : "";

if (import.meta.url === invokedPath) {
  main().catch((error) => {
    console.error("Feed validation failed unexpectedly:", error);
    process.exitCode = 1;
  });
}
