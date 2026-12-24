import {
  ECE_RULESET_VERSION,
  MIN_ECE_SCORE
} from "./matching.js";

const MAX_CHUNK_SIZE = 25;
const MAX_CANDIDATES = 10000;
const STALE_IMPORT_HOURS = 6;

function json(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    }
  });
}

function badRequest(message, status = 400) {
  return json({ error: message }, status);
}

async function readBody(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function safeHttpUrl(value) {
  if (value === "" || value === null || value === undefined) return "";

  try {
    const parsed = new URL(String(value).trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function stringArray(value, field, maxItems = 30) {
  if (!Array.isArray(value) || value.length > maxItems) {
    throw new Error(`${field} must be an array with at most ${maxItems} entries.`);
  }

  if (value.some((item) => typeof item !== "string" || item.length > 200)) {
    throw new Error(`${field} contains an invalid entry.`);
  }

  return value;
}

function validInteger(value, minimum, maximum) {
  return Number.isInteger(value) && value >= minimum && value <= maximum;
}

async function getRun(env, runId) {
  return env.DB.prepare(`
    SELECT
      run_id,
      source_key,
      checked_at,
      ruleset_version,
      etag,
      items_seen,
      active_visible,
      candidate_count,
      status,
      completed_at
    FROM import_runs
    WHERE run_id = ?
  `).bind(runId).first();
}

async function getStagedCount(env, runId) {
  const result = await env.DB.prepare(`
    SELECT COUNT(*) AS count
    FROM job_import_staging
    WHERE run_id = ?
  `).bind(runId).first();

  return Number(result?.count ?? 0);
}

async function cleanStaleImports(env, source) {
  // A cancelled workflow must not block future snapshots forever.
  await env.DB.batch([
    env.DB.prepare(`
      UPDATE import_runs
      SET status = 'failed'
      WHERE source_key = ?
        AND status = 'staging'
        AND julianday(created_at) < julianday('now', ?)
    `).bind(source, `-${STALE_IMPORT_HOURS} hours`),
    env.DB.prepare(`
      DELETE FROM job_import_staging
      WHERE run_id IN (
        SELECT run_id
        FROM import_runs
        WHERE source_key = ?
          AND status = 'failed'
          AND julianday(created_at) < julianday('now', ?)
      )
    `).bind(source, `-${STALE_IMPORT_HOURS} hours`)
  ]);
}

// ---------------------------------------------------------
// POST /api/import/start
// ---------------------------------------------------------

async function startImport(request, env) {
  const body = await readBody(request);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return badRequest("A valid JSON object is required.");
  }

  const runId = String(body.runId ?? "").trim();
  const source = String(body.source ?? "").trim();
  const checkedAt = String(body.checkedAt ?? "");
  const rulesetVersion = String(body.rulesetVersion ?? "");
  const etag = body.etag ?? null;
  const expectedSource = env.SOURCE_KEY || "vanshb03-summer2027";

  if (!/^[a-zA-Z0-9_-]{8,100}$/.test(runId)) {
    return badRequest("runId must contain 8–100 valid characters.");
  }
  if (source !== expectedSource) return badRequest("Unexpected source.", 403);
  if (rulesetVersion !== ECE_RULESET_VERSION) {
    return badRequest(`Ruleset mismatch. Expected ${ECE_RULESET_VERSION}.`, 409);
  }

  const parsedDate = new Date(checkedAt);
  if (!Number.isFinite(parsedDate.getTime()) || parsedDate.toISOString() !== checkedAt) {
    return badRequest("checkedAt must be a valid ISO timestamp.");
  }
  if (etag !== null && (typeof etag !== "string" || etag.length > 1024)) {
    return badRequest("Invalid ETag.");
  }

  const itemsSeen = body.itemsSeen;
  const activeVisible = body.activeVisible;
  const candidateCount = body.candidateCount;

  if (!validInteger(itemsSeen, 1, 100000)) return badRequest("Invalid itemsSeen value.");
  if (!validInteger(activeVisible, 0, itemsSeen)) return badRequest("Invalid activeVisible value.");
  if (!validInteger(candidateCount, 1, MAX_CANDIDATES)) return badRequest("Invalid candidateCount value.");
  if (candidateCount > itemsSeen) return badRequest("candidateCount cannot exceed itemsSeen.");

  // Make retries of the start request safe.
  const existing = await getRun(env, runId);
  if (existing) {
    const sameMetadata =
      existing.source_key === source &&
      existing.checked_at === checkedAt &&
      existing.ruleset_version === rulesetVersion &&
      existing.etag === etag &&
      existing.items_seen === itemsSeen &&
      existing.active_visible === activeVisible &&
      existing.candidate_count === candidateCount;

    if (!sameMetadata) {
      return badRequest("This runId was already used with different metadata.", 409);
    }
    if (existing.status === "failed") {
      return badRequest("This import run has failed. Start a new run.", 409);
    }
    return json({
      runId,
      status: existing.status,
      alreadyExists: true,
      stagedCount: await getStagedCount(env, runId),
      candidateCount
    });
  }

  await cleanStaleImports(env, source);

  const activeRun = await env.DB.prepare(`
    SELECT run_id
    FROM import_runs
    WHERE source_key = ? AND status = 'staging'
    LIMIT 1
  `).bind(source).first();

  if (activeRun) {
    return badRequest("Another snapshot import is already in progress.", 409);
  }

  try {
    await env.DB.prepare(`
      INSERT INTO import_runs (
        run_id,
        source_key,
        checked_at,
        ruleset_version,
        etag,
        items_seen,
        active_visible,
        candidate_count,
        created_at,
        status
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'staging')
    `).bind(
      runId,
      source,
      checkedAt,
      rulesetVersion,
      etag,
      itemsSeen,
      activeVisible,
      candidateCount,
      new Date().toISOString()
    ).run();
  } catch (error) {
    // The unique partial index is the final protection against simultaneous starts.
    const conflict = await env.DB.prepare(`
      SELECT run_id
      FROM import_runs
      WHERE source_key = ? AND status = 'staging'
      LIMIT 1
    `).bind(source).first();

    if (conflict) return badRequest("Another snapshot import is already in progress.", 409);
    throw error;
  }

  return json({ runId, status: "staging", alreadyExists: false, stagedCount: 0, candidateCount }, 201);
}

// ---------------------------------------------------------
// POST /api/import/chunk
// ---------------------------------------------------------

async function importChunk(request, env) {
  const body = await readBody(request);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return badRequest("A valid JSON object is required.");
  }

  const runId = String(body.runId ?? "").trim();
  if (!/^[a-zA-Z0-9_-]{8,100}$/.test(runId)) return badRequest("Invalid runId.");
  if (!Array.isArray(body.jobs) || body.jobs.length === 0 || body.jobs.length > MAX_CHUNK_SIZE) {
    return badRequest(`Each chunk must contain 1–${MAX_CHUNK_SIZE} jobs.`);
  }

  const run = await getRun(env, runId);
  if (!run) return badRequest("Import run not found.", 404);
  if (run.status !== "staging") return badRequest("This import is not accepting more chunks.", 409);

  const seenIds = new Set();
  const statements = [];

  try {
    for (const job of body.jobs) {
      if (!job || typeof job !== "object" || Array.isArray(job)) throw new Error("Invalid job record.");
      if (job.source !== run.source_key) throw new Error("A job has an unexpected source.");

      const externalId = String(job.externalId ?? "").trim();
      const company = String(job.company ?? "").trim();
      const title = String(job.title ?? "").trim();

      if (!externalId || externalId.length > 512) throw new Error("Invalid externalId.");
      if (seenIds.has(externalId)) throw new Error("A chunk contains duplicate external IDs.");
      seenIds.add(externalId);
      if (!company || company.length > 300) throw new Error("Invalid company name.");
      if (!title || title.length > 500) throw new Error("Invalid job title.");

      const locations = stringArray(job.locations, "locations");
      const terms = stringArray(job.terms, "terms");
      const tags = stringArray(job.tags, "tags", 50);
      const url = safeHttpUrl(job.url);
      if (url === null) throw new Error("A job contains an invalid URL.");
      if (typeof job.active !== "boolean") throw new Error("Job active status must be boolean.");
      if (job.visible !== true) throw new Error("Imported candidates must be visible.");
      if (!validInteger(job.score, MIN_ECE_SCORE, 100)) throw new Error("A job has an invalid ECE score.");

      for (const date of [job.posted, job.updated]) {
        if (date !== null && !validInteger(date, 0, Number.MAX_SAFE_INTEGER)) {
          throw new Error("A job contains an invalid date value.");
        }
      }

      statements.push(env.DB.prepare(`
        INSERT INTO job_import_staging (
          run_id,
          source,
          external_id,
          company_name,
          title,
          locations_json,
          terms_json,
          url,
          date_posted,
          date_updated,
          active,
          is_visible,
          ece_score,
          ece_tags_json
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(run_id, source, external_id) DO UPDATE SET
          company_name = excluded.company_name,
          title = excluded.title,
          locations_json = excluded.locations_json,
          terms_json = excluded.terms_json,
          url = excluded.url,
          date_posted = excluded.date_posted,
          date_updated = excluded.date_updated,
          active = excluded.active,
          is_visible = excluded.is_visible,
          ece_score = excluded.ece_score,
          ece_tags_json = excluded.ece_tags_json
      `).bind(
        runId,
        job.source,
        externalId,
        company,
        title,
        JSON.stringify(locations),
        JSON.stringify(terms),
        url,
        job.posted,
        job.updated,
        job.active ? 1 : 0,
        1,
        job.score,
        JSON.stringify(tags)
      ));
    }
  } catch (error) {
    return badRequest(error.message);
  }

  // D1 batch makes each chunk transactional.
  await env.DB.batch(statements);

  const stagedCount = await getStagedCount(env, runId);
  if (stagedCount > run.candidate_count) {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM job_import_staging WHERE run_id = ?").bind(runId),
      env.DB.prepare(`
        UPDATE import_runs
        SET status = 'failed'
        WHERE run_id = ? AND status = 'staging'
      `).bind(runId)
    ]);
    return badRequest("More unique candidates were received than the snapshot declared. Start a new import.", 409);
  }

  return json({
    runId,
    status: "staging",
    upserted: body.jobs.length,
    stagedCount,
    expectedCount: run.candidate_count
  });
}

// ---------------------------------------------------------
// POST /api/import/finalize
// ---------------------------------------------------------

async function finalizeImport(request, env) {
  const body = await readBody(request);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return badRequest("A valid JSON object is required.");
  }

  const runId = String(body.runId ?? "").trim();
  if (!/^[a-zA-Z0-9_-]{8,100}$/.test(runId)) return badRequest("Invalid runId.");

  const run = await getRun(env, runId);
  if (!run) return badRequest("Import run not found.", 404);

  if (run.status === "complete") {
    return json({
      runId,
      status: "complete",
      alreadyCompleted: true,
      candidateCount: run.candidate_count,
      itemsSeen: run.items_seen,
      activeVisible: run.active_visible,
      checkedAt: run.checked_at
    });
  }
  if (run.status !== "staging") return badRequest("This import cannot be finalized.", 409);

  const stagedCount = await getStagedCount(env, runId);
  if (stagedCount !== run.candidate_count) {
    return badRequest(
      `Snapshot is incomplete: received ${stagedCount} of ${run.candidate_count} candidates.`,
      409
    );
  }

  const now = new Date().toISOString();

  // Claim the run first. Every later statement checks 'finalizing',
  // so two simultaneous finalize requests cannot deactivate each other's data.
  await env.DB.batch([
    env.DB.prepare(`
      UPDATE import_runs
      SET status = 'finalizing'
      WHERE run_id = ? AND status = 'staging'
    `).bind(runId),

    env.DB.prepare(`
      INSERT INTO jobs (
        source, external_id, company_name, title, locations_json, terms_json,
        url, date_posted, date_updated, active, is_visible, ece_score,
        ece_tags_json, first_seen_at, last_seen_at
      )
      SELECT
        s.source, s.external_id, s.company_name, s.title, s.locations_json,
        s.terms_json, s.url, s.date_posted, s.date_updated, s.active,
        s.is_visible, s.ece_score, s.ece_tags_json, r.checked_at, r.checked_at
      FROM job_import_staging AS s
      JOIN import_runs AS r ON r.run_id = s.run_id
      WHERE s.run_id = ? AND r.status = 'finalizing'
      ON CONFLICT(source, external_id) DO UPDATE SET
        company_name = excluded.company_name,
        title = excluded.title,
        locations_json = excluded.locations_json,
        terms_json = excluded.terms_json,
        url = excluded.url,
        date_posted = excluded.date_posted,
        date_updated = excluded.date_updated,
        active = excluded.active,
        is_visible = excluded.is_visible,
        ece_score = excluded.ece_score,
        ece_tags_json = excluded.ece_tags_json,
        last_seen_at = excluded.last_seen_at
    `).bind(runId),

    env.DB.prepare(`
      UPDATE jobs
      SET active = 0, is_visible = 0
      WHERE source = ?
        AND (active != 0 OR is_visible != 0)
        AND EXISTS (
          SELECT 1 FROM import_runs
          WHERE run_id = ? AND status = 'finalizing'
        )
        AND NOT EXISTS (
          SELECT 1
          FROM job_import_staging AS s
          WHERE s.run_id = ?
            AND s.source = jobs.source
            AND s.external_id = jobs.external_id
        )
    `).bind(run.source_key, runId, runId),

    env.DB.prepare(`
      INSERT INTO source_state (
        source_key, etag, last_checked_at, last_success_at,
        items_seen, ruleset_version, active_visible
      )
      SELECT
        source_key, etag, checked_at, checked_at,
        items_seen, ruleset_version, active_visible
      FROM import_runs
      WHERE run_id = ? AND status = 'finalizing'
      ON CONFLICT(source_key) DO UPDATE SET
        etag = excluded.etag,
        last_checked_at = excluded.last_checked_at,
        last_success_at = excluded.last_success_at,
        items_seen = excluded.items_seen,
        ruleset_version = excluded.ruleset_version,
        active_visible = excluded.active_visible
    `).bind(runId),

    env.DB.prepare(`
      UPDATE import_runs
      SET status = 'complete', completed_at = ?
      WHERE run_id = ? AND status = 'finalizing'
    `).bind(now, runId),

    env.DB.prepare(`
      DELETE FROM job_import_staging
      WHERE run_id = ?
        AND EXISTS (
          SELECT 1 FROM import_runs
          WHERE run_id = ? AND status = 'complete'
        )
    `).bind(runId, runId)
  ]);

  const completed = await getRun(env, runId);
  if (completed?.status !== "complete") {
    return badRequest("Import finalization did not complete. The existing live snapshot was preserved.", 409);
  }

  return json({
    runId,
    status: "complete",
    alreadyCompleted: run.status === "complete" || run.status === "finalizing",
    candidateCount: completed.candidate_count,
    itemsSeen: completed.items_seen,
    activeVisible: completed.active_visible,
    checkedAt: completed.checked_at
  });
}

// ---------------------------------------------------------
// Route dispatcher. Authentication is enforced by index.js
// before this function is called.
// ---------------------------------------------------------

export async function handleImportRequest(request, env, pathname) {
  if (!env.DB) return badRequest("D1 binding DB is missing.", 500);
  if (request.method !== "POST") return badRequest("Method not allowed.", 405);

  if (pathname === "/api/import/start") return startImport(request, env);
  if (pathname === "/api/import/chunk") return importChunk(request, env);
  if (pathname === "/api/import/finalize") return finalizeImport(request, env);

  return badRequest("Import endpoint not found.", 404);
}
