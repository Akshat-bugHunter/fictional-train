import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.js";

/**
 * Start the Express app on an ephemeral port and return its base URL and close helper.
 */
async function startTestServer(app) {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

/**
 * Create lightweight mock Postgres pool and Redis client for route testing.
 */
function createMocks() {
  const queries = [];
  const clientQueries = [];
  let released = false;

  const client = {
    query: async (sql, params) => {
      clientQueries.push({ sql, params });
      if (sql.startsWith("INSERT INTO poll_options")) {
        return {
          rows: [{ id: clientQueries.length, option_text: params[1], votes: 0 }],
        };
      }
      return { rows: [] };
    },
    release: () => {
      released = true;
    },
  };

  const pool = {
    connect: async () => client,
    query: async (sql, params) => {
      queries.push({ sql, params });
      return { rows: [], rowCount: 0 };
    },
  };

  const redisCalls = [];
  const redisClient = {
    hSet: async (key, map) => {
      redisCalls.push({ op: "hSet", key, map });
    },
    expire: async (key, ttl) => {
      redisCalls.push({ op: "expire", key, ttl });
    },
    hGetAll: async (key) => {
      redisCalls.push({ op: "hGetAll", key });
      return {};
    },
    hIncrBy: async (key, field, inc) => {
      redisCalls.push({ op: "hIncrBy", key, field, inc });
    },
  };

  return {
    pool,
    redisClient,
    client,
    queries,
    clientQueries,
    redisCalls,
    isReleased: () => released,
  };
}

describe("QuickPoll Backend API", () => {
  let server;
  let mocks;

  beforeEach(async () => {
    mocks = createMocks();
    const app = createApp({ pool: mocks.pool, redisClient: mocks.redisClient });
    server = await startTestServer(app);
  });

  afterEach(async () => {
    await server.close();
  });

  describe("POST /api/polls", () => {
    it("creates a poll, seeds Redis, and returns 201 with poll_id", async () => {
      const res = await fetch(`${server.baseUrl}/api/polls`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: "  Favorite language?  ",
          options: ["JavaScript", " ", "Python"],
        }),
      });

      assert.equal(res.status, 201);
      const body = await res.json();
      assert.match(body.poll_id, /^[0-9a-f]{6}$/);

      assert.equal(mocks.isReleased(), true);
      assert.equal(mocks.clientQueries[0].sql, "BEGIN");
      assert.equal(mocks.clientQueries[1].params[1], "Favorite language?");
      assert.equal(mocks.clientQueries.at(-1).sql, "COMMIT");

      assert.equal(mocks.redisCalls[0].op, "hSet");
      assert.equal(mocks.redisCalls[0].key, `poll:${body.poll_id}:votes`);
      assert.equal(mocks.redisCalls[1].op, "expire");
      assert.equal(mocks.redisCalls[1].ttl, 86400);
    });

    it("returns 400 when question is missing or fewer than 2 valid options", async () => {
      const resMissingQ = await fetch(`${server.baseUrl}/api/polls`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: "   ", options: ["A", "B"] }),
      });
      assert.equal(resMissingQ.status, 400);

      const resTooFewOpts = await fetch(`${server.baseUrl}/api/polls`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: "Valid?", options: ["Only one", ""] }),
      });
      assert.equal(resTooFewOpts.status, 400);
    });

    it("rolls back transaction and returns 500 on database error", async () => {
      mocks.client.query = async (sql) => {
        mocks.clientQueries.push({ sql });
        if (sql.startsWith("INSERT INTO polls")) {
          throw new Error("DB failure");
        }
        return { rows: [] };
      };

      const res = await fetch(`${server.baseUrl}/api/polls`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: "Q?", options: ["A", "B"] }),
      });

      assert.equal(res.status, 500);
      assert.equal(mocks.clientQueries.at(-1).sql, "ROLLBACK");
      assert.equal(mocks.isReleased(), true);
    });
  });

  describe("GET /api/polls/:pollId", () => {
    it("returns 404 when poll does not exist", async () => {
      const res = await fetch(`${server.baseUrl}/api/polls/abc123`);
      assert.equal(res.status, 404);
      const body = await res.json();
      assert.equal(body.error, "Poll not found");
    });

    it("returns poll with cached Redis votes on cache hit", async () => {
      mocks.pool.query = async (sql) => {
        if (sql.includes("FROM polls")) {
          return { rows: [{ id: "abc123", question: "Best editor?" }] };
        }
        return {
          rows: [
            { id: 1, option_text: "VS Code", votes: 2 },
            { id: 2, option_text: "Neovim", votes: 3 },
          ],
        };
      };
      mocks.redisClient.hGetAll = async () => ({ "1": "10", "2": "15" });

      const res = await fetch(`${server.baseUrl}/api/polls/abc123`);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.deepEqual(body, {
        poll_id: "abc123",
        question: "Best editor?",
        options: [
          { id: 1, text: "VS Code", votes: 10 },
          { id: 2, text: "Neovim", votes: 15 },
        ],
      });
    });

    it("warms Redis cache from Postgres on cache miss", async () => {
      mocks.pool.query = async (sql) => {
        if (sql.includes("FROM polls")) {
          return { rows: [{ id: "abc123", question: "Tea or coffee?" }] };
        }
        return {
          rows: [
            { id: 1, option_text: "Tea", votes: 4 },
            { id: 2, option_text: "Coffee", votes: 7 },
          ],
        };
      };

      const res = await fetch(`${server.baseUrl}/api/polls/abc123`);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.deepEqual(body.options, [
        { id: 1, text: "Tea", votes: 4 },
        { id: 2, text: "Coffee", votes: 7 },
      ]);

      const hSetCall = mocks.redisCalls.find((c) => c.op === "hSet");
      assert.deepEqual(hSetCall.map, { "1": "4", "2": "7" });
    });
  });

  describe("POST /api/polls/:pollId/vote", () => {
    it("returns 400 when option_id is missing or invalid", async () => {
      const res = await fetch(`${server.baseUrl}/api/polls/abc123/vote`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ option_id: "not-a-number" }),
      });
      assert.equal(res.status, 400);
      const body = await res.json();
      assert.equal(body.error, "Invalid option_id");
    });

    it("returns 400 when option does not belong to poll", async () => {
      mocks.pool.query = async () => ({ rowCount: 0, rows: [] });

      const res = await fetch(`${server.baseUrl}/api/polls/abc123/vote`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ option_id: 99 }),
      });
      assert.equal(res.status, 400);
      const body = await res.json();
      assert.equal(body.error, "Invalid option for this poll");
    });

    it("increments Postgres and Redis and returns 200 on valid vote", async () => {
      mocks.pool.query = async () => ({ rowCount: 1, rows: [{ id: 2 }] });

      const res = await fetch(`${server.baseUrl}/api/polls/abc123/vote`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ option_id: 2 }),
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.message, "Vote recorded");

      assert.deepEqual(mocks.redisCalls[0], {
        op: "hIncrBy",
        key: "poll:abc123:votes",
        field: "2",
        inc: 1,
      });
      assert.deepEqual(mocks.redisCalls[1], {
        op: "expire",
        key: "poll:abc123:votes",
        ttl: 86400,
      });
    });
  });
});
