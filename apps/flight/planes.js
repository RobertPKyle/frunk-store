// What the start page offers: the simulator's planes, places and missions,
// under readable names. The ids are the simulator's own (IDENTIFY in its .dat
// files, scenery.lst, the start positions in its .stp files).

// [group, [[id, name], …]]
export const PLANES = [
  ['Light planes', [
    ['CESSNA_172R', 'Cessna 172R'], ['PIPER_ARCHER(WASHIN-AIR_MARKING)', 'Piper Archer'], ['DIAMOND_ECLIPSE', 'Diamond Eclipse'],
    ['MU-2S', 'MU-2S'], ['U-125', 'U-125'], ['U-125A', 'U-125A'], ['T-400', 'T-400'],
  ]],
  ['Airliners and transports', [
    ['B737', 'Boeing 737'], ['B747', 'Boeing 747'], ['B767', 'Boeing 767'], ['B777', 'Boeing 777'], ['AIRBUS300', 'Airbus A300'], ['AIRBUS320', 'Airbus A320'],
    ['CONCORDE', 'Concorde'], ['YS-11', 'YS-11'], ['C-130_HERCULES', 'C-130 Hercules'], ['E-2C_HAWKEYE', 'E-2C Hawkeye'],
  ]],
  ['Jet fighters', [
    ['F-14_TOMCAT', 'F-14 Tomcat'], ['F-15C_EAGLE', 'F-15C Eagle'], ['F-15D_EAGLE', 'F-15D Eagle'], ['F-15J_EAGLE', 'F-15J Eagle'], ['F-15DJ_EAGLE', 'F-15DJ Eagle'],
    ['F-16C_FIGHTINGFALCON', 'F-16C Fighting Falcon'], ['F-18C_HORNET', 'F/A-18C Hornet'], ['F-18E_SUPERHORNET', 'F/A-18E Super Hornet'], ['F-22_RAPTOR', 'F-22 Raptor'],
    ['F-1', 'Mitsubishi F-1'], ['F-2', 'Mitsubishi F-2'], ['F-4E_PHANTOM', 'F-4E Phantom'], ['F-4EJ_PHANTOM', 'F-4EJ Phantom'], ['F-5_TIGER2', 'F-5 Tiger II'],
    ['F-100D_SUPERSABRE', 'F-100D Super Sabre'], ['F-104_STARFIGHTER', 'F-104 Starfighter'], ['EUROFIGHTER_TYPHOON', 'Eurofighter Typhoon'], ['RAFALE', 'Rafale'],
    ['MIRAGE2000', 'Mirage 2000'], ['GRIPEN', 'Gripen'], ['VIGGEN', 'Viggen'], ['DRAKEN', 'Draken'], ['KFIR', 'Kfir'], ['TORNADO', 'Tornado'],
    ['MIG-15_FAGOT', 'MiG-15'], ['MIG-21_FISHBED', 'MiG-21'], ['MIG-23_FLOGGER', 'MiG-23'], ['MIG-29_FULCRUM', 'MiG-29'], ['SU-27_FLANKER', 'Su-27'],
    ['F-15DJ_EAGLE_CHAIRO', 'F-15DJ Aggressor, brown'], ['F-15DJ_EAGLE_KURO', 'F-15DJ Aggressor, black'], ['F-15DJ_EAGLE_MADARA', 'F-15DJ Aggressor, mottled'], ['F-15DJ_EAGLE_MIDORI', 'F-15DJ Aggressor, green'],
    ['F-15DJ_EAGLE_NAKAAO', 'F-15DJ Aggressor, blue inside'], ['F-15DJ_EAGLE_SOTOAO', 'F-15DJ Aggressor, blue outside'], ['F-15DJ_EAGLE_SOTOMIDORI', 'F-15DJ Aggressor, green outside'],
  ]],
  ['Attack planes and bombers', [
    ['A-10A_THUNDERBOLT2', 'A-10 Thunderbolt II'], ['AV-8B_HARRIER', 'AV-8B Harrier'], ['A-4_SKYHAWK', 'A-4 Skyhawk'], ['A-6_INTRUDER', 'A-6 Intruder'], ['EA-6B_PROWLER', 'EA-6B Prowler'],
    ['F-117A_NIGHTHAWK', 'F-117A Nighthawk'], ['S-3_VIKING', 'S-3 Viking'], ['ALPHAJET', 'Alpha Jet'], ['AMX', 'AMX'], ['HAWK', 'Hawk'],
    ['SU-22_FITTER', 'Su-22'], ['SU-24_FENCER', 'Su-24'], ['SU-25_FROGFOOT', 'Su-25'],
    ['B-2_SPIRIT', 'B-2 Spirit'], ['B-52_STRATOFORTRESS', 'B-52 Stratofortress'], ['TU-160_BLACKJACK', 'Tu-160'],
  ]],
  ['Second World War', [
    ['P-51_MUSTANG', 'P-51 Mustang'], ['SPITFIRE', 'Spitfire'], ['HURRICANE', 'Hurricane'], ['A6M5_ZERO', 'A6M5 Zero'], ['FOCKE_WULF_FW190', 'Focke-Wulf Fw 190'],
    ['LANCASTER', 'Lancaster'], ['B-29_SUPERFORTRESS', 'B-29 Superfortress'], ['G4M_TYPE1BOMBER', 'G4M bomber'],
  ]],
  ['Display teams', [
    ['F-18C_BLUEANGELS', 'Blue Angels F/A-18'], ['F-16C_THUNDERBIRDS', 'Thunderbirds F-16'], ['HAWK_REDARROWS', 'Red Arrows Hawk'],
    ['T-4_BLUEIMPULSE', 'Blue Impulse T-4'], ['T-2_BLUEIMPULSE', 'Blue Impulse T-2'], ['F-86_BLUEIMPULSE', 'Blue Impulse F-86'],
  ]],
  ['Helicopters', [
    ['AH-64_APACHE', 'AH-64 Apache'], ['AH-1_COBRA', 'AH-1 Cobra'], ['UH-60_BLACKHAWK', 'UH-60 Black Hawk'], ['UH-60J_BLACKHAWK', 'UH-60J Black Hawk'], ['V-107', 'V-107'],
  ]],
];

const AIR = 'NORTH10000_01';   // in every place but the two race courses: 10,000 feet up, flying south
// id: { name, runway, carrier }
export const PLACES = {
  HAWAII: { name: 'Hawaii', runway: 'RW08_01' },   // (its ON_CARRIER1 stands across the deck)
  HEATHROW: { name: 'London', runway: 'RW27R' },
  ATSUGI_AIRBASE: { name: 'Atsugi', runway: 'RW01_01', carrier: 'ON_CARRIER1' },
  AOMORI: { name: 'Aomori', runway: 'MISAWA_RW10', carrier: 'ON_CARRIER1' },
  TOHOKU: { name: 'Tohoku', runway: 'RW10_01' },
  NORTH_KYUSYU: { name: 'North Kyushu', runway: 'NAGASAKI_RW32' },
  NAHA_AIRPORT: { name: 'Naha, Okinawa', runway: 'RW36_01', carrier: 'ON_CARRIER' },
  MATSUSHIMA_AIRBASE: { name: 'Matsushima', runway: 'RW25_01', carrier: 'ON_CARRIER' },
  CRESCENT_ISLAND: { name: 'Crescent Island', runway: 'RW28', carrier: 'ON_CARRIER' },
  PACIFIC_ATOLL: { name: 'Pacific Atoll', runway: 'RW01_01', carrier: 'ON_CARRIER_1' },
  ISLAND_GOURD: { name: 'Gourd Island', runway: 'RW36_01' },
  NEWTA_AIRBASE: { name: 'Newta Air Base', runway: 'RW36_01' },
  AIRSTRIKE_CHALLENGE: { name: 'Airstrike Challenge', runway: 'RW10', carrier: 'ON_CARRIER1' },
  SLAPSTICK: { name: 'Slapstick', runway: 'RW36' },
  SMALL_MAP: { name: 'Small Map', runway: 'RW36_01' },
  OCEAN: { name: 'Open ocean', carrier: 'ON_CARRIER_1' },
};
export const STARTS = { air: 'In the air', runway: 'On the runway', carrier: 'On a carrier' };
export const startPosition = (place, start) => (start === 'air' ? AIR : PLACES[place]?.[start]);

const NAMES = new Map(PLANES.flatMap(([, list]) => list));
export const planeName = id => NAMES.get(id) || id;

const free = (plane, place, start) => ({ kind: 'free', plane, place, start, time: 'day' });
// The big buttons. shot: the picture in shots/, taken by tools/flight/shots.mjs
export const QUICK = [
  { shot: 'f18', name: 'F/A-18 Hornet', note: 'Over Hawaii', flight: free('F-18C_HORNET', 'HAWAII', 'air') },
  { shot: 'b747', name: 'Boeing 747', note: 'Take off from London', flight: free('B747', 'HEATHROW', 'runway') },
  { shot: 'cessna', name: 'Cessna 172', note: 'Easy first flight', flight: free('CESSNA_172R', 'SMALL_MAP', 'runway') },
  { shot: 'f14', name: 'F-14 Tomcat', note: 'Launch from a carrier', flight: free('F-14_TOMCAT', 'ATSUGI_AIRBASE', 'carrier') },
  { shot: 'concorde', name: 'Concorde', note: 'Mach 2 over Hawaii', flight: free('CONCORDE', 'HAWAII', 'air') },
  { shot: 'blueangels', name: 'Blue Angels', note: 'Smoke on, over Aomori', flight: free('F-18C_BLUEANGELS', 'AOMORI', 'air') },
  { shot: 'spitfire', name: 'Spitfire', note: 'Over London', flight: free('SPITFIRE', 'HEATHROW', 'air') },
  { shot: 'apache', name: 'AH-64 Apache', note: 'Helicopter', flight: free('AH-64_APACHE', 'NAHA_AIRPORT', 'runway') },
];

// goal: what to do, shown before the flight (the simulator's own briefing window doesn't show here)
const mission = (name, note, file, plane, goal) => ({ name, note, flight: { kind: 'mission', name, file, plane, goal } });
export const CHALLENGES = [
  { name: 'Dogfight', note: 'Wave after wave of enemies', flight: { kind: 'dogfight', plane: 'F-15J_EAGLE', place: 'ATSUGI_AIRBASE', goal: 'Shoot them down. Two wingmen help you, and more enemies come each time.' } },
  { name: 'Air race: valley', note: 'Through the gates against the clock', flight: { kind: 'race', plane: 'F-16C_FIGHTINGFALCON', place: 'RACING_VALLEY', goal: 'Take off and fly through every gate, as fast as you can. The clock is at the top.' } },
  { name: 'Air race: desert', note: 'A wider course', flight: { kind: 'race', plane: 'F-16C_FIGHTINGFALCON', place: 'RACING_DESERT', goal: 'Take off and fly through every gate, as fast as you can. The clock is at the top.' } },
  { name: 'Tank battle', note: 'Help your tanks hold the line', flight: { kind: 'tanks', plane: 'A-10A_THUNDERBOLT2', place: 'TOHOKU', goal: 'Destroy the enemy tanks before they reach the base.' } },
  mission('Spitfire vs Fw 190', 'Over London', 'SpitfireVsFw190.yfs', 'SPITFIRE', 'Shoot down the Fw 190s. A wingman flies with you.'),
  mission('P-51 vs Zero', 'Over the Pacific', 'P51vsA6M5.yfs', 'P-51_MUSTANG', 'Shoot down the Zeros. A wingman flies with you.'),
  mission('F-16 vs MiG-21', 'Jets, up close', 'f16vsmig21.yfs', 'F-16C_FIGHTINGFALCON', 'Shoot down the MiGs.'),
  mission('Zero vs B-29', 'Stop the bombers', 'A6M5vsB29.yfs', 'A6M5_ZERO', 'Take off, shoot down every bomber before they flatten the base, and land. Two wingmen fly with you.'),
  mission('Save the carrier', 'Alone against a fleet', 'fleetbattle1.yfs', 'F-18C_HORNET', 'Your carrier can\'t move. Take off, fly heading 080 and sink the enemy ships, then land.'),
  mission('Pirates', 'Rescue a cargo ship', 'PiratesAttack.yfs', 'F-18C_HORNET', 'Sink the pirates\' boats with guns, rockets and bombs. They may shoot back.'),
  mission('Escort', 'Bring a Hercules home', 'EscortMission.yfs', 'F-16C_FIGHTINGFALCON', 'A C-130 is under attack. Keep it safe until it lands.'),
  mission('Formation', 'The Blue Angels\' diamond', 'badiamond.yfs', 'F-18C_BLUEANGELS', 'Take off with the team and hold your place.'),
  mission('Honolulu tour', 'Low and slow along the beach', 'Honolulu-Scenic.yfs', 'PIPER_ARCHER(WASHIN-AIR_MARKING)', 'Take off and see the sights.'),
  mission('Concorde to Honolulu', 'From Kona, over the islands', 'concorde_in_hawaii.yfs', 'CONCORDE', 'Take off from Kona and land in Honolulu, to the north-west.'),
];
export const LANDINGS = [
  'Straight in', 'Straight in, breeze', 'One turn', 'Full pattern, breeze', 'Full pattern, wind', 'Full pattern, strong wind',
  'Low cloud', 'Low cloud, one turn', 'Low cloud, full pattern', 'Low cloud, breeze', 'Low cloud, wind',
  'Fog', 'Fog, full pattern', 'Fog and wind', 'Fog, cloud, strong wind',
];

// ---------- flights as the engine takes them ----------

export const USER_DIR = '/home/web_user/Documents/YSFLIGHT.COM/YSFLIGHT';
export const FLIGHT_FILE = `${USER_DIR}/flight.yfs`;

// A flight file: the format the simulator itself saves and loads
function flightFile({ field, plane, start, night, extension, ownPlanes }) {
  const loadAir = ownPlanes ? 'TRUE' : 'FALSE';
  return ['YFSVERSI 20180930', `FIELDNAM ${field} 0 0 0 0 0 0 TRUE LOADAIR:${loadAir}`, `ENVIRONM ${night ? 'NIGHT' : 'DAY'}`,
    ...['ALLOWGUN', 'ALLOWAAM', 'ALLOWAGM', 'ALLOWBOM', 'ALLOWRKT'].map(k => `${k} TRUE`),
    ...(extension ? [`EXTENSIO ${extension}`] : []),
    `AIRPLANE ${plane} TRUE`, `STARTPOS NA ${start}`, 'IDENTIFY 0'].join('\n') + '\n';
}

// -> { args: the engine's options, file: the flight file to write first, if any }
export function engineFlight(f) {
  const fly = file => ({ args: ['-flyyfs', FLIGHT_FILE], file: flightFile(file) });
  switch (f.kind) {
    case 'free': return fly({ field: f.place, plane: f.plane, start: startPosition(f.place, f.start), night: f.time === 'night', ownPlanes: true });
    case 'race': return fly({ field: f.place, plane: f.plane, start: 'START', extension: 'RACINGMODE' });
    case 'tanks': return fly({ field: f.place, plane: f.plane, start: AIR, extension: 'CLOSEAIRSUPPORT' });
    case 'dogfight': return { args: ['-endurance', f.plane, f.place, '2', String(f.level || 2), '1'] };
    case 'landing': return { args: ['-landingpractice', String(f.level), f.plane, 'AOMORI'] };
    case 'mission': return { args: ['-flyyfs', `/ysflight/mission/${f.file}`] };
    case 'demo': return { args: ['-demoforever'] };
    default: throw new Error(`unknown flight ${f.kind}`);
  }
}

export function flightTitle(f) {
  if (f.kind === 'demo') return 'Air show';
  if (f.kind === 'mission') return f.name;
  const what = { dogfight: 'Dogfight', race: 'Air race', tanks: 'Tank battle', landing: `Landing ${f.level}` }[f.kind];
  return what ? `${what}: ${planeName(f.plane)}` : planeName(f.plane);
}
