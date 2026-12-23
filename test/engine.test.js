import assert from 'node:assert/strict';
import { evaluate, compareScores } from '../shared/evaluator.js';
import { Table } from '../server/poker/table.js';
import { botDecision } from '../server/poker/bot.js';

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('  ✓', name); };

console.log('Evaluator');
test('royal flush', () => assert.equal(evaluate(['As', 'Ks', 'Qs', 'Js', 'Ts', '2d', '3c']).desc, 'Royal Flush'));
test('wheel straight', () => {
  const e = evaluate(['Ah', '2d', '3c', '4s', '5h', 'Kd', 'Qc']);
  assert.equal(e.cat, 4); assert.equal(e.score[1], 5);
});
test('steel wheel', () => assert.equal(evaluate(['Ah', '2h', '3h', '4h', '5h', 'Kd', 'Qc']).cat, 8));
test('full house picks best pair over second trips', () => {
  const e = evaluate(['Kh', 'Kd', 'Kc', '2s', '2h', '2d', 'Qc']);
  assert.equal(e.desc, 'Full House, Kings full of Twos');
  const e2 = evaluate(['Kh', 'Kd', 'Kc', '2s', '2h', 'Qd', 'Qc']);
  assert.equal(e2.desc, 'Full House, Kings full of Queens');
});
test('two pair with three pairs uses best kicker', () => {
  const e = evaluate(['Ah', 'Ad', 'Kc', 'Ks', '7h', '7d', '2c']);
  assert.deepEqual(e.score, [2, 14, 13, 7]);
});
test('flush beats straight', () => {
  const f = evaluate(['2h', '5h', '9h', 'Jh', 'Kh', 'Ts', 'Qd']);
  const s = evaluate(['9c', 'Td', 'Js', 'Qh', 'Kc', '2s', '3d']);
  assert.ok(compareScores(f.score, s.score) > 0);
});
test('kicker decides', () => {
  const a = evaluate(['Ah', 'Kd', 'Ac', '7s', '8d', '2c', '3h']);
  const b = evaluate(['As', 'Qd', 'Ac', '7s', '8d', '2c', '3h']);
  assert.ok(compareScores(a.score, b.score) > 0);
});
test('core cards for pair are only the pair', () => {
  const e = evaluate(['9h', '9d', 'Ac', '4s', '2d']);
  assert.deepEqual(e.core.sort(), ['9d', '9h']);
});
test('preflop pocket pair hint', () => assert.equal(evaluate(['Qh', 'Qd']).desc, 'Pair of Queens'));

console.log('Side pots');
test('three-way all-in side pots', () => {
  const t = new Table({ id: 't', name: 't', sb: 5, bb: 10, minBuy: 10, maxBuy: 1000 });
  t.seats = [100, 300, 500].map((total, i) => ({ total, inHand: true, folded: false, bet: 0 }));
  t.seats.push(null, null, null);
  const pots = t.buildPots();
  assert.deepEqual(pots, [
    { amount: 300, eligible: [0, 1, 2] },
    { amount: 400, eligible: [1, 2] },
    { amount: 200, eligible: [2] },
  ]);
});
test('folded money stays in pot', () => {
  const t = new Table({ id: 't', name: 't', sb: 5, bb: 10, minBuy: 10, maxBuy: 1000 });
  t.seats = [
    { total: 50, inHand: true, folded: true, bet: 0 },
    { total: 200, inHand: true, folded: false, bet: 0 },
    { total: 200, inHand: true, folded: false, bet: 0 },
    null, null, null,
  ];
  const pots = t.buildPots();
  assert.equal(pots.reduce((a, p) => a + p.amount, 0), 450);
});

console.log('Simulated hands (bots, chip conservation, rule invariants)');
await new Promise((resolve, reject) => {
  const HANDS = 400;
  let cashed = 0;
  const t = new Table(
    { id: 'sim', name: 'sim', sb: 10, bb: 20, minBuy: 400, maxBuy: 2000, botDelay: [0, 0], animate: false },
    { cashOut: (_, a) => { cashed += a; } },
  );
  // Drive the engine synchronously instead of with timers.
  t.later = (ms, fn) => fn();
  t.maybeStart = () => {};
  t.setTurn = function (i) {
    this.toAct = i;
    const o = this.options(i);
    let d;
    try { d = botDecision(this, i); } catch (e) { return reject(e); }
    // Random humans-ish choices too, to exercise odd raises.
    if (Math.random() < 0.15 && o.canRaise) d = { type: 'raise', amount: o.minTo + Math.floor(Math.random() * (o.maxTo - o.minTo + 1)) };
    if (Math.random() < 0.05) d = { type: 'allin' };
    try { this.act(i, d.type, d.amount); } catch { this.act(i, o.canCheck ? 'check' : 'fold'); }
  };
  const stacks = [800, 1500, 2000, 400, 1200, 1000, 600, 1800, 900];
  stacks.forEach((s, i) => t.sit({ userId: 'u' + i, name: 'P' + i }, s));
  const start = stacks.reduce((a, b) => a + b, 0);
  let hands = 0;
  try {
    while (hands < HANDS) {
      // Keep the table populated: busted players rebuy.
      t.seats.forEach((s) => { if (s && s.stack === 0) { s.stack = 1000; cashed -= 1000; } });
      t.startHand();
      assert.equal(t.handId, hands + 1, 'hand did not start');
      // hand completes synchronously; endHand is via later() → immediate
      const total = t.seats.reduce((a, s) => a + (s ? s.stack : 0), 0);
      assert.equal(total, start - cashed, `chips not conserved on hand ${hands}`);
      t.seats.forEach((s) => { if (s) assert.ok(s.stack >= 0); });
      hands++;
    }
    console.log(`  ✓ ${HANDS} hands played, chips conserved (${start - cashed} total)`);
    passed++;
    resolve();
  } catch (e) { reject(e); }
});

// ---- peekCards: who may pick their cards up, and what the table is told ----
console.log('peekCards (look at your cards)');
{
  const events = [];
  const t = new Table({ id: 'pk', name: 'pk', sb: 5, bb: 10, minBuy: 10, maxBuy: 1000, animate: false, botDelay: [60000, 60000] }, { peek: (tb, ev) => events.push(ev) });
  t.sit({ userId: 'a', name: 'A' }, 500);
  t.sit({ userId: 'b', name: 'B' }, 500);
  t.sit({ userId: 'c', name: 'C' }, 500);
  test('cannot peek before cards are dealt', () => assert.equal(t.startPeek(0), false));
  clearTimeout(t.startTimer); t.startTimer = null;
  t.startHand();
  test('cannot peek while the deal is still landing', () => assert.equal(t.startPeek(0), false));
  await new Promise((r) => setTimeout(r, 5)); // deal finished
  test('a player in the hand can start a peek', () => assert.equal(t.startPeek(0), true));
  test('a second start while holding is refused', () => assert.equal(t.startPeek(0), false));
  test('the event carries the seat and server time, never the cards', () => {
    const ev = events[0];
    assert.equal(ev.type, 'PEEK_CARDS_START');
    assert.equal(ev.seat, 0);
    assert.equal(typeof ev.serverTimestamp, 'number');
    const json = JSON.stringify(events);
    for (const c of t.seats[0].hole) assert.ok(!json.includes(c), 'card leaked: ' + c);
  });
  test('views show the running peek to everyone, cards only to the owner', () => {
    const vb = t.view('b');
    assert.ok(vb.seats[0].peek && vb.seats[0].peek.end == null);
    assert.deepEqual(vb.seats[0].cards, [null, null]);
  });
  test('ending lasts at least the minimum peek', () => {
    assert.equal(t.endPeek(0), true);
    const end = events.at(-1);
    assert.equal(end.type, 'PEEK_CARDS_END');
    assert.ok(end.serverTimestamp >= events[0].serverTimestamp + 900);
    assert.equal(t.endPeek(0), false);
  });
  // seat 0 is still putting its cards down; let that finish if it is the one to act
  if (t.toAct === 0) await new Promise((r) => setTimeout(r, 1800));
  test('folding puts the cards down', () => {
    const i = t.toAct;
    assert.equal(t.startPeek(i), true);
    t.act(i, 'fold');
    assert.equal(events.at(-1).type, 'PEEK_CARDS_END');
    assert.equal(events.at(-1).seat, i);
    assert.equal(t.startPeek(i), false);
  });
  for (const s of t.seats) if (s) clearTimeout(s.peekTimer);
  clearTimeout(t.turnTimer);
}

// ---- optional reveal: humans keep their cards private unless they choose to show ----
console.log('Optional reveal at showdown');
{
  const events = [];
  const t = new Table({ id: 'rv', name: 'rv', sb: 5, bb: 10, minBuy: 10, maxBuy: 1000, animate: false, botDelay: [60000, 60000] }, { event: (tb, ev) => events.push(ev) });
  t.sit({ userId: 'a', name: 'A' }, 500);
  t.sit({ userId: 'b', name: 'B' }, 500);
  clearTimeout(t.startTimer); t.startTimer = null;
  t.startHand();
  await new Promise((r) => setTimeout(r, 5));
  for (let n = 0; n < 20 && t.phase !== 'showdown'; n++) {
    const i = t.toAct; if (i == null || i < 0) { await new Promise((r) => setTimeout(r, 5)); continue; }
    t.act(i, t.options(i).canCheck ? 'check' : 'call');
  }
  await new Promise((r) => setTimeout(r, 20));
  const hole = t.seats[0].hole.slice();
  test('the hand reaches a showdown', () => assert.equal(t.phase, 'showdown'));
  test('nobody is shown automatically', () => {
    const vb = t.view('b');
    assert.deepEqual(vb.seats[0].cards, [null, null]);
    assert.equal(vb.result.hands.length, 0);
    for (const c of hole) assert.ok(!JSON.stringify(vb).includes('"' + c + '"'), 'card leaked: ' + c);
  });
  test('you can show yours once, after the hand', () => {
    assert.equal(t.show(0), true);
    const vb = t.view('b');
    assert.deepEqual(vb.seats[0].cards, hole);
    assert.ok(vb.result.hands.some((h) => h.seat === 0 && h.desc));
    assert.equal(events.at(-1).type, 'show');
  });
  test("the other player's cards stay hidden", () => assert.deepEqual(t.view('a').seats[1].cards, [null, null]));
  clearTimeout(t.turnTimer); clearTimeout(t.startTimer);
  for (const x of t.seats) if (x) clearTimeout(x.peekTimer);
}

console.log(`\n${passed} checks passed`);
