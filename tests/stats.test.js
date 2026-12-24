import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

test("stats reports source-wide active listings separately from ECE candidates", async () => {
  const env = {
    DB: {
      prepare(sql) {
        const normalized = sql.replace(/\s+/g, " ");

        return {
          async first() {
            assert.match(normalized, /FROM jobs/);

            return {
              total: 657,
              ece_matches: 349,
              strong_matches: 79
            };
          },

          async all() {
            assert.match(normalized, /FROM source_state/);
            assert.match(normalized, /active_visible/);

            return {
              results: [
                {
                  source_key: "vanshb03-summer2027",
                  last_checked_at: "2026-12-22T07:16:00.819Z",
                  last_success_at: "2026-12-22T07:16:00.819Z",
                  items_seen: 5539,
                  active_visible: 2966
                }
              ]
            };
          }
        };
      }
    }
  };

  const response = await worker.fetch(
    new Request("http://localhost/api/stats"),
    env,
    {}
  );

  assert.equal(response.status, 200);

  const stats = await response.json();

  assert.equal(stats.total, 657);
  assert.equal(stats.active_visible, 2966);
  assert.equal(stats.ece_matches, 349);
  assert.equal(stats.strong_matches, 79);
  assert.equal(stats.sources.length, 1);
  assert.equal(stats.sources[0].active_visible, 2966);
});