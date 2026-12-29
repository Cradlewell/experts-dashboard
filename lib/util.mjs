// Small helpers the server files share.

// An error whose message the page may show (server/api.mjs sends it with this status).
export const fail = (status, message) => Object.assign(new Error(message), { status, expose: true });

// A JSON column (mysql2 gives an object, or a string on older MySQL), or fallback when it is empty or not JSON.
export const json = (v, fallback = {}) => {
  if (v && typeof v === 'object') return v;
  try { return JSON.parse(v) ?? fallback; } catch { return fallback; }
};

// A JSON list column: always an array.
export const list = (v) => { const x = json(v, []); return Array.isArray(x) ? x : []; };
