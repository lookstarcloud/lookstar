// SQLite storage (node:sqlite, no native deps): cache, pools on watch, node registry, readings, RPC samples, events.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { config } from '../config.js';
import { initProgress } from './progress.js';

let db;
export function getDb(path = config.dbPath) {
  if (db) return db;
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL, exp INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS kv_exp ON kv(exp);
    CREATE TABLE IF NOT EXISTS pools (
      key TEXT PRIMARY KEY, kind TEXT NOT NULL, dex TEXT, name TEXT, base TEXT, quote TEXT,
      created_at TEXT, added_at INTEGER, watch_until INTEGER, liq_start REAL, liq_usd REAL, from_block INTEGER,
      peak TEXT, last TEXT, last_at INTEGER, status TEXT NOT NULL DEFAULT 'watching', reads INTEGER NOT NULL DEFAULT 0,
      readers TEXT NOT NULL DEFAULT '[]', checked_at INTEGER, added_by TEXT
    );
    CREATE INDEX IF NOT EXISTS pools_watch ON pools(watch_until);
    CREATE TABLE IF NOT EXISTS readings (
      id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, pool TEXT, node TEXT, ipk TEXT, rpc TEXT, depth TEXT, data TEXT, ok INTEGER
    );
    CREATE INDEX IF NOT EXISTS readings_pool ON readings(pool, ts);
    CREATE INDEX IF NOT EXISTS readings_ts ON readings(ts);
    CREATE TABLE IF NOT EXISTS rpc_samples (
      id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, node TEXT, region TEXT, rpc TEXT, ms INTEGER, head INTEGER, lag INTEGER, ok INTEGER, code TEXT
    );
    CREATE INDEX IF NOT EXISTS rpc_ts ON rpc_samples(ts);
    CREATE TABLE IF NOT EXISTS nodes (
      id TEXT PRIMARY KEY, pub TEXT NOT NULL, created INTEGER, ipk TEXT, region TEXT, wallet TEXT,
      last_seen INTEGER, last_ts INTEGER NOT NULL DEFAULT 0, points INTEGER NOT NULL DEFAULT 0, strikes INTEGER NOT NULL DEFAULT 0,
      minutes INTEGER NOT NULL DEFAULT 0, reads INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS nodes_seen ON nodes(last_seen);
    CREATE INDEX IF NOT EXISTS nodes_wallet ON nodes(wallet);
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, pool TEXT, type TEXT, pct REAL, tx TEXT, actor TEXT, seen_by INTEGER, data TEXT
    );
    CREATE INDEX IF NOT EXISTS events_ts ON events(ts);
    CREATE UNIQUE INDEX IF NOT EXISTS events_once ON events(pool, type);
  `);
  try { db.exec('ALTER TABLE pools ADD COLUMN server_at INTEGER'); } catch { /* already there */ }
  initProgress(db);
  if (path !== ':memory:') {
    setInterval(() => {
      try {
        const now = Date.now();
        db.prepare('DELETE FROM kv WHERE exp < ?').run(now);
        db.prepare('DELETE FROM readings WHERE ts < ?').run(now - 2 * 86_400_000);
        db.prepare('DELETE FROM rpc_samples WHERE ts < ?').run(now - 8 * 86_400_000);
      } catch {}
    }, 600_000).unref();
  }
  return db;
}
/** Tests only: drop the singleton so a fresh in-memory DB can be opened. */
export function resetDb() { try { db?.close(); } catch {} db = undefined; }

const FOREVER = 8_640_000_000_000;
export function cacheGet(k) {
  const row = getDb().prepare('SELECT v, exp FROM kv WHERE k = ?').get(k);
  if (!row || row.exp < Date.now()) return undefined;
  return JSON.parse(row.v);
}
export function cacheSet(k, v, ttlMs) {
  const exp = ttlMs === Infinity ? FOREVER : Date.now() + ttlMs;
  getDb().prepare('INSERT OR REPLACE INTO kv (k, v, exp) VALUES (?, ?, ?)').run(k, JSON.stringify(v, big), exp);
  return v;
}
export async function cached(k, ttlMs, fn) {
  const hit = cacheGet(k);
  if (hit !== undefined) return hit;
  const v = await fn();
  if (v !== undefined) cacheSet(k, v, ttlMs);
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v, big));
}
export function big(_k, v) { return typeof v === 'bigint' ? v.toString() : v; }
