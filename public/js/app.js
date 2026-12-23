import { evaluate } from '/shared/evaluator.js';
import { TableScene, fmt } from './scene.js';
import { sfx } from './sound.js';
import { AVATARS } from '/shared/avatars.js';
import { AvatarPreview } from './preview.js';

const $ = (id) => document.getElementById(id);
const show = (id, on = true) => $(id).classList.toggle('hidden', !on);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let token = localStorage.getItem('pn_token');
let socket = null;
let me = null;
let tables = [];
let state = null;
let scene = null;
let lastBannerHand = null;

// ---------------- auth ----------------
document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('active', x === b));
  show('login-form', b.dataset.tab === 'login');
  show('register-form', b.dataset.tab === 'register');
  $('auth-error').textContent = '';
}));

async function authSubmit(e, url) {
  e.preventDefault();
  const body = Object.fromEntries(new FormData(e.target));
  $('auth-error').textContent = '';
  try {
    let r;
    try {
      r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    } catch { throw new Error("Can't reach the Poker Night server. Make sure it's running, then try again."); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Something went wrong');
    token = j.token;
    localStorage.setItem('pn_token', token);
    me = j.user;
    connect();
  } catch (err) { $('auth-error').textContent = err.message; }
}
$('login-form').addEventListener('submit', (e) => authSubmit(e, '/api/login'));
$('register-form').addEventListener('submit', (e) => authSubmit(e, '/api/register'));

$('logout').addEventListener('click', async () => {
  await fetch('/api/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + token } }).catch(() => {});
  localStorage.removeItem('pn_token');
  token = null;
  socket?.disconnect();
  socket = null;
  screen('auth');
});

function screen(name) {
  for (const s of ['auth', 'lobby', 'game']) show(s, s === name);
  if (name === 'lobby') renderAvatars();
  preview?.setActive(name === 'lobby');
  if (name !== 'game' && scene) { scene.dispose(); scene = null; state = null; }
}

// ---------------- socket ----------------
function connect() {
  socket?.disconnect();
  socket = io({ auth: { token } });
  socket.on('connect_error', (err) => {
    if (err.message === 'unauthorized') {
      localStorage.removeItem('pn_token');
      token = null;
      socket.disconnect();
      screen('auth');
    }
  });
  socket.on('me', (u) => {
    me = u;
    renderWallet();
    followInvite();
    if (!u.tableId && !$('game').classList.contains('hidden')) screen('lobby');
    if (!u.tableId && $('lobby').classList.contains('hidden') && $('game').classList.contains('hidden')) screen('lobby');
  });
  socket.on('tables', (t) => { tables = t; renderTables(); followInvite(); });
  socket.on('state', onState);
  socket.on('peekCards', (ev) => scene?.onPeekEvent(ev));
  socket.on('event', onEvent);
  socket.on('left', () => screen('lobby'));
  socket.on('toast', toast);
}

const emit = (ev, data) => new Promise((res) => socket.emit(ev, data, (r) => {
  if (r?.error) toast(r.error);
  res(r);
}));

// ---------------- lobby ----------------
function renderWallet() {
  if (!me) return;
  $('lobby-reserve').textContent = fmt(me.reserve);
  $('hud-reserve').textContent = fmt(me.reserve);
  $('lobby-name').textContent = me.name;
  renderAvatars();
  $('stats').innerHTML = `Hands won <b>${fmt(me.stats.handsWon)}</b> · Total won <b>${fmt(me.stats.totalWon)}</b> · Biggest pot <b>${fmt(me.stats.biggestPot)}</b>`;
  tickRefill();
}

function tickRefill() {
  if (!me) return;
  const ms = Math.max(0, me.nextReset - Date.now());
  const h = Math.floor(ms / 3.6e6);
  const m = Math.floor((ms % 3.6e6) / 6e4);
  const txt = `${h}h ${String(m).padStart(2, '0')}m`;
  $('lobby-refill').textContent = me.reserve < me.floor ? `+${fmt(me.floor - me.reserve)} in ${txt}` : `in ${txt}`;
  $('hud-refill').textContent = txt;
}
setInterval(tickRefill, 30000);

function renderTables() {
  $('table-list').innerHTML = tables.map((t) => `
    <div class="table-card">
      <h3>${esc(t.name)}</h3>
      <div class="meta"><span>Blinds ${fmt(t.sb)}/${fmt(t.bb)}</span><span>Buy-in ${fmt(t.minBuy)}–${fmt(t.maxBuy)}</span></div>
      <div class="seats-dots">${Array.from({ length: t.size }, (_, i) => {
        const p = t.players[i];
        return `<i class="${p ? (p.isBot ? 'bot' : 'on') : ''}"></i>`;
      }).join('')}</div>
      <div class="players">${t.players.map((p) => esc(p.name)).join(', ') || 'Empty table'}</div>
      <button class="btn gold" data-join="${t.id}" ${t.players.length >= t.size ? 'disabled' : ''}>
        ${me?.tableId === t.id ? 'Return to table' : 'Join table'}</button>
    </div>`).join('');
}

$('table-list').addEventListener('click', (e) => {
  const id = e.target.closest('[data-join]')?.dataset.join;
  if (id) joinTable(id);
});

// Invite links look like https://your-site/?table=velvet: after sign-in they open that table's buy-in.
let invite = new URLSearchParams(location.search).get('table');
function followInvite() {
  if (!invite || !me || !tables.length) return;
  const id = invite;
  invite = null;
  history.replaceState(null, '', location.pathname);
  const t = tables.find((x) => x.id === id);
  if (!t) return toast("That invite is for a table that doesn't exist.");
  if (me.tableId && me.tableId !== id) return toast(`You're already seated at another table. Leave it first to join ${t.name}.`);
  joinTable(id);
}

async function joinTable(id) {
  const t = tables.find((x) => x.id === id);
  if (!t) return;
  if (t.players.length >= t.size && me.tableId !== id) return toast(`${t.name} is full.`);
  if (me.tableId === id) return emit('join', { tableId: id });
  const max = Math.min(t.maxBuy, me.reserve);
  if (max < t.minBuy) return toast(`You need at least ${fmt(t.minBuy)} in your reserve for this table.`);
  const amount = await askAmount({
    title: `Buy in — ${t.name}`,
    text: `Chips come out of your reserve (${fmt(me.reserve)}). Whatever you have left when you leave goes back in.`,
    min: t.minBuy, max, value: Math.min(max, Math.max(t.minBuy, Math.round(t.maxBuy / 2))), step: t.bb, ok: 'Sit down',
  });
  if (amount) emit('join', { tableId: id, buyIn: amount });
}

// ---------------- avatar ----------------
let preview = null;
function renderAvatars() {
  if (!me) return;
  $('avatar-list').innerHTML = AVATARS.map((a) => `<button class="avatar-opt${a.id === me.avatar ? ' on' : ''}" data-avatar="${a.id}">${esc(a.name)}</button>`).join('');
  if (!$('lobby').classList.contains('hidden')) {
    preview ||= new AvatarPreview($('avatar-preview'));
    preview.show(me.avatar);
  }
}
$('avatar-list').addEventListener('click', async (e) => {
  const id = e.target.closest('[data-avatar]')?.dataset.avatar;
  if (!id || id === me.avatar) return;
  const r = await fetch('/api/avatar', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ avatar: id }) });
  const j = await r.json();
  if (!r.ok) return toast(j.error || 'Could not change character');
  me = { ...me, ...j.user };
  renderAvatars();
  sfx.click();
});

// ---------------- modal ----------------
// A range input over [min, max] that snaps to multiples of step, but always reaches the exact
// min and max (they need not be multiples), with a filled track showing the amount.
function amountRange(el, { min, max, step = 1, value, onChange }) {
  const STEPS = 1000;
  el.min = 0; el.max = STEPS; el.step = 1;
  const r = { min, max, value: min };
  const toValue = (pos) => {
    if (pos <= 0) return min;
    if (pos >= STEPS) return max;
    const raw = min + ((max - min) * pos) / STEPS;
    return Math.min(max, Math.max(min, Math.round(raw / step) * step));
  };
  const toPos = (v) => (max > min ? Math.round(((v - min) / (max - min)) * STEPS) : STEPS);
  const paint = () => el.style.setProperty('--fill', `${(toPos(r.value) / STEPS) * 100}%`);
  r.set = (v, notify = true) => {
    r.value = Math.max(min, Math.min(max, Math.round(v)));
    el.value = toPos(r.value);
    paint();
    if (notify) onChange?.(r.value);
  };
  el.oninput = () => { r.value = toValue(Number(el.value)); paint(); onChange?.(r.value); };
  r.set(value ?? min);
  return r;
}

function askAmount({ title, text, min, max, value, step = 1, ok = 'OK' }) {
  return new Promise((resolve) => {
    $('modal-title').textContent = title;
    $('modal-text').textContent = text;
    const range = amountRange($('modal-slider'), { min, max, step, value, onChange: (v) => { $('modal-value').textContent = fmt(v); } });
    $('modal-ok').textContent = ok;
    show('modal');
    const done = (v) => { show('modal', false); resolve(v); };
    $('modal-ok').onclick = () => done(range.value);
    $('modal-cancel').onclick = () => done(null);
  });
}

let toastTimer;
function toast(msg) {
  $('toast').textContent = msg;
  show('toast');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => show('toast', false), 3200);
}

// ---------------- game ----------------
function onState(st) {
  if (!scene) {
    screen('game');
    scene = new TableScene($('stage'), $('overlay'));
    scene.onRemoveBot = (seat) => emit('removeBot', { seat });
    scene.setView(view);
    if (new URLSearchParams(location.search).has('debug')) window.__scene = scene;
    // your own peek: animate locally at once and tell the table (the server re-broadcasts it)
    scene.onPeekChange = (on) => { $('peek-btn').classList.toggle('on', on); socket.emit('peek', { on }); };
    scene.onPeekUi = (on) => $('peek-btn').classList.toggle('on', on);
    $('log').innerHTML = '';
  }
  const prev = state;
  state = st;
  scene.clockSkew = st.serverTime - Date.now();
  scene.setState(st);
  renderHud(prev);
  renderHint();
  renderActions(prev);
}

function mySeat() { return state && state.mySeat >= 0 ? state.seats[state.mySeat] : null; }

function renderHud(prev) {
  const st = state;
  const s = mySeat();
  $('hud-table').textContent = st.name;
  $('hud-blinds').textContent = `Blinds ${fmt(st.sb)}/${fmt(st.bb)} · No-Limit Hold’em`;
  const phaseName = { waiting: st.seats.filter(Boolean).length < 2 ? 'Waiting for players — add a bot or invite friends' : 'Next hand starting…', preflop: 'Pre-flop', flop: 'Flop', turn: 'Turn', river: 'River', showdown: 'Showdown' }[st.phase];
  $('hud-phase').textContent = `${st.handId ? `Hand #${st.handId} · ` : ''}${phaseName}`;
  if (!s) return;
  $('me-name').textContent = s.name + (st.dealer === st.mySeat ? '  · Dealer' : '');
  $('me-stack').textContent = fmt(s.stack) + (s.pendingTopUp ? `  (+${fmt(s.pendingTopUp)} next hand)` : '');
  $('me-action').textContent = s.sitOut ? 'Sitting out' : s.lastAction || '';
  const myTurn = st.toAct === st.mySeat;
  $('me-panel').classList.toggle('active', myTurn);
  show('my-timer', myTurn);
  if (myTurn && (!prev || prev.toAct !== prev.mySeat || prev.turnSeq !== st.turnSeq)) sfx.turn();
  show('peek-btn', s.inHand && !s.folded && !s.shown && s.cards.length > 0 && !['waiting', 'showdown'].includes(st.phase));
  show('show-btn', st.phase === 'showdown' && !!st.result && s.inHand && !s.shown && s.cards.length === 2);
  $('btn-sit').textContent = s.sitOut ? "I'm back" : 'Sit out';
  $('btn-topup').disabled = st.topUpRoom <= 0 || me.reserve <= 0;
  $('btn-kick').disabled = !st.seats.some((x) => x?.isBot);
  // Only nag once the hand you busted in has finished playing out.
  show('busted', s.stack === 0 && !s.pendingTopUp && !(s.inHand && st.phase !== 'waiting'));

  // result banner
  const r = st.result;
  if (st.phase === 'showdown' && r && lastBannerHand !== r.handId) {
    lastBannerHand = r.handId;
    const meWon = r.winners.some((w) => w.seat === st.mySeat);
    const text = r.winners.map((w) => `${esc(w.seat === st.mySeat ? 'You' : w.name)} win${w.seat === st.mySeat ? '' : 's'} ${fmt(w.amount)}`).join(' · ');
    const sub = r.winners[0].desc ? `with ${esc(r.winners[0].desc)}` : r.showdown ? 'hand not shown' : 'everyone else folded';
    $('banner').innerHTML = `${meWon ? '🏆 ' : ''}${text}<small>${sub}</small>`;
    show('banner');
    setTimeout(() => show('banner', false), r.showdown ? 5200 : 2800);
    if (meWon) sfx.win(); else sfx.round();
  }
}

// The private "what do I have" hint: best hand so far, with its cards glowing.
function renderHint() {
  const s = mySeat();
  const hole = s && s.inHand && !s.folded && showHint ? s.cards.filter(Boolean) : [];
  if (hole.length < 2) { show('hint', false); scene.setHighlight(null); return; }
  const ev = evaluate([...hole, ...state.board]);
  $('hint-name').textContent = ev.name;
  $('hint-desc').textContent = ev.desc;
  show('hint');
  scene.setHighlight(ev.core);
  hintCore = ev.core;
}
let hintCore = [];

// ---------------- view: first person / third person ----------------
let view = localStorage.getItem('pn_view') === 'fpp' ? 'fpp' : 'tpp';
function setView(v) {
  view = v;
  localStorage.setItem('pn_view', v);
  scene?.setView(v);
  renderViewBtn();
}
function renderViewBtn() {
  $('btn-view').textContent = view === 'tpp' ? '1st person' : '3rd person';
  $('btn-view').title = `Switch to ${view === 'tpp' ? 'first' : 'third'}-person view (V)`;
  $('opt-fpp').checked = view === 'fpp';
}
renderViewBtn();
$('btn-view').addEventListener('click', () => setView(view === 'tpp' ? 'fpp' : 'tpp'));
$('opt-fpp').addEventListener('change', (e) => setView(e.target.checked ? 'fpp' : 'tpp'));
addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' || e.repeat || e.key.toLowerCase() !== 'v' || !scene) return;
  setView(view === 'tpp' ? 'fpp' : 'tpp');
});

// ---------------- community cards while you look at your hand ----------------
// While your character holds its cards up, the board is repeated at the top centre of the
// screen, so you can read both at once.
let boardStripKey = '';
const SUIT = { s: '♠', h: '♥', d: '♦', c: '♣' };
setInterval(() => {
  const on = !!(scene && state && state.mySeat >= 0 && (scene.peeking || scene.peekAmt > 0.12));
  $('board-strip').classList.toggle('on', on);
  if (!on) return;
  const key = state.board.join() + '|' + hintCore.join();
  if (key === boardStripKey) return;
  boardStripKey = key;
  const cards = Array.from({ length: 5 }, (_, n) => {
    const c = state.board[n];
    if (!c) return '<div class="mini-card empty"></div>';
    const red = c[1] === 'h' || c[1] === 'd';
    return `<div class="mini-card${red ? ' red' : ''}${hintCore.includes(c) ? ' best' : ''}"><b>${c[0] === 'T' ? '10' : c[0]}</b><i>${SUIT[c[1]]}</i></div>`;
  }).join('');
  $('board-strip').innerHTML = `<div class="strip-title">${state.board.length ? 'Community cards' : 'No community cards yet'}</div><div class="strip-cards">${cards}</div>`;
}, 100);

// ---------------- actions ----------------
const slider = $('raise-slider');
const input = $('raise-input');

function renderActions() {
  const o = state.options;
  show('actions', !!o);
  if (!o) return;
  const s = mySeat();
  // Only legal actions are offered.
  const callAllIn = !o.canCheck && o.toCall >= s.stack;
  show('act-check', o.canCheck);
  show('act-call', !o.canCheck);
  $('act-call').innerHTML = `<kbd>C</kbd> ${callAllIn ? 'Call all-in' : 'Call'} ${fmt(o.toCall)}`;
  show('act-raise', o.canRaise && o.minTo < o.maxTo);
  show('act-allin', o.canRaise);
  $('act-allin').innerHTML = `<kbd>A</kbd> All-in ${fmt(o.maxTo)}`;
  show('raise-row', o.canRaise && o.minTo < o.maxTo);
  if (o.canRaise) {
    // rebuild the slider only when the turn (or its limits) change, never while you drag it
    const key = `${state.turnSeq}|${o.minTo}|${o.maxTo}`;
    if (slider.dataset.key !== key) {
      slider.dataset.key = key;
      input.min = o.minTo; input.max = o.maxTo; input.step = 1;
      raise = amountRange(slider, { min: o.minTo, max: o.maxTo, step: state.bb >= 2 ? Math.max(1, state.sb) : 1, value: o.minTo, onChange: (v) => { input.value = v; updateRaiseLabel(); } });
    }
    updateRaiseLabel();
  }
}

let raise = null;
function setRaise(v) {
  raise?.set(v);
}
function updateRaiseLabel() {
  const o = state.options;
  if (!o || !raise) return;
  const v = raise.value;
  const verb = v >= o.maxTo ? 'All-in' : o.isBet ? 'Bet' : 'Raise to';
  $('act-raise').innerHTML = `<kbd>R</kbd> ${verb} ${fmt(v)}`;
}
input.addEventListener('change', () => setRaise(Number(input.value)));
input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { setRaise(Number(input.value)); act('raise'); } });
document.querySelector('.presets').addEventListener('click', (e) => {
  const p = e.target.dataset.preset;
  if (!p || !state?.options) return;
  const o = state.options;
  const s = mySeat();
  if (p === 'min') return setRaise(o.minTo);
  if (p === 'all') return setRaise(o.maxTo);
  // pot-sized raise: call first, then raise by fraction of the pot after calling
  const potAfterCall = state.totalPot + o.toCall;
  setRaise(s.bet + o.toCall + Number(p) * potAfterCall);
});

let acting = false;
async function act(type) {
  const o = state?.options;
  if (!o || acting) return; // ignore double clicks / repeats
  const seq = state.turnSeq;
  let payload;
  if (type === 'raise') {
    const v = raise ? raise.value : o.minTo;
    payload = { type: v >= o.maxTo ? 'allin' : o.isBet ? 'bet' : 'raise', amount: v, seq };
  } else if (type === 'call') payload = { type: o.canCheck ? 'check' : 'call', seq };
  else payload = { type, seq };
  sfx.click();
  acting = true;
  show('actions', false);
  const r = await emit('action', payload);
  acting = false;
  if (r?.error) renderActions();
}
$('act-fold').addEventListener('click', () => act('fold'));
$('act-check').addEventListener('click', () => act('check'));
$('act-call').addEventListener('click', () => act('call'));
$('act-raise').addEventListener('click', () => act('raise'));
$('act-allin').addEventListener('click', () => act('allin'));
addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' || !state?.options) return;
  const k = e.key.toLowerCase();
  if (k === 'f') act('fold');
  if (k === 'c') act('call');
  if (k === 'r' && state.options.canRaise) act('raise');
  if (k === 'a' && state.options.canRaise) act('allin');
});

// peek button (touch friendly): press and hold
const peekBtn = $('peek-btn');
peekBtn.addEventListener('pointerdown', (e) => { e.preventDefault(); peekBtn.setPointerCapture(e.pointerId); scene?.setPeek(true); });
for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) peekBtn.addEventListener(ev, () => scene?.setPeek(false));

// settings
let showHint = localStorage.getItem('pn_hint') !== 'off';
$('opt-sound').checked = sfx.enabled;
$('opt-hint').checked = showHint;
$('btn-settings').addEventListener('click', () => $('settings').classList.toggle('hidden'));
const logOn = localStorage.getItem('pn_log') === 'on';
$('opt-log').checked = logOn;
show('log', logOn);
$('opt-log').addEventListener('change', (e) => { localStorage.setItem('pn_log', e.target.checked ? 'on' : 'off'); show('log', e.target.checked); });
$('opt-sound').addEventListener('change', (e) => sfx.setEnabled(e.target.checked));
$('opt-hint').addEventListener('change', (e) => {
  showHint = e.target.checked;
  localStorage.setItem('pn_hint', showHint ? 'on' : 'off');
  if (state) renderHint();
});

// ---------------- table buttons ----------------
async function borrow() {
  const room = state.topUpRoom;
  const max = Math.min(room, me.reserve);
  if (max <= 0) return toast(me.reserve <= 0 ? 'Your reserve is empty — it refills daily.' : 'You are already at the table maximum.');
  const amount = await askAmount({
    title: 'Borrow from reserve',
    text: `Reserve: ${fmt(me.reserve)}. Table max: ${fmt(state.maxBuy)}. Chips added during a hand arrive at the start of the next one.`,
    min: Math.min(state.bb, max), max, value: max, step: 1, ok: 'Add chips',
  });
  if (amount) { const r = await emit('topup', { amount }); if (r?.ok) sfx.chips(); }
}
$('btn-topup').addEventListener('click', borrow);
$('busted-borrow').addEventListener('click', borrow);
$('btn-bot').addEventListener('click', () => emit('addBot'));
// kick a bot: prefer one that isn't in the middle of a hand
$('show-btn').addEventListener('click', () => emit('show'));

$('btn-kick').addEventListener('click', () => {
  const bots = state?.seats.filter((s) => s?.isBot) || [];
  if (!bots.length) return toast('There are no bots at this table.');
  const pick = bots.find((s) => !s.inHand || s.folded) || bots[bots.length - 1];
  emit('removeBot', { seat: pick.i });
});
$('btn-sit').addEventListener('click', () => emit(mySeat()?.sitOut ? 'sitback' : 'sitout'));
$('btn-leave').addEventListener('click', () => emit('leave'));
$('btn-invite').addEventListener('click', async () => {
  if (!state) return;
  const link = `${location.origin}/?table=${encodeURIComponent(state.id)}`;
  try {
    await navigator.clipboard.writeText(link);
    toast('Invite link copied. Send it to your friends.');
  } catch {
    window.prompt('Copy this invite link and send it to your friends:', link);
  }
});

// my 20-second countdown (driven by the server's deadline)
const RING_C = 2 * Math.PI * 15;
$('my-ring').setAttribute('stroke-dasharray', RING_C);
let lastSec = null;
setInterval(() => {
  if (!state || state.toAct !== state.mySeat || state.mySeat < 0) { lastSec = null; return; }
  const now = Date.now() + (scene?.clockSkew || 0);
  const remain = Math.max(0, state.deadline - now);
  const secs = Math.ceil(remain / 1000);
  $('my-ring').setAttribute('stroke-dashoffset', RING_C * (1 - remain / state.turnMs));
  $('my-secs').textContent = secs;
  $('my-timer').classList.toggle('warn', secs <= 5);
  if (secs !== lastSec && secs <= 5 && secs > 0) sfx.tick();
  lastSec = secs;
}, 100);

// ---------------- events / log ----------------
function log(html, cls = '') {
  const d = document.createElement('div');
  d.className = cls;
  d.innerHTML = html;
  $('log').prepend(d);
  while ($('log').children.length > 30) $('log').lastChild.remove();
}

function onEvent(ev) {
  switch (ev.type) {
    case 'newHand': log(`— Hand #${ev.handId} — the dealer shuffles`); break;
    case 'action':
      log(`<b>${esc(ev.name)}</b> ${esc(ev.action.toLowerCase())}${['Call', 'Bet', 'Raise', 'All-in'].includes(ev.action) ? ' ' + fmt(ev.amount) : ''}`);
      if (ev.action === 'Fold') sfx.fold();
      else if (ev.action === 'Check') sfx.check();
      break;
    case 'street': log(`${ev.phase[0].toUpperCase() + ev.phase.slice(1)}: ${ev.board.map(pretty).join(' ')}`); break;
    case 'result':
      for (const w of ev.result.winners) log(`<b>${esc(w.name)}</b> wins ${fmt(w.amount)}${w.desc ? ' with ' + esc(w.desc) : ''}`, 'win');
      break;
    case 'show': log(`<b>${esc(ev.name)}</b> shows ${ev.cards.map(pretty).join(' ')}${ev.desc ? ' — ' + esc(ev.desc) : ''}`); break;
    case 'sit': log(`<b>${esc(ev.name)}</b> sat down`); break;
    case 'leave': log(`<b>${esc(ev.name)}</b> left the table`); break;
  }
}
const pretty = (c) => (c[0] === 'T' ? '10' : c[0]) + { s: '♠', h: '♥', d: '♦', c: '♣' }[c[1]];

// ---------------- boot ----------------
if (token) connect();
else screen('auth');
