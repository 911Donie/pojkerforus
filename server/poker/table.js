// No-limit Texas Hold'em table engine.
// Handles seating, dealer button, blinds, betting rounds (with proper min-raise and
// incomplete all-in raise rules), side pots, all-in run-outs, showdown and split pots.

import { randomInt } from 'node:crypto';
import { evaluate, compareScores, fullDeck } from '../../shared/evaluator.js';
import { botDecision } from './bot.js';
import { dealMs, streetMs } from '../../shared/timing.js';

export const TURN_MS = Number(process.env.TURN_MS) || 20000; // override only for testing
// peekCards: a peek lasts at least PEEK_MIN_MS (so the lift is always seen in full) and is put
// down automatically after PEEK_MAX_MS. A new one may start once the last has been put down.
export const PEEK_MIN_MS = 900;
export const PEEK_MAX_MS = 15000;
const PEEK_DONE_MS = 800; // time to lower and release after the end
const BETTING = ['preflop', 'flop', 'turn', 'river'];

function shuffled() {
  const d = fullDeck();
  for (let i = d.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}

export class Table {
  constructor(cfg, hooks = {}) {
    this.id = cfg.id;
    this.name = cfg.name;
    this.sb = cfg.sb;
    this.bb = cfg.bb;
    this.minBuy = cfg.minBuy;
    this.maxBuy = cfg.maxBuy;
    this.size = cfg.size || 9;
    this.animate = cfg.animate ?? true; // wait for client deal animations
    this.dealing = false;
    this.hooks = { update() {}, cashOut() {}, event() {}, peek() {}, ...hooks };
    this.peekSeq = 0;
    this.seats = Array(this.size).fill(null);
    this.phase = 'waiting';
    this.board = [];
    this.deck = [];
    this.dealer = -1;
    this.sbSeat = -1;
    this.bbSeat = -1;
    this.toAct = -1;
    this.deadline = 0;
    this.currentBet = 0;
    this.minRaise = this.bb;
    this.handId = 0;
    this.turnSeq = 0;
    this.turnTimer = null;
    this.startTimer = null;
    this.lastResult = null;
    this.botDelay = cfg.botDelay ?? [900, 2200];
  }

  // ---------- helpers ----------
  inBetting() { return BETTING.includes(this.phase); }
  live() { return this.seats.flatMap((s, i) => (s && s.inHand && !s.folded ? [i] : [])); }
  eligible() { return this.seats.flatMap((s, i) => (s && !s.sitOut && !s.leaving && s.stack > 0 ? [i] : [])); }
  seatOf(userId) { return this.seats.findIndex((s) => s && s.userId === userId); }
  totalPot() { return this.seats.reduce((a, s) => a + (s ? s.total : 0), 0); }
  potMiddle() { return this.seats.reduce((a, s) => a + (s ? s.total - s.bet : 0), 0); }
  changed() { this.hooks.update(this); }

  nextIdx(from, pred) {
    for (let k = 1; k <= this.size; k++) {
      const i = (((from + k) % this.size) + this.size) % this.size;
      if (pred(i)) return i;
    }
    return -1;
  }

  // Run fn later only if the same hand is still going.
  later(ms, fn) {
    const id = this.handId;
    setTimeout(() => { if (id === this.handId) fn(); }, ms);
  }

  // ---------- seating ----------
  sit(player, stack) {
    const idx = this.seats.findIndex((s) => !s);
    if (idx < 0) throw new Error('Table is full');
    this.seats[idx] = {
      userId: player.userId, name: player.name, avatar: player.avatar ?? idx, isBot: !!player.isBot,
      stack, hole: [], inHand: false, folded: false, allIn: false, bet: 0, total: 0,
      acted: false, canRaise: true, sitOut: false, leaving: false, pendingTopUp: 0,
      lastAction: '', timeouts: 0, shown: false, connected: true, peek: null,
    };
    this.hooks.event(this, { type: 'sit', seat: idx, name: player.name });
    this.maybeStart();
    this.changed();
    return idx;
  }

  stand(idx) {
    const s = this.seats[idx];
    if (!s) return;
    this.endPeek(idx);
    if (this.inBetting() && s.inHand) {
      s.leaving = true;
      if (!s.folded) {
        if (this.toAct === idx) return this.act(idx, 'fold');
        s.folded = true;
        s.lastAction = 'Fold';
        if (this.live().length === 1) return this.winByFold(this.live()[0]);
      }
      this.changed();
    } else {
      this.removeSeat(idx);
      this.changed();
    }
  }

  removeSeat(idx) {
    const s = this.seats[idx];
    if (!s) return;
    this.seats[idx] = null;
    if (!s.isBot) this.hooks.cashOut(s.userId, s.stack + s.pendingTopUp);
    this.hooks.event(this, { type: 'leave', seat: idx, name: s.name });
  }

  // How many chips a seat may still add (table max buy-in cap).
  topUpRoom(idx) {
    const s = this.seats[idx];
    return s ? Math.max(0, this.maxBuy - s.stack - s.pendingTopUp) : 0;
  }

  addChips(idx, amount) {
    const s = this.seats[idx];
    if (!s) return;
    if (this.inBetting() && s.inHand && !s.folded) s.pendingTopUp += amount;
    else s.stack += amount;
    s.sitOut = false;
    s.timeouts = 0;
    this.maybeStart();
    this.changed();
  }

  // ---------- hand flow ----------
  maybeStart() {
    if (this.inBetting() || this.phase === 'showdown' || this.startTimer) return;
    if (this.eligible().length < 2) return;
    this.startTimer = setTimeout(() => { this.startTimer = null; this.startHand(); }, 2500);
  }

  startHand() {
    this.seats.forEach((s, i) => {
      if (!s) return;
      if (s.leaving) return this.removeSeat(i);
      if (s.pendingTopUp) { s.stack += s.pendingTopUp; s.pendingTopUp = 0; }
      if (s.isBot && s.stack < this.bb * 2) s.stack = Math.round((this.minBuy + this.maxBuy) / 2);
      this.endPeek(i);
      Object.assign(s, { hole: [], inHand: false, folded: false, allIn: false, bet: 0, total: 0, acted: false, canRaise: true, lastAction: '', shown: false, peek: null });
    });
    const el = this.eligible();
    this.board = [];
    if (el.length < 2) {
      this.phase = 'waiting';
      this.toAct = -1;
      this.changed();
      return;
    }
    this.handId++;
    this.lastResult = null;
    el.forEach((i) => (this.seats[i].inHand = true));
    const inHand = (i) => this.seats[i]?.inHand;
    this.dealer = this.nextIdx(this.dealer, inHand);
    this.sbSeat = el.length === 2 ? this.dealer : this.nextIdx(this.dealer, inHand);
    this.bbSeat = this.nextIdx(this.sbSeat, inHand);
    this.deck = shuffled();
    this.post(this.sbSeat, this.sb, 'SB');
    this.post(this.bbSeat, this.bb, 'BB');
    this.currentBet = this.bb;
    this.minRaise = this.bb;
    for (let r = 0; r < 2; r++) {
      let i = this.sbSeat;
      do { this.seats[i].hole.push(this.deck.pop()); i = this.nextIdx(i, inHand); } while (i !== this.sbSeat);
    }
    this.phase = 'preflop';
    this.hooks.event(this, { type: 'newHand', handId: this.handId, dealer: this.dealer, sbSeat: this.sbSeat });
    // The dealer shuffles and the cards glide out; nobody acts until they have landed.
    this.toAct = -1;
    this.dealing = true;
    this.changed();
    this.later(this.animate ? dealMs(el.length) : 0, () => {
      this.dealing = false;
      this.toAct = this.bbSeat;
      this.proceed();
      if (this.animate) this.botsPeek();
    });
  }

  put(s, amt) {
    amt = Math.max(0, Math.min(amt, s.stack));
    s.stack -= amt;
    s.bet += amt;
    s.total += amt;
    if (s.stack === 0) s.allIn = true;
  }

  post(i, amt, label) {
    const s = this.seats[i];
    this.put(s, amt);
    s.lastAction = s.allIn ? 'All-in' : label;
  }

  needsToAct(i) {
    const s = this.seats[i];
    if (!s || !s.inHand || s.folded || s.allIn) return false;
    if (s.acted && s.bet >= this.currentBet) return false;
    // Nobody left who could respond: no point acting once matched.
    if (s.bet >= this.currentBet && this.live().every((j) => j === i || this.seats[j].allIn)) return false;
    return true;
  }

  proceed() {
    const live = this.live();
    if (live.length === 1) return this.winByFold(live[0]);
    const n = this.nextIdx(this.toAct, (i) => this.needsToAct(i));
    if (n >= 0) return this.setTurn(n);
    this.endRound();
  }

  setTurn(i) {
    clearTimeout(this.turnTimer);
    this.toAct = i;
    const seq = ++this.turnSeq;
    const s = this.seats[i];
    let ms;
    if (s.isBot) ms = this.botDelay[0] + Math.random() * (this.botDelay[1] - this.botDelay[0]);
    else if (s.sitOut || !s.connected) ms = 1500;
    else ms = TURN_MS;
    this.deadline = Date.now() + (s.isBot ? 0 : ms);
    this.turnTimer = setTimeout(() => {
      if (seq !== this.turnSeq || this.toAct !== i) return;
      const o = this.options(i);
      if (s.isBot) {
        try {
          const d = botDecision(this, i);
          return this.act(i, d.type, d.amount);
        } catch { /* fall through to passive action */ }
        return this.act(i, o.canCheck ? 'check' : 'fold');
      }
      s.timeouts++;
      if (s.timeouts >= 2) s.sitOut = true;
      this.act(i, o.canCheck ? 'check' : 'fold', undefined, true);
    }, ms);
    this.changed();
  }

  options(i) {
    const s = this.seats[i];
    const maxTo = s.bet + s.stack;
    const othersCanAct = this.live().some((j) => j !== i && !this.seats[j].allIn);
    return {
      toCall: Math.min(this.currentBet - s.bet, s.stack),
      canCheck: s.bet >= this.currentBet,
      canRaise: s.canRaise && maxTo > this.currentBet && othersCanAct,
      minTo: Math.min(this.currentBet + this.minRaise, maxTo),
      maxTo,
      isBet: this.currentBet === 0,
    };
  }

  act(i, type, amount, auto = false, seq = null) {
    if (!this.inBetting() || i !== this.toAct) throw new Error('Not your turn');
    if (seq != null && seq !== this.turnSeq) throw new Error('That action is out of date');
    const s = this.seats[i];
    const o = this.options(i);
    if (type === 'allin') {
      amount = o.maxTo;
      type = o.canRaise && o.maxTo > this.currentBet ? 'raise' : 'call';
    }
    switch (type) {
      case 'fold':
        s.folded = true;
        s.lastAction = 'Fold';
        this.endPeek(i);
        break;
      case 'check':
        if (!o.canCheck) throw new Error('Cannot check — there is a bet to call');
        s.lastAction = 'Check';
        break;
      case 'call':
        if (o.canCheck) { s.lastAction = 'Check'; break; }
        this.put(s, o.toCall);
        s.lastAction = s.allIn ? 'All-in' : 'Call';
        break;
      case 'bet':
      case 'raise': {
        if (!o.canRaise) throw new Error('Raising is not allowed here');
        let to = Math.floor(Number(amount));
        if (!Number.isFinite(to)) throw new Error('Invalid amount');
        to = Math.min(to, o.maxTo);
        if (to < o.minTo) throw new Error(`Minimum ${o.isBet ? 'bet' : 'raise'} is ${o.minTo}`);
        const raiseBy = to - this.currentBet;
        const wasBet = this.currentBet === 0;
        this.put(s, to - s.bet);
        if (raiseBy >= this.minRaise) {
          // Full raise re-opens the action for everyone.
          this.minRaise = raiseBy;
          for (const j of this.live()) {
            if (j !== i && !this.seats[j].allIn) { this.seats[j].acted = false; this.seats[j].canRaise = true; }
          }
        }
        // Incomplete all-in raise: others must respond, but players who already acted may not re-raise.
        this.currentBet = to;
        s.lastAction = s.allIn ? 'All-in' : wasBet ? 'Bet' : 'Raise';
        break;
      }
      default:
        throw new Error('Unknown action');
    }
    s.acted = true;
    s.canRaise = false;
    if (!auto && !s.isBot) s.timeouts = 0;
    clearTimeout(this.turnTimer);
    this.hooks.event(this, { type: 'action', seat: i, name: s.name, action: s.lastAction, amount: s.bet });
    this.proceed();
  }

  endRound() {
    clearTimeout(this.turnTimer);
    for (const s of this.seats) {
      if (!s) continue;
      s.bet = 0;
      s.acted = false;
      s.canRaise = true;
      if (s.inHand && !s.folded && !s.allIn) s.lastAction = '';
    }
    this.currentBet = 0;
    this.minRaise = this.bb;
    this.toAct = -1;
    if (this.phase === 'river') return this.showdown();

    this.dealStreet();
    const actors = this.live().filter((i) => !this.seats[i].allIn);
    if (actors.length <= 1) {
      // All-in run-out: show everyone's cards and deal the rest slowly.
      // all-in run-out: bots table their cards; people choose whether to show
      for (const i of this.live()) { this.endPeek(i); if (this.seats[i].isBot) this.seats[i].shown = true; }
      this.changed();
      this.later(this.animate ? streetMs(this.board.length === 3 ? 3 : 1) + 900 : 0, () => this.endRound());
      return;
    }
    this.toAct = -1;
    this.changed();
    this.later(this.animate ? streetMs(this.board.length === 3 ? 3 : 1) : 0, () => {
      this.toAct = this.dealer;
      this.proceed();
    });
  }

  dealStreet() {
    this.deck.pop(); // burn
    if (this.phase === 'preflop') { this.board.push(this.deck.pop(), this.deck.pop(), this.deck.pop()); this.phase = 'flop'; }
    else if (this.phase === 'flop') { this.board.push(this.deck.pop()); this.phase = 'turn'; }
    else if (this.phase === 'turn') { this.board.push(this.deck.pop()); this.phase = 'river'; }
    this.hooks.event(this, { type: 'street', phase: this.phase, board: [...this.board] });
  }

  buildPots() {
    const live = this.live();
    const levels = [...new Set(live.map((i) => this.seats[i].total))].sort((a, b) => a - b);
    const pots = [];
    let prev = 0;
    for (const lv of levels) {
      let amount = 0;
      for (const s of this.seats) if (s) amount += Math.max(0, Math.min(s.total, lv) - prev);
      const eligible = live.filter((i) => this.seats[i].total >= lv);
      if (amount > 0) pots.push({ amount, eligible });
      prev = lv;
    }
    let left = 0;
    for (const s of this.seats) if (s) left += Math.max(0, s.total - prev);
    if (left > 0 && pots.length) pots[pots.length - 1].amount += left;
    return pots;
  }

  showdown() {
    clearTimeout(this.turnTimer);
    this.phase = 'showdown';
    this.toAct = -1;
    const live = this.live();
    const evals = {};
    for (const i of live) {
      this.endPeek(i);
      // bots always table their hands; players decide for themselves (the "show" action)
      if (this.seats[i].isBot) this.seats[i].shown = true;
      evals[i] = evaluate([...this.seats[i].hole, ...this.board]);
    }
    this.evals = evals;
    const pots = this.buildPots();
    const payouts = {};
    const leftOfDealer = (i) => (i - this.dealer - 1 + this.size) % this.size;
    for (const pot of pots) {
      let winners = [];
      for (const i of pot.eligible) {
        if (!winners.length) { winners = [i]; continue; }
        const c = compareScores(evals[i].score, evals[winners[0]].score);
        if (c > 0) winners = [i];
        else if (c === 0) winners.push(i);
      }
      winners.sort((a, b) => leftOfDealer(a) - leftOfDealer(b));
      const share = Math.floor(pot.amount / winners.length);
      let rem = pot.amount - share * winners.length;
      for (const w of winners) {
        const amt = share + (rem-- > 0 ? 1 : 0);
        payouts[w] = (payouts[w] || 0) + amt;
      }
    }
    for (const [i, amt] of Object.entries(payouts)) this.seats[i].stack += amt;
    for (const s of this.seats) if (s) s.bet = 0;
    // hand descriptions are public only for hands that were shown
    this.lastResult = {
      handId: this.handId,
      showdown: true,
      hands: live.filter((i) => this.seats[i].shown).map((i) => this.shownHand(i)),
      winners: Object.entries(payouts).map(([i, amount]) => ({
        seat: +i, name: this.seats[i].name, userId: this.seats[i].userId, isBot: this.seats[i].isBot, amount,
        desc: this.seats[i].shown ? evals[i].desc : null, best: this.seats[i].shown ? evals[i].best : [],
      })),
      pot: this.totalPot(),
    };
    this.hooks.event(this, { type: 'result', result: this.lastResult });
    this.changed();
    this.later(6500, () => this.endHand());
  }

  winByFold(i) {
    clearTimeout(this.turnTimer);
    this.endPeek(i);
    const total = this.totalPot();
    const s = this.seats[i];
    s.stack += total;
    for (const x of this.seats) if (x) x.bet = 0;
    this.phase = 'showdown';
    this.toAct = -1;
    this.lastResult = {
      handId: this.handId, showdown: false, hands: [],
      winners: [{ seat: i, name: s.name, userId: s.userId, isBot: s.isBot, amount: total, desc: null, best: [] }],
      pot: total,
    };
    this.evals = {};
    this.hooks.event(this, { type: 'result', result: this.lastResult });
    this.changed();
    this.later(5000, () => this.endHand()); // time for the winner to show if they like
  }

  endHand() {
    this.phase = 'waiting';
    this.toAct = -1;
    this.seats.forEach((s, i) => {
      if (!s) return;
      if (s.leaving) return this.removeSeat(i);
      if (s.pendingTopUp) { s.stack += s.pendingTopUp; s.pendingTopUp = 0; }
    });
    this.changed();
    this.maybeStart();
  }

  // ---------- show your cards (optional, after the hand) ----------
  shownHand(i) {
    const s = this.seats[i];
    const ev = this.board.length >= 3 ? (this.evals?.[i] || evaluate([...s.hole, ...this.board])) : null;
    return { seat: i, name: s.name, desc: ev ? ev.desc : null, best: ev ? ev.best : [], cards: [...s.hole] };
  }

  // Anyone dealt into the hand — winner, loser or folded — may table their cards once the hand
  // is over (showdown phase). Nobody else's cards are ever revealed for them.
  show(i) {
    const s = this.seats[i];
    if (this.phase !== 'showdown' || !this.lastResult) throw new Error('You can show your cards once the hand is over');
    if (!s || !s.inHand || s.hole.length !== 2) throw new Error('You had no cards this hand');
    if (s.shown) return false;
    s.shown = true;
    const r = this.lastResult;
    const h = this.shownHand(i);
    r.hands = [...r.hands.filter((x) => x.seat !== i), h];
    for (const w of r.winners) if (w.seat === i) { w.desc = h.desc; w.best = h.best; }
    this.hooks.event(this, { type: 'show', seat: i, name: s.name, cards: h.cards, desc: h.desc });
    this.changed();
    return true;
  }

  // ---------- peekCards ----------
  // A player picks up their face-down cards to look at them. Only the movement is public:
  // events carry the seat and server timestamps, never the cards.
  canPeek(i) {
    const s = this.seats[i];
    return !!s && s.inHand && !s.folded && !s.shown && s.hole.length === 2 && this.inBetting() && !this.dealing;
  }

  startPeek(i) {
    const s = this.seats[i];
    const now = Date.now();
    if (!this.canPeek(i)) return false;
    if (s.peek && (s.peek.end == null || now < s.peek.end + PEEK_DONE_MS)) return false; // still holding / putting down
    s.peek = { seq: ++this.peekSeq, start: now, end: null };
    clearTimeout(s.peekTimer);
    const seq = s.peek.seq;
    s.peekTimer = setTimeout(() => { if (this.seats[i] === s && s.peek?.seq === seq) this.endPeek(i); }, PEEK_MAX_MS);
    this.hooks.peek(this, { type: 'PEEK_CARDS_START', tableId: this.id, seat: i, name: s.name, animation: 'peekCards', sequenceId: seq, serverTimestamp: now });
    return true;
  }

  endPeek(i) {
    const s = this.seats[i];
    if (!s || !s.peek || s.peek.end != null) return false;
    clearTimeout(s.peekTimer);
    s.peek.end = Math.max(Date.now(), s.peek.start + PEEK_MIN_MS);
    this.hooks.peek(this, { type: 'PEEK_CARDS_END', tableId: this.id, seat: i, name: s.name, animation: 'peekCards', sequenceId: s.peek.seq, serverTimestamp: s.peek.end });
    return true;
  }

  // Bots glance at their cards once the deal lands, like everyone does.
  botsPeek() {
    this.seats.forEach((s, i) => {
      if (!s?.isBot || !s.inHand) return;
      this.later(300 + Math.random() * 2500, () => {
        if (!this.startPeek(i)) return;
        const seq = this.seats[i].peek.seq;
        this.later(1100 + Math.random() * 1400, () => { if (this.seats[i]?.peek?.seq === seq) this.endPeek(i); });
      });
    });
  }

  // ---------- views ----------
  view(userId) {
    const me = userId ? this.seatOf(userId) : -1;
    return {
      id: this.id, name: this.name, sb: this.sb, bb: this.bb, minBuy: this.minBuy, maxBuy: this.maxBuy, size: this.size,
      phase: this.phase, board: this.board, dealer: this.dealer, sbSeat: this.sbSeat, bbSeat: this.bbSeat,
      toAct: this.toAct, deadline: this.deadline, turnMs: TURN_MS, turnSeq: this.turnSeq, dealing: this.dealing, currentBet: this.currentBet, handId: this.handId,
      pot: this.potMiddle(), totalPot: this.totalPot(),
      seats: this.seats.map((s, i) => s && {
        i, name: s.name, avatar: s.avatar, isBot: s.isBot, stack: s.stack, bet: s.bet, folded: s.folded, allIn: s.allIn,
        inHand: s.inHand, sitOut: s.sitOut, lastAction: s.lastAction, connected: s.connected, leaving: s.leaving,
        pendingTopUp: s.pendingTopUp, shown: s.shown,
        peek: s.peek && (s.peek.end == null || Date.now() < s.peek.end + PEEK_DONE_MS) ? { seq: s.peek.seq, start: s.peek.start, end: s.peek.end } : null,
        cards: s.inHand ? (i === me || s.shown ? s.hole : s.hole.map(() => null)) : [],
      }),
      mySeat: me,
      options: me >= 0 && this.toAct === me && this.inBetting() ? this.options(me) : null,
      topUpRoom: me >= 0 ? this.topUpRoom(me) : 0,
      result: this.lastResult,
      serverTime: Date.now(),
    };
  }

  summary() {
    return {
      id: this.id, name: this.name, sb: this.sb, bb: this.bb, minBuy: this.minBuy, maxBuy: this.maxBuy, size: this.size,
      players: this.seats.filter(Boolean).map((s) => ({ name: s.name, isBot: s.isBot, stack: s.stack })),
    };
  }
}
