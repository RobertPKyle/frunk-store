// Playing cards for Solitaire and Card Table: the faces are drawn here as SVG
// and installed as CSS background images, so a card on screen costs one
// decoded picture however often it's redrawn. Also a seeded shuffle, card
// names for screen readers, a soft card sound and a slide-into-place helper.
//
// A card is a number. Its face is n % 52, so two or more decks can use
// 0..103 and so on, and every card keeps its own id. Within a deck,
// suit = floor(face / 13) (spades, hearts, diamonds, clubs) and
// rank = face % 13 + 1 (1 is the ace, 11-13 jack, queen, king).
//
//   installCards({ fourColor, back })   once at start, and again to change
//   <i class="card c25"></i>            the eight of diamonds, face up
//   <i class="card down"></i>           a card face down
// Size a card with --cw (its width); the height follows at 7:5.

export const SUITS = ['spades', 'hearts', 'diamonds', 'clubs'];
export const SUIT_CH = ['♠', '♥', '♦', '♣'];
export const RANK_CH = ['', 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const RANK_NAMES = ['', 'ace', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'jack', 'queen', 'king'];

export const faceOf = n => n % 52;
export const suitOf = n => Math.floor((n % 52) / 13);
export const rankOf = n => (n % 13) + 1;
export const isRed = n => { const s = suitOf(n); return s === 1 || s === 2; };
export const cardOf = (suit, rank) => suit * 13 + rank - 1;
export const cardName = n => `${RANK_NAMES[rankOf(n)]} of ${SUITS[suitOf(n)]}`;
export const shortName = n => RANK_CH[rankOf(n)] + SUIT_CH[suitOf(n)];

// ---------- dealing ----------

// The cards of `decks` whole decks, in order: 0 .. 52 * decks - 1
export const deck = (decks = 1) => Array.from({ length: 52 * decks }, (_, i) => i);

// A repeatable random number source (mulberry32): the same seed deals the same game
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const newSeed = () => crypto.getRandomValues(new Uint32Array(1))[0];

// Shuffles in place and returns the array
export function shuffle(cards, rand = Math.random) {
  for (let i = cards.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  return cards;
}

// ---------- faces ----------

const W = 100, H = 140;
const INK = '#1a1d24';
const TWO = ['#1a1d24', '#c8202f', '#c8202f', '#1a1d24'];
const FOUR = ['#1a1d24', '#c8202f', '#1f5fbf', '#1d7a3a'];
const TINT = { '#1a1d24': '#e8ecf2', '#c8202f': '#fbe8e6', '#1f5fbf': '#e5eefb', '#1d7a3a': '#e4f3e8' };
const GOLD = '#d9a520';
const SANS = `Arial, 'Liberation Sans', 'DejaVu Sans', Helvetica, sans-serif`;
const SERIF = `Georgia, 'DejaVu Serif', 'Liberation Serif', 'Times New Roman', serif`;

// Each suit drawn in a 100 x 100 box
const SUIT_PATHS = [
  // spade
  '<path d="M50 2C42 16 2 38 2 62c0 15 11 25 25 25 9 0 16-4 20-10-1 9-6 17-15 23h36c-9-6-14-14-15-23 4 6 11 10 20 10 14 0 25-10 25-25C98 38 58 16 50 2z"/>',
  // heart
  '<path d="M50 96C38 80 2 58 2 31 2 15 14 4 28 4c10 0 18 6 22 15 4-9 12-15 22-15 14 0 26 11 26 27 0 27-36 49-48 65z"/>',
  // diamond
  '<path d="M50 1l39 49-39 49-39-49z"/>',
  // club
  '<circle cx="50" cy="26" r="22"/><circle cx="24" cy="60" r="22"/><circle cx="76" cy="60" r="22"/><circle cx="50" cy="52" r="12"/>'
    + '<path d="M46 52c0 22-5 36-16 46h40C59 88 54 74 54 52z"/>',
];

const pip = (suit, x, y, size, fill, flip = false) =>
  `<g transform="translate(${x} ${y})${flip ? ' rotate(180)' : ''} scale(${size / 100}) translate(-50 -50)" fill="${fill}">${SUIT_PATHS[suit]}</g>`;

// Where the pips of 2-10 go, below the index strip at the top
const PIPS = {
  2: [[50, 52], [50, 124]],
  3: [[50, 52], [50, 88], [50, 124]],
  4: [[30, 52], [70, 52], [30, 124], [70, 124]],
  5: [[30, 52], [70, 52], [50, 88], [30, 124], [70, 124]],
  6: [[30, 52], [70, 52], [30, 88], [70, 88], [30, 124], [70, 124]],
  7: [[30, 52], [70, 52], [50, 70], [30, 88], [70, 88], [30, 124], [70, 124]],
  8: [[30, 52], [70, 52], [50, 70], [30, 88], [70, 88], [50, 106], [30, 124], [70, 124]],
  9: [[30, 52], [70, 52], [30, 76], [70, 76], [50, 88], [30, 100], [70, 100], [30, 124], [70, 124]],
  10: [[30, 52], [70, 52], [50, 64], [30, 76], [70, 76], [30, 100], [70, 100], [50, 112], [30, 124], [70, 124]],
};

// The marks over a court card's letter: a five-point crown, a three-point
// crown, a cap with a feather
const COURT = {
  13: `<path d="M-17 7v-13l8 7 9-12 9 12 8-7v13z" fill="${GOLD}" stroke="${INK}" stroke-width="1.6" stroke-linejoin="round"/>`
    + `<circle cx="0" cy="-11" r="2.4" fill="${GOLD}" stroke="${INK}" stroke-width="1.2"/>`,
  12: `<path d="M-14 7c0-8 3-13 3-13l6 6 5-10 5 10 6-6s3 5 3 13z" fill="${GOLD}" stroke="${INK}" stroke-width="1.6" stroke-linejoin="round"/>`
    + '<circle cx="0" cy="1" r="2.6" fill="#c8202f"/>',
  11: `<path d="M-15 7c1-9 7-13 15-13s14 4 15 13z" fill="${GOLD}" stroke="${INK}" stroke-width="1.6" stroke-linejoin="round"/>`
    + `<path d="M6-6c6-8 13-9 17-8-5 2-9 6-12 11" fill="none" stroke="${INK}" stroke-width="1.6" stroke-linecap="round"/>`,
};

function faceSvg(n, colors) {
  const suit = suitOf(n), rank = rankOf(n), fill = colors[suit];
  const label = RANK_CH[rank];
  const fit = label.length > 1 ? ' textLength="37" lengthAdjust="spacingAndGlyphs"' : '';
  let body = '';
  if (rank === 1) body = pip(suit, 50, 88, suit === 0 ? 60 : 52, fill);
  else if (rank <= 10) body = PIPS[rank].map(([x, y]) => pip(suit, x, y, 19, fill, y > 88)).join('');
  else {
    body = `<rect x="17" y="42" width="66" height="91" rx="6" fill="${TINT[fill]}" stroke="${fill}" stroke-width="2"/>`
      + `<rect x="21" y="46" width="58" height="83" rx="4" fill="none" stroke="${fill}" stroke-width=".8" opacity=".6"/>`
      + `<g transform="translate(50 62)">${COURT[rank]}</g>`
      + `<text x="50" y="107" text-anchor="middle" font-family="${SERIF}" font-weight="700" font-size="42" fill="${fill}">${label}</text>`
      + pip(suit, 50, 121, 11, fill);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`
    + `<rect x=".75" y=".75" width="98.5" height="138.5" rx="7" fill="#fffdf8" stroke="#c9c4b8" stroke-width="1.5"/>`
    + `<text x="7" y="34" font-family="${SANS}" font-weight="700" font-size="34" fill="${fill}"${fit}>${label}</text>`
    + pip(suit, 80, 20, 25, fill)
    + body + '</svg>';
}

export const BACKS = {
  blue: ['#1f3b57', '#2c5478', '#e9b949'],
  red: ['#7a1f26', '#9b2c35', '#f0c75e'],
  green: ['#164a3c', '#1f6652', '#e9b949'],
};

function backSvg(name) {
  const [deep, light, accent] = BACKS[name] || BACKS.blue;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`
    + `<defs><pattern id="p" width="10" height="10" patternUnits="userSpaceOnUse">`
    + `<path d="M5 0L10 5 5 10 0 5z" fill="none" stroke="${light}" stroke-width="1.4"/></pattern></defs>`
    + `<rect x=".75" y=".75" width="98.5" height="138.5" rx="7" fill="#fffdf8" stroke="#c9c4b8" stroke-width="1.5"/>`
    + `<rect x="6" y="6" width="88" height="128" rx="4" fill="${deep}"/>`
    + `<rect x="9" y="9" width="82" height="122" rx="3" fill="url(#p)"/>`
    + `<rect x="9" y="9" width="82" height="122" rx="3" fill="none" stroke="${accent}" stroke-width="1" opacity=".7"/>`
    + `<g transform="translate(50 70)"><path d="M0-17L13 0 0 17-13 0z" fill="${deep}" stroke="${accent}" stroke-width="2"/>`
    + `<path d="M0-8L6 0 0 8-6 0z" fill="${accent}"/></g></svg>`;
}

const url = svg => `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;

// Puts the card faces and the back in a style sheet of their own. Call it
// again to change the colors or the back; cards on screen follow at once.
export function installCards({ fourColor = false, back = 'blue' } = {}) {
  const colors = fourColor ? FOUR : TWO;
  let css = '.card{display:block;width:var(--cw,72px);aspect-ratio:5/7;border-radius:calc(var(--cw,72px)*.07);'
    + 'background:center/100% 100% no-repeat;box-shadow:0 1px 2px rgba(0,0,0,.35)}'
    + `.card.down{background-image:${url(backSvg(back))}}`;
  for (let n = 0; n < 52; n++) css += `.card.c${n}:not(.down){background-image:${url(faceSvg(n, colors))}}`;
  let sheet = document.getElementById('cardFaces');
  if (!sheet) {
    sheet = document.createElement('style');
    sheet.id = 'cardFaces';
    document.head.prepend(sheet);
  }
  sheet.textContent = css;
}

// One face as an SVG string, for icons and pictures outside the page
export const cardSvg = (n, { fourColor = false } = {}) => faceSvg(n, fourColor ? FOUR : TWO);

// ---------- sound ----------

// A soft card sound from filtered noise. Browsers keep sound off until the
// first tap, so sound.wake() runs on every pointerdown.
let audio = null, noise = null;
export const sound = {
  on: true,
  wake() {
    if (!this.on) return;
    if (!audio) {
      try {
        audio = new AudioContext();
        noise = audio.createBuffer(1, Math.floor(audio.sampleRate * 0.05), audio.sampleRate);
        const d = noise.getChannelData(0);
        for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length) ** 2;
      } catch { audio = null; return; }
    }
    if (audio.state === 'suspended') audio.resume().catch(() => {});
  },
  // 'place' a card put down, 'flip' a card turned over, 'deal' several in a row
  play(kind = 'place') {
    if (!this.on || !audio || audio.state !== 'running') return;
    const count = kind === 'deal' ? 4 : 1;
    for (let i = 0; i < count; i++) {
      const src = audio.createBufferSource();
      src.buffer = noise;
      const band = audio.createBiquadFilter();
      band.type = 'bandpass';
      band.frequency.value = (kind === 'flip' ? 3600 : 1900) + Math.random() * 600;
      band.Q.value = 0.9;
      const gain = audio.createGain();
      gain.gain.value = kind === 'flip' ? 0.25 : 0.4;
      src.connect(band).connect(gain).connect(audio.destination);
      src.start(audio.currentTime + i * 0.06);
    }
  },
};
addEventListener('pointerdown', () => sound.wake(), { capture: true });

// ---------- motion ----------

const still = matchMedia('(prefers-reduced-motion: reduce)');

// Moves elements to where change() puts them, then slides each from where it
// was. Elements that change() removes are skipped. Overwrites the elements'
// own transform while it runs, so give rotated cards a wrapper.
export function flip(els, change, ms = 180) {
  const before = new Map();
  if (!still.matches) for (const el of els) before.set(el, el.getBoundingClientRect());
  change();
  for (const [el, r] of before) {
    if (!el.isConnected) continue;
    const a = el.getBoundingClientRect();
    const dx = r.left - a.left, dy = r.top - a.top;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
    el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }],
      { duration: ms, easing: 'cubic-bezier(.2,.7,.3,1)' });
  }
}
