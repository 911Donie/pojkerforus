// Animation timing shared by server (which waits for it before starting turns)
// and client (which plays the animations). Keeps the visuals in sync with game state.
export const DEAL = {
  shuffle: 1300, // dealer shuffles before each hand
  interval: 170, // between consecutive cards leaving the deck
  flight: 650, // one card's glide across the table
  settle: 900, // cards land, hands move in to protect them
  flip: 450, // board card turning face up after landing
};

// Time from hand start until the first player may act.
export function dealMs(players) {
  return DEAL.shuffle + (players * 2 - 1) * DEAL.interval + DEAL.flight + DEAL.settle;
}

// Time from a street being dealt until the next betting turn.
export function streetMs(cards) {
  return (cards - 1) * DEAL.interval + DEAL.flight + DEAL.flip + 350;
}
