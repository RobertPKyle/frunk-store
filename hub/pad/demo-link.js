// A pretend car for working on the controller without one: open
// /pad/?demo=1#r=123456. Same API as link.js. The codes 000000, 444444 and
// 999999 fail as expired, full and network; &layout=dpad, &app=<name>
// (empty for none) and &slot=<0-3> change the hello. What the pad sends goes
// to the console, a line at the foot of the page, and window.__pad, which
// the scripted checks read and can drive (status, hello, rumble).

const FAILS = { '000000': 'expired', '444444': 'full', '999999': 'network' };
const COLORS = ['#ffb547', '#4fc3f7', '#f06292', '#9ccc65'];
const NAMES = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'View', 'Menu', 'L3', 'R3', 'Up', 'Down', 'Left', 'Right', 'Guide'];

export function connectPad(code, on) {
  const q = new URLSearchParams(location.search);
  const rec = window.__pad ||= { connects: [], sent: [], homes: 0, closes: 0 };
  rec.connects.push(code);
  let open = true, rtt = 0;
  const timers = [];
  const later = (ms, fn) => timers.push(setTimeout(() => open && fn(), ms));
  const slot = Math.min(3, +q.get('slot') || 0);
  let hello = { slot, color: COLORS[slot], app: q.has('app') ? q.get('app') || null : 'Doom', layout: q.get('layout') === 'dpad' ? 'dpad' : 'stick' };

  queueMicrotask(() => open && on.onStatus('joining', {}));
  later(800, () => {
    if (FAILS[code]) { open = false; on.onStatus('failed', { reason: FAILS[code] }); return; }
    on.onStatus('connected', {});
    on.onHello(hello);
    on.onRtt(38);
    rtt = setInterval(() => on.onRtt(30 + Math.round(Math.random() * 20)), 1000);
  });

  rec.status = (s, info = {}) => on.onStatus(s, info);
  rec.hello = h => on.onHello(hello = { ...hello, ...h });
  rec.rumble = r => on.onRumble(r);

  return {
    send(state) {
      if (!open) return;
      const copy = JSON.parse(JSON.stringify(state));
      rec.sent.push(copy);
      if (rec.sent.length > 2000) rec.sent.splice(0, 1000);
      rec.last = copy;
      console.log('[demo pad]', JSON.stringify(copy));
      showLine(copy);
    },
    home() {
      rec.homes++;
      console.log('[demo pad] home');
      later(300, () => on.onHello(hello = { ...hello, app: null }));
    },
    invite() { rec.invites = (rec.invites || 0) + 1; },
    close() {
      if (!open) return;
      open = false;
      timers.forEach(clearTimeout);
      clearInterval(rtt);
      rec.closes++;
      on.onStatus('closed', { reason: 'left' });
    },
  };
}

function showLine({ buttons, axes, lt, rt }) {
  let line = document.getElementById('demo-line');
  if (!line) {
    line = document.createElement('div');
    line.id = 'demo-line';
    line.style.cssText = 'position:fixed;left:50%;bottom:2px;transform:translateX(-50%);z-index:30;pointer-events:none;'
      + 'font:11px/1.3 ui-monospace,monospace;color:#8d96a5;background:rgba(11,13,16,.8);padding:2px 8px;border-radius:6px;white-space:nowrap';
    document.body.append(line);
  }
  const held = NAMES.filter((_, i) => buttons & 1 << i).join(' ') || '-';
  const f = v => v.toFixed(2);
  line.textContent = `demo · ${held} · L ${f(axes[0])},${f(axes[1])} · R ${f(axes[2])},${f(axes[3])} · lt ${lt} rt ${rt}`;
}
