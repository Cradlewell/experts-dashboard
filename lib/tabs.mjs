// The tabs of an expert's dashboard. Shared by the server and the page.
//
// An expert sees the tabs of what they take: group classes, 1-to-1 sessions or both (from their services in the admin
// dashboard, or a session they already have). An expert with neither yet sees both, so the dashboard is never empty.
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
  { key: 'messages', label: 'Messages' }, // chat with active clients (server/messages.mjs)
  { key: 'times', label: 'My times' },
];

// The menu for what the expert teaches ({group, one}): the tabs, each with its pages ({key, label}).
export const nav = (teaches) => {
  const both = !teaches || (!teaches.group && !teaches.one);
  const shown = (key) => both || !/^(clients\.)?(group|one)$/.test(key) || !!teaches[key.replace('clients.', '')];
  return TABS.filter((t) => shown(t.key))
    .map((t) => ({ key: t.key, label: t.label, subs: (t.subs ?? []).filter((s) => shown(s.key)).map((s) => ({ key: s.key, label: s.label })) }));
};
