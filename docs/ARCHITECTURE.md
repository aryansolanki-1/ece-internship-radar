# Architecture notes

## First prototype

```text
Public internships JSON feed
        |
        v
Cloudflare Worker Cron (every 30 min)
        |
        v
Normalize + whole-word ECE score
        |
        v
D1 batches (200 rows/call)
        |
        v
Reconcile removed rows + record ruleset version
        |
        v
Cloudflare D1 (jobs + source_state)
        |
        v
Worker API (/api/jobs, /api/stats)
        |
        v
Static dashboard
```

## Discovery: do not confuse polling speed with source discovery speed

A bot that polls a GitHub repository every minute can notify quickly after the repository changes. It does not prove that the original employer listing was discovered one minute after publication. Store at least these timestamps separately:

- `source_posted_at`: timestamp reported by the employer, only when the source actually means employer publication time.
- `source_feed_added_at`: timestamp the job-list repository added its record (not the same as employer publication time).
- `first_seen_at`: when this service first observed the role.
- `last_seen_at`: when this service most recently confirmed the listing.
- `source_updated_at`: when the upstream source last changed the record.

Use the differences between these fields to measure actual discovery latency.

## Next: source adapters

Implement one connector per source family, with an agreed interface such as:

```js
// A connector should return normalized job records and its cursor/ETag.
{
  id: "greenhouse-example",
  async fetchUpdates(cursor) { /* ... */ }
}
```

Start with official/public job-board endpoints where available (Greenhouse, Lever, Ashby), then add specific employer systems only where the employer exposes a permitted public feed. Do not assume every Workday/Oracle/SAP portal has one universal endpoint.

## Next: profile-specific automation

Keep discovery global. Store student preferences separately. Match new jobs against profiles, then enqueue only the students for whom the role meets hard eligibility constraints. Each queued task should have `student_id`, `job_id`, `task_type`, `due_at`, `status`, and an idempotency key.

Use IANA time-zone identifiers (for example `America/New_York`) and compute `due_at` in UTC. Cloudflare Cron Triggers themselves use UTC; don't create a Cron Trigger per student.

## LLM provider abstraction

Keep a small provider-neutral interface:

```ts
interface TextModel {
  generateStructured<T>(input: PromptInput, schema: JsonSchema): Promise<T>;
}
```

Adapters can later support Workers AI, Gemini API, Anthropic Claude API, and DeepSeek API. Keep deterministic rules for hard eligibility and final fact validation. Use an LLM to draft or explain, not to invent missing student facts or decide whether an employer submission should be sent without review.


## Matcher regression tests and rescoring

- Matching rules are versioned in `src/matching.js`.
- `ECE_RULESET_VERSION` must be incremented whenever terms, weights, or thresholds change.
- The next successful sync then bypasses the feed ETag once, fetches the unchanged source snapshot, and re-scores all rows.
- The regression set in `tests/matching.test.js` contains 50 actual titles drawn from the supplied Discord alert sample and the public Summer 2027 feed, labelled YES/NO. Run `npm.cmd test` after edits.
- Whole-word matching prevents matches such as `rf` inside `airflow`. Variants such as `circuit` and `circuits` are explicit rules.

## Snapshot lifecycle

Every full source snapshot is upserted, including inactive, hidden, and low-scoring listings. After all batches succeed, records from this source that were not seen in the snapshot are marked inactive/hidden. A row is not filtered out before its lifecycle state is updated.

## D1 Free-tier batch budget

The Free plan's 50-query-per-Worker-invocation limit counts each `db.batch()` request as one query, regardless of the number of SQL statements in that batch. The importer uses batches of 200 rows and allows at most 47 batch calls per invocation, reserving three calls for the source-state read and two final writes. The number of rows written still counts against D1's daily row-write quota. Confirm current details in [Cloudflare's D1 limits documentation](https://developers.cloudflare.com/d1/platform/limits/).
