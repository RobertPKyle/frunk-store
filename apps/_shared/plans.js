// The membership plans: what each costs and which apps it opens. Read by the
// apps' lock screen (members.js), the membership pages (/member/, /join/)
// and the server (apps/api/members.js). Apps in no plan are free.
//
// The hub's catalog.json has the same names, and a "tier" on the same apps for
// their chips; an e2e check keeps the two in step. Prices here are what the
// pages say; what Stripe charges is its own price, made from these by
// tools/stripe-setup.mjs.
//
// Before adding an app here, check that its licenses allow charging for it:
// the shareware games, Arcade, Adventure Games and SuperTux's art don't.

export const PLANS = {
  basic: {
    name: 'Basic', usd: 10,
    apps: {
      critter: 'Critical Mass', roguerogue: 'Rogue Rogue', sopwith: 'Sopwith', tic80: 'Tiny Games', ascii: 'ASCII Quests', text: 'Text Adventures',
      puzzles: 'Logic Puzzles', stockfish: 'Chess vs Stockfish', mahjong: 'Mahjong', wagon: 'Wagon Trail 1848', heretic: 'Blasphemer', flight: 'Flight Simulator',
    },
  },
  // everything in Basic too
  full: {
    name: 'Full', usd: 25,
    apps: {
      doom: 'Freedoom', quake: 'LibreQuake', openarena: 'OpenArena', openttd: 'OpenTTD', fheroes2: 'fheroes2', neverball: 'Neverball',
      neverputt: 'Neverputt', billiards: 'Billiards', blocks: 'Block Builder',
      solitaire: 'Solitaire', cards: 'Card Table', pinball: 'Pinball', bombarena: 'Bomb Arena',
    },
  },
};

// Holding this much $FRUNK opens Full, for as long as the tokens stay in the wallet
export const HOLD = { usd: 100, tier: 'full', mint: 'CBsg6Nr9UoTPsLhqNHTbaFt4c6qcNgrnbntwabdQpump' };

const RANK = { basic: 1, full: 2 };
export const covers = (have, need) => (RANK[have] || 0) >= (RANK[need] || 0);

// The plan an app needs, or null for a free one
export const tierOf = id => Object.keys(PLANS).find(tier => Object.hasOwn(PLANS[tier].apps, id)) ?? null;
