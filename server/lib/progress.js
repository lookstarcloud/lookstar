// Reasons to come back: daily streaks, badges, "eyewitness" credit for pulls your node saw, and invites.
// Everything here is computed by the server from accepted reports; nothing is taken from the client's word.
import { createHash } from 'node:crypto';
import { getDb } from './db.js';

export const STREAK_MIN = 30; // minutes online in a UTC day for that day to count toward a streak
export const REF_SHARE = 10; // an inviter earns 1 point per 10 time-points their invitee earns (10%)
export const REF_DAY_CAP = 300; // per inviter per UTC day

export const BADGES = {
  first_watch: { name: 'First watch', desc: 'Your node sent its first signed report.', points: 10 },
  hour_on_watch: { name: 'One hour on watch', desc: '60 minutes online in total.', points: 20 },
  day_on_watch: { name: 'Full day on watch', desc: '24 hours online in total.', points: 100 },
  streak_3: { name: '3-day streak', desc: '30+ minutes online on 3 days in a row.', points: 30 },
  streak_7: { name: '7-day streak', desc: '30+ minutes online on 7 days in a row.', points: 100 },
  reads_100: { name: '100 pool reads', desc: 'Read 100 pools that matched the chain.', points: 30 },
  eyewitness: { name: 'Eyewitness', desc: 'Your node was reading a pool when its liquidity got pulled.', points: 50 },
  linked: { name: 'Signed in', desc: 'Linked a wallet to your node.', points: 10 },
  extension: { name: 'Always on', desc: 'Ran a node from the browser extension.', points: 0 },
  recruiter: { name: 'Recruiter', desc: 'Someone you invited stayed on watch for an hour.', points: 50 },
};

export function initProgress(d = getDb()) {
  d.exec(`
    CREATE TABLE IF NOT EXISTS node_days (node TEXT, day TEXT, minutes INTEGER NOT NULL DEFAULT 0, bonus INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (node, day));
    CREATE TABLE IF NOT EXISTS badges (node TEXT, badge TEXT, ts INTEGER, PRIMARY KEY (node, badge));
    CREATE TABLE IF NOT EXISTS witness (node TEXT, event INTEGER, pool TEXT, ts INTEGER, PRIMARY KEY (node, event));
    CREATE TABLE IF NOT EXISTS ref_days (node TEXT, day TEXT, ref_day INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (node, day));
  `);
  for (const col of ['agent TEXT', 'ref TEXT', 'ref_code TEXT', 'ref_given INTEGER NOT NULL DEFAULT 0', 'ref_points INTEGER NOT NULL DEFAULT 0', 'bonus INTEGER NOT NULL DEFAULT 0']) {
    try { d.exec('ALTER TABLE nodes ADD COLUMN ' + col); } catch { /* already there */ }
  }
  // invite codes are separate from node ids (a node id opens /api/node/me)
  for (const r of d.prepare('SELECT id FROM nodes WHERE ref_code IS NULL').all()) d.prepare('UPDATE nodes SET ref_code = ? WHERE id = ?').run(createHash('sha256').update('ref:' + r.id).digest('hex').slice(0, 12), r.id);
  d.exec('CREATE INDEX IF NOT EXISTS nodes_ref_code ON nodes(ref_code)');
}

export const dayOf = (ts) => new Date(ts).toISOString().slice(0, 10);
const prevDay = (day) => dayOf(Date.parse(day + 'T00:00:00Z') - 86_400_000);

/** Consecutive qualifying days ending today (or yesterday, so a streak isn't lost before today's 30 minutes). */
export function streakOf(id, now = Date.now()) {
  const days = new Set(getDb().prepare('SELECT day FROM node_days WHERE node = ? AND minutes >= ? ORDER BY day DESC LIMIT 400').all(id, STREAK_MIN).map((r) => r.day));
  let day = dayOf(now);
  if (!days.has(day)) day = prevDay(day);
  let n = 0;
  while (days.has(day)) { n++; day = prevDay(day); }
  return n;
}

/** Award a badge once; returns its points (0 if already held). */
export function award(id, badge, now = Date.now()) {
  const b = BADGES[badge];
  if (!b) return 0;
  const r = getDb().prepare('INSERT OR IGNORE INTO badges (node, badge, ts) VALUES (?, ?, ?)').run(id, badge, now);
  if (!r.changes) return 0;
  getDb().prepare('UPDATE nodes SET points = points + ?, bonus = bonus + ? WHERE id = ?').run(b.points, b.points, id);
  return b.points;
}

/** Called after every accepted report. Returns { bonus, badges[], streak }. */
export function afterReport(node, { minutes, reads }, now = Date.now()) {
  const d = getDb();
  const out = { bonus: 0, badges: [], streak: 0 };
  const give = (b) => { const p = award(node.id, b, now); if (p) { out.bonus += p; out.badges.push(b); } };
  const day = dayOf(now);
  if (minutes > 0) {
    d.prepare('INSERT INTO node_days (node, day, minutes) VALUES (?, ?, ?) ON CONFLICT(node, day) DO UPDATE SET minutes = minutes + excluded.minutes').run(node.id, day, minutes);
  }
  out.streak = streakOf(node.id, now);
  // streak bonus: once per qualifying day, 10 points per streak day, capped at 7 days (70)
  const today = d.prepare('SELECT minutes, bonus FROM node_days WHERE node = ? AND day = ?').get(node.id, day);
  if (today && today.minutes >= STREAK_MIN && !today.bonus) {
    const pts = 10 * Math.min(7, Math.max(1, out.streak));
    d.prepare('UPDATE node_days SET bonus = ? WHERE node = ? AND day = ?').run(pts, node.id, day);
    d.prepare('UPDATE nodes SET points = points + ?, bonus = bonus + ? WHERE id = ?').run(pts, pts, node.id);
    out.bonus += pts;
  }
  const n = d.prepare('SELECT minutes, reads, agent, ref, ref_given FROM nodes WHERE id = ?').get(node.id);
  if (n.minutes > 0) give('first_watch'); // only after real counted online time
  if (n.minutes >= 60) give('hour_on_watch');
  if (n.minutes >= 1440) give('day_on_watch');
  if (out.streak >= 3) give('streak_3');
  if (out.streak >= 7) give('streak_7');
  if (n.reads >= 100) give('reads_100');
  if (n.agent === 'ext' && minutes > 0) give('extension');
  // invites: the inviter earns 10% of the invitee's online minutes, paid as they accrue
  if (n.ref) {
    // capped: an inviter earns at most REF_DAY_CAP invite points per UTC day across all invitees
    const paidToday = d.prepare('SELECT COALESCE(SUM(ref_day), 0) s FROM ref_days WHERE node = ? AND day = ?').get(n.ref, day).s;
    const owed = Math.min(Math.floor(n.minutes / REF_SHARE) - n.ref_given, Math.max(0, REF_DAY_CAP - paidToday));
    if (owed > 0) {
      d.prepare('INSERT INTO ref_days (node, day, ref_day) VALUES (?, ?, ?) ON CONFLICT(node, day) DO UPDATE SET ref_day = ref_day + excluded.ref_day').run(n.ref, day, owed);
      d.prepare('UPDATE nodes SET ref_given = ref_given + ? WHERE id = ?').run(owed, node.id);
      d.prepare('UPDATE nodes SET points = points + ?, ref_points = ref_points + ? WHERE id = ?').run(owed, owed, n.ref);
    }
    if (n.minutes >= 60) award(n.ref, 'recruiter', now);
  }
  return out;
}

/** When a pull is confirmed: every node that read that pool in the 3 hours before is an eyewitness. */
export function recordWitnesses(eventId, pool, now = Date.now()) {
  const d = getDb();
  // only readings that matched the chain (ok = 1) make a witness: a node can't claim it saw a pool it never really read
  const ids = d.prepare("SELECT DISTINCT r.node FROM readings r JOIN nodes n ON n.id = r.node WHERE r.pool = ? AND r.ts > ? AND r.node != 'server' AND r.ok = 1").all(pool, now - 3 * 3_600_000).map((r) => r.node);
  for (const id of ids) {
    d.prepare('INSERT OR IGNORE INTO witness (node, event, pool, ts) VALUES (?, ?, ?, ?)').run(id, eventId, pool, now);
    award(id, 'eyewitness', now);
  }
  return ids.length;
}

/** The progress block of /api/node/me. */
export function progressOf(id, now = Date.now()) {
  const d = getDb();
  const held = new Map(d.prepare('SELECT badge, ts FROM badges WHERE node = ?').all(id).map((r) => [r.badge, r.ts]));
  const today = d.prepare('SELECT minutes FROM node_days WHERE node = ? AND day = ?').get(id, dayOf(now))?.minutes ?? 0;
  const n = d.prepare('SELECT ref_points, bonus FROM nodes WHERE id = ?').get(id) ?? {};
  const invited = d.prepare('SELECT COUNT(*) n FROM nodes WHERE ref = ?').get(id).n;
  const witnessed = d.prepare(`SELECT w.event, w.pool, w.ts, p.name FROM witness w LEFT JOIN pools p ON p.key = w.pool WHERE w.node = ? ORDER BY w.ts DESC LIMIT 20`).all(id);
  // last 14 days of minutes, for a small activity strip
  const days = [];
  for (let i = 13; i >= 0; i--) days.push(dayOf(now - i * 86_400_000));
  const mins = new Map(d.prepare('SELECT day, minutes FROM node_days WHERE node = ? AND day >= ?').all(id, days[0]).map((r) => [r.day, r.minutes]));
  return {
    streak: streakOf(id, now), todayMinutes: today, streakMin: STREAK_MIN,
    badges: Object.entries(BADGES).map(([k, b]) => ({ id: k, name: b.name, desc: b.desc, points: b.points, at: held.get(k) ?? null })),
    invited, refPoints: n.ref_points ?? 0, bonusPoints: n.bonus ?? 0,
    witnessed: witnessed.map((w) => ({ pool: w.pool, name: w.name, ts: w.ts })), witnessedCount: d.prepare('SELECT COUNT(*) n FROM witness WHERE node = ?').get(id).n,
    days: days.map((day) => ({ day, minutes: mins.get(day) ?? 0 })),
  };
}
