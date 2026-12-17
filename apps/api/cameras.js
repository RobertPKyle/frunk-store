// License plate reader locations for Flock Camera Map, from the files DeFlock's
// map publishes once a day (see _cameras.js for the source and the format).
//
//   GET ?cell=32_-86   -> the cameras in one 2 degree square
//   GET ?cell=all      -> how many there are, and where, for the zoomed-out map
//
// The source files are 40 MB and send no CORS headers, so this function cuts
// them up. An instance keeps the pieces in memory and the CDN keeps each
// answer for six hours, so the source is asked for little however many people
// look. The caller names only a square about 120 miles across, so its exact
// location never reaches this site.
//
// When the source is down, this answers 503 and the app uses the copy saved
// in apps/flock/data.

import { CELL, cut, download, emptyCell } from './_cameras.js';
import { fail } from './_lib.js';

export const maxDuration = 30;

const FRESH = 6 * 3600_000;
const RETRY = 60_000;        // after a failure, an older copy is used this long before asking again

let pieces = null, until = 0, asking = null;

function load() {
  if (pieces && Date.now() < until) return pieces;
  asking ||= download().then(features => {
    pieces = cut(features);
    until = Date.now() + FRESH;
    return pieces;
  }).catch(e => {
    if (!pieces) throw e;
    console.error('cameras:', e.message);
    until = Date.now() + RETRY;
    return pieces;
  }).finally(() => { asking = null; });
  return asking;
}

// "32_-86": a square's south-west corner, in whole steps of CELL
function isCell(key) {
  const m = /^(-?\d{1,2})_(-?\d{1,3})$/.exec(key);
  if (!m) return false;
  const lat = +m[1], lon = +m[2];
  return key === `${lat}_${lon}` && lat % CELL === 0 && lon % CELL === 0 && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
}

export async function GET(request) {
  const key = new URL(request.url).searchParams.get('cell') || '';
  if (key !== 'all' && !isCell(key)) return fail(400, 'Bad location.');
  try {
    const all = await load();
    return new Response(all.get(key) ?? emptyCell(''), {
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=3600, s-maxage=21600, stale-while-revalidate=604800',
      },
    });
  } catch (e) {
    console.error('cameras:', e.message);
    return fail(503, 'Camera data is busy right now.');
  }
}
