// The tabs of an expert's dashboard. Shared by the server and the page.
//
// Every expert sees every tab and can do everything on their own dashboard: there are no per-tab permissions, and an
// expert who teaches only group classes still sees the 1-to-1 tabs (empty until they have a 1-to-1 session).
export const TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'group', label: 'Group classes', subs: [
    { key: 'group.today', label: 'Today' },
    { key: 'group.upcoming', label: 'Upcoming' },
    { key: 'group.completed', label: 'Completed' },
  ] },
  { key: 'one', label: '1-to-1 sessions', subs: [
    { key: 'one.today', label: 'Today' },
    { key: 'one.upcoming', label: 'Upcoming' },
    { key: 'one.completed', label: 'Completed' },
  ] },
  { key: 'clients', label: 'Clients', subs: [
    { key: 'clients.group', label: 'Group' },
    { key: 'clients.one', label: '1-to-1' },
  ] },
  { key: 'times', label: 'My times' },
];

// The menu: every tab, each with its pages ({key, label}).
export const nav = () => TABS.map((t) => ({ key: t.key, label: t.label, subs: (t.subs ?? []).map((s) => ({ key: s.key, label: s.label })) }));
