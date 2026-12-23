// Which tabs an expert sees, and what they may do there. Shared by the server (which enforces it) and the page
// (which only shows it). Levels: 0 no access, 1 read, 2 write (add new things), 3 edit (also change things).
//
// A tab marked with a kind (group or one) only exists for an expert who teaches that kind: an expert who teaches only
// group classes never sees a 1-to-1 tab, whatever the permissions say.
export const LEVELS = ['No access', 'Read', 'Write', 'Edit'];

export const TABS = [
  { key: 'overview', label: 'Overview', max: 1 },
  { key: 'group', label: 'Group classes', kind: 'group', max: 1, subs: [
    { key: 'group.today', label: 'Today', max: 1 },
    { key: 'group.upcoming', label: 'Upcoming', max: 1 },
    { key: 'group.completed', label: 'Completed', max: 3, hint: 'Write: mark attendance, ask for a make-up · Edit: change a mark, ask to extend a package' },
  ] },
  { key: 'one', label: '1-to-1 sessions', kind: 'one', max: 1, subs: [
    { key: 'one.today', label: 'Today', max: 1 },
    { key: 'one.upcoming', label: 'Upcoming', max: 1 },
    { key: 'one.completed', label: 'Completed', max: 3, hint: 'Write: mark attendance, ask for a make-up · Edit: change a mark, ask to extend a package' },
  ] },
  { key: 'clients', label: 'Clients', max: 1, subs: [
    { key: 'clients.group', label: 'Group', kind: 'group', max: 1 },
    { key: 'clients.one', label: '1-to-1', kind: 'one', max: 1 },
  ] },
];

const ALL = TABS.flatMap((t) => [{ ...t, parent: null }, ...(t.subs ?? []).map((s) => ({ ...s, parent: t.key, kind: s.kind ?? t.kind }))]);
const BY_KEY = new Map(ALL.map((x) => [x.key, x]));
export const KEYS = ALL.map((x) => x.key);

// What a newly added expert starts with: every tab they teach, to read; Completed, to mark attendance.
export function defaultPerms() {
  const p = {};
  for (const x of ALL) p[x.key] = x.key.endsWith('.completed') ? 2 : 1;
  return p;
}

// Only known tabs, each a whole number from 0 to that tab's highest level. Anything else is dropped.
export function cleanPerms(input) {
  const p = {};
  for (const x of ALL) {
    const v = Number(input?.[x.key]);
    p[x.key] = Number.isInteger(v) ? Math.min(Math.max(v, 0), x.max) : 0;
  }
  return p;
}

// Does this tab exist for someone who teaches these kinds ({group, one})?
const exists = (x, teaches) => {
  if (x.kind) return !!teaches?.[x.kind];
  const t = TABS.find((t) => t.key === x.key);
  return t?.subs ? t.subs.some((s) => exists({ ...s, kind: s.kind ?? t.kind }, teaches)) : true;
};

// The level an expert really has on a tab: 0 when the tab does not exist for them or its parent tab is off.
export function level(perms, key, teaches) {
  const x = BY_KEY.get(key);
  if (!x || !exists(x, teaches)) return 0;
  if (x.parent && !(level(perms, x.parent, teaches) > 0)) return 0;
  const v = Number(perms?.[key]) || 0;
  return Math.min(Math.max(v, 0), x.max);
}

// The menu: tabs with at least one page the expert may open, each with its pages ({key, label, level}).
export function nav(perms, teaches) {
  const out = [];
  for (const t of TABS) {
    if (!(level(perms, t.key, teaches) > 0)) continue;
    if (!t.subs) { out.push({ key: t.key, label: t.label, subs: [], level: level(perms, t.key, teaches) }); continue; }
    const subs = t.subs.map((s) => ({ key: s.key, label: s.label, level: level(perms, s.key, teaches) })).filter((s) => s.level > 0);
    if (subs.length) out.push({ key: t.key, label: t.label, subs, level: 1 });
  }
  return out;
}

// The rows of the owner's permission table for one expert: only the tabs that exist for them.
export function permRows(teaches) {
  const rows = [];
  for (const t of TABS) {
    if (!exists(t, teaches)) continue;
    rows.push({ key: t.key, label: t.label, max: t.max, parent: null, hint: t.hint ?? '' });
    for (const s of t.subs ?? []) if (exists({ ...s, kind: s.kind ?? t.kind }, teaches)) rows.push({ key: s.key, label: s.label, max: s.max, parent: t.key, hint: s.hint ?? '' });
  }
  return rows;
}
