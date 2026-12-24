import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

function createJob(index) {
  return {
    source: "test-source",
    external_id: `job-${index}`,
    company_name: "Test Semiconductor",
    title: `Hardware Engineering Intern ${index}`,
    locations_json: '["New York, NY"]',
    terms_json: '["Summer"]',
    url: "https://example.com/apply",
    date_posted: 1790000000 - index,
    date_updated: null,
    active: 1,
    is_visible: 1,
    ece_score: 80,
    ece_tags_json: '["hardware"]',
    first_seen_at: "2026-12-22T00:00:00.000Z",
    last_seen_at: "2026-12-22T00:00:00.000Z"
  };
}

test("jobs API returns the requested page and total matching count", async () => {
  const calls = [];
  const rows = [createJob(26), createJob(27)];

  const env = {
    DB: {
      prepare(sql) {
        return {
          bind(...parameters) {
            calls.push({ sql, parameters });
            return {
              async first() {
                assert.match(sql, /SELECT COUNT\(\*\) AS total/);
                return { total: 349 };
              },
              async all() {
                assert.match(sql, /LIMIT \? OFFSET \?/);
                return { results: rows };
              }
            };
          }
        };
      }
    }
  };

  const response = await worker.fetch(
    new Request(
      "http://localhost/api/jobs?q=Microchip&minScore=18&limit=25&offset=25"
    ),
    env,
    {}
  );

  assert.equal(response.status, 200);

  const data = await response.json();

  assert.equal(data.count, 2);
  assert.equal(data.total, 349);
  assert.equal(data.limit, 25);
  assert.equal(data.offset, 25);
  assert.equal(data.jobs.length, 2);
  assert.equal(data.jobs[0].id, "job-26");
  assert.equal(data.jobs[0].title, "Hardware Engineering Intern 26");

  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].parameters, [18, "Microchip", "Microchip", "Microchip"]);
  assert.deepEqual(calls[1].parameters, [18, "Microchip", "Microchip", "Microchip", 25, 25]);
  assert.match(calls[1].sql, /company_name COLLATE NOCASE ASC,\s+external_id ASC/);
});

test("jobs API safely handles invalid pagination and score parameters", async () => {
  const calls = [];

  const env = {
    DB: {
      prepare(sql) {
        return {
          bind(...parameters) {
            calls.push({ sql, parameters });
            return {
              async first() {
                return { total: 1 };
              },
              async all() {
                return { results: [createJob(1)] };
              }
            };
          }
        };
      }
    }
  };

  const response = await worker.fetch(
    new Request("http://localhost/api/jobs?minScore=not-a-number&limit=not-a-number&offset=-25"),
    env,
    {}
  );

  assert.equal(response.status, 200);

  const data = await response.json();

  assert.equal(data.total, 1);
  assert.equal(data.limit, 100);
  assert.equal(data.offset, 0);
  assert.deepEqual(calls[0].parameters, [18]);
  assert.deepEqual(calls[1].parameters, [18, 100, 0]);
});

test("jobs API clamps page size and offset to safe bounds", async () => {
  let pageParameters;

  const env = {
    DB: {
      prepare() {
        return {
          bind(...parameters) {
            return {
              async first() {
                return { total: 0 };
              },
              async all() {
                pageParameters = parameters;
                return { results: [] };
              }
            };
          }
        };
      }
    }
  };

  const response = await worker.fetch(
    new Request("http://localhost/api/jobs?minScore=150&limit=9999&offset=999999999"),
    env,
    {}
  );

  assert.equal(response.status, 200);

  const data = await response.json();

  assert.equal(data.limit, 250);
  assert.equal(data.offset, 1000000);
  assert.deepEqual(pageParameters, [100, 250, 1000000]);
});
