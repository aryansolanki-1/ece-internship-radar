
# ECE Internship Radar - Architecture

## 1. Project vision

ECE Internship Radar is intended to become a focused internship discovery and application-support platform.

Its goals are to:

- Discover internship opportunities from public and permitted job sources.
- Identify opportunities relevant to Electrical and Computer Engineering.
- Filter and rank listings using transparent, deterministic matching rules.
- Help students evaluate opportunities against their interests, qualifications, location, and eligibility.
- Eventually provide an optional, privacy-conscious AI assistant for application preparation.

The project is being developed incrementally. The internship discovery platform is the current priority. Personalized application assistance is a future expansion.

## 2. Architecture principles

1. **Deterministic matching:** Hard eligibility requirements and ECE relevance should be evaluated using explicit rules rather than relying on an LLM.
2. **Separation of concerns:** Feed collection, normalization, matching, storage, presentation, and application assistance should remain modular.
3. **Privacy by design:** Public internship data and private student profile information should be stored and processed separately.
4. **Incremental imports:** Large source snapshots should be processed in bounded stages rather than one oversized Worker invocation.
5. **Data provenance:** Preserve source identifiers and distinguish employer publication dates from feed discovery dates.
6. **Human approval:** AI-generated application materials must be reviewed by the student. Applications should not be submitted automatically.
7. **Cost awareness:** Prefer infrastructure that can operate within free or low-cost service limits.

## 3. Current system architecture

### Internship discovery and dashboard

```text
Public internship feed
        |
        v
Feed preprocessing / normalization
        |
        v
ECE matching and candidate filtering
        |
        v
Processed snapshot
        |
        v
Staged import API
  /api/import/start
  /api/import/chunk
  /api/import/finalize
        |
        v
Cloudflare Worker
        |
        v
Cloudflare D1
        |
        v
Worker API
  /api/jobs
  /api/stats
        |
        v
Static dashboard
```

### Current technology

| Component | Technology |
|---|---|
| Backend/API | Cloudflare Workers |
| Database | Cloudflare D1 |
| Frontend | Static HTML, CSS, JavaScript |
| Runtime and development | Node.js |
| Local development | Wrangler |
| Matching | Custom deterministic JavaScript rules |
| Testing | Node.js test runner |
| Version control | Git / GitHub |

### Import pipeline

The original full-feed synchronization approach has been replaced by a staged import design.

The intended process is:

1. Retrieve and preprocess the upstream feed.
2. Normalize records and calculate ECE relevance scores.
3. Start an import with snapshot metadata.
4. Upload candidates in bounded chunks.
5. Validate the staged record count.
6. Finalize the import and promote the new snapshot.
7. Reconcile listings that are no longer present.

The staged import endpoints require bearer-token authentication.

The current implementation uses a maximum chunk size of 25 candidates and supports import-run tracking to prevent overlapping imports for the same source.

The legacy `/api/sync` endpoint is disabled.

**Important deployment requirement:** The existing scheduled Worker handler still references the legacy full-feed synchronization function. It must be disabled or replaced before production deployment. The staged import pipeline must be the actual production refresh mechanism.

## 4. Data discovery and source adapters

The initial implementation uses a public Summer 2027 internship feed.

The longer-term objective is to support multiple permitted sources through independent adapters.

Potential sources include:

- Greenhouse
- Lever
- Ashby
- Employer-maintained public career feeds
- Other publicly accessible job-board interfaces where permitted

Each adapter should normalize its output into a shared job-record format.

Example interface:

```js
{
  id: "greenhouse-example",

  async fetchUpdates(cursor) {
    // Retrieve permitted updates.
    // Return normalized records and pagination metadata.
  }
}
```

Do not assume that every employer using Workday, Oracle, or SAP exposes a universal public API.

Source adapters should handle their own pagination, rate limits, error handling, and source-specific metadata.

### Discovery timestamps

Polling frequency is not equivalent to discovery speed.

Maintain separate timestamps where available:

- `source_posted_at`: Employer-reported publication time.
- `source_feed_added_at`: Time the upstream aggregator added the record.
- `first_seen_at`: First observation by this platform.
- `last_seen_at`: Most recent successful observation.
- `source_updated_at`: Upstream record modification time.

These fields can eventually help measure discovery latency and identify stale listings.

## 5. Matching and recommendation system

The matching engine should remain independent of the frontend and database.

Current implementation:

- `src/matching.js`
- `tests/matching.test.js`

The matching engine uses explicit terminology, whole-word matching, context, weights, and thresholds to estimate ECE relevance.

### Ruleset versioning

- `ECE_RULESET_VERSION` identifies the active matching rules.
- Increment the version whenever matching terms, weights, or thresholds change.
- Reprocess the source snapshot when a ruleset update requires rescoring.
- Maintain regression tests to prevent previously identified false positives and false negatives.

### Future personalized matching

Separate global job relevance from individual preferences.

A future profile-matching layer can evaluate:

- Engineering specialization and interests.
- Hardware, embedded systems, FPGA/ASIC, power systems, optics, and related fields.
- Preferred locations and commuting constraints.
- Remote, hybrid, and onsite preferences.
- Academic year and graduation date.
- Required qualifications and eligibility.
- Application deadlines.

Hard eligibility constraints should be evaluated deterministically.

Recommendations should explain why a listing matches or does not match a profile.

## 6. Future personal application assistant

This is a planned component, not part of the current implementation.

The application assistant should be developed as a separate module or application that can use internship data without making the discovery platform dependent on AI.

### Local profile

A locally stored profile could contain confirmed information such as:

- Education and academic history.
- Courses and technical skills.
- Projects and certifications.
- Work and extracurricular experience.
- Career interests and preferences.
- Resume information and application history.

The profile should distinguish confirmed facts from incomplete or outdated information.

### Local AI model

The intended approach is to use a locally running language model to retrieve and reason over information in the student's profile.

The model does not need to train on personal information or permanently learn the profile.

Instead:

1. Retrieve relevant profile information.
2. Supply that information and the task instructions to the local model.
3. Generate a draft or recommendation.
4. Validate factual claims against the profile.
5. Let the student review and approve the result.

A local model reduces the need to send private profile information to external AI providers. It does not eliminate hallucinations, so factual validation remains necessary.

### Potential capabilities

- Tailoring resumes to individual internship listings.
- Drafting cover letters.
- Preparing responses to application questions.
- Identifying missing qualifications.
- Explaining why an opportunity matches a profile.
- Organizing application deadlines and progress.

Sensitive information should never be inferred or automatically disclosed. The student must explicitly provide and approve information used in an application.

Application submission should remain under the student's control.

## 7. Privacy and security

The public internship platform and private application assistant should have separate data boundaries.

### Public platform

- Store publicly available job information and source metadata.
- Protect administrative and import endpoints with authentication.
- Keep API credentials and secrets out of source control.
- Validate incoming records before database writes.

### Private assistant

- Store personal profile information locally by default.
- Do not expose private profile data through public internship APIs.
- Avoid sending personal information to external model providers without explicit user approval.
- Keep generated application documents reviewable.
- Never automatically submit applications or disclose sensitive information.

## 8. Automation and infrastructure

### Current infrastructure

The initial deployment target is Cloudflare:

- Workers for API execution.
- D1 for structured internship data.
- Static assets for the dashboard.

### Planned refresh automation

A possible production design is:

```text
GitHub Actions scheduled workflow
        |
        v
Fetch public internship feed
        |
        v
Run preprocessing and matching
        |
        v
Start authenticated import
        |
        v
Upload bounded chunks
        |
        v
Finalize snapshot
        |
        v
Cloudflare Worker + D1
```

This keeps large feed-processing work outside a single Worker invocation.

The workflow should support retries, failure reporting, and protection against incomplete imports.

GitHub Actions is a proposed implementation, not yet configured.

### Infrastructure constraints

- Respect Cloudflare Workers and D1 usage limits.
- Keep database operations bounded.
- Avoid relying on a single large synchronization request.
- Monitor import failures and database write usage.
- Confirm current service limits before production deployment.

## 9. Testing and reliability

Testing should cover:

- ECE matching accuracy and regression cases.
- Input validation and malformed records.
- Import authentication.
- Import chunk limits.
- Duplicate and repeated requests.
- Incomplete imports.
- Snapshot finalization and reconciliation.
- API responses and database consistency.

Run the test suite after changes:

```powershell
npm.cmd test
```

Check JavaScript syntax when editing backend modules:

```powershell
node --check src\index.js
node --check src\import.js
```

Do not deploy until local tests and the complete import lifecycle have been verified.

## 10. Development roadmap

### Phase 1 - Core internship platform

- [x] Cloudflare Worker and D1 foundation.
- [x] Static internship dashboard.
- [x] Initial public internship feed integration.
- [x] ECE matching engine.
- [x] Matching regression tests.
- [x] Staged import implementation.
- [ ] Complete local staged-import testing.
- [ ] Resolve scheduled-refresh architecture.
- [ ] Finalize GitHub repository.
- [ ] Configure production infrastructure.
- [ ] Deploy and verify production system.

### Phase 2 - Better discovery and matching

- [ ] Add additional permitted job sources.
- [ ] Improve source freshness and discovery timestamps.
- [ ] Add location and commute filtering.
- [ ] Add specialization and preference filters.
- [ ] Improve listing quality and duplicate detection.
- [ ] Add application deadline tracking.

### Phase 3 - Personalization

- [ ] Introduce a private student profile.
- [ ] Implement profile-to-job matching.
- [ ] Add explanations for recommendations.
- [ ] Add application tracking and organization.

### Phase 4 - Local AI application assistant

- [ ] Evaluate local model runtimes.
- [ ] Build structured profile retrieval.
- [ ] Add resume and cover-letter drafting.
- [ ] Add factual validation.
- [ ] Add student-controlled review and export.
- [ ] Evaluate optional integrations without compromising privacy.

---

## 11. Guiding architectural decision

The internship discovery platform should remain useful without an AI assistant.

AI should improve the experience by helping students understand opportunities and prepare applications, not become a dependency for basic discovery, matching, eligibility checks, or data integrity.
