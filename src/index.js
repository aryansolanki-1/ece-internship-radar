import { ECE_RULESET_VERSION, MIN_ECE_SCORE, scoreEceRole } from "./matching.js";
import { handleImportRequest } from "./import.js";
const DEFAULT_LISTINGS_URL =
  "https://raw.githubusercontent.com/vanshb03/Summer2027-Internships/dev/.github/scripts/listings.json";

// Each D1 batch call counts as one D1 query for the per-invocation query limit.
// A batch of 200 rows uses 3,000 bound values (15 per row), below the
// approximate 5,000 binding-value limit per Worker script.
const D1_BATCH_SIZE = 200;
const MAX_BATCHES_PER_INVOCATION = 47; // Leaves room for 3 other D1 calls.

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders
    }
  });
}

function asArray(value) {
  if (Array.isArray(value)) return value;
  if (value === null || value === undefined || value === "") return [];
  return [String(value)];
}

function safeHttpUrl(value) {
  try {
    const parsed = new URL(String(value ?? "").trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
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
    if (["false", "0", "no", "closed", "inactive"].includes(normalized)) return false;
    if (["true", "1", "yes", "open", "active"].includes(normalized)) return true;
  }
  return fallback;
}

function normalizeJob(record, sourceKey, now) {
  const company = String(record.company_name ?? record.company ?? "Unknown company").trim();
  const title = String(record.title ?? record.job_title ?? "Untitled internship").trim();
  const url = safeHttpUrl(record.url ?? record.application_url ?? "");
  const externalId = String(record.id || record.job_id || url || `${company}:${title}`).trim();
  const match = scoreEceRole(record);
  const posted = Number(record.date_posted ?? record.posted_at ?? 0) || null;
  const updated = Number(record.date_updated ?? 0) || null;

  return {
    source: sourceKey,
    externalId,
    company,
    title,
    locations: asArray(record.locations ?? record.location),
    terms: asArray(record.terms ?? record.season),
    url,
    posted,
    updated,
    active: asBoolean(record.active, true),
    visible: asBoolean(record.is_visible, true),
    score: match.score,
    tags: match.tags,
    now
  };
}

function safeParseJson(value, fallback = []) {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

async function syncListings(env) {
  if (!env.DB) throw new Error("D1 binding DB is missing. Create the database and apply migrations first.");

  const sourceKey = env.SOURCE_KEY || "vanshb03-summer2027";
  const sourceUrl = env.LISTINGS_URL || DEFAULT_LISTINGS_URL;
  const previous = await env.DB
    .prepare("SELECT etag, ruleset_version FROM source_state WHERE source_key = ?")
    .bind(sourceKey)
    .first();

  const rulesChanged = previous?.ruleset_version !== ECE_RULESET_VERSION;
  const headers = new Headers({
    "accept": "application/json",
    "user-agent": "ece-internship-radar/0.2 (public internship listing sync)"
  });

  // If rules changed, deliberately fetch the unchanged feed again so existing
  // rows are re-scored. Otherwise use ETag to avoid reprocessing unchanged data.
  if (previous?.etag && !rulesChanged) headers.set("if-none-match", previous.etag);

  const response = await fetch(sourceUrl, { headers });
  const checkedAt = new Date().toISOString();

  if (response.status === 304) {
    await env.DB.prepare(
      "UPDATE source_state SET last_checked_at = ? WHERE source_key = ?"
    ).bind(checkedAt, sourceKey).run();
    return { source: sourceKey, unchanged: true, reScored: false, imported: 0, checkedAt };
  }

  if (!response.ok) {
    throw new Error(`Source returned HTTP ${response.status}: ${sourceUrl}`);
  }

  const records = await response.json();
  if (!Array.isArray(records)) {
    throw new Error("The source response is not a JSON array. Check LISTINGS_URL and its schema.");
  }
  if (records.length === 0) {
    throw new Error("The source returned an empty listing array; refusing to deactivate the existing snapshot.");
  }

  // Store every row, including inactive, hidden, and low-scoring records.
  // This lets later source updates reactivate/unhide them and prevents stale
  // database copies from remaining active when a job disappears from the feed.
  const jobs = records.map((row) => normalizeJob(row, sourceKey, checkedAt));
  const batchCount = Math.ceil(jobs.length / D1_BATCH_SIZE);
  if (batchCount > MAX_BATCHES_PER_INVOCATION) {
    throw new Error(
      `Feed has ${jobs.length} rows and needs ${batchCount} D1 batches. ` +
      `This Worker invocation is capped at ${MAX_BATCHES_PER_INVOCATION} batches; ` +
      "use a chunked import or a smaller source feed."
    );
  }

  const statements = jobs.map((job) => env.DB.prepare(`
    INSERT INTO jobs (
      source, external_id, company_name, title, locations_json, terms_json,
      url, date_posted, date_updated, active, is_visible, ece_score,
      ece_tags_json, first_seen_at, last_seen_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
  `).bind(
    job.source,
    job.externalId,
    job.company,
    job.title,
    JSON.stringify(job.locations),
    JSON.stringify(job.terms),
    job.url,
    job.posted,
    job.updated,
    job.active ? 1 : 0,
    job.visible ? 1 : 0,
    job.score,
    JSON.stringify(job.tags),
    checkedAt,
    checkedAt
  ));

  for (let i = 0; i < statements.length; i += D1_BATCH_SIZE) {
    await env.DB.batch(statements.slice(i, i + D1_BATCH_SIZE));
  }

  // A successful complete snapshot is authoritative for this source. Any row
  // not seen in this run has been removed from the feed; mark it inactive.
  await env.DB.prepare(
    "UPDATE jobs SET active = 0, is_visible = 0 WHERE source = ? AND last_seen_at < ?"
  ).bind(sourceKey, checkedAt).run();

  const etag = response.headers.get("etag");
  await env.DB.prepare(
    "INSERT INTO source_state (source_key, etag, last_checked_at, last_success_at, items_seen, ruleset_version) VALUES (?, ?, ?, ?, ?, ?) " +
    "ON CONFLICT(source_key) DO UPDATE SET etag = excluded.etag, last_checked_at = excluded.last_checked_at, " +
    "last_success_at = excluded.last_success_at, items_seen = excluded.items_seen, ruleset_version = excluded.ruleset_version"
  ).bind(sourceKey, etag, checkedAt, checkedAt, records.length, ECE_RULESET_VERSION).run();

  return {
    source: sourceKey,
    unchanged: false,
    reScored: rulesChanged,
    imported: jobs.length,
    activeVisible: jobs.filter((job) => job.active && job.visible).length,
    eceCandidates: jobs.filter((job) => job.active && job.visible && job.score >= MIN_ECE_SCORE).length,
    checkedAt
  };
}

async function listJobs(request, env) {
  const url = new URL(request.url);

  const query = (url.searchParams.get("q") || "").trim().slice(0, 120);

  const requestedScore = Number(
    url.searchParams.get("minScore") ?? MIN_ECE_SCORE
  );
  const minScore = Number.isFinite(requestedScore)
    ? Math.max(0, Math.min(100, requestedScore))
    : MIN_ECE_SCORE;

  const includeInactive = url.searchParams.get("includeInactive") === "true";

  const requestedLimit = Number(url.searchParams.get("limit") ?? 100);
  const limit = Number.isFinite(requestedLimit) && requestedLimit > 0
    ? Math.min(250, Math.floor(requestedLimit))
    : 100;

  const requestedOffset = Number(url.searchParams.get("offset") ?? 0);
  const offset = Number.isFinite(requestedOffset) && requestedOffset > 0
    ? Math.min(1000000, Math.floor(requestedOffset))
    : 0;

  const conditions = [
    "is_visible = 1",
    "ece_score >= ?"
  ];

  const params = [minScore];

  if (!includeInactive) {
    conditions.push("active = 1");
  }

  if (query) {
    conditions.push(`(
      instr(lower(company_name), lower(?)) > 0
      OR instr(lower(title), lower(?)) > 0
      OR instr(lower(locations_json), lower(?)) > 0
    )`);

    params.push(query, query, query);
  }

  const whereClause = `WHERE ${conditions.join(" AND ")}`;

  // Count all matching records, not just the current page.
  const countResult = await env.DB.prepare(`
    SELECT COUNT(*) AS total
    FROM jobs
    ${whereClause}
  `).bind(...params).first();

  // Retrieve only the requested page.
  const result = await env.DB.prepare(`
    SELECT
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
      ece_tags_json,
      first_seen_at,
      last_seen_at
    FROM jobs
    ${whereClause}
   ORDER BY
  ece_score DESC,
  date_posted DESC,
  company_name COLLATE NOCASE ASC,
  external_id ASC,
  source ASC
    LIMIT ? OFFSET ?
  `).bind(...params, limit, offset).all();

  const jobs = (result.results || []).map((row) => ({
    source: row.source,
    id: row.external_id,
    company: row.company_name,
    title: row.title,
    locations: safeParseJson(row.locations_json),
    terms: safeParseJson(row.terms_json),
    url: safeHttpUrl(row.url),
    datePosted: row.date_posted,
    active: Boolean(row.active),
    score: row.ece_score,
    tags: safeParseJson(row.ece_tags_json),
    firstSeenAt: row.first_seen_at
  }));

  return json({
    count: jobs.length,
    total: Number(countResult?.total ?? 0),
    limit,
    offset,
    jobs
  });
}


async function getStats(env) {
  const result = await env.DB.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN is_visible = 1 AND ece_score >= ${MIN_ECE_SCORE} THEN 1 ELSE 0 END), 0) AS total,
      COALESCE(SUM(CASE WHEN active = 1 AND is_visible = 1 AND ece_score >= ${MIN_ECE_SCORE} THEN 1 ELSE 0 END), 0) AS ece_matches,
      COALESCE(SUM(CASE WHEN active = 1 AND is_visible = 1 AND ece_score >= 36 THEN 1 ELSE 0 END), 0) AS strong_matches
    FROM jobs
  `).first();

  const sync = await env.DB.prepare(
    `SELECT source_key, last_checked_at, last_success_at, items_seen, active_visible
     FROM source_state
     ORDER BY source_key`
  ).all();

  const sources = sync.results || [];

  const activeVisible = sources.reduce((sum, source) => {
    const count = Number(source.active_visible);
    return sum + (Number.isFinite(count) ? count : 0);
  }, 0);

  return json({
    total: result?.total ?? 0,
    active_visible: activeVisible,
    ece_matches: result?.ece_matches ?? 0,
    strong_matches: result?.strong_matches ?? 0,
    sources
  });
}


export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      return json({
        ok: true,
        service: "ece-internship-radar",
        version: "0.3.0"
      });
    }

    if (request.method === "GET" && url.pathname === "/api/jobs") {
      try {
        return await listJobs(request, env);
      } catch (error) {
        return json({ error: error.message || "Failed to load jobs" }, 500);
      }
    }

    if (request.method === "GET" && url.pathname === "/api/stats") {
      try {
        return await getStats(env);
      } catch (error) {
        return json({ error: error.message || "Failed to load stats" }, 500);
      }
    }

    // Protected staged-import endpoints.
    if (url.pathname.startsWith("/api/import/")) {
      const token = request.headers.get("authorization") || "";

      if (!env.SYNC_SECRET || token !== `Bearer ${env.SYNC_SECRET}`) {
        return json({ error: "Unauthorized" }, 401);
      }

      try {
        return await handleImportRequest(request, env, url.pathname);
      } catch (error) {
        console.error("Import request failed", error);
        return json({ error: error.message || "Import failed" }, 500);
      }
    }

    // Disable the old full-feed import.
    if (request.method === "POST" && url.pathname === "/api/sync") {
      return json({
        error: "Legacy full-feed sync is disabled. Use the staged import pipeline."
      }, 410);
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return json({ error: "Not found" }, 404);
  },

  // The old Worker-based scheduled sync is intentionally disabled.
  // GitHub Actions will handle feed processing and scheduled imports.
  async scheduled(controller, env, ctx) {
    console.log("Legacy scheduled sync is disabled.");
  }
};