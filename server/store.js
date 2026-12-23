// Tiny JSON-file user store: accounts, sessions and the paper-money "reserve" (bank).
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

export class Store {
  constructor(file) {
    this.file = file;
    this.data = { users: {}, tokens: {} };
    try {
      this.data = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch { /* fresh store */ }
    this.saveTimer = null;
  }

  save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flush(), 200);
  }

  flush() {
    clearTimeout(this.saveTimer);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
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
