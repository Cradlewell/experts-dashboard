// Experts as the Cradlewell admin dashboard keeps them (professionals table), read only.
import { db } from './db.mjs';
import { env } from './env.mjs';
import { BUILT_IN_CLASSES, teachesOf, appOf } from '../lib/sessions.mjs';

// The Cradlewell app's built-in sample experts (its src/data/professionals.js), by ID and name. Like the app, the
// dashboard never shows them, unless one was renamed in the admin dashboard (then it is someone real).
// XD_SHOW_SAMPLES=1 shows them anyway (local demos only).
const SAMPLE_NAMES = new Map([['CW-E-001', 'Ananya S.'], ['CW-E-002', 'Meera S.'], ['CW-E-003', 'Kavya M.'], ['CW-E-004', 'Neha R.'], ['CW-E-006', 'Anjali P.'], ['CW-E-007', 'Pooja V.']]);
export const hiddenSample = (r) => env('XD_SHOW_SAMPLES') !== '1' && !!r.sample && SAMPLE_NAMES.get(r.id) === r.name;

const list = (v) => { if (Array.isArray(v)) return v; try { const x = JSON.parse(v ?? '[]'); return Array.isArray(x) ? x : []; } catch { return []; } };
const obj = (v) => { if (v && typeof v === 'object') return v; try { return JSON.parse(v ?? '{}') ?? {}; } catch { return {}; } };

// Service IDs that are group classes: the built-in ones, and services added in the admin dashboard with class times.
export async function groupServiceIds() {
  const [rows] = await db().query('SELECT id, group_class FROM custom_services');
  return new Set([...BUILT_IN_CLASSES, ...rows.filter((r) => r.group_class && obj(r.group_class).days).map((r) => r.id)]);
}

// Which kinds of session each expert already has (group, one), from the app's sessions.
async function sessionKinds(proIds) {
  if (!proIds.length) return new Map();
  const [rows] = await db().query(
    `SELECT pro_id, MAX(COALESCE(JSON_UNQUOTE(JSON_EXTRACT(data, '$.group')), '') = 'true') AS g,
       MAX(COALESCE(JSON_UNQUOTE(JSON_EXTRACT(data, '$.group')), '') <> 'true') AS o
     FROM sessions WHERE pro_id IN (?) AND status <> 'cancelled' GROUP BY pro_id`, [proIds]);
  return new Map(rows.map((r) => [r.pro_id, new Set([...(Number(r.g) ? ['group'] : []), ...(Number(r.o) ? ['one'] : [])])]));
}

const shape = (r, groupIds, kinds) => ({
  id: r.id, name: r.name, designation: r.designation ?? '', email: String(r.email ?? '').trim().toLowerCase(),
  active: !!r.active, calUrl: r.cal_url ?? '', app: appOf(r.mode), services: list(r.services),
  teaches: teachesOf(list(r.services), groupIds, kinds.get(r.id) ?? new Set()),
});

// Every expert in the admin dashboard (sample profiles left out). blocked: the owner took their access away.
// access: they can sign in (active in the admin dashboard, with an email there, and not blocked).
export async function allExperts() {
  const [rows] = await db().query(
    `SELECT p.*, a.enabled AS xd_enabled FROM professionals p LEFT JOIN xd_access a ON a.pro_id = p.id
     WHERE p.kind = 'expert' ORDER BY p.sort_order, p.id`);
  const shown = rows.filter((r) => !hiddenSample(r));
  const [groupIds, kinds] = await Promise.all([groupServiceIds(), sessionKinds(shown.map((r) => r.id))]);
  return shown.map((r) => {
    const e = shape(r, groupIds, kinds), blocked = r.xd_enabled !== null && r.xd_enabled !== undefined && !Number(r.xd_enabled);
    return { ...e, blocked, access: e.active && !!e.email && !blocked };
  });
}

// One expert who may sign in, or null. Every active expert with an email may, unless the owner blocked them
// (an xd_access row with enabled 0). No row at all: never blocked.
export async function expertWithAccess(where, value) {
  const col = where === 'email' ? 'LOWER(TRIM(p.email))' : 'p.id';
  const [rows] = await db().query(
    `SELECT p.*, COALESCE(a.token_ver, 0) AS xd_ver FROM professionals p LEFT JOIN xd_access a ON a.pro_id = p.id
     WHERE p.kind = 'expert' AND p.active = 1 AND COALESCE(a.enabled, 1) = 1 AND ${col} = ? ORDER BY p.sort_order, p.id`, [value]);
  const r = rows.find((x) => !hiddenSample(x) && x.email);
  if (!r) return null;
  const [groupIds, kinds] = await Promise.all([groupServiceIds(), sessionKinds([r.id])]);
  return { ...shape(r, groupIds, kinds), tokenVer: Number(r.xd_ver) };
}
