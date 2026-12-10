const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const fs = require('fs');
const os = require('os');

const APP_ROOT = path.join(__dirname, '..', '..');

// True when a new file can really be created in this folder. A folder that
// exists but is read-only (an install copied into Program Files, a OneDrive
// folder, a locked drive) used to look fine and then fail on the first write,
// which is why some computers never created a database on first install.
function isWritableDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.write-check-${process.pid}-${Date.now()}`);
    fs.writeFileSync(probe, 'ok');
    fs.rmSync(probe, { force: true });
    return true;
  } catch (err) {
    return false;
  }
}

// Per-user data folder used only when the application folder cannot be written.
function fallbackDataDir() {
  const candidates = [];
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    candidates.push(path.join(process.env.LOCALAPPDATA, 'NexuzyPMS', 'data'));
  } else if (process.env.XDG_DATA_HOME) {
    candidates.push(path.join(process.env.XDG_DATA_HOME, 'nexuzy-pms'));
  }
  candidates.push(path.join(os.homedir(), '.nexuzy-pms', 'data'));
  candidates.push(path.join(os.tmpdir(), 'nexuzy-pms-data'));
  for (const dir of candidates) {
    if (isWritableDir(dir)) return dir;
  }
  return null;
}

function resolveDbPath() {
  const requested = process.env.DB_PATH
    ? path.resolve(process.env.DB_PATH)
    : path.join(APP_ROOT, 'data', 'nexuzy.db');
  const requestedDir = path.dirname(requested);

  if (isWritableDir(requestedDir)) return requested;

  // The install folder is read-only. Keep the PMS usable by storing the
  // database in the user's own data folder instead of failing to start.
  const fallback = fallbackDataDir();
  if (fallback && isWritableDir(fallback)) {
    const alt = path.join(fallback, 'nexuzy.db');
    console.warn(`The folder ${requestedDir} cannot be written. Nexuzy PMS will keep its database at ${alt} instead.`);
    return alt;
  }
  console.error(`No writable folder was found for the database. Tried ${requestedDir} and the user data folders.`);
  return requested;
}

const DB_PATH = resolveDbPath();
const dataDir = path.dirname(DB_PATH);
try {
  fs.mkdirSync(dataDir, { recursive: true });
} catch (err) {
  console.error(`Could not create the data folder ${dataDir}: ${err.message}`);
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

// A file that is not an SQLite database (a failed copy, a full disk, a file
// renamed over the database) makes every start fail with "file is not a
// database". Keep the bad file for the owner and start a clean one, so the
// hotel can open the PMS and restore a backup from Settings.
const SQLITE_HEADER = 'SQLite format 3\u0000';

function looksLikeSqlite(file) {
  try {
    if (!fs.existsSync(file)) return true;
    const stat = fs.statSync(file);
    if (!stat.size) return true;
    const fd = fs.openSync(file, 'r');
    const header = Buffer.alloc(16);
    fs.readSync(fd, header, 0, 16, 0);
    fs.closeSync(fd);
    return header.toString('latin1') === SQLITE_HEADER;
  } catch (err) {
    return true;
  }
}

function moveBrokenFile(file) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const saved = `${file}.broken-${stamp}`;
  try {
    if (fs.existsSync(file)) fs.renameSync(file, saved);
    for (const suffix of ['-wal', '-shm']) {
      const sidecar = `${file}${suffix}`;
      if (fs.existsSync(sidecar)) fs.rmSync(sidecar, { force: true });
    }
  } catch (err) {
    console.error(`Could not move the damaged database ${file}: ${err.message}`);
  }
  return saved;
}

if (!looksLikeSqlite(DB_PATH)) {
  const saved = moveBrokenFile(DB_PATH);
  console.warn(`The database file was not readable and is kept as ${saved}. A new database will be created.`);
}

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
    // A hotel database grows to many thousands of rows. Keeping the query
    // planner statistics fresh lets SQLite pick the right index for reports and
    // list screens instead of scanning a whole table.
    dbInstance.run('PRAGMA analysis_limit = 400;');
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

  // SQLite recommends running this after a workload: it refreshes planner
  // statistics only for the tables that need it, and is fast.
  optimize: () => {
    return new Promise((resolve) => {
      try {
        getDb().run('PRAGMA optimize;', () => resolve(true));
      } catch (err) {
        resolve(false);
      }
    });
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

// Called when SQLite reports a damaged file while the app is running. The old
// file is kept, and the next call to getDb() opens a fresh database, which the
// caller fills with schema.sql. This is the secondary start path for the
// computers where the first database could not be created.
async function recoverBrokenFile() {
  try {
    if (dbInstance) {
      await new Promise(resolve => dbInstance.close(() => resolve()));
      dbInstance = null;
    }
  } catch (err) {
    dbInstance = null;
  }
  return moveBrokenFile(DB_PATH);
}

// The resolved file is exposed so diagnostics (Settings → Integrations) can
// show which database the running process really opened.
db.path = DB_PATH;
db.recoverBrokenFile = recoverBrokenFile;
db.looksLikeSqlite = () => looksLikeSqlite(DB_PATH);

module.exports = db;
