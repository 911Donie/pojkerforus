import express from 'express';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import { Store } from './store.js';
import { Table } from './poker/table.js';
import { BOT_NAMES } from './poker/bot.js';
import { AVATARS, avatarId } from '../shared/avatars.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 3000);
const DISCONNECT_GRACE_MS = 60_000;

const store = await Store.open(process.env.DATA_FILE || path.join(root, 'data', 'users.json'));
for (const [name, amt] of store.refundSeated()) console.log(`Returned ${amt} table chips to ${name}'s reserve`);
const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.set('trust proxy', 1); // behind the host's proxy (Render etc.): real client IPs for rate limits
app.use(express.json({ limit: '20kb' }));
app.get('/healthz', (req, res) => res.send('ok'));

// Sign-up / sign-in rate limit: 20 attempts per IP per 10 minutes.
const authHits = new Map();
const authLimit = (req, res, next) => {
  const now = Date.now(), k = req.ip;
  const h = (authHits.get(k) || []).filter((t) => now - t < 10 * 60_000);
  if (h.length >= 20) return res.status(429).json({ error: 'Too many attempts. Wait a few minutes and try again.' });
  h.push(now); authHits.set(k, h);
  next();
};
setInterval(() => { const now = Date.now(); for (const [k, h] of authHits) if (h.every((t) => now - t >= 10 * 60_000)) authHits.delete(k); }, 10 * 60_000).unref();
app.use(express.static(path.join(root, 'public')));
app.use('/shared', express.static(path.join(root, 'shared')));
app.use('/vendor/three', express.static(path.join(root, 'node_modules', 'three', 'build')));
app.use('/vendor/three-addons', express.static(path.join(root, 'node_modules', 'three', 'examples', 'jsm')));

// Lets the client know whether an imported dealer model exists (avoids a 404 probe).
app.get('/api/assets', (req, res) => {
  res.json({ dealerModel: fs.existsSync(path.join(root, 'public', 'models', 'dealer.glb')) });
});

// ---------------- auth API ----------------
const authUser = (req) => store.userByToken((req.headers.authorization || '').replace(/^Bearer\s+/i, ''));

app.post('/api/register', authLimit, (req, res) => {
  try {
    const u = store.createUser(req.body || {});
    res.json({ token: store.issueToken(u.id), user: store.publicUser(u) });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

app.post('/api/login', authLimit, (req, res) => {
  try {
    const u = store.login(req.body?.email, req.body?.password);
    res.json({ token: store.issueToken(u.id), user: store.publicUser(u) });
  } catch (e) { res.status(401).json({ error: e.message }); }
});

app.post('/api/logout', (req, res) => {
  store.revoke((req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
  res.json({ ok: true });
});

// Choose the character you sit at the table as.
app.post('/api/avatar', (req, res) => {
  const u = authUser(req);
  if (!u) return res.status(401).json({ error: 'Not signed in' });
  const id = req.body?.avatar;
  if (!AVATARS.some((a) => a.id === id)) return res.status(400).json({ error: 'Unknown avatar' });
  store.setAvatar(u.id, id);
  const t = tableOfUser(u.id);
  if (t) { t.seats[t.seatOf(u.id)].avatar = id; t.changed(); }
  emitMe(u.id);
  res.json({ user: store.publicUser(store.get(u.id)) });
});

app.get('/api/me', (req, res) => {
  const u = authUser(req);
  if (!u) return res.status(401).json({ error: 'Not signed in' });
  res.json({ user: store.publicUser(u, { tableId: tableOfUser(u.id)?.id ?? null }) });
});

// ---------------- tables ----------------
const tables = new Map();
const userSockets = new Map(); // userId -> Set<socket>
const graceTimers = new Map(); // userId -> timeout

function emitMe(userId) {
  const u = store.get(userId);
  if (!u) return;
  const payload = store.publicUser(u, { tableId: tableOfUser(userId)?.id ?? null });
  for (const s of userSockets.get(userId) || []) s.emit('me', payload);
}

function tableOfUser(userId) {
  for (const t of tables.values()) if (t.seatOf(userId) >= 0) return t;
  return null;
}

function broadcastLobby() {
  io.to('lobby').emit('tables', [...tables.values()].map((t) => t.summary()));
}

function makeTable(cfg) {
  const t = new Table(cfg, {
    update(table) {
      // keep a crash-safe record of every player's chips on the table
      const live = table.inBetting();
      for (const s of table.seats) if (s && !s.isBot) store.setSeated(s.userId, s.stack + s.pendingTopUp + (live ? s.total : 0));
      const room = io.sockets.adapter.rooms.get('t:' + table.id);
      for (const sid of room || []) {
        const sock = io.sockets.sockets.get(sid);
        if (sock) sock.emit('state', table.view(sock.data.userId));
      }
      broadcastLobby();
    },
    cashOut(userId, amount) {
      store.setSeated(userId, 0);
      if (amount > 0) store.adjustReserve(userId, amount);
      emitMe(userId);
    },
    // peekCards start/end: public movement only (seat + server timestamps, never the cards),
    // sent to everyone at that table and nobody else
    peek(table, ev) {
      io.to('t:' + table.id).emit('peekCards', ev);
    },
    event(table, ev) {
      if (ev.type === 'result') {
        for (const w of ev.result.winners) if (!w.isBot) store.recordWin(w.userId, w.amount, ev.result.pot);
      }
      io.to('t:' + table.id).emit('event', ev);
    },
  });
  tables.set(t.id, t);
  return t;
}

makeTable({ id: 'nightcap', name: 'The Nightcap', sb: 10, bb: 20, minBuy: 400, maxBuy: 2000 });
makeTable({ id: 'velvet', name: 'Velvet Room', sb: 25, bb: 50, minBuy: 1000, maxBuy: 5000 });
makeTable({ id: 'highroller', name: 'High Roller Lounge', sb: 100, bb: 200, minBuy: 4000, maxBuy: 20000 });

// ---------------- sockets ----------------
io.use((socket, next) => {
  const u = store.userByToken(socket.handshake.auth?.token);
  if (!u) return next(new Error('unauthorized'));
  socket.data.userId = u.id;
  next();
});

io.on('connection', (socket) => {
  const userId = socket.data.userId;
  if (!userSockets.has(userId)) userSockets.set(userId, new Set());
  userSockets.get(userId).add(socket);
  clearTimeout(graceTimers.get(userId));
  graceTimers.delete(userId);

  socket.join('lobby');
  emitMe(userId);
  socket.emit('tables', [...tables.values()].map((t) => t.summary()));

  // Reconnect into an existing seat.
  const existing = tableOfUser(userId);
  if (existing) {
    existing.seats[existing.seatOf(userId)].connected = true;
    socket.join('t:' + existing.id);
    socket.emit('state', existing.view(userId));
  }

  const fail = (cb, e) => (typeof cb === 'function' ? cb({ error: e.message || String(e) }) : socket.emit('toast', e.message));
  const handler = (fn) => (data, cb) => {
    try {
      const r = fn(data || {});
      if (typeof cb === 'function') cb(r || { ok: true });
    } catch (e) { fail(cb, e); }
  };
  const mine = () => {
    const t = tableOfUser(userId);
    if (!t) throw new Error('You are not seated at a table');
    return [t, t.seatOf(userId)];
  };

  socket.on('join', handler(({ tableId, buyIn }) => {
    const t = tables.get(tableId);
    if (!t) throw new Error('No such table');
    const current = tableOfUser(userId);
    if (current && current !== t) throw new Error(`You are already seated at ${current.name}`);
    if (!current) {
      const u = store.get(userId);
      buyIn = Math.floor(Number(buyIn));
      if (!(buyIn >= t.minBuy && buyIn <= t.maxBuy)) throw new Error(`Buy-in must be between ${t.minBuy} and ${t.maxBuy}`);
      if (u.reserve < buyIn) throw new Error('Not enough in your reserve for that buy-in');
      if (t.seats.every(Boolean)) throw new Error('Table is full');
      store.adjustReserve(userId, -buyIn);
      store.setSeated(userId, buyIn);
      t.sit({ userId, name: u.name, avatar: avatarId(u.avatar) }, buyIn);
      emitMe(userId);
    }
    socket.leave('lobby');
    socket.join('t:' + t.id);
    socket.emit('state', t.view(userId));
  }));

  socket.on('leave', handler(() => {
    const t = tableOfUser(userId);
    if (t) t.stand(t.seatOf(userId));
    for (const s of userSockets.get(userId) || []) {
      for (const tb of tables.values()) s.leave('t:' + tb.id);
      s.join('lobby');
      s.emit('left');
    }
    emitMe(userId);
  }));

  socket.on('action', handler(({ type, amount, seq }) => {
    const [t, i] = mine();
    t.act(i, type, amount, false, Number.isInteger(seq) ? seq : null);
    t.seats[i].sitOut = false;
  }));

  // "Borrow" from the reserve: move chips from the bank to the table stack.
  socket.on('topup', handler(({ amount }) => {
    const [t, i] = mine();
    const u = store.get(userId);
    const amt = Math.min(Math.floor(Number(amount)) || 0, t.topUpRoom(i), u.reserve);
    if (amt <= 0) throw new Error(u.reserve <= 0 ? 'Your reserve is empty — it refills daily' : 'Your stack is already at the table maximum');
    store.adjustReserve(userId, -amt);
    t.addChips(i, amt);
    emitMe(userId);
    return { ok: true, amount: amt };
  }));

  socket.on('sitback', handler(() => {
    const [t, i] = mine();
    t.seats[i].sitOut = false;
    t.seats[i].timeouts = 0;
    t.maybeStart();
    t.changed();
  }));

  socket.on('sitout', handler(() => {
    const [t, i] = mine();
    t.seats[i].sitOut = true;
    t.changed();
  }));

  socket.on('addBot', handler(() => {
    const [t] = mine();
    const used = new Set(t.seats.filter(Boolean).map((s) => s.name));
    const name = BOT_NAMES.filter((n) => !used.has(n))[Math.floor(Math.random() * 6)] || BOT_NAMES.find((n) => !used.has(n)) || 'Bot';
    const taken = new Set(t.seats.filter(Boolean).map((s) => s.avatar));
    const pool = AVATARS.filter((a) => !taken.has(a.id));
    const avatar = (pool.length ? pool : AVATARS)[Math.floor(Math.random() * (pool.length || AVATARS.length))].id;
    t.sit({ userId: 'bot:' + name, name, isBot: true, avatar }, Math.round((t.minBuy + t.maxBuy) / 2));
  }));

  // Look at your cards (on) / put them back (off). The table checks that this seat may pick
  // its cards up; a small per-socket budget stops event spam.
  let peekBudget = { at: 0, n: 0 };
  socket.on('peek', handler(({ on }) => {
    const now = Date.now();
    if (now - peekBudget.at > 1000) peekBudget = { at: now, n: 0 };
    if (++peekBudget.n > 6) return { ok: false };
    const [t, i] = mine();
    return { ok: on ? t.startPeek(i) : t.endPeek(i) };
  }));

  // Optionally show your cards to the table after the hand.
  socket.on('show', handler(() => {
    const [t, i] = mine();
    return { ok: t.show(i) };
  }));

  socket.on('removeBot', handler(({ seat }) => {
    const [t] = mine();
    if (!t.seats[seat]?.isBot) throw new Error('That seat is not a bot');
    t.stand(seat);
  }));

  socket.on('disconnect', () => {
    const set = userSockets.get(userId);
    set?.delete(socket);
    if (set && set.size) return;
    userSockets.delete(userId);
    const t = tableOfUser(userId);
    if (!t) return;
    t.seats[t.seatOf(userId)].connected = false;
    t.endPeek(t.seatOf(userId)); // nobody is left holding the cards up
    t.changed();
    graceTimers.set(userId, setTimeout(() => {
      graceTimers.delete(userId);
      const tt = tableOfUser(userId);
      if (tt && !userSockets.has(userId)) tt.stand(tt.seatOf(userId));
    }, DISCONNECT_GRACE_MS));
  });
});

// Daily reserve refill sweep.
setInterval(() => { for (const id of store.sweepResets()) emitMe(id); }, 60_000);

// On shutdown, save. Seated players' chips are refunded from their recorded amount on next start.
async function shutdown() {
  await Promise.race([store.flush(), new Promise((r) => setTimeout(r, 5000))]);
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.listen(PORT, () => console.log(`Poker Night running at http://localhost:${PORT}`));
