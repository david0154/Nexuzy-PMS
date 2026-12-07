// Persistent background job runner.
//
// Work that talks to the outside world (mail, WhatsApp, website pushes) fails
// for reasons that pass: a dropped connection, a mail server restart, a website
// deploy. Previously such a failure was logged and forgotten. Jobs survive a
// restart, retry with exponential backoff, and keep the last error so the
// administrator can see what is stuck in Settings.

const crypto = require('crypto');
const db = require('../config/database');

const handlers = new Map();
const TICK_MS = 10000;
const MAX_BACKOFF_MS = 60 * 60 * 1000;
const JOB_HISTORY_LIMIT = 100;

let timer = null;
let running = false;

function register(type, handler) {
  if (typeof handler !== 'function') throw new Error('A job handler must be a function.');
  handlers.set(String(type), handler);
}

function types() {
  return [...handlers.keys()];
}

async function ensureSchema() {
  // schema.sql creates the table on boot; this keeps the module usable in tests
  // that only open an existing database.
  await db.run(`CREATE TABLE IF NOT EXISTS job_queue (
    id TEXT PRIMARY KEY,
    property_id TEXT,
    type TEXT NOT NULL,
    payload TEXT,
    status TEXT DEFAULT 'pending',
    attempts INTEGER DEFAULT 0,
    max_attempts INTEGER DEFAULT 5,
    run_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    last_error TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    completed_at DATETIME
  )`);
}

async function enqueue(type, payload = {}, { propertyId = null, runAt = null, maxAttempts = 5 } = {}) {
  if (!handlers.has(String(type))) throw new Error(`No handler is registered for job type "${type}".`);
  await ensureSchema();
  const id = crypto.randomUUID();
  await db.run(
    `INSERT INTO job_queue (id, property_id, type, payload, status, attempts, max_attempts, run_at)
     VALUES (?, ?, ?, ?, 'pending', 0, ?, ?)`,
    [id, propertyId, String(type), JSON.stringify(payload || {}), Number(maxAttempts) || 5, runAt || new Date().toISOString()]
  );
  return id;
}

function backoffMs(attempts) {
  // 15 s, 30 s, 1 min, 2 min ... capped at an hour.
  return Math.min(MAX_BACKOFF_MS, 15000 * Math.pow(2, Math.max(0, attempts - 1)));
}

async function runJob(job) {
  const handler = handlers.get(job.type);
  let payload = {};
  try {
    payload = job.payload ? JSON.parse(job.payload) : {};
  } catch (err) {
    payload = {};
  }
  if (!handler) {
    await db.run(
      "UPDATE job_queue SET status = 'failed', last_error = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
      [`No handler for job type ${job.type}`, job.id]
    );
    return false;
  }

  const attempts = Number(job.attempts || 0) + 1;
  try {
    await handler(payload, { id: job.id, attempts, propertyId: job.property_id });
    await db.run(
      "UPDATE job_queue SET status = 'done', attempts = ?, last_error = NULL, updated_at = CURRENT_TIMESTAMP, completed_at = CURRENT_TIMESTAMP WHERE id = ?",
      [attempts, job.id]
    );
    return true;
  } catch (err) {
    const message = String(err && err.message ? err.message : err).slice(0, 500);
    const exhausted = attempts >= Number(job.max_attempts || 5);
    if (exhausted) {
      await db.run(
        "UPDATE job_queue SET status = 'failed', attempts = ?, last_error = ?, updated_at = CURRENT_TIMESTAMP, completed_at = CURRENT_TIMESTAMP WHERE id = ?",
        [attempts, message, job.id]
      );
    } else {
      const nextRun = new Date(Date.now() + backoffMs(attempts)).toISOString();
      await db.run(
        "UPDATE job_queue SET status = 'pending', attempts = ?, last_error = ?, run_at = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
        [attempts, message, nextRun, job.id]
      );
    }
    console.warn(`Job ${job.type} (${job.id}) failed on attempt ${attempts}: ${message}`);
    return false;
  }
}

async function runDue(limit = 10) {
  await ensureSchema();
  const jobs = await db.all(
    `SELECT * FROM job_queue
      WHERE status = 'pending' AND run_at <= ?
      ORDER BY run_at ASC LIMIT ?`,
    [new Date().toISOString(), Number(limit) || 10]
  );
  let processed = 0;
  for (const job of jobs) {
    // Claim the row so a second tick cannot run it twice.
    const claimed = await db.run(
      "UPDATE job_queue SET status = 'running', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'pending'",
      [job.id]
    );
    if (claimed && claimed.changes === 0) continue;
    await runJob(job);
    processed += 1;
  }
  return processed;
}

async function list({ status = null, limit = 50 } = {}) {
  await ensureSchema();
  const rows = status
    ? await db.all('SELECT * FROM job_queue WHERE status = ? ORDER BY created_at DESC LIMIT ?', [status, Number(limit) || 50])
    : await db.all('SELECT * FROM job_queue ORDER BY created_at DESC LIMIT ?', [Number(limit) || 50]);
  return rows;
}

async function counts() {
  await ensureSchema();
  const rows = await db.all('SELECT status, COUNT(*) AS count FROM job_queue GROUP BY status');
  const result = { pending: 0, running: 0, done: 0, failed: 0 };
  for (const row of rows) result[row.status] = Number(row.count || 0);
  return result;
}

async function retry(id) {
  await ensureSchema();
  const job = await db.get('SELECT * FROM job_queue WHERE id = ?', [id]);
  if (!job) return null;
  await db.run(
    "UPDATE job_queue SET status = 'pending', attempts = 0, last_error = NULL, run_at = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
    [new Date().toISOString(), id]
  );
  return { ...job, status: 'pending', attempts: 0 };
}

async function prune() {
  // Keep the queue from growing forever: completed jobs older than a week and
  // any history beyond the limit go first.
  await db.run("DELETE FROM job_queue WHERE status = 'done' AND completed_at < datetime('now', '-7 days')");
  await db.run(
    `DELETE FROM job_queue WHERE id IN (
       SELECT id FROM job_queue ORDER BY created_at DESC LIMIT -1 OFFSET ?
     )`,
    [JOB_HISTORY_LIMIT]
  );
}

async function tick() {
  if (running) return;
  running = true;
  try {
    await runDue();
  } catch (err) {
    // The database may still be starting; the next tick retries.
  } finally {
    running = false;
  }
}

function start() {
  if (process.env.NXB_DISABLE_JOBS === '1') return;
  if (timer) return;
  timer = setInterval(() => { tick(); }, TICK_MS);
  if (timer.unref) timer.unref();
  // Housekeeping for the queue itself, once a day, not on the critical path.
  const daily = setInterval(() => { prune().catch(() => {}); }, 24 * 60 * 60 * 1000);
  if (daily.unref) daily.unref();
  // One pass shortly after boot picks up jobs left pending by a restart.
  setTimeout(() => { tick(); }, 4000).unref?.();
}

function stop() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

module.exports = { register, types, enqueue, runDue, runJob, list, counts, retry, prune, start, stop };
