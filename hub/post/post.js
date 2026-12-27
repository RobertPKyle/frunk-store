// The phone's page for "Post to X", from the code on the car's screen
// (xpost.js). It shows the post as apps/api/x.js will send it, and the button
// goes to X's sign-in. X comes back by way of that function, which adds what
// came of it to this page's address: ok=<the post's id>, or e=<why not>.
import { APPS } from '../padwire.js';

const T = {
  en: {
    title: 'Post to X', go: 'Sign in to X and post', see: 'See your post', write: 'Write it myself in X', open: 'Open X to post', privacy: 'Privacy',
    fine: 'This goes out as soon as you allow it on X’s page. The sign-in is used for this one post and isn’t kept.',
    ok: 'Posted.', no: 'Nothing was posted, as you didn’t allow it.', old: 'That sign-in ran out, or came back in another browser. Nothing was posted. Please try again.',
    same: 'X doesn’t take the same post twice. Write it yourself to change the words.', busy: 'No more posts can go out from here today. You can still write it yourself in X.',
    fail: 'X didn’t take the post. Try again, or write it yourself in X.', load: 'Can’t load the post. Check the connection, then reload this page.', none: 'Tap Post to X on the car’s screen and scan the code again.',
  },
  de: {
    title: 'Auf X posten', go: 'Bei X anmelden und posten', see: 'Deinen Post ansehen', write: 'Selbst in X schreiben', open: 'X zum Posten öffnen', privacy: 'Datenschutz',
    fine: 'Der Post geht raus, sobald du es auf der Seite von X erlaubst. Die Anmeldung gilt nur für diesen einen Post und wird nicht gespeichert.',
    ok: 'Gepostet.', no: 'Es wurde nichts gepostet, weil du es nicht erlaubt hast.', old: 'Die Anmeldung ist abgelaufen oder in einem anderen Browser zurückgekommen. Es wurde nichts gepostet. Bitte versuche es erneut.',
    same: 'X nimmt denselben Post nicht zweimal an. Schreib ihn selbst, um den Text zu ändern.', busy: 'Heute können von hier keine Posts mehr rausgehen. Du kannst ihn aber selbst in X schreiben.',
    fail: 'X hat den Post nicht angenommen. Versuche es erneut oder schreib ihn selbst in X.', load: 'Der Post lässt sich nicht laden. Prüfe die Verbindung und lade die Seite neu.', none: 'Tippe auf dem Bildschirm im Auto auf „Auf X posten“ und scanne den Code erneut.',
  },
  nb: {
    title: 'Legg ut på X', go: 'Logg inn på X og legg ut', see: 'Se innlegget ditt', write: 'Skriv det selv i X', open: 'Åpne X for å legge ut', privacy: 'Personvern',
    fine: 'Innlegget legges ut så snart du tillater det på siden til X. Innloggingen brukes bare til dette ene innlegget og lagres ikke.',
    ok: 'Lagt ut.', no: 'Ingenting ble lagt ut, siden du ikke tillot det.', old: 'Innloggingen gikk ut på tid eller kom tilbake i en annen nettleser. Ingenting ble lagt ut. Prøv igjen.',
    same: 'X tar ikke imot det samme innlegget to ganger. Skriv det selv for å endre teksten.', busy: 'Det kan ikke legges ut flere innlegg herfra i dag. Du kan fortsatt skrive det selv i X.',
    fail: 'X tok ikke imot innlegget. Prøv igjen, eller skriv det selv i X.', load: 'Kan ikke laste innlegget. Sjekk tilkoblingen og last siden på nytt.', none: 'Trykk på «Legg ut på X» på skjermen i bilen, og skann koden på nytt.',
  },
  nl: {
    title: 'Post op X', go: 'Inloggen bij X en posten', see: 'Bekijk je post', write: 'Zelf schrijven in X', open: 'Open X om te posten', privacy: 'Privacy',
    fine: 'De post wordt geplaatst zodra je dat op de pagina van X toestaat. De login wordt alleen voor deze ene post gebruikt en niet bewaard.',
    ok: 'Geplaatst.', no: 'Er is niets geplaatst, omdat je het niet hebt toegestaan.', old: 'De login is verlopen of kwam terug in een andere browser. Er is niets geplaatst. Probeer het opnieuw.',
    same: 'X accepteert dezelfde post geen twee keer. Schrijf hem zelf om de tekst te veranderen.', busy: 'Vandaag kunnen er geen posts meer vanaf hier worden geplaatst. Je kunt hem nog wel zelf in X schrijven.',
    fail: 'X heeft de post niet geaccepteerd. Probeer het opnieuw of schrijf hem zelf in X.', load: 'Kan de post niet laden. Controleer de verbinding en laad deze pagina opnieuw.', none: 'Tik op het scherm in de auto op ‘Post op X’ en scan de code opnieuw.',
  },
  ja: {
    title: 'Xに投稿', go: 'Xにログインして投稿', see: '投稿を見る', write: 'Xで自分で書く', open: 'Xを開いて投稿', privacy: 'プライバシー',
    fine: 'Xのページで許可すると、すぐに投稿されます。ログインはこの1件の投稿だけに使い、保存しません。',
    ok: '投稿しました。', no: '許可されなかったため、投稿されませんでした。', old: 'ログインの期限が切れたか、別のブラウザーに戻りました。投稿されていません。もう一度お試しください。',
    same: 'Xは同じ内容を続けて投稿できません。文を変えるには、自分で書いてください。', busy: '今日はここからこれ以上投稿できません。Xで自分で書くことはできます。',
    fail: 'Xに投稿できませんでした。もう一度試すか、Xで自分で書いてください。', load: '投稿を読み込めません。接続を確認して、ページを再読み込みしてください。', none: '車の画面で「Xに投稿」をタップして、もう一度コードを読み取ってください。',
  },
  ko: {
    title: 'X에 게시', go: 'X에 로그인하고 게시', see: '내 게시물 보기', write: 'X에서 직접 쓰기', open: 'X를 열어 게시', privacy: '개인정보',
    fine: 'X 페이지에서 허용하면 바로 게시됩니다. 로그인은 이 게시물 하나에만 쓰이고 저장되지 않습니다.',
    ok: '게시했습니다.', no: '허용하지 않아 아무것도 게시되지 않았습니다.', old: '로그인이 만료되었거나 다른 브라우저로 돌아왔습니다. 아무것도 게시되지 않았습니다. 다시 시도하세요.',
    same: 'X는 같은 게시물을 두 번 받지 않습니다. 문구를 바꾸려면 직접 쓰세요.', busy: '오늘은 여기서 더 게시할 수 없습니다. X에서 직접 쓸 수는 있습니다.',
    fail: 'X가 게시물을 받지 않았습니다. 다시 시도하거나 X에서 직접 쓰세요.', load: '게시물을 불러올 수 없습니다. 연결을 확인한 뒤 페이지를 새로 고치세요.', none: '차량 화면에서 ‘X에 게시’를 누르고 코드를 다시 스캔하세요.',
  },
  'zh-Hans': {
    title: '发布到 X', go: '登录 X 并发布', see: '查看你的帖子', write: '自己在 X 上写', open: '打开 X 发布', privacy: '隐私',
    fine: '你在 X 的页面上同意后，帖子会立即发布。登录只用于这一条帖子，不会保存。',
    ok: '已发布。', no: '你没有同意，所以没有发布任何内容。', old: '登录已过期，或返回到了另一个浏览器。没有发布任何内容，请重试。',
    same: 'X 不接受重复的帖子。想改文字，请自己写。', busy: '今天无法再从这里发布了。你仍然可以自己在 X 上写。',
    fail: 'X 没有接受这条帖子。请重试，或自己在 X 上写。', load: '无法加载帖子。请检查网络连接，然后重新加载页面。', none: '请在车内屏幕上点按“发布到 X”，然后重新扫描二维码。',
  },
  'zh-Hant': {
    title: '發佈到 X', go: '登入 X 並發佈', see: '查看你的貼文', write: '自己在 X 上寫', open: '開啟 X 發佈', privacy: '隱私權',
    fine: '你在 X 的頁面上同意後，貼文會立即發佈。登入只用於這一則貼文，不會保存。',
    ok: '已發佈。', no: '你沒有同意，所以沒有發佈任何內容。', old: '登入已逾時，或返回到另一個瀏覽器。沒有發佈任何內容，請再試一次。',
    same: 'X 不接受重複的貼文。想改文字，請自己寫。', busy: '今天無法再從這裡發佈了。你仍然可以自己在 X 上寫。',
    fail: 'X 沒有接受這則貼文。請再試一次，或自己在 X 上寫。', load: '無法載入貼文。請檢查網路連線，然後重新載入頁面。', none: '請在車內螢幕上點按「發佈到 X」，然後重新掃描 QR 碼。',
  },
};

const $ = id => document.getElementById(id);
const q = new URLSearchParams(location.search);
const lang = Object.hasOwn(T, q.get('l') || '') ? q.get('l') : 'en';
const t = key => T[lang][key] ?? T.en[key];

document.documentElement.lang = lang;
document.title = `${t('title')} · frunk.store`;
for (const node of document.querySelectorAll('[data-t]')) node.textContent = t(node.dataset.t);

function say(key, good = false) {
  $('msg').textContent = t(key);
  $('msg').classList.toggle('good', good);
  $('msg').hidden = false;
}

async function main() {
  const app = q.get('app') || '', done = /^\d{5,25}$/.test(q.get('ok') || '') && q.get('ok');
  const e = ['no', 'old', 'same', 'busy', 'fail'].includes(q.get('e')) ? q.get('e') : null;
  if (done) say('ok', true);
  else if (e) say(e);
  if (!app) { if (!e) say('none'); return; }

  let post;
  try {
    // an iPhone on iOS 15 has no AbortSignal.timeout, and goes without the limit
    const res = await fetch(`${APPS}/api/x?${new URLSearchParams({ app })}`, { credentials: 'omit', signal: AbortSignal.timeout?.(20000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    post = await res.json();
  } catch { if (!done && !e) say('load'); return; }
  $('text').textContent = post.text;
  $('picture').src = post.picture;
  $('picture').alt = `${post.name} · frunk.store`;
  $('post').hidden = false;

  if (done) {
    $('see').href = `https://x.com/i/status/${done}`;
    $('see').hidden = false;
    return;
  }
  // after "the same post twice", signing in again would only end the same way
  const direct = post.direct && e !== 'same';
  $('write').href = post.write;
  $('write').hidden = false;
  if (!direct) { $('write').className = 'go'; $('write').textContent = t(e === 'same' ? 'write' : 'open'); return; }
  $('form').action = `${APPS}/api/x`;
  $('form').elements.app.value = app;
  $('form').elements.lang.value = lang;
  $('form').hidden = $('fine').hidden = false;
}

// One tap is enough; a second would start a second sign-in. Coming back with
// the browser's Back button shows the page as it was left, so it's undone then.
const button = $('form').querySelector('button');
$('form').addEventListener('submit', () => setTimeout(() => { button.disabled = true; }));
addEventListener('pageshow', () => { button.disabled = false; });

main();
