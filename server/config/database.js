const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const fs = require('fs');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', '..', 'data', 'nexuzy.db');

// Ensure data directory exists
const dataDir = path.dirname(DB_PATH);
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

// A rollback requested from the update screen is applied here, before the
// database is opened: replacing a SQLite file under a live connection is what
// corrupts it, and the next start is the first safe moment to do the swap.
function applyPendingRollback() {
  const flagPath = path.join(dataDir, 'pending-rollback.json');
  if (!fs.existsSync(flagPath)) return;
  try {
    const flag = JSON.parse(fs.readFileSync(flagPath, 'utf8'));
    if (!flag || !flag.file || !fs.existsSync(flag.file)) {
      console.warn('A database rollback was requested but its backup file is missing; the current database was kept.');
      fs.unlinkSync(flagPath);
      return;
    }
    // The old write-ahead log belongs to the database being replaced; keeping it
    // would replay the discarded transactions on top of the restored file.
    for (const suffix of ['-wal', '-shm']) {
      const sidecar = `${DB_PATH}${suffix}`;
      if (fs.existsSync(sidecar)) fs.unlinkSync(sidecar);
    }
    fs.copyFileSync(flag.file, DB_PATH);
    fs.unlinkSync(flagPath);
    console.log(`Database rolled back from ${path.basename(flag.file)} (requested ${flag.requested_at || 'earlier'}).`);
  } catch (err) {
    console.error(`Database rollback failed, the current database was kept: ${err.message}`);
  }
}

applyPendingRollback();

let dbInstance = null;

function getDb() {
  if (!dbInstance) {
    dbInstance = new sqlite3.Database(DB_PATH, (err) => {
      if (err) {
        console.error('Failed to connect to SQLite database:', err.message);
      } else {
        console.log(`Connected to SQLite database at ${DB_PATH}`);
      }
    });

    // Enable WAL mode, foreign keys and a busy timeout so concurrent LAN
    // clients queue for the single SQLite writer instead of failing.
    dbInstance.run('PRAGMA journal_mode = WAL;');
    dbInstance.run('PRAGMA foreign_keys = ON;');
    dbInstance.run('PRAGMA busy_timeout = 10000;');
    // Read speed for a hotel-sized database: keep the working set in memory and
    // avoid an fsync on every read transaction. WAL still guarantees that a
    // committed write survives a crash (NORMAL only risks the last commit on a
    // power cut, which SQLite treats as a rolled-back transaction).
    dbInstance.run('PRAGMA synchronous = NORMAL;');
    dbInstance.run('PRAGMA cache_size = -32000;');
    dbInstance.run('PRAGMA temp_store = MEMORY;');
    dbInstance.run('PRAGMA mmap_size = 268435456;');
    dbInstance.run('PRAGMA wal_autocheckpoint = 1000;');
  }
  return dbInstance;
}

// SQLite has a single connection here, so two overlapping transactions would
// otherwise fail with "cannot start a transaction within a transaction".
// Transactions are queued; each one runs start-to-finish before the next.
let transactionQueue = Promise.resolve();

// Async promise helpers
const db = {
  get: (sql, params = []) => {
    return new Promise((resolve, reject) => {
      getDb().get(sql, params, (err, row) => {
        if (err) reject(err);
        else resolve(row);
      });
    });
  },

  all: (sql, params = []) => {
    return new Promise((resolve, reject) => {
      getDb().all(sql, params, (err, rows) => {
        if (err) reject(err);
        else resolve(rows || []);
      });
    });
  },

  run: (sql, params = []) => {
    return new Promise((resolve, reject) => {
      getDb().run(sql, params, function (err) {
        if (err) reject(err);
        else resolve({ lastID: this.lastID, changes: this.changes });
      });
    });
  },

  exec: (sql) => {
    return new Promise((resolve, reject) => {
      getDb().exec(sql, (err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  },

  // Transaction helper. BEGIN IMMEDIATE takes the write lock up front, which
  // prevents two LAN devices from both reading a sequence/balance and then
  // racing to write inconsistent financial records.
  transaction(callback) {
    const execute = async () => {
      await db.run('BEGIN IMMEDIATE TRANSACTION');
      try {
        const result = await callback(db);
        await db.run('COMMIT');
        return result;
      } catch (error) {
        try {
          await db.run('ROLLBACK');
        } catch (rollbackError) {
          console.error('Transaction rollback failed:', rollbackError.message);
        }
        throw error;
      }
    };

    const task = transactionQueue.then(execute, execute);
    // Keep the queue alive after a failed transaction, but let the caller see
    // the original error.
    transactionQueue = task.then(() => undefined, () => undefined);
    return task;
  },

  close: () => {
    return new Promise((resolve, reject) => {
      if (dbInstance) {
        dbInstance.close((err) => {
          if (err) reject(err);
          else {
            dbInstance = null;
            resolve();
          }
        });
      } else {
        resolve();
      }
    });
  }
};

// The resolved file is exposed so diagnostics (Settings → Integrations) can
// show which database the running process really opened.
db.path = DB_PATH;

module.exports = db;
