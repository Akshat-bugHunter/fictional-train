import pg from "pg";
import { createClient } from "redis";

const { Pool } = pg;

export const pool = new Pool({
  host: process.env.POSTGRES_HOST || "postgres",
  port: Number(process.env.POSTGRES_PORT || 5432),
  user: process.env.POSTGRES_USER || "postgres",
  password: process.env.POSTGRES_PASSWORD || "postgres",
  database: process.env.POSTGRES_DB || "quickpoll",
});

export const redisClient = createClient({
  url: `redis://${process.env.REDIS_HOST || "redis"}:${process.env.REDIS_PORT || 6379}`,
});

redisClient.on("error", (err) => console.error("Redis Error:", err));

export async function initConnections() {
  await redisClient.connect();

  await pool.query(`
    CREATE TABLE IF NOT EXISTS polls (
      id VARCHAR(12) PRIMARY KEY,
      question TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT NOW()
    );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS poll_options (
      id SERIAL PRIMARY KEY,
      poll_id VARCHAR(12) REFERENCES polls(id) ON DELETE CASCADE,
      option_text TEXT NOT NULL,
      votes INTEGER DEFAULT 0
    );
  `);
}
