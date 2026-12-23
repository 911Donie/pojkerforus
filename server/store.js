// Tiny user store: accounts, sessions and the paper-money "reserve" (bank).
// Kept in memory and saved as one JSON document, either to a local file or, when
// UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN are set (hosting with no
// lasting disk, e.g. Render's free plan), to an Upstash Redis key over its REST API.
// Daily refill: once per day at RESET_HOUR (server local time) every reserve below
// RESERVE_FLOOR is topped back up to RESERVE_FLOOR. Applied lazily on access and by a sweep.

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { AVATARS, avatarId } from '../shared/avatars.js';

export const RESERVE_FLOOR = 3000;
export const RESET_HOUR = Number(process.env.RESET_HOUR ?? 6); // 06:00 — after poker night ends

export function lastBoundary(now = Date.now()) {
  const d = new Date(now);
  d.setHours(RESET_HOUR, 0, 0, 0);
  if (d.getTime() > now) d.setDate(d.getDate() - 1);
  return d.getTime();
}
export function nextBoundary(now = Date.now()) {
  const d = new Date(lastBoundary(now));
  d.setDate(d.getDate() + 1);
  return d.getTime();
}

const hash = (pw, salt) => scryptSync(pw, salt, 64);

// Minimal Upstash Redis client: one command per HTTPS request.
function redisClient(url, token) {
  return async (...cmd) => {
    const r = await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: JSON.stringify(cmd) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error) throw new Error('Upstash: ' + (j.error || r.status));
    return j.result;
  };
}

export class Store {
  constructor(file, redis = null) {
    this.file = file;
    this.redis = redis;
    this.key = process.env.REDIS_KEY || 'pokernight:users';
    this.data = { users: {}, tokens: {} };
    this.saveTimer = null;
    this.writing = Promise.resolve();
  }

  // Open the store from Redis if it is configured, otherwise from the JSON file.
  static async open(file, env = process.env) {
    const url = env.UPSTASH_REDIS_REST_URL, token = env.UPSTASH_REDIS_REST_TOKEN;
    const s = new Store(file, url && token ? redisClient(url.replace(/\/+$/, ''), token) : null);
    if (s.redis) {
      const raw = await s.redis('GET', s.key); // throws if the database can't be reached: better than starting empty
      if (raw) s.data = JSON.parse(raw);
      console.log(`Accounts: Upstash Redis (${Object.keys(s.data.users).length} users)`);
    } else {
      try { s.data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* fresh store */ }
      console.log(`Accounts: ${file} (${Object.keys(s.data.users).length} users)`);
    }
    s.data.users ||= {}; s.data.tokens ||= {};
    return s;
  }

  save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flush(), this.redis ? 1000 : 200);
  }

  // Writes the whole document. Redis writes are queued so they land in order.
  flush() {
    clearTimeout(this.saveTimer);
    const json = JSON.stringify(this.data, null, this.redis ? 0 : 2);
    if (this.redis) {
      this.writing = this.writing.then(() => this.redis('SET', this.key, json)).catch((e) => {
        console.error('Saving accounts failed, retrying:', e.message);
        this.save();
      });
      return this.writing;
    }
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, json);
    fs.renameSync(tmp, this.file);
    return Promise.resolve();
  }

  byEmail(email) {
    email = String(email).trim().toLowerCase();
    return Object.values(this.data.users).find((u) => u.email === email);
  }

  createUser({ email, name, password }) {
    email = String(email || '').trim().toLowerCase();
    name = String(name || '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Enter a valid email address');
    if (String(password || '').length < 6) throw new Error('Password must be at least 6 characters');
    if (name.length < 2 || name.length > 16) throw new Error('Display name must be 2–16 characters');
    if (this.byEmail(email)) throw new Error('An account with that email already exists');
    const salt = randomBytes(16).toString('hex');
    const user = {
      id: randomUUID(), email, name, salt, hash: hash(password, salt).toString('hex'),
      reserve: RESERVE_FLOOR, lastReset: Date.now(), createdAt: Date.now(),
      avatar: AVATARS[Math.floor(Math.random() * AVATARS.length)].id,
      stats: { handsWon: 0, biggestPot: 0, totalWon: 0 },
    };
    this.data.users[user.id] = user;
    this.save();
    return user;
  }

  login(email, password) {
    const u = this.byEmail(email);
    if (!u) throw new Error('Wrong email or password');
    const ok = timingSafeEqual(Buffer.from(u.hash, 'hex'), hash(String(password || ''), u.salt));
    if (!ok) throw new Error('Wrong email or password');
    return this.get(u.id);
  }

  issueToken(userId) {
    const t = randomBytes(32).toString('hex');
    this.data.tokens[t] = userId;
    this.save();
    return t;
  }

  revoke(token) {
    delete this.data.tokens[token];
    this.save();
  }

  userByToken(token) {
    const id = token && this.data.tokens[token];
    return id ? this.get(id) : null;
  }

  // Returns true when a refill happened.
  applyReset(u, now = Date.now()) {
    const boundary = lastBoundary(now);
    if (u.lastReset >= boundary) return false;
    u.lastReset = now;
    if (u.reserve < RESERVE_FLOOR) {
      u.reserve = RESERVE_FLOOR;
      this.save();
      return true;
    }
    this.save();
    return false;
  }

  sweepResets() {
    const changed = [];
    for (const u of Object.values(this.data.users)) if (this.applyReset(u)) changed.push(u.id);
    return changed;
  }

  setAvatar(id, avatar) {
    const u = this.get(id);
    if (!u) return;
    u.avatar = avatarId(avatar);
    this.save();
  }

  get(id) {
    const u = this.data.users[id];
    if (u) this.applyReset(u);
    return u || null;
  }

  adjustReserve(id, delta) {
    const u = this.get(id);
    if (!u) throw new Error('No such user');
    delta = Math.trunc(delta);
    if (u.reserve + delta < 0) throw new Error('Not enough in your reserve');
    u.reserve += delta;
    this.save();
    return u.reserve;
  }

  // Chips a user currently has on a table, persisted so a crash or hard stop never loses them.
  setSeated(id, amount) {
    const u = this.data.users[id];
    if (!u || (u.seatedChips || 0) === amount) return;
    u.seatedChips = amount;
    this.save();
  }

  // On startup: anyone recorded as seated gets their table chips back in their reserve.
  refundSeated() {
    const refunded = [];
    for (const u of Object.values(this.data.users)) {
      if (u.seatedChips > 0) { u.reserve += u.seatedChips; refunded.push([u.name, u.seatedChips]); }
      u.seatedChips = 0;
    }
    this.save();
    return refunded;
  }

  recordWin(id, amount, pot) {
    const u = this.data.users[id];
    if (!u) return;
    u.stats.handsWon++;
    u.stats.totalWon += amount;
    u.stats.biggestPot = Math.max(u.stats.biggestPot, pot);
    this.save();
  }

  publicUser(u, extra = {}) {
    return {
      id: u.id, email: u.email, name: u.name, avatar: avatarId(u.avatar), reserve: u.reserve,
      floor: RESERVE_FLOOR, nextReset: nextBoundary(), stats: u.stats, ...extra,
    };
  }
}
