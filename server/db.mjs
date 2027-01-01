// The MySQL database of the Cradlewell app.
//
// This dashboard reads the app's own tables (professionals, customers, sessions, custom_services). It writes to only
// one of them: sessions, when an expert changes, cancels or adds one of their own sessions. Experts, clients and
// services are managed in the Cradlewell admin dashboard, never here.
// Everything else this dashboard keeps is in its own tables, all named xd_...: experts the Cradlewell team blocked (admin dashboard), attendance,
// the sessions experts changed, meetings checked on Zoom or Google Meet, each expert's
// connected Zoom or Google account, and passwords (hashed) with Forgot password links.
import mysql from 'mysql2/promise';
import { env } from './env.mjs';

export const config = () => ({
  host: env('MYSQL_HOST', '127.0.0.1'),
  port: Number(env('MYSQL_PORT', '3307')),
  user: env('MYSQL_USER', 'root'),
  password: env('MYSQL_PASSWORD'),
  database: env('MYSQL_DATABASE', 'cradlewell'),
  // On the live server, MySQL's local socket (e.g. /var/run/mysqld/mysqld.sock) is best: no network, and MySQL 8
  // accepts a new user's password over it without TLS.
  ...(env('MYSQL_SOCKET') && { socketPath: env('MYSQL_SOCKET') }),
});

const SCHEMA = [
  // Every active expert may sign in; a row here with enabled 0 means the Cradlewell team blocked them (admin dashboard → Experts). token_ver goes up when
  // they are blocked, so earlier sign-ins stop working.
  `CREATE TABLE IF NOT EXISTS xd_access (
    pro_id VARCHAR(20) PRIMARY KEY,
    enabled TINYINT(1) NOT NULL DEFAULT 1,
    token_ver INT NOT NULL DEFAULT 0,
    updated_by VARCHAR(120) NOT NULL DEFAULT '',
    updated_at BIGINT NOT NULL COMMENT 'milliseconds since 1970'
  )`,
  // Who came to a session (one row per family's session: sessions.id).
  `CREATE TABLE IF NOT EXISTS xd_attendance (
    session_id VARCHAR(40) PRIMARY KEY,
    pro_id VARCHAR(20) NOT NULL,
    customer_id VARCHAR(20) NOT NULL,
    status VARCHAR(10) NOT NULL COMMENT 'present or absent',
    marked_by VARCHAR(120) NOT NULL,
    marked_at BIGINT NOT NULL,
    INDEX (pro_id)
  )`,
  // Sessions an expert changed, cancelled or added (in the app's sessions table), so the Cradlewell team (admin dashboard → Expert changes) can tell the client and
  // update Cal.com, then mark it done. One row per change; a whole group class is one row with all its session IDs.
  `CREATE TABLE IF NOT EXISTS xd_changes (
    id INT AUTO_INCREMENT PRIMARY KEY,
    pro_id VARCHAR(20) NOT NULL,
    action VARCHAR(10) NOT NULL COMMENT 'change, cancel or add',
    title VARCHAR(120) NOT NULL,
    kind VARCHAR(10) NOT NULL COMMENT 'group or one',
    people INT NOT NULL DEFAULT 1,
    client VARCHAR(80) NULL COMMENT 'the client, when the change is for one person',
    session_ids JSON NOT NULL,
    before_json JSON NULL COMMENT '{date, start, end, meetUrl} before',
    after_json JSON NULL COMMENT '{date, start, end, meetUrl} after',
    done_by VARCHAR(120) NOT NULL,
    done_at BIGINT NOT NULL,
    status VARCHAR(10) NOT NULL DEFAULT 'open' COMMENT 'open or done',
    handled_by VARCHAR(120) NULL,
    handled_at BIGINT NULL,
    INDEX (status), INDEX (pro_id)
  )`,
  // "My times" weekly hours as the expert typed them ({0: [{start, end}], ...}) and the session length (step, minutes)
  // they become start times with. The start times themselves are saved in the app (professionals.day_slots).
  `CREATE TABLE IF NOT EXISTS xd_hours (
    pro_id VARCHAR(20) PRIMARY KEY,
    hours JSON NOT NULL,
    step INT NOT NULL,
    updated_at BIGINT NOT NULL,
    dates JSON NULL
  )`,
  // Each Cal.com expert's own Cal.com API key (no longer used: the key is now saved with the expert in the admin dashboard, professionals.cal_key), sealed with XD_SECRET
  // (lib/seal.mjs), to show and change their weekly hours in Cal.com. username: the Cal.com account it is for.
  `CREATE TABLE IF NOT EXISTS xd_calkeys (
    pro_id VARCHAR(20) PRIMARY KEY,
    key_enc TEXT NOT NULL,
    username VARCHAR(120) NOT NULL,
    added_at BIGINT NOT NULL
  )`,
  // Passwords people chose (server/auth.mjs): a salted scrypt hash only. who: expert:<pro_id> (owner:<email> rows are from the old owner login).
  // No row: the default password still works for them.
  `CREATE TABLE IF NOT EXISTS xd_passwords (
    who VARCHAR(140) PRIMARY KEY,
    hash VARCHAR(200) NOT NULL,
    changed_at BIGINT NOT NULL
  )`,
  // "Forgot password" links sent by email: only a keyed hash of the link's token is kept. Each works once, for an hour.
  // Join-click attendance (server/join.mjs): a family tapped their session's Join link (email: theirs on file, if any).
  `CREATE TABLE IF NOT EXISTS xd_joins (
    session_id VARCHAR(40) PRIMARY KEY,
    email VARCHAR(190) NULL,
    first_at BIGINT NOT NULL,
    last_at BIGINT NOT NULL,
    clicks INT NOT NULL DEFAULT 1
  )`,
  `CREATE TABLE IF NOT EXISTS xd_resets (
    token_hash VARCHAR(64) PRIMARY KEY,
    who VARCHAR(140) NOT NULL,
    email VARCHAR(120) NOT NULL,
    created_at BIGINT NOT NULL,
    expires_at BIGINT NOT NULL,
    used_at BIGINT NOT NULL DEFAULT 0,
    INDEX (email, created_at),
    INDEX (who)
  )`,
];

// Meetings the server asked Zoom or Google Meet about, for attendance (server/autoatt.mjs). mkey: g|service|date|start
// for a group class, s|sessionId for a 1-to-1 session. joined: who joined (name and minutes only, no emails), each
// with the session they were matched to.
const MEETINGS = `CREATE TABLE IF NOT EXISTS xd_meetings (
  pro_id VARCHAR(20) NOT NULL,
  mkey VARCHAR(120) NOT NULL,
  app VARCHAR(10) NOT NULL COMMENT 'zoom or meet',
  status VARCHAR(10) NOT NULL COMMENT 'done, waiting, error, none (no record) or failed',
  tries INT NOT NULL DEFAULT 0,
  checked_at BIGINT NOT NULL,
  joined JSON NULL COMMENT '[{name, minutes, sessionId}]',
  note VARCHAR(200) NOT NULL DEFAULT '',
  PRIMARY KEY (pro_id, mkey)
)`;

// Each expert's own Zoom or Google account, connected on their Overview (server/connect.mjs). The tokens are sealed
// with a key made from XD_SECRET; account is the Zoom or Google email they connected.
const CONNECTIONS = `CREATE TABLE IF NOT EXISTS xd_connections (
  pro_id VARCHAR(20) NOT NULL,
  app VARCHAR(10) NOT NULL COMMENT 'zoom or meet',
  account VARCHAR(120) NOT NULL DEFAULT '',
  scopes VARCHAR(1000) NOT NULL DEFAULT '' COMMENT 'what Google or Zoom allowed, space separated',
  access_enc TEXT NOT NULL,
  refresh_enc TEXT NOT NULL,
  expires_at BIGINT NOT NULL,
  status VARCHAR(10) NOT NULL DEFAULT 'ok' COMMENT 'ok, or broken (connect again)',
  note VARCHAR(200) NOT NULL DEFAULT '',
  connected_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (pro_id, app)
)`;

// Meetings the dashboard made for experts on the Cradlewell calendar (server/links.mjs): one per group class or 1-to-1
// session (mkey as in xd_meetings). remote_id: the Google Calendar event or Zoom meeting. status: ok, pending (Google
// is still making the Meet link) or deleted.
const LINKS = `CREATE TABLE IF NOT EXISTS xd_links (
  pro_id VARCHAR(20) NOT NULL,
  mkey VARCHAR(120) NOT NULL,
  app VARCHAR(10) NOT NULL COMMENT 'zoom or meet',
  remote_id VARCHAR(200) NOT NULL,
  url VARCHAR(300) NOT NULL DEFAULT '',
  date DATE NOT NULL, start CHAR(5) NOT NULL, end CHAR(5) NOT NULL,
  status VARCHAR(10) NOT NULL DEFAULT 'ok',
  note VARCHAR(200) NOT NULL DEFAULT '',
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (pro_id, mkey)
)`;

// Times an expert is busy in their own Google Calendar (server/links.mjs, every 10 minutes). The Cradlewell app reads it
// and does not offer families those times. Only the times, never what the event is.
const BUSY = `CREATE TABLE IF NOT EXISTS xd_busy (
  pro_id VARCHAR(20) NOT NULL,
  date DATE NOT NULL, start CHAR(5) NOT NULL, end CHAR(5) NOT NULL,
  INDEX (pro_id, date)
)`;

// Reminder emails sent to experts before a session (server/remind.mjs): one row per expert and start time.
const REMINDERS = `CREATE TABLE IF NOT EXISTS xd_reminders (
  pro_id VARCHAR(20) NOT NULL,
  date VARCHAR(10) NOT NULL,
  start VARCHAR(5) NOT NULL,
  sent_at BIGINT NOT NULL,
  PRIMARY KEY (pro_id, date, start),
  INDEX (date)
)`;

// The email each expert profile had when last seen (server/identity.mjs): a new email means a new person.
const IDENTITY = `CREATE TABLE IF NOT EXISTS xd_identity (
  pro_id VARCHAR(20) NOT NULL PRIMARY KEY,
  email VARCHAR(190) NOT NULL,
  seen_at BIGINT NOT NULL
)`;

// Browser notifications (server/push.mjs): each browser an expert turned reminders on in, the notifications sent (one
// per expert and start time) and the server's own key pair (the private key sealed with XD_SECRET).
const PUSH = [`CREATE TABLE IF NOT EXISTS xd_push_subs (
  id CHAR(64) NOT NULL PRIMARY KEY,
  pro_id VARCHAR(20) NOT NULL,
  endpoint VARCHAR(1000) NOT NULL,
  p256dh VARCHAR(120) NOT NULL,
  auth VARCHAR(60) NOT NULL,
  created_at BIGINT NOT NULL,
  INDEX (pro_id)
)`, `CREATE TABLE IF NOT EXISTS xd_push_sent (
  pro_id VARCHAR(20) NOT NULL,
  date VARCHAR(10) NOT NULL,
  start VARCHAR(5) NOT NULL,
  sent_at BIGINT NOT NULL,
  PRIMARY KEY (pro_id, date, start),
  INDEX (date)
)`, `CREATE TABLE IF NOT EXISTS xd_push_key (
  id TINYINT NOT NULL PRIMARY KEY,
  public_key VARCHAR(120) NOT NULL,
  private_enc VARCHAR(300) NOT NULL
)`];

let pool = null;
export function db() {
  pool ??= mysql.createPool({ ...config(), dateStrings: true, connectionLimit: 10, queueLimit: 100, multipleStatements: false });
  return pool;
}

// meetings / connections: false when the database user may not make that table (an install from before attendance
// came from Zoom and Google Meet, without its grant): the rest of the dashboard works without it.
export async function connect() {
  for (const sql of SCHEMA) await db().query(sql);
  // The per-tab permissions are gone: drop their old column from databases made before.
  const [[perms]] = await db().query(`SELECT COUNT(*) AS n FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'xd_access' AND column_name = 'perms'`);
  if (Number(perms.n)) await db().query('ALTER TABLE xd_access DROP COLUMN perms');
  // Join links no longer ask for the email, so a family with none on file is kept too.
  const [[je]] = await db().query(`SELECT IS_NULLABLE AS n FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'xd_joins' AND column_name = 'email'`);
  if (je?.n === 'NO') await db().query('ALTER TABLE xd_joins MODIFY email VARCHAR(190) NULL');
  // My times keeps the specific dates as typed too ([{date, unavailable, ranges}]).
  const [[hd]] = await db().query(`SELECT COUNT(*) AS n FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'xd_hours' AND column_name = 'dates'`);
  if (!Number(hd.n)) await db().query('ALTER TABLE xd_hours ADD COLUMN dates JSON NULL');
  const ok = { meetings: true, connections: true };
  try { await db().query(MEETINGS); }
  catch (e) { ok.meetings = false; console.log(`Auto attendance off: cannot make the xd_meetings table (${e.code ?? e.message}). See the README, "Database user".`); }
  try {
    await db().query(CONNECTIONS);
    // A table made before scopes was kept (local tries): add the column.
    const [[has]] = await db().query(`SELECT COUNT(*) AS n FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'xd_connections' AND column_name = 'scopes'`);
    if (!Number(has.n)) await db().query(`ALTER TABLE xd_connections ADD COLUMN scopes VARCHAR(1000) NOT NULL DEFAULT '' AFTER account`);
  } catch (e) { ok.connections = false; console.log(`Connect Zoom / Google off: cannot make the xd_connections table (${e.code ?? e.message}). See the README, "Database user".`); }
  ok.links = ok.connections;
  try { await db().query(LINKS); await db().query(BUSY); }
  catch (e) { ok.links = false; console.log(`Meeting links off: cannot make the xd_links and xd_busy tables (${e.code ?? e.message}). See the README, "Database user".`); }
  try { await db().query(REMINDERS); ok.reminders = true; }
  catch (e) { ok.reminders = false; console.log(`Expert reminders off: cannot make the xd_reminders table (${e.code ?? e.message}). See the README, "Database user".`); }
  try { await db().query(IDENTITY); ok.identity = true; }
  catch (e) { ok.identity = false; console.log(`Email-change check off: cannot make the xd_identity table (${e.code ?? e.message}). See the README, "Database user".`); }
  try { for (const sql of PUSH) await db().query(sql); ok.push = true; }
  catch (e) { ok.push = false; console.log(`Browser notifications off: cannot make the xd_push_ tables (${e.code ?? e.message}). See the README, "Database user".`); }
  return ok;
}

export async function close() {
  if (pool) { const p = pool; pool = null; await p.end(); }
}
