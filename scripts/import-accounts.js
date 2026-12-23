// One-off: copy the accounts in data/users.json (or DATA_FILE) into Upstash Redis.
// Usage: UPSTASH_REDIS_REST_URL=... UPSTASH_REDIS_REST_TOKEN=... npm run import-accounts [-- --force]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = process.env.DATA_FILE || path.join(root, 'data', 'users.json');
const url = process.env.UPSTASH_REDIS_REST_URL?.replace(/\/+$/, '');
const token = process.env.UPSTASH_REDIS_REST_TOKEN;
const key = process.env.REDIS_KEY || 'pokernight:users';
if (!url || !token) { console.error('Set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN first.'); process.exit(1); }

const redis = async (...cmd) => {
  const r = await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: JSON.stringify(cmd) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error('Upstash: ' + (j.error || r.status));
  return j.result;
};

const local = JSON.parse(fs.readFileSync(file, 'utf8'));
const existing = await redis('GET', key);
const online = existing ? Object.keys(JSON.parse(existing).users || {}).length : 0;
if (online && !process.argv.includes('--force')) {
  console.error(`The online database already has ${online} account(s). Re-run with --force to replace them with the ${Object.keys(local.users).length} from ${file}.`);
  process.exit(1);
}
await redis('SET', key, JSON.stringify(local));
console.log(`Copied ${Object.keys(local.users).length} account(s) to Upstash.`);
