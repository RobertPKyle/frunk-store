// The twelve kinds of technology, in the order of the bits in data/index.json
// (tools/build-policetech.mjs): name on the tile, name in a sentence, what it
// is, and the lines of its icon on a 24 by 24 grid.
const CORNERS = '<path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4"/>';
export const KINDS = [
  ['Body cameras', 'body cameras', 'Cameras officers wear on the chest or shoulder. Some can stream live.',
    '<rect x="6" y="3.5" width="12" height="17" rx="3"/><circle cx="12" cy="10" r="3"/><path d="M10 16.5h4"/>'],
  ['Drones', 'drones', 'Remote-controlled aircraft with cameras, used for anything from searches and crash scenes to watching crowds.',
    '<path d="M3 6.5h7M14 6.5h7M6.5 6.5v4h11v-4M8.5 10.5l1.5 5h4l1.5-5"/><circle cx="12" cy="18" r="2"/>'],
  ['Camera registry', 'camera registries', 'A list of private security cameras. Homes and shops sign up, so police know who to ask for video.',
    '<path d="M3.5 11 12 4l8.5 7M6 9.5V20h12V9.5"/><circle cx="12" cy="14" r="2.6"/>'],
  ['Video analytics', 'video analytics', 'Software that goes through video to pick out people, vehicles and movement.',
    `${CORNERS}<path d="M8 13.5V10h5v4H8M13 11l3-1.5v5L13 13"/>`],
  ['Plate readers', 'license plate readers', 'Cameras on poles or patrol cars that log each passing license plate, with the time and place.',
    '<rect x="2.5" y="6.5" width="19" height="11" rx="2"/><path d="M6.5 10v4M10 10v4M14 10v4M17.5 10v4"/>'],
  ['Face recognition', 'face recognition', 'Software that compares a face in a picture with a collection of photos, such as mugshots or driver\'s licenses.',
    `${CORNERS}<circle cx="12" cy="12" r="4.8"/><path d="M10.3 11v.6M13.7 11v.6M10.2 13.8q1.8 1.2 3.6 0"/>`],
  ['Cell-site simulator', 'cell-site simulators', 'Also called a Stingray: a device that poses as a cell tower, so phones nearby connect to it and can be located.',
    '<path d="M12 9.5 8 21M12 9.5 16 21M9.6 16.5h4.8"/><circle cx="12" cy="7.5" r="1.6"/><path d="M8 3.8a5.4 5.4 0 0 0 0 7.4M16 3.8a5.4 5.4 0 0 1 0 7.4"/>'],
  ['Gunshot sensors', 'gunshot sensors', 'Microphones on streetlights and roofs that alert police to sounds like gunfire and estimate where they came from.',
    '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7"/>'],
  ['Crime center', 'real-time crime centers', 'A room where staff watch camera feeds, plate reader hits and other live data as calls come in.',
    '<rect x="3" y="4" width="8" height="6"/><rect x="13" y="4" width="8" height="6"/><rect x="3" y="12" width="8" height="6"/><rect x="13" y="12" width="8" height="6"/><path d="M7 21h10"/>'],
  ['Data platforms', 'data platforms', 'Outside companies\' services that let investigators search records from many sources at once.',
    '<ellipse cx="12" cy="6" rx="7.5" ry="2.8"/><path d="M4.5 6v12c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8V6M4.5 12c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8"/>'],
  ['Policing software', 'policing software', 'Programs that use past data to suggest where, or on whom, police should focus. Often called predictive policing.',
    '<path d="M4 4v16h16M7.5 15.5l4-4.5 3 2.5 5-6.5M15.5 7h4v4"/>'],
  ['Fusion center', 'fusion centers', 'A hub where local, state and federal agencies share intelligence.',
    '<circle cx="12" cy="12" r="3"/><circle cx="4.8" cy="5.5" r="2"/><circle cx="19.2" cy="5.5" r="2"/><circle cx="12" cy="20.5" r="1.8"/><path d="M6.3 6.9 9.8 10M17.7 6.9 14.2 10M12 15v3.6"/>'],
].map(([tile, text, about, icon]) => ({ tile, text, about, icon: `<svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg>` }));
