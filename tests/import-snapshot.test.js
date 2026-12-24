import test from "node:test";
import assert from "node:assert/strict";

import { ECE_RULESET_VERSION, MIN_ECE_SCORE } from "../src/matching.js";
import { importSnapshot } from "../scripts/import-snapshot.js";

function makeJob(index) {
  return {
    source: "test-source",
    externalId: `job-${String(index).padStart(3, "0")}`,
    company: `Example Company ${index}`,
    title: "Electrical Engineering Intern",
    locations: ["New York, NY"],
    terms: ["Summer"],
    url: "https://example.com/apply",
    posted: 1790000000 + index,
    updated: null,
    active: true,
    visible: true,
    score: Math.max(MIN_ECE_SCORE, 60),
    tags: ["electrical engineering"]
  };
}

function makeSnapshot(count = 28) {
  const jobs = Array.from({ length: count }, (_, index) => makeJob(index + 1));
  return {
    source: "test-source",
    checkedAt: "2026-12-22T07:16:00.819Z",
    etag: null,
    rulesetVersion: ECE_RULESET_VERSION,
    itemsSeen: Math.max(100, count),
    activeVisible: Math.max(80, count),
    candidateCount: count,
    jobs
  };
}

test("default import mode validates and produces a dry-run plan without network calls", async () => {
  let requests = 0;
  const result = await importSnapshot(makeSnapshot(), {
    fetchImpl: async () => {
      requests += 1;
      throw new Error("fetch must not be called in dry-run mode");
    }
  });

  assert.equal(result.ok, true);
  assert.equal(result.dryRun, true);
  assert.equal(result.plan.chunkSize, 25);
  assert.equal(result.plan.chunkCount, 2);
  assert.equal(result.uploadedChunks, 0);
  assert.equal(requests, 0);
});

test("invalid snapshots are rejected before any API request", async () => {
  const snapshot = makeSnapshot(2);
  snapshot.jobs[1].externalId = snapshot.jobs[0].externalId;
  let requests = 0;

  const result = await importSnapshot(snapshot, {
    apply: true,
    secret: "test-secret",
    fetchImpl: async () => {
      requests += 1;
      throw new Error("fetch must not be called for invalid data");
    }
  });

  assert.equal(result.ok, false);
  assert.ok(result.report.errors.some((message) => message.includes("duplicate externalId")));
  assert.equal(requests, 0);
});

test("snapshot is uploaded as start, bounded chunks, and finalize", async () => {
  const snapshot = makeSnapshot(28);
  const requests = [];
  const fetchImpl = async (url, options) => {
    const body = JSON.parse(options.body);
    requests.push({ url, options, body });

    if (url.endsWith("/api/import/start")) {
      return Response.json({ runId: body.runId, status: "staging", alreadyExists: false });
    }
    if (url.endsWith("/api/import/chunk")) {
      const stagedCount = requests
        .filter((item) => item.url.endsWith("/api/import/chunk"))
        .reduce((sum, item) => sum + item.body.jobs.length, 0);
      return Response.json({
        runId: body.runId,
        status: "staging",
        upserted: body.jobs.length,
        stagedCount,
        expectedCount: snapshot.candidateCount
      });
    }
    if (url.endsWith("/api/import/finalize")) {
      return Response.json({
        runId: body.runId,
        status: "complete",
        candidateCount: snapshot.candidateCount,
        itemsSeen: snapshot.itemsSeen,
        activeVisible: snapshot.activeVisible,
        checkedAt: snapshot.checkedAt
      });
    }
    return new Response("Not found", { status: 404 });
  };

  const result = await importSnapshot(snapshot, {
    baseUrl: "http://127.0.0.1:8790/",
    secret: "test-secret",
    runId: "test-import-run-001",
    apply: true,
    fetchImpl,
    sleep: async () => {}
  });

  assert.equal(result.ok, true);
  assert.equal(result.uploadedChunks, 2);
  assert.equal(result.finalize.status, "complete");
  assert.equal(requests.length, 4);
  assert.ok(requests[0].url.endsWith("/api/import/start"));
  assert.ok(requests[1].url.endsWith("/api/import/chunk"));
  assert.ok(requests[2].url.endsWith("/api/import/chunk"));
  assert.ok(requests[3].url.endsWith("/api/import/finalize"));
  assert.equal(requests[1].body.jobs.length, 25);
  assert.equal(requests[2].body.jobs.length, 3);
  assert.ok(requests.every((item) => item.options.headers.authorization === "Bearer test-secret"));
});

test("completed existing run does not upload chunks again", async () => {
  const snapshot = makeSnapshot(2);
  const requests = [];
  const result = await importSnapshot(snapshot, {
    baseUrl: "http://127.0.0.1:8790",
    secret: "test-secret",
    runId: "test-import-run-002",
    apply: true,
    fetchImpl: async (url, options) => {
      requests.push({ url, body: JSON.parse(options.body) });
      return Response.json({ runId: "test-import-run-002", status: "complete", alreadyCompleted: true });
    },
    sleep: async () => {}
  });

  assert.equal(result.ok, true);
  assert.equal(result.alreadyCompleted, true);
  assert.equal(result.uploadedChunks, 0);
  assert.equal(requests.length, 1);
  assert.ok(requests[0].url.endsWith("/api/import/start"));
});

test("non-local Worker URLs require HTTPS", async () => {
  await assert.rejects(
    importSnapshot(makeSnapshot(1), {
      baseUrl: "http://example.com",
      secret: "test-secret",
      runId: "test-import-run-003",
      apply: true,
      fetchImpl: async () => Response.json({ status: "staging" }),
      sleep: async () => {}
    }),
    /must use HTTPS/
  );
});

test("transient server errors are retried safely with the same run ID", async () => {
  const snapshot = makeSnapshot(1);
  const requests = [];
  let startAttempts = 0;

  const fetchImpl = async (url, options) => {
    requests.push({ url, body: JSON.parse(options.body) });
    if (url.endsWith("/api/import/start")) {
      startAttempts += 1;
      if (startAttempts === 1) {
        return Response.json({ error: "Temporary failure" }, { status: 503 });
      }
      return Response.json({ runId: "test-import-run-004", status: "staging" });
    }
    if (url.endsWith("/api/import/chunk")) {
      return Response.json({ status: "staging", stagedCount: 1, expectedCount: 1 });
    }
    return Response.json({
      status: "complete",
      candidateCount: 1,
      itemsSeen: snapshot.itemsSeen,
      activeVisible: snapshot.activeVisible,
      checkedAt: snapshot.checkedAt
    });
  };

  const result = await importSnapshot(snapshot, {
    baseUrl: "http://127.0.0.1:8790",
    secret: "test-secret",
    runId: "test-import-run-004",
    apply: true,
    fetchImpl,
    sleep: async () => {}
  });

  assert.equal(result.ok, true);
  assert.equal(startAttempts, 2);
  assert.equal(requests[0].body.runId, requests[1].body.runId);
});

test("non-retryable API errors stop without repeating the request", async () => {
  let requests = 0;

  await assert.rejects(
    importSnapshot(makeSnapshot(1), {
      baseUrl: "http://127.0.0.1:8790",
      secret: "test-secret",
      runId: "test-import-run-005",
      apply: true,
      fetchImpl: async () => {
        requests += 1;
        return Response.json({ error: "Unauthorized" }, { status: 401 });
      },
      sleep: async () => {}
    }),
    /failed \(401\): Unauthorized/
  );

  assert.equal(requests, 1);
});
