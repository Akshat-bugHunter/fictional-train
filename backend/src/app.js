import crypto from "crypto";
import express from "express";
import cors from "cors";

/**
 * Create and configure the QuickPoll Express application.
 * @param {object} deps - Database and cache dependencies.
 * @param {object} deps.pool - PostgreSQL connection pool.
 * @param {object} deps.redisClient - Redis client instance.
 * @returns {import("express").Express} Configured Express app.
 */
export function createApp({ pool, redisClient }) {
  const app = express();
  app.use(cors());
  app.use(express.json());

  // Create a poll (Persist in Postgres + Cache in Redis)
  app.post("/api/polls", async (req, res) => {
    const question = (req.body.question || "").trim();
    const options = (req.body.options || []).map((o) => o.trim()).filter(Boolean);

    if (!question || options.length < 2) {
      return res.status(400).json({ error: "Provide a question and at least 2 options." });
    }

    const pollId = crypto.randomBytes(3).toString("hex");
    const client = await pool.connect();

    try {
      await client.query("BEGIN");
      await client.query("INSERT INTO polls (id, question) VALUES ($1, $2)", [pollId, question]);

      const insertedOptions = [];
      for (const optText of options) {
        const result = await client.query(
          "INSERT INTO poll_options (poll_id, option_text, votes) VALUES ($1, $2, 0) RETURNING id, option_text, votes",
          [pollId, optText]
        );
        insertedOptions.push(result.rows[0]);
      }
      await client.query("COMMIT");

      // Seed Redis hash for fast live vote counters
      const voteMap = {};
      for (const opt of insertedOptions) {
        voteMap[String(opt.id)] = "0";
      }
      await redisClient.hSet(`poll:${pollId}:votes`, voteMap);
      await redisClient.expire(`poll:${pollId}:votes`, 86400);

      res.status(201).json({ poll_id: pollId });
    } catch (err) {
      await client.query("ROLLBACK");
      console.error(err);
      res.status(500).json({ error: "Failed to create poll" });
    } finally {
      client.release();
    }
  });

  // Get poll metadata (Postgres) + live vote counts (Redis)
  app.get("/api/polls/:pollId", async (req, res) => {
    const { pollId } = req.params;

    try {
      const pollRes = await pool.query("SELECT id, question FROM polls WHERE id = $1", [pollId]);
      if (pollRes.rows.length === 0) {
        return res.status(404).json({ error: "Poll not found" });
      }

      const optRes = await pool.query(
        "SELECT id, option_text, votes FROM poll_options WHERE poll_id = $1 ORDER BY id ASC",
        [pollId]
      );

      const cachedVotes = await redisClient.hGetAll(`poll:${pollId}:votes`);
      const hasCache = Object.keys(cachedVotes).length > 0;

      // Warm Redis cache from Postgres if expired/missing
      if (!hasCache) {
        const warmMap = {};
        for (const row of optRes.rows) {
          warmMap[String(row.id)] = String(row.votes);
        }
        await redisClient.hSet(`poll:${pollId}:votes`, warmMap);
        await redisClient.expire(`poll:${pollId}:votes`, 86400);
      }

      const options = optRes.rows.map((row) => ({
        id: row.id,
        text: row.option_text,
        votes: hasCache ? Number(cachedVotes[String(row.id)] ?? row.votes) : row.votes,
      }));

      res.json({
        poll_id: pollId,
        question: pollRes.rows[0].question,
        options,
      });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Failed to fetch poll" });
    }
  });

  // Cast a vote (Atomic HINCRBY in Redis + Durable sync in Postgres)
  app.post("/api/polls/:pollId/vote", async (req, res) => {
    const { pollId } = req.params;
    const optionId = Number(req.body.option_id);

    if (!optionId) {
      return res.status(400).json({ error: "Invalid option_id" });
    }

    try {
      const updateRes = await pool.query(
        "UPDATE poll_options SET votes = votes + 1 WHERE id = $1 AND poll_id = $2 RETURNING id",
        [optionId, pollId]
      );

      if (updateRes.rowCount === 0) {
        return res.status(400).json({ error: "Invalid option for this poll" });
      }

      await redisClient.hIncrBy(`poll:${pollId}:votes`, String(optionId), 1);
      await redisClient.expire(`poll:${pollId}:votes`, 86400);

      res.json({ message: "Vote recorded" });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Failed to record vote" });
    }
  });

  return app;
}
