// Checks Solitaire's rules in node, no browser: legal moves in each game,
// FreeCell's numbered deals against Windows', Spider runs leaving the table,
// Pyramid's thirteens, TriPeaks' one up or down, undo, and saved games
// surviving JSON. Then plays many games by the hints to look for broken states.
//
//   node tools/test-solitaire.mjs
//   GAMES=50 node tools/test-solitaire.mjs     # fewer hint-played games

// cards.js listens for the first tap and asks about reduced motion; node has neither
globalThis.addEventListener ??= () => {};
globalThis.matchMedia ??= () => ({ matches: false });

const core = await import('../apps/solitaire/core.js');
const K = await import('../apps/solitaire/klondike.js');
const S = await import('../apps/solitaire/spider.js');
const F = await import('../apps/solitaire/freecell.js');
const P = await import('../apps/solitaire/pyramid.js');
const T = await import('../apps/solitaire/tripeaks.js');
const { GAMES, ORDER } = await import('../apps/solitaire/games.js');
const { rng, shortName } = await import('../apps/_shared/cards.js');

let failed = 0, passed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.stack.split('\n').slice(0, 3).join('\n     ')}`); }
}
function assert(ok, msg) { if (!ok) throw new Error(msg); }
function eq(a, b, msg) {
  const x = JSON.stringify(a), y = JSON.stringify(b);
  if (x !== y) throw new Error(`${msg}\n       got  ${x.slice(0, 300)}\n       want ${y.slice(0, 300)}`);
}

// 'JD' -> cards.js number
const SUIT = { S: 0, H: 1, D: 2, C: 3 };
const RANK = { A: 1, T: 10, J: 11, Q: 12, K: 13 };
const card = t => SUIT[t[1]] * 13 + (RANK[t[0]] ?? Number(t[0])) - 1;
// rows as printed, dealt left to right, into columns
function columns(rows) {
  const cols = Array.from({ length: 8 }, () => []);
  rows.trim().split('\n').forEach(row => row.trim().split(/\s+/).forEach((t, c) => cols[c].push(card(t))));
  return cols;
}
// A move by hand, checked first and kept for undo like the page does it
function move(G, s, pile, i, to) {
  assert(G.canDrop(s, pile, i, to), `${pile}[${i}] -> ${to} should be legal`);
  return core.record(s, () => { s.moves++; return G.drop(s, pile, i, to); });
}
const allCards = s => Object.values(s.piles).flat().sort((a, b) => a - b);

// ---------- FreeCell ----------

check('FreeCell deal 1 is Windows deal 1', () => {
  eq(F.msDeal(1), columns(`
    JD 2D 9H JC 5D 7H 7C 5H
    KD KC 9S 5S AD QC KH 3H
    2S KS 9D QD JS AS AH 3C
    4C 5C TS QH 4H AC 4D 7S
    3S TD 4S TH 8H 2C JH 7D
    6D 8S 8D QS 6C 3D 8C TC
    6S 9C 2H 6H`), 'deal 1');
});

check('FreeCell deal 617 is Windows deal 617', () => {
  eq(F.msDeal(617), columns(`
    7D AD 5C 3S 5S 8C 2D AH
    TD 7S QD AC 6D 8H AS KH
    TH QC 3H 9D 6S 8D 3D TC
    KD 5H 9S 3C 8S 7H 4D JS
    4C QS 9C 9H 7C 6H 2C 2S
    4S TS 2H 5D JC 6C JH QH
    JD KS KC 4H`), 'deal 617');
});

check('FreeCell deals up to 1000000 hold one whole deck', () => {
  for (const n of [1, 2, 11982, 32000, 32001, 999999, 1000000]) {
    const s = F.deal(0, n);
    eq(allCards(s), Array.from({ length: 52 }, (_, i) => i), `deal ${n}`);
    assert(s.seed === n, `deal ${n} keeps its number`);
  }
  assert(F.deal(0, 0).seed === 1 && F.deal(0, 5e6).seed === 1000000, 'deal numbers are kept in 1..1000000');
});

check('FreeCell supermoves are limited by free cells and empty columns', () => {
  const s = F.deal(0, 1);
  for (const t of F.tableau) s.piles[t] = [];
  // a run of five: 9♠ 8♥ 7♣ 6♦ 5♠ in column 0, a red 10 in column 1
  s.piles.t0 = [card('9S'), card('8H'), card('7C'), card('6D'), card('5S')];
  s.piles.t1 = [card('TH')];
  s.piles.t2 = [card('KC')];
  s.piles.t3 = [card('KD')]; s.piles.t4 = [card('KH')]; s.piles.t5 = [card('KS')]; s.piles.t6 = [card('QD')];
  s.piles.t7 = [card('QH')];
  // no empty column: (4 + 1) * 1 = 5 cards
  assert(F.maxMove(s, false) === 5, `5 with four cells, got ${F.maxMove(s, false)}`);
  assert(F.canDrop(s, 't0', 0, 't1'), 'five cards move with four free cells');
  s.piles.c0 = [card('2C')]; s.piles.c1 = [card('3C')];
  assert(F.maxMove(s, false) === 3, 'two free cells: 3');
  assert(!F.canDrop(s, 't0', 0, 't1'), 'five cards don\'t move with two free cells');
  assert(F.canDrop(s, 't0', 2, 't1') === false, '7♣ doesn\'t go on 10♥');
  s.piles.t7 = [];
  assert(F.maxMove(s, false) === 6, 'two cells and an empty column: 6');
  assert(F.maxMove(s, true) === 3, 'into the empty column itself: 3');
  assert(F.canDrop(s, 't0', 0, 't1'), 'five move with two cells and an empty column');
  assert(!F.canDrop(s, 't0', 0, 't7'), 'but not five into that empty column');
  assert(F.canDrop(s, 't0', 2, 't7'), 'three go into the empty column');
  assert(!F.canDrop(s, 't0', 3, 'c2'), 'two cards never go into a cell');
  assert(F.canDrop(s, 't0', 4, 'c2'), 'one card goes into an empty cell');
  assert(!F.canDrop(s, 't0', 4, 'c0'), 'not into a full cell');
});

check('FreeCell foundations take ace then the next of the suit', () => {
  const s = F.deal(0, 1);
  for (const t of F.tableau) s.piles[t] = [];
  s.piles.t0 = [card('2S'), card('AS')];
  s.piles.t1 = [card('AH')];
  assert(F.tapTarget(s, 't0', 1) === 'f0', 'an ace taps up to the first foundation');
  move(F, s, 't0', 1, 'f0');
  assert(!F.canDrop(s, 't1', 0, 'f0'), 'A♥ doesn\'t go on A♠');
  assert(F.canDrop(s, 't0', 0, 'f0'), '2♠ goes on A♠');
  assert(F.tapTarget(s, 't1', 0) === 'f1', 'the next ace finds an empty foundation');
});

// ---------- Klondike ----------

check('Klondike deals 28 cards in steps, one up per column, 24 in the stock', () => {
  const s = K.deal(1, 42);
  eq(K.tableau.map(t => s.piles[t].length), [1, 2, 3, 4, 5, 6, 7], 'column sizes');
  eq(K.tableau.map(t => s.down[t]), [0, 1, 2, 3, 4, 5, 6], 'face-down counts');
  assert(s.piles.stock.length === 24, 'stock of 24');
  eq(allCards(s), Array.from({ length: 52 }, (_, i) => i), 'one whole deck');
  eq(K.deal(1, 42).piles, s.piles, 'the same seed deals the same game');
});

check('Klondike builds down in alternating colors, kings into empty columns', () => {
  const s = K.deal(1, 1);
  for (const t of K.tableau) { s.piles[t] = []; s.down[t] = 0; }
  s.piles.t0 = [card('3C'), card('8S')]; s.down.t0 = 1;
  s.piles.t1 = [card('9H')];
  s.piles.t2 = [card('9C')];
  s.piles.t3 = [card('KD'), card('QS')];
  assert(K.canDrop(s, 't0', 1, 't1'), '8♠ on 9♥');
  assert(!K.canDrop(s, 't0', 1, 't2'), 'not 8♠ on 9♣');
  assert(!K.canDrop(s, 't0', 0, 't1'), 'a face-down card doesn\'t lift');
  assert(!K.canDrop(s, 't1', 0, 't4'), 'a nine doesn\'t go into an empty column');
  assert(K.canDrop(s, 't3', 0, 't4'), 'a king-headed run goes into an empty column');
  assert(K.tapTarget(s, 't3', 0) === null, 'tapping a king already at the bottom does nothing');
  const r = move(K, s, 't0', 1, 't1');
  assert(r.turned === card('3C') && s.down.t0 === 0, 'the card under turns face up');
  eq(s.piles.t1, [card('9H'), card('8S')], 'the eight sits on the nine');
  core.undo(s);
  eq(s.piles.t0, [card('3C'), card('8S')], 'undo puts the eight back');
  assert(s.down.t0 === 1, 'undo turns the card face down again');
});

check('Klondike taps go to a foundation first, then a column', () => {
  const s = K.deal(1, 1);
  for (const t of K.tableau) { s.piles[t] = []; s.down[t] = 0; }
  s.piles.f0 = [card('AH'), card('2H')];
  s.piles.t0 = [card('3H')];
  s.piles.t1 = [card('4S')];
  assert(K.tapTarget(s, 't0', 0) === 'f0', '3♥ goes up on 2♥');
  s.piles.f0 = [card('AH')];
  assert(K.tapTarget(s, 't0', 0) === 't1', 'else 3♥ on 4♠');
  assert(K.tapTarget(s, 'f0', 0) === null, 'A♥ on a foundation has nowhere better');
});

check('Klondike stock turns one or three, then the waste turns back over', () => {
  const s1 = K.deal(1, 7), s3 = K.deal(3, 7);
  const top1 = s1.piles.stock.at(-1);
  K.stock(s1);
  eq(s1.piles.waste, [top1], 'draw 1 turns the top card');
  const three = s3.piles.stock.slice(-3).reverse();
  K.stock(s3);
  eq(s3.piles.waste, three, 'draw 3 turns three, the third on top');
  for (let n = 0; n < 7; n++) K.stock(s3);
  assert(!s3.piles.stock.length && s3.piles.waste.length === 24, 'the stock runs out after 8 turns of 3');
  const order = s3.piles.waste.slice();
  K.stock(s3);
  eq(s3.piles.stock, order.reverse(), 'turning the waste over keeps its order');
  assert(s3.k.pass === 1, 'a pass is counted');
  assert(K.canDrop(s3, 'waste', 0, 't0') === false, 'only the top waste card plays');
});

check('Klondike draw 1: every column face up finishes itself', () => {
  const s = K.deal(1, 9);
  // all 52 in order across the foundations except the last six of hearts and spades
  const cols = K.tableau;
  for (const t of cols) { s.piles[t] = []; s.down[t] = 0; }
  s.piles.stock = []; s.piles.waste = [];
  s.piles.f0 = Array.from({ length: 10 }, (_, r) => r);           // A-10 spades
  s.piles.f1 = Array.from({ length: 10 }, (_, r) => 13 + r);      // A-10 hearts
  s.piles.f2 = Array.from({ length: 13 }, (_, r) => 26 + r);
  s.piles.f3 = Array.from({ length: 13 }, (_, r) => 39 + r);
  s.piles.t0 = [card('KS'), card('QH'), card('JS')];
  s.piles.t1 = [card('KH')];
  s.piles.stock = [card('QS'), card('JH')];
  const list = core.finishes(K, s);
  assert(list && list.length >= 6, 'finishes with the stock in play');
  for (const m of list) core.apply(K, s, m);
  assert(K.won(s), 'and wins');
  s.down.t0 = 1;
  assert(core.finishes(K, K.deal(1, 9)) === null, 'a fresh deal doesn\'t finish itself');
});

// ---------- Spider ----------

check('Spider deals two decks of 1, 2 or 4 suits with 104 different numbers', () => {
  for (const suits of [1, 2, 4]) {
    const s = S.deal(suits, 5);
    const cards = allCards(s);
    assert(cards.length === 104 && new Set(cards).size === 104, `${suits} suits: 104 cards`);
    const faces = new Set(cards.map(c => Math.floor((c % 52) / 13)));
    assert(faces.size === suits, `${suits} suits shown, got ${faces.size}`);
    eq(S.tableau.map(t => s.piles[t].length), [6, 6, 6, 6, 5, 5, 5, 5, 5, 5], 'column sizes');
    assert(s.piles.stock.length === 50, 'stock of 50');
    for (const t of S.tableau) assert(s.down[t] === s.piles[t].length - 1, 'one face up per column');
  }
});

check('Spider moves only runs of one suit, onto any card one higher', () => {
  const s = S.deal(4, 3);
  for (const t of S.tableau) { s.piles[t] = [card('KC')]; s.down[t] = 0; }
  s.piles.t0 = [card('9H'), card('8H'), card('7S')];
  s.piles.t1 = [card('8C')];
  s.piles.t2 = [card('TD')];
  assert(S.canLift(s, 't0', 2), 'the top card lifts');
  assert(!S.canLift(s, 't0', 1), '8♥ 7♠ is two suits: doesn\'t lift');
  assert(S.canLift(s, 't0', 0) === false, 'nor 9♥ 8♥ 7♠');
  assert(S.canDrop(s, 't0', 2, 't1'), '7♠ on 8♣: any suit');
  move(S, s, 't0', 2, 't1');
  assert(S.canDrop(s, 't0', 0, 't2'), '9♥ 8♥ on 10♦');
  s.piles.t3 = [];
  assert(!S.canDeal(s), 'no deal with an empty column');
  assert(S.stock(s) === false, 'the stock refuses');
});

check('Spider takes a full king-to-ace run off the table and turns the card under', () => {
  const s = S.deal(4, 3);
  for (const t of S.tableau) { s.piles[t] = [card('KC')]; s.down[t] = 0; }
  const spades = r => card(r + 'S');
  s.piles.t0 = [card('4D'), ...['K', 'Q', 'J', 'T', '9', '8', '7', '6', '5', '4', '3', '2'].map(spades)];
  s.down.t0 = 1;
  s.piles.t1 = [card('5C'), card('AS') + 52];   // the second deck's ace of spades
  const before = JSON.stringify(s);
  const r = move(S, s, 't1', 1, 't0');
  assert(r.cleared, 'the run is cleared');
  eq(s.piles.t0, [card('4D')], 'leaving the card under it');
  assert(s.down.t0 === 0, 'face up');
  assert(s.piles.done.length === 13 && core.rankOf(s.piles.done.at(-1)) === 13, 'the king sits on top of the finished run');
  core.undo(s);
  eq(JSON.parse(JSON.stringify(s)), JSON.parse(before), 'undo puts it all back');
});

check('Spider deals a card onto every column, and a dealt ace can finish a run', () => {
  const s = S.deal(1, 8);
  const tops = S.tableau.map(t => s.piles[t].length);
  S.stock(s);
  eq(S.tableau.map(t => s.piles[t].length), tops.map(n => n + 1), 'one more on each column');
  assert(s.piles.stock.length === 40, '40 left');
  const t = S.deal(1, 8);
  for (const c of S.tableau) { t.piles[c] = [52 * 7 + 12]; t.down[c] = 0; }   // a king on each
  t.piles.t0 = Array.from({ length: 12 }, (_, i) => 12 - i);                  // K..2 of the first copy
  t.piles.stock = [...t.piles.stock.slice(0, 9), 0];                         // its ace dealt first, onto t0
  S.stock(t);
  assert(t.piles.done.length === 13, 'the dealt ace finished the run');
});

// ---------- Pyramid ----------

check('Pyramid pairs uncovered cards to 13 and kings go alone', () => {
  const s = P.deal(0, 1);
  assert(!P.free(s, 'p0'), 'the top is covered');
  assert(P.free(s, 'p21') && P.free(s, 'p27'), 'the bottom row is free');
  // set the bottom row
  const row = ['6H', '7S', 'KD', 'QC', 'AD', '5S', '9C'].map(card);
  row.forEach((c, i) => { s.piles[`p${21 + i}`] = [c]; });
  s.piles.p15 = [card('8D')];
  assert(P.canDrop(s, 'p21', 0, 'p22'), '6 + 7');
  assert(!P.canDrop(s, 'p21', 0, 'p23'), 'not 6 + K');
  assert(P.canDrop(s, 'p23', 0, 'done') && P.tapTarget(s, 'p23', 0) === 'done', 'a king comes off alone');
  assert(P.tapTarget(s, 'p24', 0) === 'p25', 'Q + A');
  assert(!P.canDrop(s, 'p26', 0, 'p15'), '9 + 4 = 13 but p15 is covered');
  assert(!P.free(s, 'p15'), 'p15 starts covered by p21 and p22');
  move(P, s, 'p21', 0, 'p22');
  assert(P.free(s, 'p15'), 'and is free once both are gone');
  assert(s.piles.done.length === 2, 'the pair is off');
});

check('Pyramid stock goes round three times', () => {
  const s = P.deal(0, 2);
  let turns = 0;
  while (P.stock(s)) turns++;
  assert(turns === 24 * 3 + 2, `24 cards three times with two turn-overs, got ${turns}`);
  assert(s.k.pass === 3, 'three passes');
});

// ---------- TriPeaks ----------

check('TriPeaks plays one higher or lower, with kings next to aces', () => {
  const s = T.deal(0, 4);
  assert(s.piles.waste.length === 1 && s.piles.stock.length === 23, 'one waste card, 23 in the stock');
  for (let i = 0; i < 18; i++) assert(!T.free(s, `t${i}`), `t${i} starts covered`);
  for (let i = 18; i < 28; i++) assert(T.free(s, `t${i}`), `t${i} starts free`);
  s.piles.waste = [card('KS')];
  s.piles.t18 = [card('AH')]; s.piles.t19 = [card('QD')]; s.piles.t20 = [card('JC')]; s.piles.t21 = [card('2C')];
  assert(T.canDrop(s, 't18', 0, 'waste'), 'A on K wraps');
  assert(T.canDrop(s, 't19', 0, 'waste'), 'Q on K');
  assert(!T.canDrop(s, 't20', 0, 'waste'), 'not J on K');
  move(T, s, 't18', 0, 'waste');
  assert(T.canDrop(s, 't21', 0, 'waste'), '2 on A');
  s.piles.t18 = []; s.piles.t19 = [];
  assert(T.free(s, 't9'), 't9 is free once t18 and t19 are gone');
  // the peaks: t0 sits on t3 and t4
  eq(T.COVER[0], [3, 4], 'peak 1 covered by t3 t4');
  eq(T.COVER[3], [9, 10], 't3 covered by t9 t10');
  eq(T.COVER[5], [12, 13], 't5 (second peak) covered by t12 t13');
  eq(T.COVER[17], [26, 27], 't17 covered by t26 t27');
});

check('TriPeaks stock goes through once', () => {
  const s = T.deal(0, 4);
  let turns = 0;
  while (T.stock(s)) turns++;
  assert(turns === 23 && s.piles.waste.length === 24, 'once through');
});

// ---------- every game: undo, JSON, hint-played games ----------

const MODS = { klondike: K, spider: S, freecell: F, pyramid: P, tripeaks: T };
const OPTS = { klondike: [1, 3], spider: [1, 2, 4], freecell: [0], pyramid: [0], tripeaks: [0] };

// One move the way the page makes it: by hint, or now and then a random legal one
function step(G, s, rand) {
  let m = rand() < 0.8 ? G.hint(s) : null;
  if (!m) {
    const piles = Object.keys(s.piles);
    const lifts = [];
    for (const p of piles) for (let i = 0; i < s.piles[p].length; i++) if (G.canLift(s, p, i)) lifts.push([p, i]);
    for (let tries = 0; tries < 20 && lifts.length && !m; tries++) {
      const [p, i] = lifts[Math.floor(rand() * lifts.length)];
      const to = piles.find(t => G.canDrop(s, p, i, t));
      if (to) m = { pile: p, i, to };
    }
    if (!m) m = G.hint(s);
  }
  if (!m) return false;
  core.record(s, () => { s.moves++; core.apply(G, s, m); });
  return true;
}

check('every game: undo takes each move back exactly, and a saved game plays on the same', () => {
  for (const game of ORDER) {
    for (const opt of OPTS[game]) {
      const G = MODS[game];
      const s = G.deal(opt, 1234);
      const rand = rng(99);
      const states = [JSON.stringify({ ...s, undo: [] })];
      for (let n = 0; n < 80 && !G.won(s); n++) {
        if (!step(G, s, rand)) break;
        states.push(JSON.stringify({ ...s, undo: [] }));
      }
      // through JSON and back, as localStorage keeps it
      const saved = JSON.parse(JSON.stringify(s));
      eq(saved, s, `${game} ${opt}: JSON round trip`);
      for (let n = states.length - 2; n >= 0; n--) {
        core.undo(saved);
        const now = JSON.stringify({ ...saved, undo: [] });
        if (now !== states[n]) eq(JSON.parse(now), JSON.parse(states[n]), `${game} ${opt}: undo to move ${n}`);
      }
      assert(!saved.undo.length && !core.undo(saved), `${game}: nothing left to undo`);
    }
  }
});

check('every game: following the hints never comes back to the same table', () => {
  for (const game of ORDER) {
    const G = MODS[game];
    for (const opt of OPTS[game]) {
      for (let g = 0; g < 100; g++) {
        const s = G.deal(opt, 5000 + g);
        const seen = new Set();
        while (!G.won(s) && !core.finishes(G, s)) {
          // Pyramid's stock may go round with nothing played, but only three times
          const table = JSON.stringify([s.piles, s.down, game === 'pyramid' && s.k]);
          assert(!seen.has(table), `${game} ${opt || ''} deal ${s.seed}: the hints go round in circles after ${seen.size} moves`);
          seen.add(table);
          const m = G.hint(s);
          if (!m) break;
          core.apply(G, s, m);
          for (let up; (up = G.safe(s));) core.apply(G, s, up);
        }
      }
    }
  }
});

const GAMES_N = +process.env.GAMES || 300;
const results = {};
check(`every game: ${GAMES_N} hint-played games keep every card and never break a rule`, () => {
  for (const game of ORDER) {
    const G = MODS[game];
    for (const opt of OPTS[game]) {
      const key = `${game} ${opt || ''}`.trim();
      const r = results[key] = { won: 0, played: 0, slowest: 0, finishes: 0 };
      for (let g = 0; g < GAMES_N; g++) {
        const s = G.deal(opt, 5000 + g);
        const whole = allCards(s).join();
        const rand = rng(g);
        let n = 0;
        for (; n < 1500 && !G.won(s); n++) {
          const t0 = performance.now();
          G.hint(s);
          const fin = core.finishes(G, s);
          r.slowest = Math.max(r.slowest, performance.now() - t0);
          if (fin) {
            r.finishes++;
            for (const m of fin) core.apply(G, s, m);
            assert(G.won(s), `${key} deal ${g}: Finish didn't win`);
            break;
          }
          if (!step(G, s, rand)) break;
          if (s.moves > 1200) break;
        }
        r.played++;
        if (G.won(s)) r.won++;
        assert(allCards(s).join() === whole, `${key} deal ${g}: cards lost or doubled`);
        // face-down cards never sit on top of a column
        for (const [pile, d] of Object.entries(s.down)) assert(!s.piles[pile].length || d < s.piles[pile].length, `${key} deal ${g}: ${pile} topped by a face-down card`);
      }
    }
  }
});
for (const [key, r] of Object.entries(results)) {
  console.log(`     ${key.padEnd(11)} won ${String(r.won).padStart(4)} of ${r.played} by hints (${r.finishes} finished by Finish), slowest hint + finish check ${r.slowest.toFixed(1)} ms`);
}

// ---------- layout ----------

const { layout } = await import('../apps/solitaire/layout.js');
// the board at the car's 773 x 601 less the rail, at 1180 x 800, and on a phone held upright
const BOARDS = [[677, 601], [1084, 800], [390, 724]];

// Every card inside the board, and in a column every face-up card under
// another shows at least the top quarter, where cards.js draws its rank and suit
function fits(s, [W, H], what) {
  const L = layout(s, W, H);
  for (const c of L.cards) {
    if (c.x < 0 || c.y < 0 || c.x + L.cw > W + 0.5 || c.y + L.ch > H + 0.5) throw new Error(`${what} at ${W}x${H}: ${c.pile}[${c.i}] at ${c.x},${c.y} is off the board (card ${L.cw}x${L.ch.toFixed(0)})`);
  }
  const cols = {};
  for (const c of L.cards) if (c.pile[0] === 't' && s.game !== 'tripeaks') (cols[c.pile] ??= [])[c.i] = c;
  for (const [pile, list] of Object.entries(cols)) {
    for (let i = 0; i < list.length - 1; i++) {
      if (list[i].up && list[i + 1].y - list[i].y < L.ch * 0.25) throw new Error(`${what} at ${W}x${H}: ${pile}[${i}] shows ${(list[i + 1].y - list[i].y).toFixed(1)} px of ${L.ch.toFixed(0)}`);
    }
  }
  return L;
}

check('every game fits the board, long columns closing up no further than the index strip', () => {
  for (const game of ORDER) {
    for (const opt of OPTS[game]) {
      const G = MODS[game];
      for (let g = 0; g < 30; g++) {
        const s = G.deal(opt, 900 + g);
        const rand = rng(g);
        for (let n = 0; n < 160 && !G.won(s); n++) {
          if (n % 8 === 0) for (const b of BOARDS) fits(s, b, `${game} ${opt} deal ${g} move ${n}`);
          if (!step(G, s, rand)) break;
        }
      }
    }
  }
  // the longest columns there can be: Klondike's last column with all 13 face up on 6 face down,
  // Spider with a whole two-suit mess in one column, FreeCell with 19
  const k = K.deal(1, 1);
  k.piles.t6 = [...k.piles.t6, ...k.piles.stock.splice(0, 12)];
  for (const b of BOARDS) fits(k, b, 'klondike 19 cards');
  const sp = S.deal(2, 1);
  sp.piles.t0 = [...sp.piles.t0, ...sp.piles.stock.splice(0, 30)];
  for (const b of BOARDS) fits(sp, b, 'spider 36 cards');
  const fc = F.deal(0, 1);
  fc.piles.t0 = [...fc.piles.t0, ...fc.piles.t1.splice(0), ...fc.piles.t2.splice(1)];
  for (const b of BOARDS) {
    const L = fits(fc, b, 'freecell 19 cards');
    if (L.cw < 30 && b[0] > 600) throw new Error(`cards shrank to ${L.cw} px on a ${b[0]} px board`);
  }
  // the car's board: cards stay a good size for a finger
  for (const game of ORDER) {
    const L = layout(MODS[game].deal(OPTS[game][0], 1), 677, 601);
    if (L.cw < 56) throw new Error(`${game}: cards only ${L.cw} px wide in the car`);
  }
});

check('the hint says when no useful move is left', () => {
  const s = T.deal(0, 1);
  s.piles.stock = [];
  s.piles.waste = [card('7S')];
  for (let i = 0; i < 28; i++) s.piles[`t${i}`] = [];
  s.piles.t27 = [card('JD')];
  assert(T.hint(s) === null, 'TriPeaks: nothing plays and the stock is empty');
  const p = P.deal(0, 1);
  p.piles.stock = []; p.piles.waste = []; p.k.pass = 3;
  for (const id of P.P) p.piles[id] = [];
  p.piles.p27 = [card('5S')];
  assert(P.hint(p) === null, 'Pyramid: a lone five');
});

check('the game list names every game and option', () => {
  for (const game of ORDER) assert(GAMES[game].rules === MODS[game] && GAMES[game].how.length >= 3, game);
  assert(shortName(card('TD')) === '10♦', 'card names come from cards.js');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
