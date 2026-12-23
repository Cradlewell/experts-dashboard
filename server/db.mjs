// The MySQL database of the Cradlewell app.
//
// This dashboard only READS the app's own tables (professionals, customers, sessions, custom_services): experts,
// clients and classes are managed in the Cradlewell admin dashboard, never here.
// Everything this dashboard keeps is in its own tables, all named xd_...: who has access and with which permissions,
// attendance, follow-ups for the care team, and sign-in codes.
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
  // Experts (from the admin dashboard's professionals table) who may sign in, and what they may see and do.
  // enabled 0: access removed. token_ver goes up when access is removed, so earlier sign-ins stop working.
  `CREATE TABLE IF NOT EXISTS xd_access (
    pro_id VARCHAR(20) PRIMARY KEY,
    enabled TINYINT(1) NOT NULL DEFAULT 1,
    perms JSON NOT NULL,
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
  // An expert asks the care team for a make-up class or a longer package for someone who missed a session.
  // The care team does it in the admin dashboard, then marks it done here.
  `CREATE TABLE IF NOT EXISTS xd_followups (
    id INT AUTO_INCREMENT PRIMARY KEY,
    session_id VARCHAR(40) NOT NULL UNIQUE,
    pro_id VARCHAR(20) NOT NULL,
    customer_id VARCHAR(20) NOT NULL,
    action VARCHAR(10) NOT NULL COMMENT 'makeup or extend',
    note VARCHAR(300) NOT NULL DEFAULT '',
    status VARCHAR(10) NOT NULL DEFAULT 'open' COMMENT 'open or done',
    created_by VARCHAR(120) NOT NULL,
    created_at BIGINT NOT NULL,
    done_by VARCHAR(120) NULL,
    done_at BIGINT NULL,
    INDEX (status), INDEX (pro_id)
  )`,
  // Sign-in codes sent by email: only a keyed hash of the code is kept.
  `CREATE TABLE IF NOT EXISTS xd_codes (
    email VARCHAR(120) PRIMARY KEY,
    code_hash VARCHAR(64) NOT NULL,
    tries INT NOT NULL DEFAULT 0,
    sent_at BIGINT NOT NULL,
    expires_at BIGINT NOT NULL,
    window_start BIGINT NOT NULL COMMENT 'start of the hour in which codes were counted',
    window_count INT NOT NULL DEFAULT 1
  )`,
];

let pool = null;
export function db() {
  pool ??= mysql.createPool({ ...config(), dateStrings: true, connectionLimit: 10, queueLimit: 100, multipleStatements: false });
  return pool;
}

export async function connect() {
  for (const sql of SCHEMA) await db().query(sql);
}

export async function close() {
  if (pool) { const p = pool; pool = null; await p.end(); }
}
