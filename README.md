# ECE Internship Radar - Cloudflare Starter

This is a first backend + dashboard scaffold for an ECE-focused internship finder. It is intentionally small: one Cloudflare Worker, one D1 database, a scheduled sync, a rules-based ECE matcher, and a static dashboard.

## Current status

The local prototype is operational. It has successfully imported and indexed a public internship feed, serves searchable ECE-focused listings through its dashboard, and passes all 55 automated tests.

Production deployment and remote Cloudflare database configuration are not yet complete.

## Included now

- Cloudflare Worker API (`/api/jobs`, `/api/stats`, `/api/sync`, `/health`)
- D1 schema and migration
- 30-minute Cron Trigger
- Configurable public JSON feed URL
- ECE keyword scoring with whole-word/phrase matching, including explicit singular/plural variants
- A 50-title YES/NO regression set drawn from the supplied Discord sample and public Summer 2027 feed (`npm.cmd test`)
- Static dashboard for searching and ranking listings
- Conditional HTTP requests with `ETag` when the source provides one
- Ruleset-version tracking: changing the matcher forces one full feed fetch and re-score
- Snapshot reconciliation: rows removed from the upstream feed are marked inactive
- Ingestion of inactive/hidden/low-score rows so later source changes can update them
- HTTP/HTTPS-only job links, validated both before storage and before rendering

## Not included yet

- User accounts or multi-user profile isolation
- Per-student schedules / timezones
- Direct Greenhouse, Lever, Ashby, Workday, Oracle, Jobvite, or other ATS connectors
- Full job-description extraction
- AI-generated cover letters or resume edits
- Application submission
- Email / Discord notifications

Those are subsequent milestones. The present app is a discovery prototype, not a finished job-application service. It stores the full source snapshot so hidden, low-score, inactive, and removed listings can be reconciled correctly; the dashboard shows visible ECE candidates by default. Generic `engineering intern` and `engineering co-op` terms are intentionally excluded.

## Data source

The default feed is the public `vanshb03/Summer2027-Internships` JSON listing at:

`https://raw.githubusercontent.com/vanshb03/Summer2027-Internships/dev/.github/scripts/listings.json`

The repository currently exposes an MIT license. If you redistribute or copy material from that repository, retain its notice and review the license scope. The SimplifyJobs Summer2027 repository has a similar `listings.json` path and documented schema, but its terms should be checked separately before republishing its data. You can switch the feed by setting `LISTINGS_URL` in `wrangler.jsonc`.

The feed schema is expected to include fields such as `id`, `company_name`, `title`, `locations`, `terms`, `date_posted`, `date_updated`, `url`, `active`, and `is_visible`. The normalizer tolerates some common alternate field names. Treat `date_posted` as a source-feed timestamp, not a verified employer publication timestamp: the Simplify schema documents it as the time the listing was added to that repository. The app must keep `first_seen_at` as a separate timestamp to measure when our system actually discovered it.

## Requirements

- Node.js LTS and npm
- A free Cloudflare account

**Windows PowerShell note:** if `npm` reports that `npm.ps1` cannot run because script execution is disabled, do not change the machine execution policy for this project. Use the Windows command shims instead: `npm.cmd`, `npx.cmd`, and commands such as `npm.cmd install` / `npx.cmd wrangler login`.
- Wrangler CLI (installed through this project's dev dependency)

## Setup

1. Unzip the project and open a terminal in its folder.
2. Install the development dependency:

   ```bash
   npm.cmd install
   ```

3. Authenticate Wrangler:

   ```bash
   npx.cmd wrangler login
   ```

4. Create the D1 database:

   ```bash
   npx.cmd wrangler d1 create ece-internship-radar
   ```

5. Copy the returned database ID into `wrangler.jsonc`, replacing `REPLACE_WITH_D1_DATABASE_ID`.
6. Apply the migration locally, then remotely:

   ```bash
   npm.cmd run db:local
   npm.cmd run db:remote
   ```

7. Create a local secret file by copying `.dev.vars.example` to `.dev.vars` and setting a long random `SYNC_SECRET`. Do not commit `.dev.vars`.
8. Start locally:

   ```bash
   npm.cmd run dev
   ```

9. Open the local URL shown by Wrangler. The dashboard will load, but the remote database still needs the first remote sync.
10. Add the secret to the deployed Worker:

    ```bash
    npx.cmd wrangler secret put SYNC_SECRET
    ```

11. Deploy:

    ```bash
    npm.cmd run deploy
    ```

12. Run the first sync using an authenticated POST request:

    ```bash
    curl -X POST https://YOUR-WORKER.YOUR-SUBDOMAIN.workers.dev/api/sync \
      -H "Authorization: Bearer YOUR_SYNC_SECRET"
    ```

After the first successful sync, the dashboard lists the indexed opportunities. The Cron Trigger checks the source every 30 minutes (Cron schedules are interpreted in UTC).

## Useful configuration

- `LISTINGS_URL`: public JSON feed URL.
- `SOURCE_KEY`: stable key identifying that feed in D1.
- `SYNC_SECRET`: secret required for manual sync requests; set with Wrangler secrets in production.
- `triggers.crons`: change the polling frequency in `wrangler.jsonc`.

If the source does not return an `ETag`, repeated Cron checks may download and process the full JSON file. Watch Worker CPU and D1 usage before increasing the frequency. The Cloudflare Free Workers plan has a 10 ms CPU limit per invocation; parsing a large feed may exceed it. If that occurs, use a smaller/delta feed, split ingestion into chunks, or switch the notifier to a scheduled GitHub Actions workflow rather than simply increasing polling frequency.

## Matcher maintenance

- Matching rules live in `src/matching.js`.
- Increase `ECE_RULESET_VERSION` whenever a matching-rule change is made. A changed version forces the next sync to fetch the feed even when its ETag is unchanged, re-score all source rows, and store the new ruleset version.
- Keep the YES/NO test cases in `tests/matching.test.js` between 30 and 50 titles. Run `npm.cmd test` after changing rules.
- Generic titles such as `Engineering Intern` and `Engineering Co-op` should not match on their own. Specific ECE wording or a relevant description/category is required.

## D1 limits and batching

Cloudflare's Free plan allows 50 D1 query API calls per Worker invocation. Importantly, a `db.batch()` call counts as one query against this per-invocation limit, not one query per SQL statement inside the batch. The importer batches 200 records per call and caps a run at 47 batch calls, leaving room for the initial source-state read and two final updates. D1's separate daily row-write quota still applies to the number of records inserted/updated. See the [official D1 limits](https://developers.cloudflare.com/d1/platform/limits/).

The dashboard search uses SQLite `instr()` instead of `LIKE`, avoiding D1's 50-byte `LIKE`/`GLOB` pattern limit. The search input remains bounded to 120 characters.

**Important:** this feed is large. The first full import must be tested locally and on the Free Worker plan before deployment. The D1 query-count limit is handled with batches, but the Free Workers 10 ms CPU limit may still make fetching/parsing/scoring the entire JSON snapshot unsuitable for a single Worker invocation. If that happens, the right next move is a chunked ingestion design or a GitHub Actions-based notifier, not repeatedly retrying the same oversized Worker run.

## Why the first matcher is rules-based

The public listing feed is primarily a metadata list; it does not guarantee a full job description. Rules-based scoring is transparent, quick, and costs nothing. It is only a first-pass ranker. Once we add ATS job-description ingestion, we can improve matching with structured extraction or embeddings.

## Next milestones

1. Add source adapters for official/public ATS job-board endpoints.
2. Fetch descriptions and capture first-seen / source-posted timestamps separately.
3. Improve duplicate detection across mirrored links and different ATS URLs.
4. Add user profile, eligibility constraints, saved jobs, and status tracking.
5. Add per-student active hours and a due-task queue.
6. Add a provider-neutral LLM interface, with BYOK or explicit opt-in for paid inference.
7. Add application document drafts with evidence checks and student approval.

## Security notes

- Never commit `.dev.vars`, API tokens, bot tokens, or provider keys.
- Do not collect employer account passwords or automate login sessions.
- Before sending resumes or personal details to an LLM, disclose the provider and data handling terms and obtain the student's consent.
- Keep application answers grounded in the student's verified profile. Never invent credentials, work authorization, coursework, or experience.
- Require the student to approve the final application and submit it through the employer's authorized process.
