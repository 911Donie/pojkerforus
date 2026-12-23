// Simple but reasonable bot: Monte-Carlo equity vs. the live opponents, pot odds,
// a per-bot personality (tight/loose, passive/aggressive) and a little randomness.

import { evaluate, compareScores, fullDeck } from '../../shared/evaluator.js';

export const BOT_NAMES = ['Ace Ventura', 'Lady Luck', 'River Rat', 'Big Slick', 'Nuts McGee', 'The Professor', 'Cowboy', 'Lucky Lou', 'Dealer Dan', 'Pocket Rockets', 'Bluffalo', 'Chip Leader'];

function personality(name) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return { tight: 0.85 + ((h % 7) / 20), aggro: 0.25 + ((h >> 3) % 6) / 12, bluff: 0.04 + ((h >> 6) % 5) / 50 };
}

export function estimateEquity(hole, board, opponents, sims = 300) {
  const known = new Set([...hole, ...board]);
  const rest = fullDeck().filter((c) => !known.has(c));
  let score = 0;
  for (let n = 0; n < sims; n++) {
    // partial Fisher-Yates
    const need = opponents * 2 + (5 - board.length);
    const d = rest.slice();
    for (let i = 0; i < need; i++) {
      const j = i + Math.floor(Math.random() * (d.length - i));
      [d[i], d[j]] = [d[j], d[i]];
    }
    let k = 0;
    const fullBoard = [...board];
    while (fullBoard.length < 5) fullBoard.push(d[k++]);
    const mine = evaluate([...hole, ...fullBoard]).score;
    let best = 1; // 1 = win, 0.5-ish = tie, 0 = lose
    let ties = 0;
    for (let o = 0; o < opponents; o++) {
      const theirs = evaluate([d[k++], d[k++], ...fullBoard]).score;
      const c = compareScores(mine, theirs);
      if (c < 0) { best = 0; break; }
      if (c === 0) ties++;
    }
    score += best === 0 ? 0 : 1 / (1 + ties);
  }
  return score / sims;
}

export function botDecision(table, i) {
  const s = table.seats[i];
  const o = table.options(i);
  const p = personality(s.name);
  const opponents = Math.max(1, table.live().length - 1);
  const equity = estimateEquity(s.hole, table.board, opponents, 250);
  const pot = table.totalPot();
  const potOdds = o.toCall / (pot + o.toCall || 1);
  const fair = 1 / (opponents + 1);
  const strength = equity / fair; // >1 means better than average at this table
  const r = Math.random();

  const raiseTo = (frac) => {
    const target = table.currentBet + Math.max(table.minRaise, Math.round((pot * frac) / table.bb) * table.bb);
    return Math.max(o.minTo, Math.min(o.maxTo, target));
  };

  if (o.canRaise && strength > 2.2 * p.tight && r < 0.4 + p.aggro) {
    // Monster: sometimes jam, usually size up.
    if (equity > 0.8 && r < 0.15) return { type: 'allin' };
    return { type: 'raise', amount: raiseTo(0.6 + Math.random() * 0.6) };
  }
  if (o.canRaise && strength > 1.5 * p.tight && r < p.aggro) {
    return { type: 'raise', amount: raiseTo(0.4 + Math.random() * 0.4) };
  }
  if (o.canCheck) {
    if (o.canRaise && r < p.bluff * 2) return { type: 'raise', amount: raiseTo(0.5) };
    return { type: 'check' };
  }
  const cheap = o.toCall <= table.bb && table.phase === 'preflop';
  if (equity >= potOdds * p.tight + 0.03 || (cheap && strength > 0.7) || r < p.bluff) {
    return { type: 'call' };
  }
  return { type: 'fold' };
}
