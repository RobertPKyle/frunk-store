// The five games as the page lists them: names, the choices each offers, and
// the short "How to play" for each.
import * as klondike from './klondike.js';
import * as spider from './spider.js';
import * as freecell from './freecell.js';
import * as pyramid from './pyramid.js';
import * as tripeaks from './tripeaks.js';

const TAP = 'Tap a card to send it to its best place, or drag it where you want it. Undo goes back as far as you like, and Hint shows a useful move.';

export const GAMES = {
  klondike: {
    rules: klondike,
    name: 'Klondike',
    blurb: 'The classic. Build up four suits from the aces.',
    options: [[1, 'Draw 1'], [3, 'Draw 3']],
    show: [12, 24, 36, 0],
    how: [
      'Build the four foundations at the top up by suit, from ace to king.',
      'In the seven columns, build down in alternating colors: a red six on a black seven. A run moves as one. Only a king, or a run headed by one, goes into an empty column.',
      'Tap the stock to turn one card (Draw 1) or three (Draw 3) onto the waste. Only the top waste card plays. When the stock runs out, tap it to turn the waste over and go again, as often as you like.',
      'A face-down card turns over once it is uncovered.',
    ],
  },
  spider: {
    rules: spider,
    name: 'Spider',
    blurb: 'Two decks, ten columns. Clear eight runs from king to ace.',
    options: [[1, '1 suit'], [2, '2 suits'], [4, '4 suits']],
    show: [12, 11, 10, 9],
    how: [
      'Two decks in ten columns. Build down in rank in any suit, but only a run of one suit moves together.',
      'A full run of one suit from king down to ace leaves the table by itself. Clear all eight to win.',
      'Any card or one-suit run can go into an empty column.',
      'Tap the stock to deal one more card onto every column. Every column needs a card before you can deal. There are five deals.',
      'One suit is the gentlest game; four suits is hard, and not every deal can be won.',
    ],
  },
  freecell: {
    rules: freecell,
    name: 'FreeCell',
    blurb: 'Every card face up. Numbered deals, as in Windows.',
    options: [[0, 'Random deal']],
    show: [3, 17, 31, 45],
    how: [
      'Every card is dealt face up. Build the foundations up by suit from the aces.',
      'Build the columns down in alternating colors. Each of the four free cells holds one card.',
      'Strictly you move one card at a time, but the game moves a run for you when there is room to do it card by card: with F empty free cells and E empty columns, a run of up to (F + 1) × 2^E cards moves at once, half that into an empty column.',
      'Deals are numbered 1 to 1,000,000, the same deals as Windows FreeCell, so you can play a numbered deal again or share one. Almost every deal can be won; deal 11982 is the famous exception.',
    ],
  },
  pyramid: {
    rules: pyramid,
    name: 'Pyramid',
    blurb: 'Take off pairs that add up to 13.',
    options: [],
    show: [5, 20, 11, 38],
    how: [
      'Take off two uncovered cards that add up to 13: ace 1, jack 11, queen 12. So 6 + 7, 5 + 8, 4 + 9, 3 + 10, 2 + jack, ace + queen. A king is 13 alone and comes off by itself.',
      'A pyramid card is uncovered when no card from the row below overlaps it.',
      'Tap the stock to turn a card onto the waste. The top waste card pairs with a pyramid card, too. You can go through the stock three times.',
      'Tap a card to take it off with its partner, or drag one card onto the other. When a card has more than one partner, tap the one you want next.',
      'Clear the whole pyramid to win.',
    ],
  },
  tripeaks: {
    rules: tripeaks,
    name: 'TriPeaks',
    blurb: 'Climb three peaks one card higher or lower.',
    options: [],
    show: [7, 21, 35, 48],
    how: [
      'Clear the three peaks. Tap an uncovered card that is one higher or one lower than the waste card, in any suit, and it becomes the new waste card.',
      'Kings and aces count as next to each other, so Q, K, A, 2 is a run, as in Windows TriPeaks.',
      'Cards turn face up once nothing covers them.',
      'When nothing plays, tap the stock for a new waste card. The stock goes through once, so make long runs before you turn it.',
    ],
  },
};

export const ORDER = ['klondike', 'spider', 'freecell', 'pyramid', 'tripeaks'];
export const TIP = TAP;

// Each choice keeps its own record: Draw 1 and Draw 3 are different games
export const statKey = (game, opt) => (GAMES[game].options.length > 1 ? `${game}-${opt}` : game);

export function optionName(game, opt) {
  const o = GAMES[game].options.find(([v]) => v === opt);
  return GAMES[game].options.length > 1 && o ? o[1] : '';
}

// Every record, in the order the statistics show them
export const STAT_KEYS = ORDER.flatMap(g => (GAMES[g].options.length > 1
  ? GAMES[g].options.map(([v, label]) => [statKey(g, v), `${GAMES[g].name}, ${label.toLowerCase()}`])
  : [[g, GAMES[g].name]]));
