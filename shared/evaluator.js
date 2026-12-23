// Texas Hold'em hand evaluator — shared by server (showdown) and client (private hand hint).
// Works with any number of cards (2..7). Returns the best category, a comparable score,
// the "core" cards that make the combination (for highlighting) and the best five cards.

export const RANKS = '23456789TJQKA';
export const SUITS = 'shdc';
export const HAND_NAMES = [
  'High Card', 'One Pair', 'Two Pair', 'Three of a Kind', 'Straight',
  'Flush', 'Full House', 'Four of a Kind', 'Straight Flush',
];

const RANK_NAME = { 2: 'Two', 3: 'Three', 4: 'Four', 5: 'Five', 6: 'Six', 7: 'Seven', 8: 'Eight', 9: 'Nine', 10: 'Ten', 11: 'Jack', 12: 'Queen', 13: 'King', 14: 'Ace', 1: 'Five' };
const plural = (r) => (r === 6 ? 'Sixes' : RANK_NAME[r] + 's');

export function parseCard(code) {
  return { code, r: RANKS.indexOf(code[0]) + 2, s: code[1] };
}

function findStraight(cards) {
  const byRank = new Map();
  for (const c of cards) if (!byRank.has(c.r)) byRank.set(c.r, c);
  if (byRank.has(14)) byRank.set(1, byRank.get(14)); // wheel
  for (let hi = 14; hi >= 5; hi--) {
    const run = [];
    for (let r = hi; r > hi - 5; r--) {
      if (!byRank.has(r)) break;
      run.push(byRank.get(r));
    }
    if (run.length === 5) return { hi, cards: run };
  }
  return null;
}

function result(cat, tiebreak, core, best, desc) {
  return {
    cat,
    name: HAND_NAMES[cat],
    desc,
    score: [cat, ...tiebreak],
    core: core.map((c) => c.code),
    best: best.map((c) => c.code),
  };
}

export function evaluate(codes) {
  const cards = codes.filter(Boolean).map(parseCard).sort((a, b) => b.r - a.r);
  if (!cards.length) return null;

  const bySuit = {};
  const byRank = {};
  for (const c of cards) {
    (bySuit[c.s] ||= []).push(c);
    (byRank[c.r] ||= []).push(c);
  }
  const groups = Object.values(byRank).sort((a, b) => b.length - a.length || b[0].r - a[0].r);
  const kick = (used, n) => cards.filter((c) => !used.includes(c)).slice(0, n);
  const flush = Object.values(bySuit).find((a) => a.length >= 5);

  if (flush) {
    const sf = findStraight(flush);
    if (sf) {
      const desc = sf.hi === 14 ? 'Royal Flush' : `Straight Flush, ${RANK_NAME[sf.hi]} high`;
      return result(8, [sf.hi], sf.cards, sf.cards, desc);
    }
  }
  const g0 = groups[0];
  if (g0.length === 4) {
    const k = kick(g0, 1);
    return result(7, [g0[0].r, ...k.map((c) => c.r)], g0, [...g0, ...k], `Four ${plural(g0[0].r)}`);
  }
  if (g0.length === 3) {
    const pairs = groups.slice(1).filter((g) => g.length >= 2).sort((a, b) => b[0].r - a[0].r);
    if (pairs.length) {
      const p = pairs[0].slice(0, 2);
      const core = [...g0, ...p];
      return result(6, [g0[0].r, p[0].r], core, core, `Full House, ${plural(g0[0].r)} full of ${plural(p[0].r)}`);
    }
  }
  if (flush) {
    const top = flush.slice(0, 5);
    return result(5, top.map((c) => c.r), top, top, `Flush, ${RANK_NAME[top[0].r]} high`);
  }
  const st = findStraight(cards);
  if (st) return result(4, [st.hi], st.cards, st.cards, `Straight, ${RANK_NAME[st.hi]} high`);
  if (g0.length === 3) {
    const k = kick(g0, 2);
    return result(3, [g0[0].r, ...k.map((c) => c.r)], g0, [...g0, ...k], `Three ${plural(g0[0].r)}`);
  }
  if (g0.length === 2 && groups[1] && groups[1].length === 2) {
    const core = [...g0, ...groups[1]];
    const k = kick(core, 1);
    return result(2, [g0[0].r, groups[1][0].r, ...k.map((c) => c.r)], core, [...core, ...k],
      `Two Pair, ${plural(g0[0].r)} & ${plural(groups[1][0].r)}`);
  }
  if (g0.length === 2) {
    const k = kick(g0, 3);
    return result(1, [g0[0].r, ...k.map((c) => c.r)], g0, [...g0, ...k], `Pair of ${plural(g0[0].r)}`);
  }
  const top = cards.slice(0, 5);
  return result(0, top.map((c) => c.r), [top[0]], top, `${RANK_NAME[top[0].r]} high`);
}

export function compareScores(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

export function fullDeck() {
  const d = [];
  for (const s of SUITS) for (const r of RANKS) d.push(r + s);
  return d;
}
