// What the four games share, with no page needed: card numbers, dealing,
// following suit and who takes a trick. For the bots, a way to deal out the
// cards a seat can't see that fits everything it has seen, and to try each
// move it could make against many such deals.
//
// Cards are numbered as in apps/_shared/cards.js (which needs a page, so it
// isn't imported here): suit = floor(n / 13) as spades, hearts, diamonds,
// clubs, and rank = n % 13 + 1 with 1 the ace and 11-13 jack, queen, king.

export const SPADES = 0, HEARTS = 1, DIAMONDS = 2, CLUBS = 3;
export const suitOf = n => Math.floor(n / 13);
export const rankOf = n => (n % 13) + 1;
// Rank with the ace high, 2..14, the order a trick is won in
export const high = n => (n % 13 === 0 ? 14 : (n % 13) + 1);
export const cardOf = (suit, rank) => suit * 13 + rank - 1;

export const SUIT_CH = ['♠', '♥', '♦', '♣'];
export const SUIT_NAMES = ['spades', 'hearts', 'diamonds', 'clubs'];
const RANK_CH = ['', 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
export const short = n => RANK_CH[rankOf(n)] + SUIT_CH[suitOf(n)];

export const fullDeck = () => Array.from({ length: 52 }, (_, i) => i);

// A hand in suits of alternating color, spades, hearts, clubs, diamonds,
// each low to high with the ace high
const SUIT_ORDER = [0, 1, 3, 2];
export const bySuit = cards => cards.slice().sort((a, b) =>
  SUIT_ORDER.indexOf(suitOf(a)) - SUIT_ORDER.indexOf(suitOf(b)) || high(a) - high(b));

export function shuffled(cards, rand) {
  const out = cards.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// `seats` hands of `size` cards from a shuffled pack, and what's left over
export function deal(rand, seats, size, cards = fullDeck()) {
  const pack = shuffled(cards, rand);
  const hands = [];
  for (let i = 0; i < seats; i++) hands.push(pack.splice(0, size));
  return { hands, rest: pack };
}

export function take(hand, card) {
  const at = hand.indexOf(card);
  if (at < 0) throw new Error(`card ${card} is not in the hand`);
  hand.splice(at, 1);
}

// Who takes a trick: the highest trump, else the highest card of the suit led.
// suit(card) is the suit a card counts as (Euchre's left bower counts as
// trump) and power(card) its order within that suit.
export function trickWinner(plays, trump, suit = suitOf, power = high) {
  // the card in the lead is always of the suit led or a trump
  let best = plays[0];
  for (let i = 1; i < plays.length; i++) {
    const p = plays[i], ps = suit(p.card), bs = suit(best.card);
    if (ps === bs) { if (power(p.card) > power(best.card)) best = p; }
    else if (ps === trump) best = p;
  }
  return best.seat;
}

// The cards of `hand` that follow the suit led, or the whole hand if none do
export function following(hand, led, suit = suitOf) {
  if (led === null || led === undefined) return hand.slice();
  const same = hand.filter(c => suit(c) === led);
  return same.length ? same : hand.slice();
}

// ---------- what a bot may know ----------

// Deals the cards a seat can't see to the other seats, at random but
// consistent with what it knows:
//   unseen   cards not in its hand and not yet played
//   counts   how many cards each seat holds now (its own place is ignored)
//   voids    voids[seat][suit]: that seat has shown it has none of the suit
//   known    known[seat]: cards it knows are in that hand (ones it passed there)
//   suit     the suit a card counts as, for the voids
// Returns hands by seat with its own hand in place, or null if no deal fits.
// The most hemmed-in cards are placed first, each to a seat with room for it
// chosen in proportion to the room left, which is close to an even draw.
export function sampleHands({ me, hand, unseen, counts, voids, known = [], suit = suitOf, rand, tries = 12 }) {
  const seats = counts.length;
  for (let attempt = 0; attempt <= tries; attempt++) {
    const strict = attempt < tries;   // the last try ignores the voids rather than fail
    const hands = Array.from({ length: seats }, (_, i) => (i === me ? hand.slice() : []));
    const room = counts.map((n, i) => (i === me ? 0 : n));
    const placed = new Set();
    for (let seat = 0; seat < seats; seat++) {
      for (const c of known[seat] || []) {
        if (seat === me || placed.has(c) || !unseen.includes(c)) continue;
        hands[seat].push(c);
        room[seat]--;
        placed.add(c);
      }
    }
    const pool = shuffled(unseen.filter(c => !placed.has(c)), rand);
    const open = c => {
      let n = 0;
      for (let seat = 0; seat < seats; seat++) if (room[seat] > 0 && !(strict && voids[seat]?.[suit(c)])) n++;
      return n;
    };
    pool.sort((a, b) => open(a) - open(b));
    let ok = true;
    for (const c of pool) {
      let total = 0;
      for (let seat = 0; seat < seats; seat++) if (room[seat] > 0 && !(strict && voids[seat]?.[suit(c)])) total += room[seat];
      if (!total) { ok = false; break; }
      let r = rand() * total;
      for (let seat = 0; seat < seats; seat++) {
        if (room[seat] <= 0 || (strict && voids[seat]?.[suit(c)])) continue;
        r -= room[seat];
        if (r < 0) { hands[seat].push(c); room[seat]--; break; }
      }
    }
    if (ok && room.every(n => n <= 0)) return hands;
  }
  return null;
}

// Tries each move against the same sampled deals and returns the one with
// the best average. deal() gives one possible world (or null), value(world,
// move) plays it out and scores it for the bot, higher better. Stops after
// `samples` worlds or `ms` milliseconds, whichever comes first, so a slow
// car gets fewer samples rather than a slower bot.
export function bestBySampling(moves, { samples, ms, deal, value }) {
  if (moves.length === 1) return moves[0];
  const sums = new Array(moves.length).fill(0);
  const t0 = performance.now();
  let n = 0;
  for (let i = 0; i < samples; i++) {
    if (n && performance.now() - t0 > ms) break;
    const world = deal();
    if (!world) continue;
    for (let m = 0; m < moves.length; m++) sums[m] += value(world, moves[m]);
    n++;
  }
  if (!n) return null;
  let best = 0;
  for (let m = 1; m < moves.length; m++) if (sums[m] > sums[best]) best = m;
  return moves[best];
}
