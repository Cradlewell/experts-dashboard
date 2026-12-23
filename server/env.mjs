// Settings come from environment variables or from .env.local in the project folder (never committed).
// See .env.example for the list.
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const ENV_FILE = fileURLToPath(new URL('../.env.local', import.meta.url));
if (existsSync(ENV_FILE)) {
  for (const line of readFileSync(ENV_FILE, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

export const env = (name, fallback = '') => process.env[name] ?? fallback;

// The owner's email addresses (comma separated): they sign in to the owner pages.
export const ownerEmails = () => env('OWNER_EMAILS').toLowerCase().split(/[\s,]+/).filter(Boolean);
