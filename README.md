# frunk.store

A hub of web apps built for the Tesla in-car browser (Chromium). The minimum
hardware target is the Intel Atom (MCU2) infotainment unit, with a browser
viewport of about 773x601 CSS px.

## Layout

| Folder   | Vercel project | URL                           | What it is                         |
|----------|----------------|-------------------------------|------------------------------------|
| `hub/`   | `frunk-store`  | https://frunk.store           | Catalog page that launches apps    |
| `tools/` | -              | -                             | Dev server, WASM build, e2e checks |

The hub runs each app in a sandboxed iframe on the apps origin, so apps cannot
read the hub's storage or navigate the top page. Both origins send COOP/COEP
headers, so apps are cross-origin isolated and can use `SharedArrayBuffer` and
threaded WebAssembly. The apps origin also sends CORP `cross-origin` and a CSP
`frame-ancestors` rule that allows only the hub to embed it.

The app list lives in `hub/catalog.json`. `appsOrigin` in that file sets where
the apps are served from. The hub shows the last three apps opened in place of
its lede, and chips that filter the grid by tag (Game, Camp Mode, Road Trip,
Tool); both are kept in the hub's localStorage, along with whether full
screen was on, so the next tap on an app turns it back on. The search box
at the end of the chip row finds apps by name, tagline or tag, in the hub's
language or English; Enter (the keyboard's Search key) opens the first one
found. A controller browses the hub too: the D-pad or left stick moves
between chips and cards and A opens one (arrow keys and Enter do the same).
The controller is read only while the hub itself is showing, never while an
app runs.

Partner sites get their own section, "Frunk.store partners", at the top of
the hub, above the title. They come from `partners` in `hub/catalog.json`:
`id`, `name`, `url` (https only), `icon` (a hub file, kept in
`hub/partners/`), `tagline`, `about`, and `action: "play"` for a game, so
its link says "Play on" rather than "Visit". The partner cards are small,
two to a row (one on a phone), and show the tagline; `about` is shown on the
grid. A partner entry with `tags`, `input` and `added`, as an app has, is
also on the app grid among the apps: a card marked "Partner" that links out
to the same page in a new tab, with its `about` as the card text. A partner
with `hideLangs` (language code prefixes) isn't shown in those languages.
All the partners are on the grid: FatMusic under Camp Mode and Road Trip,
the WEBQ3 games and HoodFellas under Games. They aren't run in the hub's frame:
each card links out to the partner's own site in a new tab. Language files
translate a partner's tagline and `about` under `apps`, by its id, as they do
an app's. To add a partner, add its entry and icon, and add the icon to
`SHELL` in `hub/sw.js` so the hub still shows it offline. The first partner
is FatMusic (fatmusic.ca), added 2026-11-15. WEBQ3 Gaming (webq3.games)
followed on 2026-11-18 with two games, Super MemeCoin Wars and Power Surge:
Planet Breakers, each a card linking to the game's page there. HoodFellas
(hoodfellas.org) joined on 2026-11-19 as the first partner card, linking to
its game page. It is a mob strategy game with a casino and sportsbook that
take real money, so its card says 18+ and it has `hideLangs: ["zh"]`, staying
out of the Chinese hubs as the tokens do. CrypTok (cryptok.me) joined on 2026-11-28 and
is first in the row: its card links to the Frunk Store profile there, where
frunk.store and $Frunk news is posted. It is a crypto social network, so it
has `hideLangs: ["zh"]` and stays off the app grid. UFO Coin (ufocoin.site)
joined on 2026-12-01 and now leads the row. It is a Solana meme coin, so its
card is a plain link-out with `hideLangs: ["zh"]`, also off the app grid.

The referral offer in the footer shows only in the Americas and Europe, going by
the browser's time zone; a zone that says nothing (UTC) falls back on the
language. The token addresses in the footer are hidden in the Chinese hub.

An app's catalog entry can carry `"added"` or `"updated"` with a date
(`YYYY-MM-DD`). For 14 days after it, the app's card shows a New or Updated
badge, until it's opened after that date. Set `added` on a new app and
`updated` when an app gains something worth a second look (new games, a new
console). While an app tagged Game is open, the hub keeps the screen on with
a wake lock, since play with a controller never touches the screen.

Every catalog entry carries `"input"`, how the app plays best: `touch`,
`controller` (a controller plays it clearly better, though touch may still
work) or `both` (either one as well as the other). The card shows it as the
first chip in its tag row (Touch, Best with a controller, Touch or
controller), and a search for those words finds the apps. It takes the place
of the old Controller and Touch tags. Games that have on-screen touch
controls and play with a controller too carry a swap button on their bar
(`apps/_shared/inputswap.js`, below).

The hub's own text comes in English, Traditional and Simplified Chinese,
German, Norwegian, Dutch, Japanese and Korean (the apps stay in English, except
Mahjong, which also comes in both kinds of Chinese). The
language button in the header switches it; until someone picks one, the hub
follows the browser's language. English is written once, in `hub/index.html`
(elements marked `data-i18n`) and `hub/i18n.js`; each other language is one
file in `hub/lang/` with the page text, tag names and app names and taglines
by app id. To add a language, add its file, then its code to `LANGS` in
`hub/i18n.js` and to the list in the inline script in `index.html`'s head.
The e2e check "every language has every string" fails on a missing string,
app or tag, or on a string whose links or markup differ from the English.

Both origins have a network-first service worker (`hub/sw.js`, `apps/sw.js`;
the hub's also keeps the app icons). When a page doesn't arrive within 3
seconds, as on a weak connection, the cached copy is shown and the files that
page loads come from the cache too, so its code stays from one version.
Freedoom's and Blasphemer's WADs, Adventure Games' free games,
LibreQuake's paks and music, Duke Nukem 3D's shareware zip, OpenTTD's base sets and OpenArena's pk3s are left out, because those apps keep them in IndexedDB, and an unchanged file (same ETag) isn't written
to the cache again.

The apps' worker asks the server about a file it already holds with that
ETag (`If-None-Match`), so an unchanged engine costs a 304 even after
Chrome's own HTTP cache has dropped it. On a browser's very first visit the
page loads before the worker runs; `apps/sw-register.js` then hands the
worker the files the page loaded, so even the first app opened works offline
afterwards. `npm run dev` answers with ETags, 304s and byte ranges as Vercel
does.

A file that stalls for 6 seconds and has a cached copy comes from the cache,
in both workers. An app that isn't cached and can't be reached opens a "No
connection" page with Try again, and reloads itself when the connection
returns. The hub's worker also saves every language file at install and keeps
one copy of the hub's shell for all `/app/x` paths.

Engines big enough to look stuck while they download (Adventure Games,
Arcade, OpenTTD) load their wasm through `apps/_shared/engine.js`, which
counts what has arrived and shows it ("Loading the arcade… 12 of 39 MB").
Vercel sends the wasm compressed and without its length, so a one-byte range
request asks for the real size. A download that drops, or stalls for 20
seconds, carries on from where it stopped.

Apps that keep a player's own files (games sent from the phone, carts,
worlds) ask for persistent storage when one is added, so the browser doesn't
clear them to make room.

Most engines keep their saves in Emscripten's IDBFS. A write there deletes
every stored file that isn't in the engine's memory, so a game that went on
after a failed read, or that saved while the read was under way, lost them
all. Those games read their saves through `loadSaves` (or, when the engine
does it by itself, `guardSaves`) in `apps/_shared/gamepage.js`: a failed read
is tried once more, and if that fails too, nothing is written that time.

## Link previews and search

Every app has its own page at `/app/<id>`: the hub with that app open, whose
head names the app (title, description, canonical link, Open Graph and X
card tags, and JSON-LD), so a link posted on X, Facebook, Discord or in a
message shows the app with its own picture, and search engines list each app
on its own. The home page has the same tags for the site. Vercel makes the
pages at each deploy: `hub/vercel.json` runs `node pages.mjs` as the build
command, which copies `hub/index.html` with the app's tags in place of the
block between the `page meta` markers, and writes `sitemap.xml` (the home
page, the legal pages and every listed app). Both outputs are git-ignored and
always match the `index.html` being deployed; `npm run dev` serves the same
pages on the fly. `hub/robots.txt` points crawlers at the sitemap. An
unlisted app's page has `noindex`.

The preview pictures, 1200x630 JPEGs in `hub/og/`, are drawn in Chrome by
`npm run build:og` from each app's icon, name and tagline (and its featured
screenshot, if it has one) and committed. Rerun it after adding an app or
changing one's name, tagline or icon; the e2e check fails for an app without
its picture. `hub/og/frunk.jpg` is the site's own.

## Phone controller

Any phone becomes a gamepad for the car, with no app to install: tap Phone
controller on the hub, scan the QR code (or open frunk.store/pad and type
the 6-digit code), and the phone shows a controller. Up to four phones, one
player each. It works on every car whose browser has WebRTC, Intel or AMD,
unlike the Tesla app's own controller (Ryzen cars and Tesla Arcade only).

- `hub/pad/` is the phone's page: `pad.js` draws the controls (stick or
  D-pad layout; the car suggests one per app) and `link.js` holds the
  connection. With the phone's rotation locked, the controller can be drawn on
  its side. Scanning the code again on the same phone moves the controller to
  the new tab, as the same player. A phone that was locked or in another app
  checks its connection the moment it's back, and makes a new one if it's dead.
- `hub/padlink.js` is the car's side, in the hub page, so the connection
  stays up while apps open and close in its frame. It turns each phone into
  a gamepad for the hub's own controller navigation and posts the phones'
  state into the open app. A or Start on a phone closes the sheet, "Add a
  player" in the phone's menu opens it over the running game, and a game that
  plays best with a controller offers a phone when it finds none.
- `apps/_shared/phonepad.js`, loaded first by every app page, makes those
  states real-looking gamepads: `navigator.getGamepads()` lists one per
  phone with the standard layout, and `gamepadconnected` fires, so games
  read them like any controller without changes. A page passes them on to
  its own frames (TIC-80, Billiards). Rumble goes back to the phone. It also
  sorts out real controllers in the car, which lists each one twice: the
  device, and a "Tesla Virtual Gamepad" copy with the standard layout. A
  device that has the standard layout too (as Chrome gives an Xbox
  controller) is left out, or it would be a second player. The layout goes by
  place, so the letters differ: `window.__frunkPad.swapped(pad)` says whether
  A is on button 1 (Nintendo's, 8BitDo's) or on 0 (Xbox, PlayStation, phones),
  from the device's name. Button numbers were measured in the car with an
  8BitDo Zero 2 only.
- `apps/api/pad.js` only passes each phone's WebRTC offer and the car's
  answer along, through Redis lists; the buttons then go straight from phone
  to car over a data channel (18 bytes per change, no resends, out of order
  dropped). The car looks for new phones only while the sheet is open and a
  minute after. For an hour after a phone it knows went away it looks for that
  one, and lets no other in. The server holds each look open until a message
  comes (`wait`), so neither side waits for the other's next look.
- Each side sends its addresses once it has the ones that matter (its public
  one and the relay's), not when all of gathering is done, and only two of
  Cloudflare's relay addresses are used: more make connecting slower.
- A car and a phone both on mobile data usually can't reach each other
  directly, so production needs a TURN relay: set `CF_TURN_KEY_ID` and
  `CF_TURN_KEY_API_TOKEN` (Cloudflare Realtime TURN; 1,000 GB a month free)
  or `TURN_URLS`, `TURN_USERNAME` and `TURN_CREDENTIAL` on the frunk-apps
  project. Without one, only some networks connect.
- The car saves a summary of each phone's session (car and phone browsers,
  how they connected, how long each step took, round trip times, lost
  messages, apps used).
  `npm run pad:reports` lists the latest from production, to read a car test.
- `npm run test:pad` checks the whole round trip in Chrome with a car page
  and phone pages, Freedoom included.

## Post to X

A button at the end of the hub's Recent row shows a code; the phone that scans
it gets `/post/`, with a post saying which app is open in the car and the
app's preview image. The person signs in on X's page, allows it, and the post
goes out. Nobody types an X password on the car's screen.

- `hub/xpost.js` is the button and the code, `hub/post/` the phone's page, and
  `apps/api/x.js` makes the words, does the OAuth 2.0 sign-in (PKCE, with the
  client's secret) and posts. The sign-in is handed back to X in the same
  call, and nothing about the person is stored.
- X charges this site per post: $0.015, or $0.20 with a link in the words
  (December 2026). So the address is in the picture only. `X_POSTS_PER_DAY`
  (25 unless set) caps a day's posts. Past it, or without keys, the phone
  opens X with the words filled in instead, with a link, which is free.
- Production needs `X_CLIENT_ID` and `X_CLIENT_SECRET` on the Vercel project
  `frunk-apps`, from an app at https://console.x.com of the type "Web App",
  with the callback address `https://frunk-apps.vercel.app/api/x`.
- Locally, `npm run dev` runs a pretend X (`tools/x-stub.mjs`), which the e2e
  check uses.

## Memberships

Most apps are free. Twenty-five come with a monthly plan, Basic ($10) or Full
($25, everything), or with Full for as long as a wallet holds $100 of
$FRUNK. `apps/_shared/plans.js` has the plans, their prices and apps; the hub's
`catalog.json` has a matching `"tier"` on each for its chip, and an e2e check
compares them. To lock an app, add it to both and have its script
`await memberGate('<id>')` (`apps/_shared/members.js`) before it starts; an
app whose script isn't a module loads it through `apps/_shared/gated.js`. Check
first that everything the app ships may be charged for.

- **The car** shows a QR code on a locked app's screen. The phone that scans
  it gets `/join/`, where it pays, signs a message with a wallet, or types a
  member code. The car then gets a pass, kept in its localStorage and checked
  at most every 10 minutes as an app opens. It works offline for two weeks,
  and a membership that ends locks the next app opened, never a running one.
  `/member/` is the car's own page, opened from the hub.
- **There are no accounts.** A member is a Stripe subscription or a wallet
  address, with up to 5 phones and 5 screens. A paying member gets a member
  code for signing in on another phone; it's on the Stripe subscription too.
- **Paying** is Stripe Checkout with Managed Payments, where Stripe is the
  seller and handles sales tax. `apps/api/members.js` starts it and
  `apps/api/stripe.js` takes Stripe's webhooks. Both ask Stripe for the
  subscription again rather than trusting an event. Cancelling, cards and
  changing plans happen in Stripe's customer portal.
- **Holding** asks a Solana node for the wallet's balance and DexScreener for
  the price. $100 of tokens (10% less is let in, as prices move) is needed to
  come in; after that the number of tokens counts, so a falling price locks
  nobody out.
- It locks the pages, not the files: the engines and games stay public static
  files, as most of their licenses ask for the source anyway.

Locally, `npm run dev` runs a pretend Stripe (`tools/stripe-stub.mjs`) and
made-up wallets, so `npm run test:members` and the e2e checks need no
accounts. To try the real services, copy `.env.example` to `.env.local`, put a
Stripe **test** key in it and run `npm run stripe:setup`, which makes the
products, prices and portal settings and prints the last line to add. Test
payments take the card 4242 4242 4242 4242. `FRUNK_FAKE=1 npm run dev` ignores its
Stripe and Solana lines. The car's links are also printed by the dev server.

Production needs, on the Vercel project `frunk-apps`: `STRIPE_SECRET_KEY`,
`STRIPE_WEBHOOK_SECRET` (an endpoint at `/api/stripe` for
`checkout.session.completed`, `checkout.session.async_payment_succeeded`,
`customer.subscription.updated` and `customer.subscription.deleted`),
`STRIPE_PORTAL_CONFIG`, `SOLANA_RPC_URL` and, for Pit Stop, `GEOAPIFY_KEY`.
`npm run stripe:setup -- --live` asks for the live key, checks the account,
makes all of this in Stripe and sets everything but `SOLANA_RPC_URL` on Vercel.

## Sample apps

- `apps/breakout`: WebGL2 game with touch, keyboard, and gamepad input.
- `apps/fractal`: Mandelbrot explorer in hand-written WebAssembly
  (`fractal.wat`, f64x2 SIMD). It renders on a pool of workers that share one
  memory, and falls back to the main thread when the page is not isolated.
- `apps/probe`: browser capability probe and benchmark.
- `apps/sleep`, `apps/fireplace`, `apps/stars`: Camp Mode apps (Sleep Sounds,
  Campfire, Star Map). Sounds come from `apps/_shared/ambient.js`, which
  generates everything with Web Audio. Star data is built by
  `node tools/build-stars.mjs` from d3-celestial (BSD-3-Clause), and the
  planet and Moon math in `apps/_shared/astro.js` was checked against JPL
  Horizons to within about 0.1°.
- `apps/weather` and `apps/api/forecast.js`: MET Norway forecast (with rain
  chances, gusts and the time zone from the National Weather Service in the
  US), shaped in `apps/_shared/forecast.js`, plus a "Tonight's sky" card
  (sunset, darkness, Moon, stargazing rating, aurora chance from the NOAA Kp
  forecast). Needs a connection; the last forecast is cached.
- `apps/satellites`: visible passes of the ISS, Tiangong, Hubble, new
  Starlink trains and about 150 bright satellites, from CelesTrak orbit data
  (cached, refreshed at most every 8 hours). SGP4 comes from satellite.js
  (MIT), bundled into `apps/satellites/satellite.js` by
  `node tools/build-satellite.mjs`. Pass times matched Skyfield to within
  about 10 seconds.
- `apps/skyevents`: Sky Events. Moon phases, named and super full moons,
  lunar eclipses, meteor shower peaks rated for the viewer's latitude and
  moonlight, planet oppositions, elongations and pairings, equinoxes and
  solstices, all computed in `apps/skyevents/events.js`. Solar eclipses come
  from NASA's table (Espenak) through 2035. Checked against Skyfield and
  NASA: phases within 3 minutes, seasons within 6, lunar eclipse times within
  about a minute and umbral magnitudes within 0.02.
- `apps/nearby`: What's Around Me. Wikipedia articles near the car (geosearch
  API, up to 20 km), on a north-up map and a list, with an in-app reader.
  Article text is shown as plain text only. The last 15 articles read are
  cached for offline use.
- `apps/pitstop` and `apps/api/places.js`: Pit Stop. Restrooms, coffee,
  food, shops and parks within walking distance (up to 2 km), from
  OpenStreetMap (ODbL), with open-now status from `opening_hours`
  (`apps/pitstop/hours.js` reads the common forms and shows anything else as
  written) and a QR code for walking directions on a phone. The function
  asks Private.coffee's Overpass server, whose terms allow commercial projects
  (overpass-api.de's don't), and Geoapify's Places API as a backup when
  `GEOAPIFY_KEY` is set (its free plan allows them too). The app snaps
  the location to a 0.005° grid and the function rejects anything else, so
  Vercel's CDN caches each spot for a day. Uncached queries are limited to 40
  per IP per hour and 3000 a day overall. The last 6 spots are kept on the
  device for offline use.
- `apps/audiobooks`: Audiobooks. LibriVox's public-domain recordings, streamed
  from the Internet Archive, with resume, speed and a sleep timer that fades
  out and rewinds a minute. Its API sends no CORS headers, so
  `npm run build:audiobooks` turns the catalog into `shelf.json` (what the
  library opens with) and `more.json` (the rest, loaded for a search or Show
  more). Rerun it now and then to pick up new books; it keeps LibriVox's answer
  in `tools/.audiobooks-build` for a week. The hub allows no adult content, so
  the build leaves out LibriVox's Erotica genre and a short list of titles;
  searching only looks through these files, so they can't come back. Opening a
  book asks the Archive for its chapters, and the audio element needs
  `crossorigin="anonymous"` to play under COEP. The Archive's cover images
  have no CORS headers, so covers are drawn as cloth bindings instead, one
  cloth per genre. A lost connection keeps the place and keeps retrying.
- `apps/beach` and `apps/api/beach.js`: Beach Conditions. A side view of a beach
  with each number on the thing it measures: water temperature in the sea, which
  also sets the sea's color, and tide on the sand. Wave height and tide are to
  scale with the person, and waves roll in at the measured period, with the buoy
  riding them on CSS animations alone. Readings come from NDBC's `latest_obs.txt`
  and station list, which send no CORS headers. The function gives every car the
  same whole list, so one URL stays on the CDN for ten minutes and a car's
  location never reaches it; NDBC asks for retrievals to be kept low. Each number
  comes from the closest station that has it, with a buoy preferred over a harbor
  gauge up to 40 km further. Tides (NOAA, `tides.json` from
  `node tools/build-beach-tides.mjs`) and beach alerts (National Weather Service)
  are called directly and only for US waters. Wave heights come from offshore
  sensors, and the app says so. Not a safety service: its words describe the
  water, never whether it's safe. See `apps/beach/NOTICE`.
- `apps/under`: What's Under Me. The rock beneath the car as a drill core you
  scroll down through time, each segment in its map color with the pattern
  geologic maps use for that rock. The top comes from Macrostrat's map for that
  exact spot (worldwide). The layers below come from its regional columns,
  mostly North America, and the app says they aren't all right underfoot;
  anything younger than the bedrock here is left out, since it can't be under
  it. Each layer gets plain-language text from `geology.js`. Fossils come from
  the Paleobiology Database, within 40 km or else 120 km, and dinosaurs need a
  separate query because their class varies. GPlates says where the plates had
  the spot at that age, using the paleomagnetic MERDITH2021 model; MULLER2022
  is in a mantle frame and gave wrong latitudes for this (Grand Canyon near the
  South Pole at 769 million years). The Map tab loads Macrostrat's vector tiles on the
  MapLibre copy in `apps/planes`. Every service allows browsers, so there's no
  function. Coordinates are rounded to 3 decimals, and the last 3 spots are
  kept on the device.
- `apps/postcard`: Road Trip Postcard. Draws a vintage card of where the car is:
  a large-letter "Greetings from" with a bright map inside the letters, or a
  park poster whose ridges are the real skyline to the north (elevation from
  the Terrain Tiles on AWS Open Data). Both are drawn by `card.js`, so the car and the phone make the
  same picture. The QR code holds the card's details in its #fragment, which
  never reaches a server, and `view.html` draws the full-size PNG on the phone.
  So nothing is stored, and there's no function. Coordinates in the link are
  rounded to 2 decimals (about 1 km), and the card names a town, never a spot.
  The map is rendered once off screen with MapLibre from `apps/planes`, copied
  to a plain canvas, and removed to give the GPU its memory back. Town names
  come from `apps/_shared/town.js`, which finds the nearest town in the
  browser from lists of the world's towns (`apps/_shared/towns/`, GeoNames, CC
  BY 4.0, made by `npm run build:towns`).
- `apps/planes` and `apps/api/planes.js`: Planes Overhead, a live flight
  radar. The base map is MapLibre GL JS with a reduced OpenFreeMap style
  (`map-style.js`) that leaves out buildings and small roads, so it costs the
  GPU little. Planes are drawn on a separate canvas above the map, so moving
  them never redraws it, and only the closest get air-traffic-control-style
  labels. Positions come from adsb.lol (ODbL) every 12 seconds, or every 30
  once nobody has touched the screen for 10 minutes, and are carried forward
  along each plane's heading in between. adsb.lol sends no CORS headers, so
  the function asks on the app's behalf. The app snaps its location to a grid
  that depends on the circle size (30, 60, 120 or 250 nautical miles) and the
  function rejects anything else, so Vercel's CDN shares each answer for a few
  seconds however many cars are watching. Each server instance also stops at
  120 adsb.lol queries a minute. adsb.fi has more detail per plane but its
  terms allow only personal, non-commercial use, so it isn't used. Tapping a
  plane asks adsbdb directly for its route and full type. Flight number
  records go out of date, so a route is shown only when the plane is near the
  line between its two airports. The labels are in B612, the typeface Airbus
  commissioned for cockpit displays. See `apps/planes/NOTICE`.
- `apps/flock`: Flock Camera Map, the license plate readers (ALPRs) around the
  car, Flock Safety's and other makers', with a cone for the way each one
  points. The locations are OpenStreetMap's (ODbL), mapped by volunteers, most
  of them through DeFlock, whose map publishes them once a day as one 40 MB file
  for the US and a small one for Canada. `npm run build:flock` downloads them
  and cuts them into 2 degree squares in `apps/flock/data`, plus one file with
  counts for the zoomed-out map. The app loads by the square, so the site never
  gets the car's exact location. Rerun the build and deploy now and then, as the
  app shows the data's date and has no live source: DeFlock's server refuses
  Vercel (HTTP 403). While the browser shares the location, the map and the
  count follow the car until it's dragged. How far a camera can read isn't in
  the data, so the cones show direction only. The public Overpass servers
  weren't used: the main one doesn't allow commercial sites and Private.coffee's
  had no database when this was built. The map library is the copy in
  `apps/planes`. See `apps/flock/NOTICE`.
- `apps/policetech`: Police Tech Near You, the surveillance technology that US
  police agencies are on record as using, in twelve kinds. The records are the
  Atlas of Surveillance's, by EFF and the University of Nevada, Reno (CC BY
  4.0). `npm run build:policetech` downloads them, groups them by agency, puts
  each agency at its town's center (GeoNames, CC BY 4.0) and writes
  `apps/policetech/data`: one index with every agency, one file per state with
  the records' text and sources, and the Census Bureau's county shapes (from the
  npm package us-atlas). Rerun it with `-- fresh` and deploy now and then, as the
  app shows the data's date and has no live source. The panel counts agencies
  based within 10 miles (16 km), plus the county's and the state's wherever
  their offices are; the county is worked out in the browser. The records are
  not a full inventory, so an empty tile says "none on record", never "not
  used". Sources open on a phone through a QR code, as the hub's frame can't
  open other sites. See `apps/policetech/NOTICE`.
- `apps/tickettowns`: Ticket Towns, how much of the money each US town raises
  itself (taxes, charges and fines, not aid) comes from fines. The amounts are
  the Census Bureau's survey of state and local government finances (public
  domain): the full 2022 census and the smaller 2023 and 2024 surveys.
  `npm run build:tickettowns` downloads them, keeps each town's newest answer
  and writes `apps/tickettowns/data`. Amounts the Bureau estimated are left
  out, and so are answers that look incomplete: spending over 1.5 times all
  revenue, under $25 a resident besides fines, or a high share with no spending
  on police or courts. The tool lists those that lean on fines, so check them
  after a new year is added (`YEARS`). A ticket town got 10% or more of its own
  money, and at least $50,000, from fines. The Bureau asks that its cautions go
  with the data: keep them in the panel and in `apps/tickettowns/NOTICE`. The
  state finder comes from `apps/policetech`, the map library from
  `apps/planes`.
- Distances in Pit Stop, What's Around Me, Planes Overhead, Flock Camera Map, Police Tech Near You, Ticket Towns and Sky Events,
  and Weather's wind (mph or km/h), come in miles or kilometres
  (`apps/_shared/units.js`). The mi/km button next to Here in Pit Stop, What's
  Around Me, Planes Overhead, Flock Camera Map, Police Tech Near You and Ticket Towns switches them for all eight apps; Weather's °F/°C button
  sets only temperature and rain. Until it's tapped, browsers set to US or
  UK English get miles.
- `apps/speedtest`: Speed Test. Download, upload, ping, jitter and ping under
  load, measured against Cloudflare's public speed test servers
  (speed.cloudflare.com). Each direction runs for a fixed time on several
  connections and reports the average after a 2 second warm-up. Data use is
  capped at about 350 MB per test. The last 30 results are kept on the device.
- `apps/mydata`: My Data. Lists what each app keeps on this origin
  (localStorage, IndexedDB from `indexedDB.databases()`, the service worker's
  Cache Storage) with sizes, sorted into saves, the player's own files from the
  phone and re-downloadable data. `map.js` says whose each key, database and
  record is (read from each app's code; emscripten IDBFS databases are named
  after their mount path, and the shared `/save` database is split by folder).
  Big databases are sized from the first 16 MB and their keys. Clear can drop
  only the downloads and keep saves. Back up saves packs saves only into a
  gzipped JSON file (`backup.js`), encrypts it in pieces and offers it through
  `apps/api/transfer.js` (`op=offer`, phone `op=fetch` and `op=fetched`); the
  car shows a code for `mydata/phone.html`, which decrypts it and saves the
  file. Restore takes the file back through `/send/?app=mydata` and asks first.
- `apps/tic80`: Tiny Games. TIC-80 1.3.1's official web players (MIT), one
  per cart language, and nine freely licensed games (MIT or GPL-3, listed
  with their sources in the app), all built by `node tools/build-tic80.mjs`
  (needs gcc and Chrome; outputs are not committed). Games kept as text
  projects are turned into carts with TIC-80's own prj2cart, compiled
  without the script engines (`tools/tic80/prj2cart-langs.c`); its output
  matched TIC-80's prebuilt demo carts byte for byte. Covers are the cart's
  saved screen, or the game's screen a few seconds in. `cart.js` reads a
  cart's language, title and cover; `play.html` runs one game in a frame
  of its own, serves added carts from IndexedDB, shows the player only
  standard-layout controllers (the car doubles each one), and turns the
  player's CRT effect off unless the app's setting asks for it, by writing
  its options file into the player's own IndexedDB before it starts. Carts
  come from the phone (`/send/?app=tic80`) or a USB drive.
- `apps/brain` and `apps/api/brain.js`: Brain Test ("Can your Tesla brain?").
  A 20-second benchmark: a mixed JavaScript kernel on one core and on every
  core (`worker.js`), then a ray-marched brain drawn at a fixed 480x270 as
  many times as the GPU can (`gpu.js`). Points and leaderboard groups come
  from `score.js`, which the server uses too. A car is told apart by its
  graphics chip (Intel HD Graphics 505 in MCU2, AMD in MCU3) and only counts
  as a Tesla once its owner picks a model. The server keeps a histogram per
  group in Redis, shows each group's median and returns the result's
  percentile; results are kept a year for the share page
  (`share.html`), which a QR code opens on the phone. It draws a score card
  for the share sheet, to save, or with a post on X. The point constants in
  `score.js` are estimates until a car has run the test; changing them
  needs a `VERSION` bump, which starts the board over.
- `apps/retro`: Retro Console. NES games run on jsnes 2.1.0 (Apache-2.0,
  `nes.js`), in a worker (`nes-worker.js`) that draws through an
  OffscreenCanvas and sends sound straight to an AudioWorklet, so the
  page's main thread stays free (about 5 ms of it a second on a desktop,
  down from 90); Game Boy, Game Boy Color and Game Boy Advance games run on mGBA
  2.5.1 compiled to WebAssembly (MPL-2.0, `gba.js`, threaded, so it needs the
  COOP/COEP headers); both are vendored unmodified. Master System, Game
  Gear and SG-1000 games run on Gearsystem 3.9.22 (GPL-3.0-or-later,
  unmodified) compiled to WebAssembly by `npm run build:sms`
  (`tools/build-gearsystem.mjs` with `tools/gearsystem/web.cpp`, in Docker;
  the output in `apps/retro/sms/` is committed, with its source as
  `gearsystem-web-src.tar.gz`). Atari Lynx games run the same way on
  Gearlynx 1.2.36 (GPL-3.0-or-later), built by `npm run build:lynx`
  (`tools/build-gearlynx.mjs` with `tools/gearlynx/web.cpp` and
  `tools/gearlynx/gearlynx-web.patch`; output and source in
  `apps/retro/lynx/`). The Lynx starts every cartridge from Atari's
  512-byte boot ROM, which isn't free to ship, so `web.cpp` loads a
  stand-in of its own: each routine is a write to the unused Mikey register
  $FD97, which the patch hands to C code that selects cartridge blocks and
  decrypts and runs the cartridge's loader, modeled on Handy's high-level
  boot ROM (K. Wilkins, zlib). The free Lynx games are TreeJumper (GPL-3,
  the cartridge from its repo) and Town Patrol (MIT code, 0x72's CC0 art),
  which `npm run build:townpatrol` compiles from source with cc65 and
  sprpck. PC Engine / TurboGrafx-16 HuCard games run
  the same way on Geargrafx 1.8.4 (GPL-3.0-or-later, unmodified), built by
  `npm run build:pce` (`tools/build-geargrafx.mjs` with
  `tools/geargrafx/web.cpp`; output and source in `apps/retro/pce/`, with
  the bundled libraries' licenses in `THIRD-PARTY.txt`); CD games are left
  out, as they need Hudson's System Card. Mega Drive / Genesis cartridges
  run on clownmdemu's emulation core
  (AGPL-3.0-or-later, unmodified, commit 88ef45a6), built by `npm run
  build:md` (`tools/build-clownmdemu.mjs` with `tools/clownmdemu/web.c`,
  which turns the core's palette-index lines into RGBA and mixes its FM and
  PSG sound into one 44100 Hz stream; output and source in
  `apps/retro/md/`). Genesis Plus GX and PicoDrive were ruled out: their
  licenses forbid use in a commercial activity, which frunk.store (referral
  link, token) could count as. clownmdemu has no EEPROM saves and no bank switching (so nothing over
  4 MB), and leaves out the Mega CD here. All four run in workers
  (`sms-worker.js`, `lynx-worker.js`, `pce-worker.js`, `md-worker.js`, sharing
  `gear-worker.js`) the way jsnes runs in its own (the page side is
  `worker-core.js`). A Nintendo 64 core (n64js, patched for speed) ran at
  about a sixth of full speed in two car tests (2026-10-22), was switched
  off, and was removed on 2026-11-21 (the last version with it, its build
  script, patches and test cartridge is commit 2ef0ce9); N64 games added
  before then stay stored but aren't listed. Gearsystem takes about 0.5 ms a frame on a desktop
  (2.2 ms with the CPU slowed 4.5x), Gearlynx 1.4 ms, Geargrafx 1.5 ms (6.7 ms slowed),
  clownmdemu 1.4 ms (7.7 ms slowed). The console is picked from the file's
  header (Sega's 8-bit consoles' and the PC Engine's by name, .sms, .gg, .sg
  or .pce, since SG-1000 games and HuCards carry no header; the "TMR SEGA"
  header settles Master System against Game Gear; Mega Drive games need
  "SEGA" at 0x100 and a .md, .gen, .bin or .smd name, and .smd copier dumps
  are unscrambled; Lynx games by their "LYNX" or homebrew "BS93" header, or
  a .lyx name for bare cartridges), and zipped games are unzipped in the browser
  (`apps/_shared/roms.js`). Every game keeps its battery save and a
  resume snapshot in IndexedDB (mGBA's files for Game Boy, databases "nes",
  "sms", "lynx", "pce" and "md" for the worker cores; a PC Engine game's battery save is
  its 2 KB of backup RAM, and a Mega Drive snapshot is about 1.1 MB, as the
  core's state includes the Mega CD's memory),
  so it picks up where it left off; Reset starts over and keeps the battery
  save. Snapshots are taken on pause, when the page is hidden, and when the
  hub closes the app: the hub posts `{ frunk: 'close' }` to apps that
  announced `{ frunk: 'save-on-close' }`, and waits up to a second for
  `{ frunk: 'closed' }`. The worker cores also take one with every change to
  a battery save: a game starts from its snapshot, and an older one would
  undo that save. With a controller in use, the on-screen buttons
  hide and the game gets their room. mGBA's per-frame callback is not used: it makes the emulator thread
  wait for the page's main thread on every frame, which dropped frames when
  the CPU was slowed to car speed. mGBA resamples sound on the main thread,
  so its AudioContext runs at the consoles' own 32768 Hz (a third less work
  than 48000) with a 2048-sample buffer (62 ms; the default 21 ms crackled
  in the car). When the browser can't refresh the
  screen about 60 times a second for 3 seconds (often the case in the car),
  steady mode draws every other refresh (the NES worker measures its own
  refreshes, which keep going when the main thread is slow), so frame rates stop bouncing; games
  keep full speed; a screen that refreshes 36 times a second or less gets every
  frame. Tapping the frame rate shows the refresh rate and whether
  steady mode is on. SNES support (LakeSnes) was removed on 2026-10-15
  because it ran at about 15 fps in the car; it is in git history (commit
  3dfae87). Ships only homebrew games whose licenses allow redistribution
  (Attack on Voxelburg by John Tsiombikas, Thwaite and Concentration Room by
  Damian Yerrick, GPL; Libbet and the Magic Floor by Damian Yerrick, zlib;
  Tobu Tobu Girl Deluxe by Tangram Games, MIT and CC BY 4.0; Waternet by
  Willems Davy and Sub Rescue by Haroldo de Oliveira Pinheiro, MIT; Cheril
  Perils Classic by the Mojon Twins, LGPL-3; Blox by David Shadoff, MIT), with their
  source next to them; see `apps/retro/NOTICE`.
  Players add games they own with "Get games from phone" (or from files on a
  computer); those are stored in the screen's IndexedDB only. A one-time
  confirmation asks players to load only games they legally own. Never add
  commercial ROMs to this repo or the site.
- `apps/doom`: Freedoom. The Doom engine Crispy Doom 7.2 (GPL-2.0-or-later)
  compiled to WebAssembly by `npm run build:doom` (`tools/build-doom.mjs`:
  the crispy-doom-7.2 tag plus `tools/doom/crispy-web.patch`, Emscripten
  4.0.10 in Docker; the patched source ships next to the engine in
  `apps/doom/engine/`). The same script fetches Freedoom 0.13.0 (BSD-3-Clause),
  checks the release's SHA-256 and gzips both IWADs (29 MB to about 10 MB;
  they're not in git, so run it before deploying `apps`);
  the page downloads one the first time it's played, unpacks it with
  `DecompressionStream` and keeps it in IndexedDB. Players add Doom IWADs
  they own (doom.wad, doom2.wad, tnt.wad, plutonia.wad...) from their phone
  or from files; add-ons (PWADs) aren't supported yet. The patch makes the
  game loop run on `requestAnimationFrame`, calls the one-argument monster
  actions with one argument (WebAssembly traps on Doom's mismatched
  function-pointer calls, which crashed the first demo), and adds `web_*`
  calls for the page: one gamepad state per frame (controllers and the
  on-screen stick and buttons are merged in `doom.js`; the car's two copies
  of each controller are handled as in Retro Console), autosave to slot 77,
  settings, frame count and game state. Settings and saves live in the
  engine's `/doom` folder, kept in IndexedDB (IDBFS), with a save folder per
  WAD; leaving the app (hidden page or the hub's close handshake), or the
  game's own Quit, saves the game, and Continue loads it with
  `-loadgame 77`. Defaults: classic
  320x200 at 4:3, frames interpolated on every refresh, always run, sound
  at 44100 Hz in 46 ms slices. Measured with the CPU slowed 4.5x: drawing a
  frame takes about 3 ms (6 ms at Crispy's 640x400), and the OPL music synth
  is the biggest cost, about 100 ms per second. The engine can't restart
  within a page, so leaving a game reloads the page. Not yet tried in the
  car.
- `apps/heretic`: Blasphemer. Crispy Heretic, the Heretic engine from the
  same Crispy Doom source, built by the same `npm run build:doom` with the
  same patch and the same `web_*` calls (Heretic's actions all take three
  arguments, so it needs no call fix), into `apps/heretic/engine/`. The
  script also fetches Blasphemer 0.1.8 (BSD-3-Clause, a free IWAD for the
  Heretic engine with five episodes and MIDI music), checks it and gzips it
  (20 MB to 7.7 MB, not in git). `heretic.js` is `doom.js` made over for
  Heretic: an inventory (‹ Item › on screen; left trigger, or Select held
  with L, R or the fire button, on a controller), fly buttons that show only
  while the Wings of Wrath are on (`web_state` +16), Heretic's 42-line status
  bar, `/heretic` saves with the autosave in slot 47 (last slot of the last
  save page; the patch lets `-loadgame` take any slot). Players add Heretic
  IWADs they own (heretic.wad, heretic1.wad), told apart from Doom ones by
  the BARBACK lump. For both engines the patch also opens Heretic's menu
  from the title with Fire or Use (as any key does in Doom), holds pad
  states back while a menu's `joywait` runs, and makes buttons act once per
  press in menus, so a tap no longer races through several menus. Measured
  with the CPU slowed 4.5x: 60 fps and about 220 ms of script per second.
  Not yet tried in the car.
- `apps/quake`: LibreQuake. The Quake engine Chocolate Quake 2.1.0 (GPL-3.0,
  a faithful port of Quake 1.09's software renderer) compiled to WebAssembly
  by `npm run build:quake` (`tools/build-quake.mjs`: the
  chocolate-quake-2.1.0 tag plus `tools/quake/chocolate-web.patch`, whose
  `web/build.sh` builds it with Emscripten 4.0.10 in Docker; the patched
  source ships next to the engine in `apps/quake/engine/`). The same script
  fetches LibreQuake 0.09-beta's lite release (art BSD-3-Clause, game code
  GPL-2.0; checked against its SHA-256), gzips its two paks (50 MB to about
  25 MB) and copies its music, licenses and the game code's QuakeC source
  to `apps/quake/librequake/`; the paks and music aren't in git, so run it
  before deploying `apps`. The page downloads the paks the first time and
  keeps them in IndexedDB (database `quake`), writes them to the engine's
  memory file system and starts the start map (`+map start`), or the
  autosave (`+load auto`) for Continue. Players add Quake files they own
  from their phone or from files: PAK0.PAK and PAK1.PAK, the mission packs'
  PAK0.PAK (Scourge of Armagon, `-hipnotic`; Dissolution of Eternity,
  `-rogue`) and trackNN.ogg music, told apart by what's in them
  (`quakePath` in `apps/_shared/roms.js`). The patch makes Quake run one
  frame per refresh; takes the page's controls through `web_pad` (walk,
  step, turn, look, fire, jump, weapons), `web_look` (a dragged finger, in
  degrees) and `web_key` (menus); saves from the page (`web_autosave`, as
  "auto"); hands music to the page (it plays the .ogg files, so the
  browser decodes them away from the game); leaves out sockets and
  full-screen modes, and doesn't take the mouse until the page asks (on a
  computer, clicking the game locks the pointer for mouse look). It also
  builds with `-fwrapv -fno-strict-aliasing -mno-nontrapping-fptoint` and a
  4 MB stack: with Emscripten's 64 KB default the edge renderer's span
  buffer overran it and the first frames hung or crashed. And it fixes an
  upstream bug that LibreQuake's long episode texts set off: saving copied
  strings into a 256-byte buffer. Saves and config.cfg (first written with
  always-run and the usual screen size) are copied from the game folder
  to IndexedDB when they change, every 10 seconds and on leaving; the game
  is saved as "auto" when the page is hidden, when the hub's close
  handshake asks (synchronously, like Freedoom), when the player leaves
  with Games and when the game's menu opens, since it can't be once the game
  is quitting. On the screen: a stick to walk, a finger anywhere else (or on
  FIRE) to turn and look, FIRE, JUMP and weapon buttons, and an arrows pad
  with OK and Back in menus; a button held while the game switches to or
  from a menu does nothing more until it's let go. Controllers as in
  Freedoom (the car's two copies of each, D-pad-only pads turn with left
  and right; in menus the button marked A picks and B goes back, wherever
  they are). 320x240 by default, or 640x480 with Sharp graphics. Measured
  with the CPU slowed 4.5x: 60 fps either way, with 110 to 200 ms of script
  a second at 320x240 and 340 to 500 at 640x480 (the start map, then a busy
  demo; drawing spans is most of it).
  Mission packs and players' own paks are untested beyond the file checks
  (no copies here). Not yet tried in the car.
- `apps/duke3d`: Duke Nukem 3D. EDuke32 (Duke Nukem 3D's code under the
  GPL-2.0, Ken Silverman's Build engine under his BUILD license, which
  allows free distribution only) compiled to WebAssembly by
  `npm run build:duke3d` (`tools/build-duke3d.mjs`: a pinned upstream
  commit plus `tools/duke3d/eduke32-web.patch`, whose `web/build.sh` builds
  it with Emscripten 4.0.10 in Docker; the patched source ships next to the
  engine in `apps/duke3d/engine/`, with BUILDLIC.TXT). The same script
  fetches the shareware Episode One (3dduke13SW.zip, checked against its
  MD5 and SHA-256) to `apps/duke3d/shareware/`, kept exactly as released,
  as its license asks; the engine and the zip aren't in git, so run it
  before deploying `apps`. The page downloads the zip the first time,
  takes DUKE3D.GRP and DUKE.RTS out of it (the zip holds a
  self-extracting zip; `zipEntries` in `apps/_shared/roms.js` allows for
  the program in front) and keeps them in IndexedDB (database `duke3d`).
  Players add DUKE3D.GRP from a full copy they own (told apart from the
  shareware by its second episode, `dukePath`; a copy that broke off is
  turned down) and DUKE.RTS. The game's
  own loops run inside `main()`; with JSPI they wait for the page at the
  end of each frame (`Module.webFrame`, resolved once per refresh by the
  page's input loop) and every 50 ms in loops that don't draw
  (`source/build/src/webhost.cpp`). The page's controls go in through
  `web_pad` (game functions held, plus forward, sideways, turn and look
  axes), `web_look` (a dragged finger, as the mouse) and `web_key` (SDL
  key events for menus, held a few frames since the game reads key
  states); a button the game clears (the map toggle) stays off until let
  go. Touches on the game make no mouse events, since the game's menus
  take clicks. Continue saves to `continue.esv` (`web_autosave`) when the
  page is hidden, closed or left and when the game's menu opens, and
  `web_load_at_start` loads it straight
  away, skipping the logos. The game draws square pixels at about 270
  lines (or 540 with Sharp graphics) to fill the screen under the bar; the
  patch lets windows go below EDuke32's 640x400 minimum. Settings go in
  eduke32.cfg (window, the parental lock) and autoexec.cfg (always run,
  mouse look). Sound is mixed on the main thread (SDL's ScriptProcessorNode)
  in 2048-sample slices into an AudioContext made at the game's 48 kHz:
  EDuke32's 512 (11 ms) stalled about twice a second with the CPU slowed
  4.5x, and the sound broke up. Measured with the CPU slowed 4.5x: 60 fps,
  about 230 ms of main-thread work a second at 384x270 and 310 at 772x540.
  Not yet tried in the car.
- `apps/wolf3d`, `apps/keen1`, `apps/keen4`, `apps/duke2`, `apps/cosmo`,
  `apps/hocus`, `apps/rott` and `apps/blake`: Wolfenstein 3D, Commander Keen 1 and 4, Duke Nukem II, Cosmo's Cosmic
  Adventure, Hocus Pocus, Rise of the Triad and Blake Stone, the shareware
  episodes in DOSBox (each game after the first two is one file in
  `tools/dos/games/`). All use one engine build: em-dosbox
  (DOSBox SVN r4305 ported to Emscripten, GPL-2.0) at a pinned commit with
  `tools/dos/em-dosbox-web.patch`, built by `npm run build:dos`
  (`tools/build-dos.mjs`) with Autotools and Emscripten 4.0.10 in Docker
  (`tools/dos/Dockerfile`); a copy of the engine and its source tarball goes
  in each app's `engine/`. The patch links with JSPI in place of Asyncify,
  yields to the page through a MessageChannel (a timer's 4 ms clamp halved
  the speed) and targets 90% of the CPU, drops the splash screen and
  DOSBox's hotkeys, and adds `web_key`, `web_frames`, `web_cycles` and
  `web_mouse_x/y`. em-dosbox's function-array CPU cores are configured off:
  in WebAssembly they ran at half speed. The games share one page script,
  `apps/_shared/dosgame.js`: the data blocks (all fetched before the
  game starts, kept in IndexedDB, database named after the app), DOSBox
  with the game's folder as C: and an overlay drive on `/save/<id>` (IDBFS)
  for what the game writes, keys through `web_key` held at least two
  DOSBox frames (100 to 200 ms while the picture stands still),
  a controller whose buttons each hold one or more keys
  (`pad` in the app's script; the left stick and D-pad are the arrows), the
  on-screen buttons (`data-key`), the car's
  keyboard through a hidden field, and `?run=OTHER.EXE` to run a game's
  setup program instead. A real keyboard goes straight to SDL, which
  listens on the window, so the page doesn't inject it twice (a key down
  twice reads as two presses). The same script fetches the shareware zips
  from the Internet Archive's copy of Apogee's FTP server
  (ftp.3drealms.com/share/, saved 2015-11-30; the server is gone) and
  checks their SHA-256, unpacks them unchanged, keeps the zip in each app's
  `data/` and the license text in the app's folder, and packs the game's
  folder with `tools/supertux/pack.mjs`; engine, data and licenses aren't
  in git, so run the build before deploying `apps`.
  - Wolfenstein 3D (`1wolf14.zip`, v1.4, 1.4 MB, 1993): id Software's,
    published by Apogee; its VENDOR.DOC encourages everyone to copy and
    pass it around without charging, all files unmodified. The zip's
    W3DSW14.SHR is Apogee's installer archive: a 58-byte header, then
    168-byte entries (name, compressed size at 0x88, DOS date and time)
    each followed by a PKWARE implode stream, unpacked by
    `tools/dos/apogee.mjs` with `tools/dos/blast.mjs`. The
    game finds the Sound Blaster itself (DOSBox's BLASTER variable), so
    nothing is seeded; CONFIG.WL1 and the saves go to the overlay. The
    bottom button holds Ctrl then Enter (the game's menus read the last
    key pressed, so Enter must come second); the top button cycles the
    weapons with 1 to 4; the right stick strafes (Alt with an arrow); Select
    and the on-screen Yes press Y, for the game's questions. The
    menus take the first letter as a hotkey (N for New Game). Measured
    with the CPU slowed 4.5x: 70 fps turning at about 12,500 cycles. Not
    yet tried in the car.
  - Commander Keen 1 (`1keen.zip`, v1.31, 0.2 MB, 1990): id Software's,
    licensed for distribution by Apogee; its VENDOR.DOC encourages copying
    without charging, all files unmodified, and asks that advertising says
    "Apogee" (so the hub's tagline does, in every language). The zip's
    CK1SW131.SHR is the same installer archive as Wolfenstein 3D's. Its only
    sound is the PC speaker (`pcSpeaker: true`). The game's speed is
    the same at any CPU setting, so it runs at a fixed 5,000 cycles rather
    than `max`: with the CPU slowed 4.5x, about 20 fps either way, at 237 ms/s
    of task time against 930. Controllers and on-screen buttons have no number keys, so
    Select and Save 1 press T, F5, 1, Y, Y in turn: at the quit question that's
    the title, on the map it saves in place 1, at Continue Game it loads it,
    and each key does nothing where it isn't wanted. The bottom button holds
    Ctrl then Enter (jump, or OK in the menu).
  - Commander Keen 4 (`4keen.zip`, v1.4, 0.7 MB, 1991): Secret of the
    Oracle, the shareware episode of id Software's Goodbye, Galaxy!,
    licensed for distribution by Apogee; its VENDOR.DOC has the same terms
    as Keen 1's, word for word. CK4SW14.SHR is the usual installer archive.
    The game finds AdLib music and sound itself. It holds its 35 fps cap at
    any setting, so it runs at a fixed 6,000 cycles: with the CPU slowed
    4.5x, about 360 ms/s of task time against 830 at `max`. The page starts
    it as `KEEN4E.EXE /NOMOUSE`, as taps moved DOSBox's mouse and with it
    the menu cursor. Select and the on-screen Save 1 save in place 1 through
    the game's own menu (F3, then S, Enter, 1 and so on), waiting until the
    menu is drawn.
  - Cosmo's Cosmic Adventure (`1cosmo.zip`, v1.2, 0.6 MB, 1992): Apogee's
    own, with the same VENDOR.DOC terms as Keen 1, so the tagline says
    "Apogee". COSSW12.SHR is the usual installer archive. AdLib music plus
    PC speaker effects (`pcSpeaker: true`). Below about 7,000 cycles the
    menus stop taking keys, so it runs at a fixed 10,000: with the CPU
    slowed 4.5x, 605 ms/s against 970 at `max`, at the same game speed. Pad
    buttons press the game's letters and numbers, each harmless where it
    isn't wanted: A is B+Ctrl, X is Y+Enter, Select saves (F1 S 1 Enter), Y
    loads (R 1 Enter). The keys go 900 ms apart, and the function starts
    only on a new press.
  - Hocus Pocus (`1hp11.zip`, v1.1, 0.9 MB, 1994): Moonlite Software's,
    published by Apogee; its VENDOR.DOC has Keen 1's terms (copy freely
    without charge, files unmodified, "Apogee" in all advertising).
    HPSW11.SHR is a self-extracting zip. The game won't start without
    HOCUS.SAV (settings, nine save places and high scores in one file), so
    the page seeds the one its own SETUP.EXE wrote with a Sound Blaster. Its
    menus read typed characters and Ctrl+Enter isn't Enter, so the bottom
    button presses Y, Backspace, Enter, then Ctrl (Yes, an empty save name,
    OK, jump), and Select is F2. It draws about 18 fps at any CPU speed, so
    it runs at 8,000 cycles: with the CPU slowed 4.5x, 17.6 fps at about 520
    ms/s of task time against 970 at max.
  - Rise of the Triad (`1rott13.zip`, v1.3, 3.7 MB, 1995): Apogee's own; its
    VENDOR.DOC has Keen 1's terms. ROTTSW13.SHR is a self-extracting zip
    that unzip reads. The game won't start without SOUND.ROT, so the page
    seeds it (Sound Blaster at 220h, as SETUP.EXE wrote it) along with a
    CONFIG.ROT at low detail, with the mouse off and the weapon swap moved
    from Enter to Q, so the bottom button can be Ctrl and Enter. With the
    CPU slowed 4.5x: 27 fps turning at low detail, 18 at medium or high.
    Select quicksaves (F6). Start holds Esc for only 30 ms: any longer brings
    up the quit question over the menu.
  - Blake Stone: Aliens of Gold (`1bs30.zip`, v3.0, 1.5 MB, 1993–94): JAM
    Productions' game on the Wolfenstein 3D engine with textured floors and
    ceilings, licensed to Apogee. Its VENDOR.DOC terms match Keen 1's, so
    the tagline says "Apogee" in every language. The zip's `BSSW30.SHR` is a
    self-extracting zip, not Apogee's installer archive, so `unzip` reads
    it. With the CPU slowed 4.5x, `max` cycles (about 15k) gives 27–32 fps
    at full load; 12,000 gives 21–27.
  - Duke Nukem II (`4duke.zip`, v1.0, 1.1 MB, 1993): Apogee's own; its
    VENDOR.DOC has Keen 1's terms word for word. DN2SW10.SHR is a self-
    extracting zip that unzip reads. It runs at `max` (about 18,000 cycles
    with the CPU slowed 4.5x, 16.7 to 17.2 fps, the game's own rate being
    17.5). The bottom button presses Space, not Enter, because an Enter
    still held when the save-name prompt opens saves an empty name. Select
    and the on-screen Save 1 save in slot 1 as "duke" while playing, reading
    the save menu's arrow from the picture to reach slot 1; the left
    shoulder and Load 1 restore it. The game writes save names (NUKEM2.-NM)
    only when quit from its own menu, so before DOSBox starts the page names
    any unnamed save "duke".
- `apps/openttd`: OpenTTD 15.3 (GPL-2.0), compiled to WebAssembly by
  `npm run build:openttd` (`tools/build-openttd.mjs`: the 15.3 tag plus
  `tools/openttd/openttd-web.patch`, built with upstream's own Emscripten
  Docker image from `os/emscripten`; the patched source ships next to the
  engine in `apps/openttd/engine/`). The same script fetches the free base
  sets from cdn.openttd.org, checked against their SHA-256: OpenGFX 8.0
  (GPL-2.0), OpenSFX 1.0.3 (CC BY-SA 3.0) and OpenMSX 0.4.2 (GPL-2.0), each
  tar gzipped to `apps/openttd/data/` (15 MB in all) with its readme,
  license and source. The engine's wasm and data file, its source tarball
  and the sets aren't in git, so run it before deploying `apps`. The page
  downloads the sets the first time and keeps them in IndexedDB (database
  `openttd`; one that can't be read is downloaded again),
  unpacks them to `/baseset/` in the engine's memory, and starts
  OpenTTD's own title screen, or `-g autosave/exit.sav` for Continue. The
  game's folder (`/home/web_user/.openttd`: settings, saves, online content)
  is Emscripten's IDBFS, copied to IndexedDB whenever the game saves
  something; the first openttd.cfg turns on saving on exit and, on touch
  screens, 150% interface size, dragging the map with the left button,
  tooltips on the right button and the game's own on-screen keyboard
  (private.cfg turns off the survey question; this build can't send it
  anyway). The patch builds an ES module the page starts itself
  (`createOpenTTD`, `callMain`) and adds `web_*` calls: `web_mouse` (SDL
  mouse events from the page), `web_scroll` (moves the main view),
  `web_modifiers` (the page's Ctrl button), `web_resize`, `web_autosave`
  (`DoExitSave`), `web_state`, `web_view` and `web_frames` for the page and
  checks; and a `web` music driver that hands each song's MIDI file to the
  page, where `midi.js` plays it with Web Audio oscillators and noise (a
  sound per General MIDI family, not a sound font). Touch is read by the
  page over the canvas: a tap clicks when the finger lifts, a finger that
  moves drags (the map, or a building tool's line), a long press holds the
  right button (tooltips), and two fingers move the map (or scroll the list
  under them) and pinch to zoom. The game is drawn at one game pixel per
  CSS pixel. The game is saved when the page is hidden, when the hub's close
  handshake asks and with Quit. Online Content works over OpenTTD's
  WebSocket proxy. Measured with the CPU slowed 4.5x: 60 fps, about 180 ms of
  main-thread work a second in a new game and 270 while dragging the map,
  with sound and music on. Not yet tried in the car.
- `apps/fheroes2`: fheroes2 1.1.17 (GPL-2.0-or-later), the open-source
  engine for Heroes of Might and Magic II. `npm run
  build:fheroes2` (`tools/build-fheroes2.mjs`) compiles it unmodified with
  its own `Makefile.emscripten` (SDL2, Asyncify, IDBFS) in Docker
  (`tools/fheroes2/Dockerfile`: emsdk 4.0.10 plus gettext) to
  `apps/fheroes2/engine/` (10 MB wasm, 12 MB data package with the engine's
  own files, and the source as `fheroes2-1.1.17-src.tar.gz`); none of it is
  in git, so run it before deploying `apps`. The game's files aren't free,
  so players bring their own from the phone (`?app=fheroes2`) or the file
  picker: HEROES2.AGG (needed), HEROES2X.AGG (The Price of Loyalty), maps
  (.mp2, .mx2) and music, sorted by `heroesPath` in `apps/_shared/roms.js`
  (an AGG that broke off is turned down) and kept in IndexedDB (database
  `fheroes2`). The free demo (h2demo.zip)
  lets anyone share it but not sell it, so it isn't offered here; archive.org
  sends no CORS headers, so the car couldn't fetch it there anyway. The
  build has no module wrapper: the page sets a global `Module` (canvas,
  `locateFile` for the data package, a `preRun` that writes the game's files
  to `/h2`, mounts IDBFS at `/fheroes2` as `HOME`, and writes a first
  fheroes2.cfg with the intro off and an autosave at the start of each
  turn) and adds the script. fheroes2 handles touch itself (one finger is
  the left button, a second finger the right one) and syncs IDBFS whenever
  it writes a file; the page syncs again when hidden, on the hub's close
  handshake and on Quit, and goes back to the library when the game's own
  Quit leaves the canvas at 0×0. The canvas gets whole CSS pixels: in a
  cross-origin frame at a 1.53 pixel ratio its box came out fractional and
  SDL missed every tap. Measured with the CPU slowed 4.5x: about 100 ms of
  main-thread work a second on the adventure map and 150 during the
  computer's turn. The e2e check needs the demo's HEROES2.AGG and
  BROKENA.MP2 in `roms/h2demo/` (not in git) and skips without them. Not yet
  tried in the car.
- `apps/openarena`: OpenArena. The Quake III engine ioquake3 (GPL-2.0-or-later)
  compiled to WebAssembly by `npm run build:openarena`
  (`tools/build-openarena.mjs`: a fixed ioq3 commit plus
  `tools/openarena/ioq3-web.patch`, built with ioq3's own Emscripten CMake
  support in Docker, emsdk 4.0.10 with a newer CMake from
  `tools/openarena/Dockerfile`; the patched source ships next to the engine
  in `apps/openarena/engine/`). The same script fetches OpenArena 0.8.8
  (GPL-2.0-or-later, checked against its SHA-256, 425 MB) and
  `tools/openarena/pack.mjs` repacks it into `apps/openarena/data/`: a
  54 MB `oa-core.pk3` (menus, weapons, items, effects, sounds, the game
  code's qvms and six player models, with `scripts/bots.txt` cut down to
  their ten bots) and one `oa-map-<map>.pk3` of 1 to 6 MB for each of ten
  free-for-all arenas. Which files a map or model needs is worked out the
  way the engine looks them up (bsp shader and fog lumps, md3 surfaces,
  skins, shader stages, entity sounds, models and music, and paths in the
  qvms and the engine); each arena was checked against the full game, with
  the same warnings (OpenArena's own missing files). The "mature" player
  models and the mission pack are left out. It also writes `maps.json`
  (titles, sizes, hashes), the level shots (TGA turned into PNG by
  `tools/openarena/tga.mjs`), the license and credits files, and the game
  code's source (Debian's `openarena_0.8.8+dfsg.orig.tar.xz`, checked
  against its SHA-256). None of the data, the wasm or the source tarball is
  in git, so run it before deploying `apps`. The page downloads the core
  and the chosen arena the first time and keeps them in IndexedDB
  (database `openarena`; a new hash downloads again), writes them to
  `/baseoa` in the engine's memory, and starts `+map <arena>` with
  `+addbot` for 1 to 4 bots at the chosen skill. Everything else goes in an
  `autoexec.cfg` the page writes, because the engine's command line holds
  only 1024 characters: free for all to 15 frags or 10 minutes (then the
  arena starts over), the newer renderer's effects off (HDR, post-process,
  SSAO, sun shadows, normal and specular maps), sound through SDL at
  44.1 kHz with the page's AudioContext (made in the tap; any later tap
  resumes it if the browser held it back, and the Sound button says so), and voice chat and its microphone
  capture off (the browser would ask for the microphone). The patch adds
  `web_move` (walk, step, turn and look rates), `web_look` (a dragged
  finger, in degrees), `web_cmd` (`+attack`, `weapnext`...), `web_key`,
  `web_mouse`, `web_pointer` (puts the menus' pointer where a finger is; it
  calls the menus directly, because the engine adds queued mouse moves
  together), `web_state` and `web_writeconfig`; keeps SDL's keyboard to the
  canvas; and builds the SSAO, depth blur and sun shadow shaders only when
  those effects are on: in Chrome on ANGLE's Vulkan backend the GPU process
  crashed right after linking them (on SwiftShader it still crashes at
  random points, so check it with a real GPU). The game's q3config.cfg is
  copied to IndexedDB when the page is hidden, when the hub's close
  handshake asks and on leaving; leaving the arena from the game's menu
  goes back to the list. On the screen: a stick, a finger anywhere else (or
  on FIRE) to turn and look, FIRE, JUMP, ZOOM and weapon buttons, and taps
  on the game's own menus; controllers as in LibreQuake. Drawn at CSS
  pixels, or every device pixel with Sharp graphics. Measured with the CPU
  slowed 4.5x: 60 fps with 3 bots and about 235 ms of script a second
  (the bots' game code runs in the qvm interpreter: 5 bots took 550, so the
  page offers up to 4), starting in about 8 seconds. Not yet tried in the
  car.
- `apps/arcade`: Arcade. MAME 0.289 (GPL-2.0-or-later) compiled to
  WebAssembly by `npm run build:mame` (`tools/build-mame.mjs`: tag
  mame0289 at a fixed commit plus `tools/mame/mame-web.patch`, MAME's own
  Emscripten build in Docker `emscripten/emsdk:6.0.11`, because MAME's
  SDL3 front end needs Emscripten's SDL3_ttf port; about 4 minutes; 39 MB of
  wasm, 6.6 MB gzipped) with only the 11 drivers of the 20 games in
  `apps/arcade/games.js`: the ones mamedev.org gives away for free,
  non-commercial use. Their terms let only mamedev.org distribute them, so
  none is hosted here: the phone page (`/send/?app=arcade`) links each
  game's page on mamedev.org, the player downloads the zip there and sends
  it, and the car keeps it in IndexedDB (`arcade`, store `roms`) under
  MAME's set name (a phone's "robby (1).zip", "robby 2.zip" or
  "robby-1.zip" becomes `robby`). Left out:
  the Video Klein poker machines (gambling, with a casino button panel)
  and two clone sets whose parents mamedev.org doesn't offer. MAME runs
  with `-video accel` (its default OpenGL renderer calls functions WebGL
  doesn't have), `-nothrottle` (MAME's own throttle spun the main thread at
  100%; the page's frames pace it) and `-joystickprovider none`: the page
  reads the touch pad, buttons and controllers (the car's duplicate pads
  filtered) and sends MAME's default keys (arrows, Ctrl, Alt, Space, Shift,
  5 coin, 1 start, A/Z for Star Fire's lever). The patch steps each frame
  by real time instead of a fixed 1/60 s, saves NVRAM and settings on the
  web (MAME's exit path never runs there) and adds `web_save()`, which the
  page calls on Games, when hidden and on the hub's close handshake; they
  live in IDBFS at `/mame`. The build also packs every file the compiler
  read (from the build's dependency files) plus the build scripts into
  `engine/mame-0.289-web-src.tar.xz` (9 MB) for the GPL. All 20 games
  start; FAX and Top Gunner show their own power-on self-tests first.
  Measured with the CPU slowed 4.5x: 250-390 ms/s of main-thread work.
  The engine isn't in git, so run the build before deploying `apps`. Not
  yet tried in the car.
- `apps/neverputt`: Neverputt, 3D minigolf from the Neverball project (GPL-2.0-or-later),
  compiled to WebAssembly by `npm run build:neverputt`
  (`tools/build-neverputt.mjs`: a pinned commit's tarball, `tools/neverputt/neverputt-web.patch`,
  emcc in Docker from `tools/neverputt/Dockerfile`, emsdk 4.0.10 with gl4es, which turns the game's
  OpenGL calls into WebGL 1; about 2 minutes on first build, 2.4 MB of wasm). The project's own `mapc`
  compiles the nine courses (170 holes), and they go with the textures, sounds and
  music into one 26 MB zip preloaded at `/data`, so there are no separate downloads;
  the project's package downloader is compiled out. Neverball's level sets, its extra
  balls (the Octocat one rests on GitHub's permission to that project) and the
  Chinese and Korean font are left out. One course picture is resized to 256 by 256,
  since WebGL 1 can't mipmap other sizes and it showed as a black tile.
  The game's main loop runs on the browser's animation frames. The page makes
  `navigator.getGamepads` show SDL only standard pads when there are any (the car
  lists each controller twice), with the D-pad and the device's own axes
  counted as the left stick, because the game has no other way to read direction.
  On a touch screen `requestPointerLock` does nothing. Picture: Fast (the default) draws one pixel per CSS
  pixel, Sharp uses them all. Settings are in IDBFS at `/neverball`. `audio.js`
  is the upstream page's sound code under the same license. Measured with the CPU slowed 4.5x
  and a software GPU: about 30 ms/s of script. See `apps/neverputt/NOTICE`.
- `apps/neverball`: Neverball, the same project's tilt-the-floor marble game (GPL-2.0-or-later),
  compiled to WebAssembly by `npm run build:neverball` (`tools/build-neverball.mjs`: the same pinned
  commit and Docker image as Neverputt, with `tools/neverball/neverball-web.patch`). All eight level sets
  and the balls go in one 54 MB zip preloaded at `/data`, with Neverputt's courses, the Octocat ball (it
  rests on GitHub's permission to that project) and the Chinese and Korean font left out. The page
  works like Neverputt's, with its own copy of the upstream `audio.js`, except for two things. The
  game writes each replay a few bytes at a time as it plays, so `/neverball` (IDBFS) isn't mounted with
  `autoPersist`, which would write to IndexedDB all through a level; the page syncs it every 5 s, when
  hidden and at the hub's close handshake. And the player's name defaults to Player, so a first game
  doesn't start with spelling one on a D-pad. Measured with the CPU slowed 4.5x and a software GPU:
  100 to 200 ms/s of script, depending on the level, and 37 fps. See `apps/neverball/NOTICE`.
- `apps/roguerogue`: Rogue Rogue by KesieV (MIT; its music is CC0), plain JavaScript,
  built by `npm run build:roguerogue` (`tools/build-roguerogue.mjs`: a pinned commit and
  `tools/roguerogue/roguerogue-web.patch`, joined into `game/rogue.js`). The CRT effect is
  removed, since upstream's `js/crt.js` is adapted from a repo with no license, and the
  build fails if it comes back. Music stays compressed until played. See `apps/roguerogue/NOTICE`.
- `apps/critter`: Critical Mass (Critter) by Frank Becker (GPL-2.0-or-later), compiled to
  WebAssembly by `npm run build:critter` (`tools/build-critter.mjs`, emsdk 4.0.10 in Docker
  from `tools/critter/Dockerfile`, `tools/critter/critter-web.patch`). Upstream's soundtrack
  carries no license, so a CC0 track replaces it. See `apps/critter/NOTICE`.
- `apps/rocks`: Rocks'n'Diamonds by Holger Schemel (code GPL-2.0-or-later), compiled to
  WebAssembly by `npm run build:rocks` (`tools/build-rocks.mjs`, upstream's Emscripten Makefile
  target in Docker from `tools/rocks/Dockerfile`, `tools/rocks/rocks-web.patch`). Network play
  and the score server are compiled out. The build leaves out the classic level sets, the
  third-party music and other games' tile sheets, and ships 60 tutorial levels. Upstream states
  no separate license for the game data. See `apps/rocks/NOTICE`.
- `apps/sopwith`: SDL Sopwith (GPL-2.0-or-later; the original 1984 game by David L. Clark was
  released under the GPL), compiled to WebAssembly by `npm run build:sopwith`
  (`tools/build-sopwith.mjs`, emsdk 4.0.10 in Docker from `tools/sopwith/Dockerfile`,
  `tools/sopwith/sopwith-web.patch`). The game's graphics and sounds are in its code, so there is
  no data file. The patch switches off the game's own touch strip and adds `web_*` calls; the page
  draws touch buttons beside the picture and reads controllers itself. See `apps/sopwith/NOTICE`.
- `apps/billiards`: Billiards by tailuge (GPL-3.0; TypeScript and three.js), built by
  `npm run build:billiards` (`tools/build-billiards.mjs`: a pinned commit and
  `tools/billiards/billiards-web.patch`, bundled by esbuild with the library versions upstream's
  yarn.lock pins, from `tools/billiards/deps/`). Everything online is patched out (lobby,
  presence and usage pings, match-result uploads, link shortener, high-score links; `frunk.css`
  hides the one for a break's score), and the
  game-over Menu button opens the app's own game list in place. The sounds are made by
  `tools/billiards/sounds.mjs`, since upstream's don't say where they came from. The start page
  picks the game and the computer opponent; `frunk.js` adds a Games button to the game's menu, a
  wake lock and a controller (it presses the game's keys). The build ships the patched source as
  a tarball for the GPL. See `apps/billiards/NOTICE`.
- `apps/supertux`: SuperTux 0.7.0 (GPL-3.0-or-later), compiled to
  WebAssembly by `npm run build:supertux` (`tools/build-supertux.mjs`: the
  release's source tarball checked against its SHA-256, plus
  `tools/supertux/supertux-web.patch`, CMake in Docker from
  `tools/supertux/Dockerfile`, emsdk 4.0.10 with the game's Emscripten ports
  built into the image; PhysicsFS 3.2.0, {fmt} 11.2.0 and GLM 1.0.1 are
  built from their release tarballs first; about 50 s; 6.5 MB of wasm, 2 MB
  gzipped). Built with the phone menus (no level editor) and without
  networking; the patch drops the Add-ons, Manage Assets and Donate entries.
  The data is 326 MB, more than the car's tab can hold (it dies at about
  500 MB), so `tools/supertux/pack.mjs` packs every file into one stream of
  1 MB blocks (`data/<version>/<n>.bin`, gzipped where that saves a tenth:
  287 MB stored) with `data/index.json` listing the files and sizes. The
  page mounts every file at `/data` with its size and no contents, and
  wraps the engine's `fd_read` import in `WebAssembly.Suspending` (JSPI): a
  read whose blocks aren't in memory suspends the game's wasm stack while
  they come from IndexedDB (`supertux`, every block ever fetched) or the
  network, and 48 blocks stay in memory. That needs the whole game on one
  suspendable stack, so the patch runs the main loop inside `main()` and
  waits for each animation frame through an `EM_ASYNC_JS` import
  (`Module.nextFrame`) instead of `emscripten_set_main_loop`, and the build
  uses WebAssembly exceptions (Emscripten's JavaScript exceptions put JS
  frames on the stack, which JSPI can't suspend). Calls from the page into
  the game (resizing, saving the options) don't wait. `tools/supertux/boot.txt`
  lists the files the game reads in the browser (`?trace=1`,
  `window.supertuxTrace()`), in order: `[start]` (to the title screen,
  25 MB, downloaded six blocks at a time before the game runs) and
  `[next]` (the intro, the first world map and its first level, 15 MB,
  downloaded two at a time in the background); they go first in the
  stream, so a fresh start reaches the first level without waiting on a read.
  From 6 to 31 December the title screen is a Christmas one, whose files
  aren't in that list: the page adds their blocks to the first download
  (`CHRISTMAS` in `supertux.js`). Rerun a trace when the data changes. Saves
  and options live in IDBFS at `/home/web_user/.local/share/supertux2` (synced
  at most every 2 s, and when the page is hidden or the hub's close handshake
  asks). The page filters the car's duplicate controllers (phones pass) like the Half-Life
  port does, and tells the game to show its own touch controls on touch
  screens (`?touch=1`/`?touch=0` overrides). "Download everything" fills
  IndexedDB for offline play; "Remove" empties it. The data blocks get an
  immutable cache header and the service worker skips them. Measured with the
  CPU slowed 4.5x: 60 fps in the first level, about 550 ms/s of main-thread
  work (the title screen about 740). The engine and data aren't in git, so run
  it before deploying `apps`. Not yet tried in the car.
- `apps/blocks`: Block Builder. ClassiCube 1.3.8 (BSD-3-Clause), a
  clean-room Minecraft Classic compatible game, compiled to WebAssembly by
  `npm run build:blocks` (`tools/build-blocks.mjs`: a fixed ClassiCube
  commit plus `tools/blocks/classicube-web.patch`, its own `make web` in
  Docker, emsdk 4.0.10; 0.5 MB of wasm). The game ships no art of its own
  that's free to use, so `tools/blocks/pack.mjs` makes a texture pack from
  Mineclonia's textures (based on the Pixel Perfection packs, CC BY-SA 4.0,
  at a fixed Mineclonia commit): the block tiles laid out in ClassiCube's
  terrain atlas (grass and leaves tinted, missing wool colours tinted from
  white wool), the water, lava, fire and magma animations, the hotbar and
  the player; it draws the buttons, crosshair, clouds and touch stick
  itself, and `tools/blocks/font.mjs` draws the font from Monocraft (OFL,
  checked against its SHA-256) by reading its TrueType outlines, whose
  squares are its pixels. Dig and step sounds are Mineclonia's (CC BY,
  CC BY-SA, CC0), copied under the names the game asks for; the page makes
  the game's `window.AUDIO` itself in the tap that starts a world and
  decodes them all then, because the game skips a sound the first time it
  asks for it (that's when it downloads it). The wasm, the
  texture pack and the sounds aren't in git, so run it before deploying
  `apps`. The game keeps its options and worlds in its own IndexedDB
  database (`/classicube`, store `FILE_DATA`, keys like
  `/classicube/maps/World 1.cw`); the page lists and deletes the worlds
  there and starts the game with a world's path, or with `Module.newWorld`
  (size, height, flat) for a new one. The patch adds `web_save()` (saves
  the world as `maps/<name>.cw`; the page saves it every minute, when it's
  hidden, when the hub's close handshake asks and on Worlds, and waits for
  the write by queueing a write transaction behind it) and `web_escape()`
  (the Menu button), and takes the texture pack's and sounds' URLs, the
  touch controls (on screens without a fine pointer) and the canvas scale
  from the page. The game's own touch controls are used: a four-arrow
  stick, jump, Fly and Speed, tap to place and hold to break, and the
  hotbar. It sizes its buttons and text by the canvas scale, so they keep
  their size when the canvas is drawn at CSS pixels (the default) or at
  every device pixel (Sharp). Also patched: a controller the car lists
  twice is read once (standard mapping only), one that went away lets go of
  what it held, more than five no longer stop the game, and in menus the
  button marked A picks and B or Select goes back; no skin downloads in single
  player, no frame rate on screen, and no "unsaved changes" prompt. A
  world made in the game's own menu gets a fresh name from the page when
  it's first saved. Measured with the CPU slowed 4.5x: a small world starts
  in under a second, 60 fps and about 30 to 60 ms of script a second. Not
  yet tried in the car.
- `apps/craft4k`: Craft 4K. Minecraft4k-CPP by TheSunCat
  (GPL-3.0), a C++ remake of Notch's 2010 Minecraft4k that ray-marches a
  512x64x512 block world on the GPU, compiled to WebAssembly by
  `npm run build:craft4k` (`tools/build-craft4k.mjs`: the commit that
  added the license, cfb537a, the last before the code was squeezed into a
  4 KB binary, plus `tools/craft4k/craft4k-web.patch`, emsdk 4.0.10 in
  Docker; 160 KB of wasm). The original needs OpenGL 4.3 compute shaders,
  which WebGL 2 lacks, so `tools/craft4k/web.cpp` replaces its main file
  and draws `res/raytrace.comp` as a fragment shader over a canvas of
  Detail's rows (120, 240 or 480; as many columns as the screen's shape
  needs), which CSS scales up with sharp pixels. The world is an R8UI 3D
  texture read with `texelFetch`, and a changed block is sent to it alone.
  Also added: a step limit (facing mirrors would reflect forever and lose
  the GPU), the pointed-at block's outline, breaking and placing blocks
  (the original never finished them) and the day starting at sunrise. The
  page has a walk stick, Jump, Break and Place (held, they repeat), drag to
  look, and the seven blocks, mirrors among them; a controller and
  keyboard and mouse (pointer lock) work too. The world is made from a
  seed, so only the seed and the changed blocks are saved, with the player
  and the time of day (IndexedDB `craft4k`): 20 seconds after a change,
  when hidden and on the hub's close handshake. Until Detail is picked, it
  steps down by itself after two seconds under 24 fps. The engine's output
  is committed. 60 fps on a desktop GPU; not yet tried in the car.
- `apps/adventure`: Adventure Games. ScummVM 2026.4.0 (GPL-3.0-or-later)
  compiled to WebAssembly by `npm run build:scummvm`
  (`tools/build-scummvm.mjs`: the v2026.4.0 tag plus
  `tools/scummvm/scummvm-web.patch`, Emscripten 4.0.10 in Docker with
  pkg-config added by `tools/scummvm/Dockerfile`, libmad for MP3, libmikmod
  for SLUDGE games' tracker music and libvpx for their WebM movies; each
  library's source tarball goes next to the engine). One
  static build with 25 engines (the free games' plus LucasArts SCUMM and
  Humongous, Sierra AGI and SCI, Revolution, Westwood, Coktel, Adventure
  Soft and others); 31 MB of wasm, about 9 MB compressed. Static rather
  than ScummVM's plugin build: the same speed, but one file the browser
  caches compiled, against side modules compiled on every start. The script
  also copies the engine data (themes, engine tables) to `data/` with the
  `index.json` ScummVM's web file system reads, and fetches twelve free
  games from downloads.scummvm.org, checked against SHA-256, unmodified into
  `games/` (Beneath a Steel Sky and Flight of the Amazon Queen floppy
  versions, Lure of the Temptress, Drascula with its music pack, Sołtys,
  Sfinx, Nippon Safes; each zip carries its license, which allows free
  distribution; the SLUDGE games The Secret of Tremendous Corporation,
  LGPL-3.0 code and CC BY-SA 4.0 art, and Out Of Order, Frasse and the Peas
  of Kejick and Nathan's Second Chance, freeware whose terms allow sharing
  them whole and free; and Mystery House, public domain, typed commands).
  Left out: Mandy (forbids any profit), the SLUDGE games whose packages state
  no terms, God of Thunder, The Griffon Legend, DreamWeb (mature) and the big
  CD versions. The wasm and the games aren't in git, so run it before
  deploying `apps`. The GPL source offer points at ScummVM's tag plus the
  patch (copied next to the engine) and this repo, under GPLv3 section
  6(d); `apps/adventure/NOTICE` has the details. Games are unzipped in the
  browser, kept in IndexedDB (database `adventure`) and written to the
  engine's memory file system before it starts, then ScummVM is run with
  `--path=... --auto-detect`. Players send a game as a .zip of its folder,
  or its files all at once (loose files sent together become one game when
  the phone panel's Done is tapped). ScummVM's settings
  (`apps/adventure/scummvm.ini` is the default: autosave every 2 minutes,
  subtitles, 2048-sample sound buffer, its own joystick handling off) and
  saves live in `/home/web_user`, which ScummVM keeps in IndexedDB itself.
  The patch adds `web_request_save`, `web_saves_done` and `web_last_save`
  (an autosave from the event loop, never over the player's own save in the
  autosave slot), calls `Module.onLauncher` where ScummVM would show its
  launcher (the game ended, or nothing was recognised), reads data files
  next to the page, drops the Web MIDI permission prompt, and works around
  SDL 3.2.4 adding its keyboard listeners again every time ScummVM recreates
  its window (each key arrived six times). Touch is ScummVM's own (tap
  clicks, a second finger right-clicks); the page adds a Right-click mode
  that holds the right button while the finger is down (Lure's action menu
  needs that), Skip (Esc), Menu (Ctrl+F5), Type (a hidden input brings up
  the car's keyboard; what's typed is sent as key events, held across
  frames because ScummVM reads modifiers late), and a controller-driven
  pointer. The page asks for an autosave every minute, when it's hidden and
  when the player leaves with Games; the hub's close handshake is tried as
  well, but it can't be counted on here: the hub's Apps button goes back in
  history, which stops the app frame's timers, and the save runs in
  ScummVM's loop, which needs them (Freedoom saves synchronously, so it
  doesn't mind). Like Freedoom, leaving a game reloads the page. Measured with
  the CPU slowed 4.5x: about 50 ms of script per second during Beneath a
  Steel Sky's intro. Not yet tried in the car.
- `apps/text`: Text Adventures. Zork I, II and III (Infocom; source code
  and story files released by Microsoft under the MIT License in November
  2025, from github.com/historicalsource; the story files are in
  `apps/text/games/`, unmodified, with their licenses) on this site's own
  Z-machine, `apps/text/zmachine.js`. It plays versions 1 to 5, 7 and 8
  (everything but version 6, which has pictures) after the Z-Machine
  Standards Document 1.1, and has no DOM, so it also runs in Node. It was
  checked against CZECH 0.8 (406 of 406 passed), Praxix (all passed) and
  TerpEtude, and Zork I to III matched Frotz word for word apart from
  random events; those test files aren't in this repo. Made for the car's
  touchscreen: a verb button starts a command, tapping a word in the story
  adds it (only words in the game's dictionary; others show a hint), the
  compass and "now" buttons send a command at once, and Go sends what's
  made. A real or on-screen keyboard works too (arrow keys recall earlier
  commands), and "press a key" moments get a row of keys. In versions 1 to
  3 the status line goes in the top bar, and the line that matches the
  room's name is drawn as a heading; later games draw their own status
  line, which is shown in the upper window's fixed-width font. After every
  move the game's state (a snapshot of its memory and stack, taken while it
  waits, so restoring it asks for the move again) and the last 60,000
  characters of the story are kept in IndexedDB (database `text`), so
  leaving loses nothing and Continue picks up there; Undo goes back up to
  50 moves using the same snapshots, in any game, and the game's own SAVE
  and RESTORE use one more slot per game. Players add .z1-.z8 and .zblorb
  files (zipped or not) from their phone or from files. A move takes about
  15 ms with the CPU slowed 4.5x. Not yet tried in the car.
- `apps/ascii`: ASCII Quests. Scott Miller's Kroz games (Apogee,
  1987-1990): Caverns of Kroz II, Dungeons of Kroz II, Return to Kroz,
  Temple of Kroz, The Final Crusade of Kroz, Kingdom of Kroz II and The Lost
  Adventures of Kroz, built from the Turbo Pascal source Apogee released
  under the GPL (version 2 or later) in 2009. Apogee's compiled games are
  freeware with all rights reserved, so they're never used. `npm run
  build:kroz` (`tools/build-kroz.mjs`) fetches the source at a fixed commit
  of github.com/tangentforks/kroz (an unchanged import of Apogee's
  krozfree.zip) and translates each game, unchanged, to
  `apps/ascii/games/<id>.js` with `tools/kroz/pascal.mjs`, this site's own
  translator for the Turbo Pascal 5 the games use (units, include files,
  records, sets, shortstrings, typed files, var parameters, `with`, `goto`,
  and Turbo Pascal's habits: integers wrap to their size, `for` counters
  keep their last value, arrays aren't bounds-checked). It also writes
  `apps/ascii/kroz-src.tar.gz`, the source that goes with the games, and
  `apps/ascii/font.js` from the Linux kernel's 8x16 VGA font (GPL-2.0). The
  output is committed. Each game runs in a worker on `apps/ascii/runtime.js`:
  an 80x25 text screen with Turbo Pascal's Crt behaviour (windows,
  scrolling, blinking), the BIOS keyboard, the PC speaker (an AudioWorklet,
  `speaker.js`) and files for saves and high scores (IndexedDB `ascii`). The
  games pace themselves by CPU speed (the main loop counts to 800 between
  monster moves), so every runtime call costs time on a made-up clock set
  to roughly a PC AT, and the worker sleeps (Atomics.wait on shared memory)
  when that clock runs ahead; Speed scales it. The two questions every game
  asks first (colour or monochrome, slow or fast PC) are answered by the
  runtime. The page draws the screen from shared memory, turns each
  question on screen into answer buttons, takes the name for the high
  scores in a text box, and walks the player one step toward a tap (held
  taps keep walking, repeating at the BIOS's 11 keys a second); keyboard
  and controller work too. Kroz saves the state at the start of the level,
  as it always did. Measured with the CPU slowed 4.5x: 60 fps and about 30
  ms of main-thread work a second. Not yet tried in the car.
- `apps/city`: City Builder. The city simulation of micropolisJS (Graeme
  McCutcheon's JavaScript port of Micropolis, the 1989 city simulator's
  open-source release; GPL-3.0 with additional terms). `npm run build:city`
  (`tools/build-city.mjs`) fetches micropolisJS at a fixed commit, applies
  `tools/city/micropolis-web.patch` and bundles only the simulation, map,
  tools, sprites and map generator with esbuild into
  `apps/city/engine/engine.js` (not minified), next to the tile and sprite
  graphics, upstream's licence files and `micropolisJS-src.tar.gz` (the
  source with the patch). The output is committed. The patch fixes three
  upstream bugs the jQuery front end hid: event listeners were shared by
  every object of a kind, the census read a page element named `budget`,
  and the boat sprite imported a name that doesn't exist; the query tool
  also returns its findings instead of writing into micropolisJS's window.
  The name license for "Micropolis" allows non-commercial use only, so the
  app is called City Builder and names Micropolis only in its credits. The
  page (`city.js`) is its own front end for the car: the whole map is kept
  on one 1920x1600 canvas, redrawn tile by tile where tiles change, and
  drawn to the screen with one scaled `drawImage` plus the sprites; tools
  are picked on the left (under the map on tall screens), zones and
  buildings go where a finger taps, roads, rail, power lines, parks and
  the bulldozer follow a finger (along a 4-connected line, so fast drags
  join up) after 90 ms or 10 px, so a second finger can turn it into a move;
  pinch and the + and − buttons zoom from 0.5x to 4x. Controllers move a
  tile cursor (A builds, held to draw; B looks; shoulders change tool).
  Map shows the city with power, pollution, crime, land value, traffic,
  population and police and fire coverage. Cities (up to eight) are kept in
  localStorage, 40 to 70 KB each, saved every game year, when the page is
  hidden and when the hub's Apps button closes it (`save-on-close`). A
  simulation step takes about 30 µs with the CPU slowed 4.5x, and the page
  holds 60 fps there. Not yet tried in the car.
- `apps/send` and `apps/api/transfer.js`: "Get games from phone", for Retro
  Console, Freedoom, Blasphemer, Adventure Games, Text Adventures and
  LibreQuake (the car side is `apps/_shared/phone.js`; Freedoom adds
  `?app=doom` so the phone page checks for WADs, Blasphemer `?app=heretic`,
  Adventure Games `?app=adventure`, Text Adventures
  `?app=text` for story files, LibreQuake `?app=quake` for paks and music). The car
  opens a session and shows a QR code with the session id and an AES-GCM key
  in the URL fragment, which never reaches the server. The phone page
  encrypts each game before upload; the function relays ciphertext through
  Upstash Redis (Vercel Marketplace, free plan, env `KV_REST_API_URL` and
  `KV_REST_API_TOKEN`) for at most 15 minutes and deletes each piece once the
  car confirms it arrived (`op=confirm` after `op=take`), so a download that
  drops on a weak signal is taken again on the next poll. Games over 2 MB are split into 2 MB pieces on the phone and
  joined on the car. The phone tries each piece up to three times when the
  connection drops or the server has a problem, and the car ignores a piece
  it has already used. Limits: 2 MB per piece, 200 pieces and 80 MB per
  session, rate limits per IP. `npm run dev` serves `/api/*` locally with an in-memory store.
- `apps/chess`: the Lichess daily chess puzzle, playable on the board. Tap a
  piece, then a highlighted square; the opponent's reply is played
  automatically and only the best move is accepted, or any move that mates.
  Next puzzle fetches a random one from Lichess. The last puzzle is cached for
  offline use. Rules come from chess.js (BSD-2-Clause); the piece art is the
  cburnett set (CC BY-SA 3.0).
- `apps/stockfish`: Chess vs Stockfish, full games against Stockfish 19. The
  engine is the unchanged lite single-threaded build of stockfish.js 19.0.1
  (GPL-3.0, 1.8 MB of wasm), which runs in a worker. `npm run build:stockfish`
  (`tools/build-stockfish.mjs`) downloads it, its license and its source to
  `apps/stockfish/engine` and checks their SHA-256; none of them are in git,
  so run it before deploying `apps`. Rules and piece art load from
  `apps/chess`. Eight levels: Stockfish's Skill Level with a limit on depth or
  nodes, so a level plays the same on any computer, and the two weakest also
  play a random move now and then. Every search also has a 4 s time limit. The
  game is saved after every move in localStorage, and a game left on the
  engine's turn carries on when the app opens again.
- `apps/mahjong`: Mahjong against three bots, under Hong Kong rules (13 tiles,
  faan, a minimum of 0, 1 or 3 to win, half spicy points, capped at 13) or
  Taiwan rules (16 tiles, 100 base and 20 per tai, dealer streak bonus, 16 tiles
  left in the wall). `rules.js` holds the scoring and `game.js` the state, a plain
  object saved in localStorage after every action; neither touches the page, so
  `npm run test:mahjong` runs them in node: each table entry, then whole games
  checking that every tile stays accounted for and scores add to zero, then each
  level in a table of the level below. Hong Kong's values follow zh.wikipedia's
  香港麻雀食糊列表, and Taiwan's zh.wikibooks' 台灣麻將, leaving out its declared
  天聽 and 地聽 and adding 字一色 at 16. Sources disagree on some table rules: a
  wall played to its last tile in Hong Kong, the discarder paying in full, and one
  winner per discard are choices made here, and the rules screen lists them.
  `bot.js` sees only what a seat would see: it picks discards by shanten and live
  tiles, builds toward value, and at Hard weighs danger and folds. Tile faces are
  SVG background images, and their Chinese characters are outlines in `glyphs.js`
  (`npm run build:mahjong`, LXGW WenKai TC, OFL), since an image can't use the
  page's fonts and a car may have no Chinese font. The app's own text comes in
  English, Traditional and Simplified Chinese. A catalog entry's `langs` lists the
  languages an app has, and the hub passes the current one as `#lang=`.
- `apps/wagon`: Wagon Trail 1848, a game written for this site: lead a party
  of five by ox wagon from Independence, Missouri, to the Willamette Valley,
  about 1,950 miles over 16 stops (rivers, forts, landmarks), with a fork at
  South Pass (Fort Bridger or the dry Sublette Cutoff) and one at The Dalles
  (the Barlow Road toll or three Columbia rapids to steer through). It isn't a
  copy of any older trail game: the name, rules, numbers, text and pictures are
  its own; the history (mileages, who ran each post in 1848) is from common
  accounts, not checked by a historian. `game.js` holds the rules and state, a
  plain object saved in localStorage after each day, with its own seeded random
  numbers; it doesn't touch the page, so `npm run test:wagon` plays
  thousands of journeys with a sensible player for each trade and start month:
  a merchant leaving in April arrives nearly every time, a farmer loses about
  one traveler, and a July start loses people to the cold. `scene.js` draws the
  land rolling past on a canvas (about 30 frames a second while the wagon moves
  or rain falls), and `hunt.js` is the hunt: a tap shoots at that spot, or a
  controller moves a sight and A shoots; bullets take a moment to arrive, cover
  stops them, and only so much meat can be carried back. Other screens use the
  shared start-screen controller in `apps/_shared/gamepage.js`. Not yet tried
  in the car.
- `apps/solitaire`: Solitaire, written for this site: Klondike (draw 1 or
  draw 3), Spider (1, 2 or 4 suits), FreeCell, Pyramid and TriPeaks. A tap
  sends a card to its best place (a foundation first), or a card or a run can
  be dragged; undo has no limit, Hint marks a useful move, and Finish plays out
  a game that is down to its last easy moves. FreeCell deals are numbered with
  the same generator as the old Windows game, so deal 617 is the same deal
  there and here. Rule choices: TriPeaks counts king and ace as one apart,
  Pyramid allows three passes through the stock, FreeCell never takes a card
  back down from a foundation, and Spider deals a row only when no column is
  empty. Each game is its own module of plain rules with no page code
  (`klondike.js`, `spider.js`, `freecell.js`, `pyramid.js`, `tripeaks.js`),
  `layout.js` works out where every card sits, and the game, its undo list and
  the per-game statistics are saved in localStorage after every move.
  `npm run test:solitaire` checks the rules, the Windows deals, undo and
  resume, plays 300 games per mode by the hint, and checks that every game fits
  the screen at car, large and phone sizes. Not yet tried in the car.
- `apps/cards`: Card Table, written for this site: Hearts, Spades (partners,
  Nil and bags), Euchre (bowers, going alone) and Cribbage (you against one
  bot, with a peg board) against Easy, Normal or Hard bots. The bots only use
  what their seat could know (their own hand, cards played, passes and voids
  shown); Hard samples the unseen hands. Each game has a rules module and a bot
  module with no page code, and every hand is saved after every play, so the
  app reopens mid-trick. `npm run test:cards` checks the rules and scoring
  (including the 29 cribbage hand), plays thousands of bot hands per game, and
  compares the levels: Hard beats Normal and Normal beats Easy in all four
  games. The slowest Hard decision measured 28 ms with Chrome's CPU slowed
  4.5 times. Not yet tried in the car.
- `apps/pinball`: Pinball, written for this site: Night Drive, an original
  pinball table with a neon night-drive look: two flippers, pop bumpers,
  slingshots, a ramp, an orbit, drop targets, a spinner, a saucer, a kickback
  and three-ball multiball with jackpots. All of it is this site's own code:
  no third-party code, table art or sounds. `sound.js` synthesizes every sound
  with WebAudio as it plays (no audio files): short oscillator and noise
  envelopes through one compressor, at most ten at once, panned by the ball's
  position. Tap the left or right side of the screen for that flipper, or use
  a controller. The sound and view settings (`frunk.pinball.prefs`), the high
  score table (`frunk.pinball.scores`) and games played and best score
  (`frunk.pinball.stats`) are kept in localStorage. The table's shape is
  `table.js`, the physics (`physics.js`: fixed 120 Hz ticks cut into
  substeps so a fast ball can't pass through a wall) and the rules
  (`game.js`) are plain modules with no page, so `npm run test:pinball` plays
  them in node: plunger powers, a flipper shot map that must reach the ramp,
  orbit, charger and targets, bot games that must never lose a ball through
  a wall, a search for spots where a ball could rest, and the rules
  (multiball, jackpot, ball save, tilt, extra ball, game over). It held 60
  fps with Chrome's CPU slowed 4.5 times. Full tier. Not yet tried in the
  car.
- `apps/bombarena`: Bomb Arena, written for this site: a top-down party battle
  on a 13x11 grid. Four toy cars drive around a parking lot, drop bombs out of
  their frunks, blow up crates for power-ups (extra bomb, longer blast, speed,
  kick, pierce, shield, and a gremlin that curses whoever takes it), and the
  last car standing wins. After 90 seconds blocks fall from the edges inwards. A knocked-out player drives around the rim and throws
  bombs back in. One to four people play: each phone paired through the phone
  controller, each controller, and the car's screen (touch, or a keyboard) is a
  player, who can join in mid-match by taking over a bot. Phones keep their controller color as their car color, and Easy, Normal or
  Hard bots fill the empty seats. It can be everyone for themselves, the
  players together against the bots, or two against two, in four arenas. All of
  it is this site's own: no third-party code, art or sounds. `sound.js`
  synthesizes every sound and tune with WebAudio in the browser (no audio
  files). Settings (`frunk.bombarena.prefs`) and match counts
  (`frunk.bombarena.stats`) are kept in localStorage. The arenas (`arena.js`),
  the rules (`game.js`) and the bots (`bot.js`) are plain modules with no page
  code, so `npm run test:bombarena` plays bot matches in node. It held 60 fps with
  Chrome's CPU slowed 4.5 times. Full tier. Not
  yet tried in the car.
- `apps/cableclimb`: Cable Climb, written for this site, for playing on a
  livestream: a small car with a flat battery climbs a 260 m mountain of scrap by
  throwing its charging cable. Press where it should go, hold to reel in, drag to
  swing, let go to fly; or aim with a stick and hold a button. Glass refuses the
  cable, rust lets go of it after a second, tires throw the car back, and a miss
  can cost a hundred meters. The Climb has no checkpoints; the other mode tows
  the car back to the last zone's sign. Height, time, falls, the length of a fall
  as it happens and a bar of the whole mountain are large enough to read through
  a phone's camera. The climb is saved every two seconds, mid-fall too
  (`frunk.cableclimb.run.*`), with settings in `frunk.cableclimb.prefs` and
  records in `frunk.cableclimb.stats`. All of it is this site's own code, art and
  sound; `sound.js` synthesizes effects and quiet music in the browser, so a
  stream has no recorded music in it. The physics (`physics.js`: 120 ticks a
  second, a cable that bends round corners), the mountain (`level.js`) and the
  rules (`game.js`) have no page code. `npm run test:cableclimb` climbs it with a
  bot after any change to the mountain, checks that no resting place is a trap,
  and with `PEOPLE=1` plays hour-long climbs as shaky-handed people
  (`tools/climb-bot.mjs`) to show how hard it is. It held 60 fps with Chrome's
  CPU slowed 4.5 times. Free. Not yet tried in the car.
- `apps/flight`: Flight Simulator. YSFLIGHT by Soji Yamakawa (BSD-3-Clause), in
  its browser version ysflight-web (BSD-2-Clause), compiled to WebAssembly by
  `npm run build:flight` (`tools/build-flight.mjs`: pinned commits, the patches
  in `tools/flight`, Emscripten 6.0.0 in Docker; 3.2 MB of wasm and 5.6 MB of
  data). 88 planes, 16 places by day or night, and 16 challenges: dogfights, air
  races, missions, landing practice and an air show. The engine isn't in git, so
  run the build before deploying `apps`.
  The engine loads once and stays: the page starts, pauses and ends each flight
  in it and reads the plane's state (`FrunkFly` and `FrunkState` in
  `ysflight.patch`), so none of the engine's own menus show. The engine sees one
  made-up controller (`Module.frunkPads`) that the touch stick and throttle, real
  controllers, phones and the arrow keys all steer. It squares each axis, so the
  page sends the throttle's square root. `glstate.js` answers the engine's
  questions about WebGL's state from a kept copy: about 1000 `getParameter`
  calls a frame took 80% of the time. Two changes to the flying itself: a
  stronger catapult, as planes fell off the carrier, and a camera close behind
  the plane. Hawaii has no carrier start, since its start position stands across
  the deck. Picture: Fast (the default) draws one pixel per CSS pixel, Sharp uses
  them all. Settings are in localStorage (`flight.*`). `tools/flight/shots.mjs`
  takes the plane cards' pictures. In the car it ran at 20 to 35 fps at 1575x826
  (Fast, 28 December 2026). Basic tier. See `apps/flight/NOTICE`.
- `apps/pokeguess`: Daily Pokémon Guess. Squirdle by Fireblend (Apache
  License 2.0, github.com/Fireblend/squirdle), reworked for the car: guess
  a secret Pokémon in up to 8 tries from hints on its generation, types,
  height and weight. Squirdle's data (1160 Pokémon and forms through Gen 9,
  names in German, French, Japanese and Korean), hint pictures, rules,
  search filters and streak titles are kept; `game.js` and `index.html`
  replace its pages and scripts. The Daily is the same for everyone on a
  local date: day 1 is 29 October 2026, and each day takes the next
  Pokémon of a fixed Mulberry32 shuffle of the 1008 Pokémon in their usual
  form (no Mega, regional or alternate forms), so it needs no server and
  repeats only after 1008 days. Free play picks any entry from the
  generations chosen, with Squirdle's guess counts (5 to 8). Tapping a
  suggestion makes the guess, and the car's keyboard closes so the new row
  shows. Progress, the streak and the chosen name language are kept in
  localStorage (cookies don't stay in the hub's cross-site iframe). The
  result is shared by QR code: `share.html` on the phone gets the squares
  in its #fragment (never the Pokémon) and offers Share, Copy and Post on
  X. A Daily's shared generation square doesn't say higher or lower, as in
  Squirdle. LICENSE and NOTICE (what changed) are in the folder.
- `apps/puzzles`: Logic Puzzles. Simon Tatham's Portable Puzzle Collection
  (MIT), all 40 puzzles, built by `npm run build:puzzles`
  (`tools/build-puzzles.mjs`: a fixed upstream commit plus
  `tools/puzzles/puzzles-web.patch`, compiled with upstream's own CMake
  Emscripten build in Docker, `tools/puzzles/Dockerfile` = emsdk 4.0.10 plus
  Halibut). Each puzzle is its own small `engine/<name>.{js,wasm}` (about
  130 KB of wasm), so only the one being played downloads. The build also
  makes each puzzle's chapter of the manual into `help/<name>.html` and draws
  the icons from upstream's icon saves in Chrome, cropped as upstream crops
  them. The engine, help, icons and `puzzles.json` are gitignored, so run the
  build before deploying `apps`.
  The puzzle runs upstream's web front end, which finds the page's elements
  by id; `puzzles.js` adds the list, touch (tap = left click, long press =
  right click, Right-click swaps them, two-finger tap = middle click), keys
  at the side from the puzzle's own key list, a controller (D-pad = arrow
  keys, A and B select, X undo, Y redo), Help, and the game kept after every
  move as the puzzle's save file in localStorage (`puzzles.<id>.save`), so
  Continue picks up where it was. The patch tells the page after each move,
  adds `web_keys`, `web_key`, `web_cursor` and `web_status`, gives each
  puzzle its own preferences key, and fixes a Guess redraw that left a trail
  behind a dragged peg.
- `apps/terrarium`: Terrarium, by Jason Goldfeder (jasongoldfeder.com). An
  artificial-life aquarium on Canvas 2D whose fish carry genomes, breed and
  evolve. It saves to localStorage and, when reopened, catches up on the time
  it was away. Ported from https://github.com/jasongold/tesla-demo, where it
  lives at `games/terrarium/`; the shared helpers it needs are copied into
  `apps/terrarium/engine/`.
- `apps/_shared/place.js`: the location picker. Star Map, Weather,
  Satellites, Sky Events, What's Around Me, Pit Stop, Planes Overhead, Flock Camera Map, Police Tech Near You and Ticket Towns share
  one saved place (`frunk.place` in localStorage). A place picked as the car's location
  follows the car: when the browser already shares the location, each app
  checks it on start and moves the place once the car is more than 5 km
  away. What's Around Me, Pit Stop, Planes Overhead, Flock Camera Map, Police Tech Near You and Ticket Towns always use the car's
  location when they're allowed to.
- `apps/_shared/placesearch.js`: the picker's search for a town, park, lake or
  mountain. It reads lists on this site (`apps/_shared/placenames/`, GeoNames,
  CC BY 4.0), split by the first two letters of a name, so a search loads one
  file, tells nobody the place, and works offline once done. The lists have
  every town of 500 people or more, smaller ones in the US and Canada, national
  and state parks, and nature with an English Wikipedia article, also under
  their local names, each with its time zone. "moab ut" and "paris texas" work,
  and so does a letter or two wrong. `tools/build-placenames.mjs` makes them.
  The search used to ask Photon's public server, which is meant for very
  occasional searches and was found on 2026-12-25 to refuse pages on
  frunk-apps.vercel.app.
- `apps/_shared/awake.js`: keeps the screen on (Screen Wake Lock) while Sleep
  Sounds plays, while Campfire shows, and on the phone page while it sends
  games. The browser drops the lock when the page is hidden, so it's taken
  again when the page shows.
- `apps/_shared/cards.js`: the playing cards of Solitaire and Card Table. The
  faces are drawn as SVG in the code (two or four suit colors, three backs) and
  installed as CSS background images, so `<i class="card c25">` shows a card at
  any size. Also a seeded shuffle, card names, a soft card sound, and a helper
  that slides cards from where they were.
- `apps/_shared/gamepage.js`: shared by the engine ports. Downloads that resume
  with a byte range after a drop or stall, a plain reason when one fails, the
  safe reading of saves described above, a second tap on Quit for games that
  keep only what the player saved, and a controller on the start screens (D-pad
  or stick moves, a face button or Start presses; on the "I own my games"
  notice Cancel is lit first).
- `apps/_shared/inputswap.js`: the Touch / Controller button on a game's bar.
  It swaps between the on-screen touch controls and a controller; both kinds
  of input keep working either way, the mode only decides what the screen
  shows. Until the player taps it, the app's own guesses switch the mode (a
  controller press hides the touch controls, a touch brings them back). A tap
  pins the mode for that app (`input.<id>` in localStorage), and after that
  only the button changes it, so a stray touch or a nudged stick no longer
  flips it.
- `apps/_shared/padmenu.js`: a controller in the game lists of Retro Console,
  Arcade, Tiny Games, Adventure Games, Logic Puzzles and ASCII Quests. It starts
  only once Chrome reports a controller. Retro Console also keeps a small index
  of the player's games (`retro.index`, and `adventure.index` in Adventure
  Games) so its list doesn't read every game into memory.
- `apps/_shared/phone.js`: asks for a new code by itself when one can't be
  fetched, waiting 5 s up to 60 s, and says to send a game again if a piece
  is lost on the way.

## Commands

```sh
npm install
npm run stripe:setup                    # plans and portal settings in the Stripe account of .env.local's key
npm run test:members                    # the membership API, against FRUNK_FAKE=1 npm run dev
npm run build:towns                     # GeoNames town lists for Postcard; output is committed, rerun only to update it
npm run build:placenames                # GeoNames name lists for the place picker's search (downloads 630 MB); output is committed, rerun only to update it
npm run build:wasm                      # after editing apps/fractal/fractal.wat
npm run build:doom                      # Doom and Heretic engines + Freedoom and Blasphemer (needs Docker); run before deploying apps
npm run build:scummvm                   # ScummVM engine + free adventures (needs Docker); run before deploying apps
npm run build:quake                     # Quake engine + LibreQuake (needs Docker); run before deploying apps
npm run build:openttd                   # OpenTTD engine + its free base sets (needs Docker); run before deploying apps
npm run build:dos                       # DOSBox engine + the Apogee shareware (needs Docker); run before deploying apps
npm run build:flight                    # YSFLIGHT engine + its planes and places (needs Docker); run before deploying apps
npm run build:neverball                 # Neverball engine + its level sets (needs Docker); run before deploying apps
npm run build:fheroes2                  # fheroes2 engine for Heroes II (needs Docker); run before deploying apps
npm run build:openarena                 # Quake III engine + OpenArena (needs Docker); run before deploying apps
npm run build:blocks                    # ClassiCube engine + its textures, font and sounds (needs Docker); run before deploying apps
npm run build:supertux                  # SuperTux engine + its data as streaming blocks (needs Docker); run before deploying apps
npm run build:mame                      # MAME with Arcade's drivers + its source tarball (needs Docker); run before deploying apps
npm run build:craft4k                   # Minecraft4k-CPP for Craft 4K (needs Docker); output is committed, rerun only to update it
npm run build:puzzles                   # Simon Tatham's Puzzles + their help and icons (needs Docker and Chrome); run before deploying apps
npm run build:sms                       # Gearsystem for Retro Console (needs Docker); output is committed, rerun only to update it
npm run build:pce                       # Geargrafx for Retro Console (needs Docker); output is committed, rerun only to update it
npm run build:lynx                      # Gearlynx for Retro Console (needs Docker); output is committed, rerun only to update it
npm run build:townpatrol                # Town Patrol's Lynx cartridge from source (needs Docker); output is committed
npm run build:kroz                      # ASCII Quests' Kroz games from Apogee's GPL source; output is committed
npm run build:md                        # clownmdemu for Retro Console (needs Docker); output is committed, rerun only to update it
npm run build:og                        # link preview pictures in hub/og/ (needs Chrome); output is committed, rerun after adding or renaming an app
npm run dev                             # hub on localhost:5173, apps on 127.0.0.1:5174
npm run test:e2e                        # checks against the dev server
npm run test:pad                        # phone controller round trip, on its own dev server (ports 5273/5274)
npm run pad:reports                     # phone controller session summaries from production (pulls the Redis keys, and deletes them)
node tools/e2e.mjs https://frunk.store  # checks against production

# deploy (each folder is linked to its own Vercel project)
(cd apps && vercel deploy --prod)
(cd hub && vercel deploy --prod)
```

Deploy `apps` before `hub` when a hub change depends on a new app.
