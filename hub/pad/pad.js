// Phone controller, the phone's side. The car shows a QR code for
// /pad/#r=<code>&l=<language>; this page joins that car and sends its touch
// controls as a standard gamepad (link.js carries them). Every control
// follows touches by id, so both thumbs work at once, and a thumb that
// slides off one button onto another switches buttons the way a real pad
// does. With ?demo=1 a pretend car (demo-link.js) stands in, for work
// without one.

const $ = id => document.getElementById(id);

// ---------- Language ----------

// Short strings for all the hub's languages (hub/i18n.js LANGS). The how-to
// names the car's button, so it should match the hub's label for it.
const STRINGS = {
  en: {
    title: 'Phone controller', code: 'Code', connect: 'Connect', connecting: 'Connecting…', retry: 'Try again',
    howto: 'On the car, open frunk.store and tap Phone controller. Scan the code or type it here.',
    errExpired: 'That code didn’t work. Check the code on the car screen.',
    errFull: 'Four phones are already connected to this car.',
    errNetwork: 'Couldn’t reach the car. Check your connection.',
    errNortc: 'This browser can’t connect. Try Chrome or Safari.',
    kicked: 'The car removed this phone.',
    rotate: 'Turn your phone sideways', reconnecting: 'Reconnecting…', player: 'Player {n}',
    apps: 'Apps', sure: 'Sure?', menu: 'Menu', settings: 'Controller', layout: 'Layout', stick: 'Stick', dpad: 'D-pad',
    vibration: 'Vibration', disconnect: 'Disconnect', close: 'Close',
    slow: 'Still trying. Keep the code showing on the car’s screen.', moved: 'This phone is the controller in another tab.',
    add: 'Add a player', showCode: 'Show code', turn: 'Screen won’t turn? Tap here',
  },
  'zh-Hant': {
    title: '手機控制器', code: '代碼', connect: '連線', connecting: '連線中…', retry: '重試',
    howto: '在車上開啟 frunk.store，點選「手機控制器」，然後掃描 QR 碼或在這裡輸入代碼。',
    errExpired: '代碼無效，請確認車上螢幕顯示的代碼。',
    errFull: '這輛車已連接四支手機。',
    errNetwork: '無法連線到車輛，請檢查網路。',
    errNortc: '這個瀏覽器無法連線，請改用 Chrome 或 Safari。',
    kicked: '車輛已移除這支手機。',
    rotate: '請將手機橫放', reconnecting: '重新連線中…', player: '玩家 {n}',
    apps: '應用程式', sure: '確定？', menu: '選單', settings: '控制器', layout: '配置', stick: '搖桿', dpad: '十字鍵',
    vibration: '震動', disconnect: '中斷連線', close: '關閉',
    slow: '仍在連線，請讓車上螢幕持續顯示代碼。', moved: '這支手機已在另一個分頁當控制器。',
    add: '加入玩家', showCode: '顯示代碼', turn: '畫面不會轉？點這裡',
  },
  'zh-Hans': {
    title: '手机控制器', code: '代码', connect: '连接', connecting: '连接中…', retry: '重试',
    howto: '在车上打开 frunk.store，点按“手机控制器”，然后扫描二维码或在这里输入代码。',
    errExpired: '代码无效，请确认车上屏幕显示的代码。',
    errFull: '这辆车已连接四部手机。',
    errNetwork: '无法连接到车辆，请检查网络。',
    errNortc: '此浏览器无法连接，请改用 Chrome 或 Safari。',
    kicked: '车辆已移除这部手机。',
    rotate: '请将手机横过来', reconnecting: '正在重新连接…', player: '玩家 {n}',
    apps: '应用', sure: '确定？', menu: '菜单', settings: '控制器', layout: '布局', stick: '摇杆', dpad: '十字键',
    vibration: '振动', disconnect: '断开连接', close: '关闭',
    slow: '仍在连接，请让车上屏幕一直显示代码。', moved: '这部手机已在另一个标签页当控制器。',
    add: '添加玩家', showCode: '显示代码', turn: '屏幕不会转？点这里',
  },
  de: {
    title: 'Handy-Controller', code: 'Code', connect: 'Verbinden', connecting: 'Verbinde…', retry: 'Nochmal versuchen',
    howto: 'Öffne im Auto frunk.store und tippe auf Handy-Controller. Scanne den Code oder gib ihn hier ein.',
    errExpired: 'Der Code passt nicht. Sieh auf dem Bildschirm im Auto nach.',
    errFull: 'Mit diesem Auto sind schon vier Handys verbunden.',
    errNetwork: 'Das Auto ist nicht erreichbar. Prüfe die Verbindung.',
    errNortc: 'Dieser Browser kann sich nicht verbinden. Versuche Chrome oder Safari.',
    kicked: 'Das Auto hat dieses Handy entfernt.',
    rotate: 'Dreh dein Handy quer', reconnecting: 'Verbinde neu…', player: 'Spieler {n}',
    apps: 'Apps', sure: 'Sicher?', menu: 'Menü', settings: 'Controller', layout: 'Layout', stick: 'Stick', dpad: 'Steuerkreuz',
    vibration: 'Vibration', disconnect: 'Trennen', close: 'Schließen',
    slow: 'Noch dabei. Lass den Code auf dem Bildschirm im Auto stehen.', moved: 'Dieses Handy ist schon in einem anderen Tab der Controller.',
    add: 'Spieler hinzufügen', showCode: 'Code zeigen', turn: 'Dreht sich nicht? Hier tippen',
  },
  nb: {
    title: 'Mobilkontroller', code: 'Kode', connect: 'Koble til', connecting: 'Kobler til…', retry: 'Prøv igjen',
    howto: 'Åpne frunk.store i bilen og trykk på Mobilkontroller. Skann koden eller skriv den inn her.',
    errExpired: 'Koden virket ikke. Sjekk koden på skjermen i bilen.',
    errFull: 'Fire telefoner er allerede koblet til denne bilen.',
    errNetwork: 'Fikk ikke kontakt med bilen. Sjekk tilkoblingen.',
    errNortc: 'Denne nettleseren kan ikke koble til. Prøv Chrome eller Safari.',
    kicked: 'Bilen fjernet denne telefonen.',
    rotate: 'Snu telefonen sidelengs', reconnecting: 'Kobler til igjen…', player: 'Spiller {n}',
    apps: 'Apper', sure: 'Sikker?', menu: 'Meny', settings: 'Kontroller', layout: 'Oppsett', stick: 'Spak', dpad: 'Styrekors',
    vibration: 'Vibrering', disconnect: 'Koble fra', close: 'Lukk',
    slow: 'Prøver fortsatt. La koden stå på skjermen i bilen.', moved: 'Denne telefonen er kontrolleren i en annen fane.',
    add: 'Legg til spiller', showCode: 'Vis kode', turn: 'Snur ikke skjermen? Trykk her',
  },
  nl: {
    title: 'Telefooncontroller', code: 'Code', connect: 'Verbinden', connecting: 'Verbinden…', retry: 'Opnieuw',
    howto: 'Open frunk.store in de auto en tik op Telefooncontroller. Scan de code of typ hem hier.',
    errExpired: 'Die code werkt niet. Kijk op het scherm in de auto.',
    errFull: 'Er zijn al vier telefoons met deze auto verbonden.',
    errNetwork: 'De auto is niet bereikbaar. Controleer je verbinding.',
    errNortc: 'Deze browser kan geen verbinding maken. Probeer Chrome of Safari.',
    kicked: 'De auto heeft deze telefoon verwijderd.',
    rotate: 'Draai je telefoon op zijn kant', reconnecting: 'Opnieuw verbinden…', player: 'Speler {n}',
    apps: 'Apps', sure: 'Zeker?', menu: 'Menu', settings: 'Controller', layout: 'Indeling', stick: 'Stick', dpad: 'D-pad',
    vibration: 'Trillen', disconnect: 'Verbreken', close: 'Sluiten',
    slow: 'Nog bezig. Laat de code op het scherm in de auto staan.', moved: 'Deze telefoon is al de controller in een ander tabblad.',
    add: 'Speler toevoegen', showCode: 'Code tonen', turn: 'Draait het scherm niet? Tik hier',
  },
  ja: {
    title: 'スマホコントローラー', code: 'コード', connect: '接続', connecting: '接続中…', retry: '再試行',
    howto: '車で frunk.store を開き、「スマホコントローラー」をタップ。コードを読み取るか、ここに入力してください。',
    errExpired: 'このコードは使えません。車の画面のコードを確認してください。',
    errFull: 'この車にはすでに4台のスマホが接続されています。',
    errNetwork: '車に接続できません。通信状況を確認してください。',
    errNortc: 'このブラウザでは接続できません。Chrome か Safari をお試しください。',
    kicked: '車側でこのスマホの接続が解除されました。',
    rotate: 'スマホを横向きにしてください', reconnecting: '再接続中…', player: 'プレイヤー{n}',
    apps: 'アプリ', sure: '本当に？', menu: 'メニュー', settings: 'コントローラー', layout: 'レイアウト', stick: 'スティック', dpad: '十字キー',
    vibration: '振動', disconnect: '切断', close: '閉じる',
    slow: 'まだ接続中です。車の画面にコードを表示したままにしてください。', moved: 'このスマホは別のタブでコントローラーになっています。',
    add: 'プレイヤーを追加', showCode: 'コードを表示', turn: '画面が回らないときはここをタップ',
  },
  ko: {
    title: '휴대폰 컨트롤러', code: '코드', connect: '연결', connecting: '연결 중…', retry: '다시 시도',
    howto: '차에서 frunk.store를 열고 휴대폰 컨트롤러를 누르세요. 코드를 스캔하거나 여기에 입력하세요.',
    errExpired: '코드가 맞지 않아요. 차 화면의 코드를 확인하세요.',
    errFull: '이 차에는 이미 휴대폰 4대가 연결되어 있어요.',
    errNetwork: '차에 연결할 수 없어요. 네트워크를 확인하세요.',
    errNortc: '이 브라우저로는 연결할 수 없어요. Chrome이나 Safari를 사용해 보세요.',
    kicked: '차에서 이 휴대폰의 연결을 해제했어요.',
    rotate: '휴대폰을 가로로 돌려 주세요', reconnecting: '다시 연결 중…', player: '플레이어 {n}',
    apps: '앱', sure: '확실해요?', menu: '메뉴', settings: '컨트롤러', layout: '레이아웃', stick: '스틱', dpad: '방향키',
    vibration: '진동', disconnect: '연결 끊기', close: '닫기',
    slow: '아직 연결 중이에요. 차 화면에 코드를 계속 띄워 두세요.', moved: '이 휴대폰은 다른 탭에서 컨트롤러로 쓰이고 있어요.',
    add: '플레이어 추가', showCode: '코드 보기', turn: '화면이 안 돌아가나요? 여기를 누르세요',
  },
};

// The car passes its own language in the link; else the phone's, picked
// the way the hub's head script picks it
function pickLang(fromCar) {
  for (const asked of [fromCar, ...(navigator.languages || [navigator.language])]) {
    if (!asked) continue;
    const tag = String(asked).toLowerCase(), base = tag.split('-')[0];
    if (base === 'zh') return /^zh-(tw|hk|mo|hant)/.test(tag) ? 'zh-Hant' : 'zh-Hans';
    if (base === 'no' || base === 'nn' || base === 'nb') return 'nb';
    if (STRINGS[base]) return base;
  }
  return 'en';
}

const hash = new URLSearchParams(location.hash.slice(1));
const lang = pickLang(hash.get('l'));
const T = { ...STRINGS.en, ...STRINGS[lang] };
const t = (key, vars = {}) => T[key].replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');
document.documentElement.lang = lang;
for (const el of document.querySelectorAll('[data-t]')) el.textContent = t(el.dataset.t);
for (const el of document.querySelectorAll('[data-t-aria]')) el.setAttribute('aria-label', t(el.dataset.tAria));
document.title = `${t('title')} · frunk.store`;

// Settings live on the phone; private mode may refuse storage, which only
// costs remembering them
const store = {
  get(k) { try { return localStorage.getItem('pad.' + k); } catch { return null; } },
  set(k, v) { try { v == null ? localStorage.removeItem('pad.' + k) : localStorage.setItem('pad.' + k, v); } catch {} },
};

// ---------- Elements ----------

const joinEl = $('join'), padEl = $('pad'), sheetEl = $('sheet');
const form = $('join-form'), codeInput = $('code'), connectBtn = $('connect'), connectLabel = $('connect-label');
const homeBtn = $('home');
const controls = [...padEl.querySelectorAll('.controls')];
for (const zone of padEl.querySelectorAll('[data-r]')) zone.style.setProperty('--r', zone.dataset.r + 'px');

// iPhones have no vibration at all, so the setting only shows where it works
const canVibrate = typeof navigator.vibrate === 'function';
let vibrateOn = store.get('vibrate') !== 'off';
$('vib-row').hidden = !canVibrate;
$('vib').setAttribute('aria-checked', vibrateOn);
const buzz = ms => { if (vibrateOn && canVibrate) try { navigator.vibrate(ms); } catch {} };

// ---------- Connection ----------

const demo = new URLSearchParams(location.search).get('demo') === '1';
// loaded on first use, so the join screen works even if this fails
let linkModule = null;
const loadLink = () => (linkModule ||= import(demo ? './demo-link.js' : './link.js').catch(e => { linkModule = null; throw e; }));

const ERRORS = { expired: 'errExpired', full: 'errFull', network: 'errNetwork', nortc: 'errNortc', kicked: 'kicked', moved: 'moved' };
const SLOW = 12000;   // ms of trying before it says what may be wrong
let link = null, session = 0, code = '', connected = false, busy = false, error = null, slowTimer = 0, hintTimer = 0;
let hello = { slot: 0, color: '#ffb547', app: null, layout: 'stick' };

async function connect(c) {
  const id = ++session;
  if (link) { const old = link; link = null; old.close(); }
  code = c;
  connected = false;
  showJoin();
  setError(null);
  setBusy(true);
  // The car answers only while its code shows (and a minute after), so a phone
  // that scanned a photo of it, or came late, would wait here without a word
  slowTimer = setTimeout(() => { if (id === session && !connected) showNote('slow'); }, SLOW);
  let mod;
  try { mod = await loadLink(); } catch { if (id === session) ended('failed', 'network'); return; }
  if (id !== session) return;
  // a callback from a link that was replaced or left is dropped
  const live = fn => (...a) => { if (id === session) fn(...a); };
  link = mod.connectPad(c, {
    onStatus: live((s, info) => onStatus(s, info || {})),
    onHello: live(onHello),
    onRtt: live(showRtt),
    onRumble: live(r => { if (vibrateOn && canVibrate) navigator.vibrate(Math.min(Math.max(+r?.ms || 0, 0), 5000)); }),
  });
}

function onStatus(status, { reason }) {
  if (status === 'joining') return;
  if (status === 'connected') {
    connected = true;
    setBusy(false);
    showPad();
    settled();
    setHashCode(code);   // a reload joins again
    keepAwake();
    link?.send(state);   // what is held now, after a reconnect
    return;
  }
  if (status === 'reconnecting') {
    if (!connected) return;
    padEl.classList.add('dim');
    $('reconnect').hidden = false;
    hintTimer ||= setTimeout(() => { $('reconnect-text').textContent = t('slow'); }, SLOW);
    return;
  }
  ended(status, reason);
}

// No longer reconnecting: it worked, or it's over
function settled() {
  clearTimeout(hintTimer);
  hintTimer = 0;
  padEl.classList.remove('dim');
  $('reconnect').hidden = true;
  $('reconnect-text').textContent = t('reconnecting');
}

// failed or closed: back to the join screen, saying why
function ended(status, reason) {
  ++session;
  link = null;
  connected = false;
  releaseAll(false);
  settled();
  sheetEl.hidden = true;
  releaseWake();
  showJoin();
  setBusy(false);
  setError(status === 'failed' ? reason || 'network' : reason === 'kicked' || reason === 'moved' ? reason : null);
  // a dead code shouldn't rejoin on reload
  if (status === 'closed' || reason === 'expired') setHashCode(null);
}

function leave() {
  releaseAll();   // the car lets go of anything held before the phone goes
  const l = link;
  ++session;
  link = null;
  connected = false;
  l?.close();
  settled();
  sheetEl.hidden = true;
  setHashCode(null);
  releaseWake();
  leaveFullscreen();
  showJoin();
  setBusy(false);
  setError(null);
}

function setHashCode(r) {
  const p = new URLSearchParams(location.hash.slice(1));
  if (r) p.set('r', r); else p.delete('r');
  const h = p.toString();
  history.replaceState(null, '', location.pathname + location.search + (h ? '#' + h : ''));
}

// A second QR scan while this page is open only changes the hash
addEventListener('hashchange', () => {
  const r = new URLSearchParams(location.hash.slice(1)).get('r') || '';
  if (/^\d{6}$/.test(r) && (r !== code || !connected)) { setCodeField(r); connect(r); }
});

function onHello(h) {
  const color = /^#[0-9a-f]{3,8}$/i.test(h?.color || '') ? h.color : '#ffb547';
  hello = { slot: Math.max(0, Math.min(3, +h?.slot || 0)), color, app: h?.app || null, layout: h?.layout === 'dpad' ? 'dpad' : 'stick' };
  document.documentElement.style.setProperty('--player', color);
  const n = hello.slot + 1;
  $('st-player').textContent = 'P' + n;
  $('rotate-player').textContent = $('sheet-player').textContent = t('player', { n });
  const app = $('st-app');
  app.textContent = hello.app || '';
  app.hidden = !hello.app;
  applyLayout();
}

function showRtt(ms) {
  const el = $('st-rtt');
  el.hidden = false;
  el.textContent = `${Math.round(ms)} ms`;
  el.classList.toggle('slow', ms >= 80 && ms < 150);
  el.classList.toggle('bad', ms >= 150);
}

function setMode(mode) {
  document.body.classList.toggle('mode-join', mode === 'join');
  document.body.classList.toggle('mode-pad', mode === 'pad');
}

function showJoin() {
  setMode('join');
  joinEl.hidden = false;
  padEl.hidden = true;
}

function showPad() {
  setMode('pad');
  joinEl.hidden = true;
  padEl.hidden = false;
  codeInput.blur();
  applyLayout();
}

// ---------- Join screen ----------

const digits = () => codeInput.value.replace(/\D/g, '').slice(0, 6);
function setCodeField(d) {
  codeInput.value = d.length > 3 ? `${d.slice(0, 3)} ${d.slice(3)}` : d;
}

function setBusy(on) {
  busy = on;
  if (!on) clearTimeout(slowTimer);
  joinEl.classList.toggle('busy', on);
  connectBtn.disabled = on || digits().length !== 6;
  // the same button retries, unless retrying can't help
  const retry = error && error !== 'kicked' && error !== 'nortc';
  connectLabel.textContent = t(on ? 'connecting' : retry ? 'retry' : 'connect');
}

function setError(reason) {
  error = reason;
  const el = $('join-error');
  el.hidden = !reason;
  el.classList.remove('note');
  el.textContent = reason ? t(ERRORS[reason] || 'errNetwork') : '';
  setBusy(busy);
}

// The same place, for word on a try that's still going
function showNote(key) {
  const el = $('join-error');
  el.hidden = false;
  el.classList.add('note');
  el.textContent = t(key);
}

codeInput.addEventListener('input', () => {
  // The caret stays by the same digit: a new value would put it at the end,
  // and the digit typed over a wrong one in the middle would land there
  const before = codeInput.value.slice(0, codeInput.selectionStart).replace(/\D/g, '').length;
  setCodeField(digits());
  const caret = before > 3 ? before + 1 : before;
  codeInput.setSelectionRange(caret, caret);
  // a new code while one is joining gives up on that one
  if (busy) { ++session; const l = link; link = null; l?.close(); setBusy(false); setError(null); }
  if (error) setError(null); else setBusy(false);
});

form.addEventListener('submit', e => {
  e.preventDefault();
  const d = digits();
  if (d.length !== 6 || busy) return;
  codeInput.blur();
  wantFullscreen();
  connect(d);
});

// ---------- Layout ----------

// The car hints which layout suits its game; a pick in the menu wins, and
// is kept per app
const layoutKey = () => 'layout.' + (hello.app || '-');
let layout = null, active = null, painted = [];

function applyLayout() {
  const saved = store.get(layoutKey());
  const want = saved === 'stick' || saved === 'dpad' ? saved : hello.layout;
  for (const b of sheetEl.querySelectorAll('[data-set-layout]')) b.setAttribute('aria-checked', b.dataset.setLayout === want);
  if (want === layout) return;
  releaseAll();
  layout = want;
  for (const c of controls) c.hidden = c.dataset.layout !== want;
  active = controls.find(c => c.dataset.layout === want);
  painted = [...active.querySelectorAll('[data-btn], [data-arm]')];
  paint(state.buttons);
}

// ---------- Touch ----------

// With the phone's rotation locked, the page never turns: the controller is
// then drawn on its side (pad.css, body.turned), its top along the screen's
// right edge. Touches come in the screen's own directions, so they're turned
// to match before anything is worked out from them.
const portrait = matchMedia('(orientation: portrait)');
const turned = () => portrait.matches && document.body.classList.contains('turned');
const at = (x, y) => (turned() ? [y, -x] : [x, y]);
// an element's top left corner and middle, the same way round
const cornerOf = r => (turned() ? at(r.right, r.top) : [r.left, r.top]);
const middleOf = r => at(r.left + r.width / 2, r.top + r.height / 2);

const DEAD = 0.12;   // of a stick's radius, so a resting thumb sends 0
const SLANT = 0.45;  // D-pad: a direction counts past ~27° off the other axis
const touches = new Map();   // touch id -> what that finger holds
const NEUTRAL = { buttons: 0, axes: [0, 0, 0, 0], lt: 0, rt: 0 };
let state = NEUTRAL;
const round = v => Math.round(v * 1000) / 1000 || 0;

function start(id, x, y) {
  const el = document.elementFromPoint(x, y);
  if (!el || !padEl.contains(el) || el.closest('.ui')) return false;
  const zone = el.closest('.zone');
  if (zone && zone.dataset.stick != null && !zone.classList.contains('held')) {
    // the stick's middle goes where the thumb landed, so it starts at rest
    const [left, top] = cornerOf(zone.getBoundingClientRect()), stick = zone.firstElementChild;
    const [ox, oy] = at(x, y);
    zone.classList.add('held');
    stick.style.left = `${ox - left}px`;
    stick.style.top = `${oy - top}px`;
    touches.set(id, { kind: 'stick', zone, stick, knob: stick.firstElementChild, axis: +zone.dataset.stick, r: +zone.dataset.r, ox, oy, x: 0, y: 0 });
  } else if (zone && zone.dataset.dpad != null) {
    const rect = zone.querySelector('.dpad').getBoundingClientRect();
    const [cx, cy] = middleOf(rect);
    const t = { kind: 'dpad', cx, cy, size: rect.width, bits: 0 };
    touches.set(id, t);
    dpadMove(t, ...at(x, y));
  } else {
    // buttons, or empty space a thumb may slide from onto a button
    touches.set(id, { kind: 'btn', bit: bitAt(el) });
  }
  return true;
}

function bitAt(el) {
  const btn = el && padEl.contains(el) ? el.closest('[data-btn]') : null;
  return btn ? +btn.dataset.btn : null;
}

function move(id, x, y) {
  const t = touches.get(id);
  if (!t) return;
  if (t.kind === 'stick') stickMove(t, ...at(x, y));
  else if (t.kind === 'dpad') dpadMove(t, ...at(x, y));
  else t.bit = bitAt(document.elementFromPoint(x, y));
}

function stickMove(t, x, y) {
  let dx = x - t.ox, dy = y - t.oy;
  const d = Math.hypot(dx, dy);
  if (d > t.r) { dx *= t.r / d; dy *= t.r / d; }
  t.knob.style.transform = `translate(${dx}px, ${dy}px)`;
  const m = Math.min(d / t.r, 1);
  if (m < DEAD) { t.x = t.y = 0; return; }
  // past the dead zone the stick still reaches 1 at the rim
  const s = (m - DEAD) / (1 - DEAD) / (t.r * m);
  t.x = round(dx * s);
  t.y = round(dy * s);
}

function dpadMove(t, x, y) {
  const dx = x - t.cx, dy = y - t.cy, d = Math.hypot(dx, dy);
  let bits = 0;
  // a small dead spot in the middle, like a real pad's pivot
  if (d > t.size * 0.08) {
    const ux = dx / d, uy = dy / d;
    if (uy < -SLANT) bits |= 1 << 12;
    if (uy > SLANT) bits |= 1 << 13;
    if (ux < -SLANT) bits |= 1 << 14;
    if (ux > SLANT) bits |= 1 << 15;
  }
  t.bits = bits;
}

function end(id) {
  const t = touches.get(id);
  if (!t) return;
  touches.delete(id);
  if (t.kind === 'stick') {
    t.zone.classList.remove('held');
    t.stick.style.left = t.stick.style.top = t.knob.style.transform = '';
  }
}

// Works out the pad from every finger, and sends it if anything changed
function commit() {
  let buttons = 0;
  const axes = [0, 0, 0, 0];
  for (const t of touches.values()) {
    if (t.kind === 'btn') { if (t.bit != null) buttons |= 1 << t.bit; }
    else if (t.kind === 'dpad') buttons |= t.bits;
    else { axes[t.axis] = t.x; axes[t.axis + 1] = t.y; }
  }
  const lt = buttons >> 6 & 1, rt = buttons >> 7 & 1;
  if (buttons === state.buttons && axes.every((v, i) => v === state.axes[i])) return;
  if (buttons & ~state.buttons) buzz(12);
  if (buttons !== state.buttons) paint(buttons);
  state = { buttons, axes, lt, rt };
  link?.send(state);
}

function paint(buttons) {
  for (const el of painted) el.classList.toggle('on', !!(buttons & 1 << +(el.dataset.btn ?? el.dataset.arm)));
}

// Lets go of everything: on a layout change, the menu, the phone turning
function releaseAll(send = true) {
  for (const id of [...touches.keys()]) end(id);
  if (send) commit();
  else { state = NEUTRAL; paint(0); }
}

// A touch the browser never ended (it can drop them) is let go of when a
// later event shows the finger gone
function prune(list) {
  const live = new Set([...list].map(t => t.identifier));
  for (const id of touches.keys()) if (id !== 'mouse' && !live.has(id)) end(id);
}

padEl.addEventListener('touchstart', e => {
  prune(e.touches);
  let took = false;
  for (const ct of e.changedTouches) if (start(ct.identifier, ct.clientX, ct.clientY)) took = true;
  // stops zoom, the long-press menu and the click that would follow
  if (took) e.preventDefault();
  commit();
}, { passive: false });

padEl.addEventListener('touchmove', e => {
  let ours = false;
  for (const ct of e.changedTouches) if (touches.has(ct.identifier)) { ours = true; move(ct.identifier, ct.clientX, ct.clientY); }
  // a finger on Apps or the menu button is left alone, so its tap still clicks
  if (ours) { e.preventDefault(); commit(); }
}, { passive: false });

function touchEnd(e) {
  for (const ct of e.changedTouches) end(ct.identifier);
  prune(e.touches);
  commit();
  wantFullscreen();   // a tap counts as a user gesture on touchend, not touchstart
}
padEl.addEventListener('touchend', touchEnd);
padEl.addEventListener('touchcancel', touchEnd);

// A mouse works too, one control at a time, for trying it on a computer
padEl.addEventListener('pointerdown', e => {
  if (e.pointerType !== 'mouse' || e.button !== 0) return;
  if (start('mouse', e.clientX, e.clientY)) { e.preventDefault(); commit(); }
});
addEventListener('pointermove', e => {
  if (e.pointerType === 'mouse' && touches.has('mouse')) { move('mouse', e.clientX, e.clientY); commit(); }
});
addEventListener('pointerup', e => {
  if (e.pointerType === 'mouse' && touches.has('mouse')) { end('mouse'); commit(); }
});

addEventListener('contextmenu', e => { if (e.target !== codeInput) e.preventDefault(); });
addEventListener('gesturestart', e => e.preventDefault());   // pinch zoom on iPhone
portrait.addEventListener('change', () => releaseAll());

// Kept, so a phone with its rotation locked is asked only once
document.body.classList.toggle('turned', store.get('turned') === '1');
$('turn').addEventListener('click', () => {
  store.set('turned', '1');
  document.body.classList.add('turned');
});

// ---------- Apps button and menu ----------

// Closing the car's game takes a second tap within 3 s, so a stray thumb
// near the top doesn't end it
let homeTimer = 0;
homeBtn.addEventListener('click', () => {
  clearTimeout(homeTimer);
  if (homeBtn.classList.contains('confirm')) {
    homeBtn.classList.remove('confirm');
    link?.home();
    return;
  }
  homeBtn.classList.add('confirm');
  homeTimer = setTimeout(() => homeBtn.classList.remove('confirm'), 3000);
});

$('more').addEventListener('click', () => {
  releaseAll();
  sheetEl.hidden = false;
});
$('sheet-close').addEventListener('click', () => { sheetEl.hidden = true; });
sheetEl.addEventListener('click', e => { if (e.target === sheetEl) sheetEl.hidden = true; });
addEventListener('keydown', e => { if (e.key === 'Escape') sheetEl.hidden = true; });

for (const b of sheetEl.querySelectorAll('[data-set-layout]')) {
  b.addEventListener('click', () => {
    const want = b.dataset.setLayout;
    // matching the car's hint again drops the override, so a later hint applies
    store.set(layoutKey(), want === hello.layout ? null : want);
    applyLayout();
  });
}

$('vib').addEventListener('click', () => {
  vibrateOn = !vibrateOn;
  store.set('vibrate', vibrateOn ? null : 'off');
  $('vib').setAttribute('aria-checked', vibrateOn);
  buzz(30);
});

// The code comes up on the car's screen, over the game if one is open
$('invite').addEventListener('click', () => {
  link?.invite();
  sheetEl.hidden = true;
});

$('disconnect').addEventListener('click', leave);

// ---------- Screen awake, full screen ----------

let wake = null;
async function keepAwake() {
  if (!connected || wake || document.visibilityState !== 'visible' || !navigator.wakeLock) return;
  try {
    const lock = await navigator.wakeLock.request('screen');
    if (!connected) { lock.release(); return; }
    wake = lock;
    lock.addEventListener('release', () => { if (wake === lock) wake = null; });
  } catch {}
}
function releaseWake() {
  wake?.release().catch(() => {});
  wake = null;
}
// The lock ends whenever the page is hidden; fingers lifted then never
// send their touchend here
document.addEventListener('visibilitychange', () => {
  // back from another app, full screen is gone: the next tap asks for it again
  if (document.hidden) { releaseAll(); fullscreenTried = false; return; }
  keepAwake();
  // a try that was given up on is worth another now that someone is looking
  if (error === 'network' && !busy && !connected && digits() === code) connect(code);
});

// Android only: full screen hides the browser's bars, and then the screen
// can be locked sideways. Both need a tap first, and either may refuse.
// iPhone Safari has neither.
const android = /Android/i.test(navigator.userAgent);
let fullscreenTried = false;
function wantFullscreen() {
  if (!android || fullscreenTried || !document.fullscreenEnabled || document.fullscreenElement) return;
  fullscreenTried = true;
  document.documentElement.requestFullscreen({ navigationUI: 'hide' })
    .then(() => screen.orientation?.lock?.('landscape'))
    .catch(() => {});
}
function leaveFullscreen() {
  fullscreenTried = false;
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  try { screen.orientation?.unlock?.(); } catch {}
}

// ---------- Start ----------

const first = (hash.get('r') || '').replace(/\D/g, '');
if (first.length === 6) {
  setCodeField(first);
  connect(first);
} else {
  showJoin();
  setBusy(false);
}
