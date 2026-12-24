import test from "node:test";
import assert from "node:assert/strict";

import { ECE_RULESET_VERSION, MIN_ECE_SCORE } from "../src/matching.js";
import { validateSnapshot } from "../scripts/validate-feed.js";

function makeJob(overrides = {}) {
  return {
    source: "test-source",
    externalId: "job-001",
    company: "Example Electronics",
    title: "Electrical Engineering Intern",
    locations: ["New York, NY"],
    terms: ["Summer"],
    url: "https://example.com/apply",
    posted: 1790000000,
    updated: null,
    active: true,
    visible: true,
    score: Math.max(MIN_ECE_SCORE, 60),
    tags: ["electrical engineering"],
    checkedAt: "2026-12-22T07:16:00.819Z",
    ...overrides
  };
}

function makeSnapshot(jobs = [makeJob()], overrides = {}) {
  return {
    source: "test-source",
    checkedAt: "2026-12-22T07:16:00.819Z",
    etag: null,
    rulesetVersion: ECE_RULESET_VERSION,
    itemsSeen: 10,
    activeVisible: 8,
    candidateCount: jobs.length,
    jobs,
    ...overrides
  };
}

test("valid snapshot passes and reports its candidate totals", () => {
  const report = validateSnapshot(makeSnapshot([makeJob(), makeJob({ externalId: "job-002" })]));

  assert.equal(report.valid, true);
  assert.equal(report.errors.length, 0);
  assert.equal(report.summary.jobsProvided, 2);
  assert.equal(report.summary.uniqueCandidates, 2);
});

test("duplicate external IDs across the complete snapshot are rejected", () => {
  const report = validateSnapshot(makeSnapshot([
    makeJob(),
    makeJob({ externalId: "job-002" }),
    makeJob({ externalId: "job-001", title: "Duplicate listing" })
  ]));

  assert.equal(report.valid, false);
  assert.ok(report.errors.some((message) => message.includes('duplicate externalId "job-001"')));
});

test("candidate count mismatch is rejected before upload", () => {
  const report = validateSnapshot(makeSnapshot(
    [makeJob()],
    { candidateCount: 2 }
  ));

  assert.equal(report.valid, false);
  assert.ok(report.errors.some((message) => message.includes("candidateCount is 2, but jobs contains 1")));
});

test("oversized company, title, locations, terms, and tags are rejected", () => {
  const report = validateSnapshot(makeSnapshot([
    makeJob({
      company: "C".repeat(301),
      title: "T".repeat(501),
      locations: Array.from({ length: 31 }, () => "New York, NY"),
      terms: ["S".repeat(201)],
      tags: Array.from({ length: 51 }, () => "hardware")
    })
  ]));

  assert.equal(report.valid, false);
  assert.ok(report.errors.some((message) => message.includes("company must contain")));
  assert.ok(report.errors.some((message) => message.includes("title must contain")));
  assert.ok(report.errors.some((message) => message.includes("locations has 31 entries")));
  assert.ok(report.errors.some((message) => message.includes("terms[0] is 201 characters")));
  assert.ok(report.errors.some((message) => message.includes("tags has 51 entries")));
});

test("invalid URL protocols, status values, scores, and dates are rejected", () => {
  const report = validateSnapshot(makeSnapshot([
    makeJob({
      url: "javascript:alert(1)",
      active: "yes",
      visible: false,
      score: 101,
      posted: -1,
      updated: "not-a-timestamp"
    })
  ]));

  assert.equal(report.valid, false);
  assert.ok(report.errors.some((message) => message.includes("valid HTTP(S) URL")));
  assert.ok(report.errors.some((message) => message.includes("active must be a boolean")));
  assert.ok(report.errors.some((message) => message.includes("visible must be true")));
  assert.ok(report.errors.some((message) => message.includes("score must be an integer")));
  assert.ok(report.errors.some((message) => message.includes("posted must be null")));
  assert.ok(report.errors.some((message) => message.includes("updated must be null")));
});

test("incompatible metadata and excessive candidate counts are rejected", () => {
  const report = validateSnapshot(makeSnapshot(
    [makeJob()],
    {
      rulesetVersion: "old-ruleset",
      checkedAt: "not-a-date",
      itemsSeen: 0,
      activeVisible: 1,
      candidateCount: 10001
    }
  ));

  assert.equal(report.valid, false);
  assert.ok(report.errors.some((message) => message.includes("rulesetVersion")));
  assert.ok(report.errors.some((message) => message.includes("checkedAt")));
  assert.ok(report.errors.some((message) => message.includes("itemsSeen")));
  assert.ok(report.errors.some((message) => message.includes("activeVisible")));
  assert.ok(report.errors.some((message) => message.includes("candidateCount")));
});

test("missing application URLs are warnings rather than import-blocking errors", () => {
  const report = validateSnapshot(makeSnapshot([makeJob({ url: "" })]));

  assert.equal(report.valid, true);
  assert.equal(report.errors.length, 0);
  assert.ok(report.warnings.some((message) => message.includes("no application URL")));
});

test("non-object snapshots and non-object job records are rejected", () => {
  assert.equal(validateSnapshot([]).valid, false);

  const report = validateSnapshot(makeSnapshot([null]));
  assert.equal(report.valid, false);
  assert.ok(report.errors.some((message) => message.includes("record must be a JSON object")));
});
