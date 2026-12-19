import { api, el, toast, copyText, STATIC, segmentAfter } from './api.js';
import { openEditor, renderEdited, canvasBlob } from './editor.js';
import { prepareImage, UPLOAD_QUALITY as JPEG_QUALITY } from './upload.js';
import { readHint, placeTiles } from './hint.js';
import { makeTile, loadTileImage, drawSketch } from './sketch.js';
import { t, lang, setText, setTitle, errorKey, formatDateTime, onLangChange, useEventLang } from './i18n.js';

const eid = segmentAfter('e'), cid = segmentAfter('c');
const $ = (id) => document.getElementById(id);
const STORE_KEY = 'fanwall:sent';
const MAX_MESSAGE = 280;
const DAY = 86400e3;
const VIEWS = ['loading', 'error', 'form', 'sending', 'waiting', 'done'];

let info = null;
let consentLang = null; // the language of the consent text on screen, sent with each submission
// The picked photo. base is the resized, unedited copy (kept so the fan can re-edit or reset
// without losing quality); blob is what gets sent, with the fan's edit applied.
let photo = null; // { base, edit, blob, url, editable }
const queue = []; // items waiting to upload, oldest first
let sending = false;
let foreground = null; // the item the person is watching on the sending/waiting screens
let retryTimer = null;
let retryDelay = 0;

function show(view) {
  for (const v of VIEWS) $(`view-${v}`).hidden = v !== view;
  $('hero').hidden = view === 'done'; // the Sent card takes its place: one gradient card per screen
  renderBanner();
  renderSketch('mine'); // hidden on the Sent screen, which has its own
}
const current = () => VIEWS.find((v) => !$(`view-${v}`).hidden);

function showError(titleKey, textKey, vars) {
  setText($('error-title'), titleKey, vars);
  setText($('error-text'), textKey, vars);
  show('error');
}

// ---------- saved submissions (this device only) ----------
function loadSaved() {
  try {
    const list = JSON.parse(localStorage.getItem(STORE_KEY) || '[]');
    return Array.isArray(list) ? list.filter((e) => e && e.at > Date.now() - 90 * DAY) : [];
  } catch {
    return [];
  }
}
function writeSaved(list) {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(list)); } catch {}
}
function remember(entry) {
  writeSaved([...loadSaved(), entry]);
  renderMine();
}
function forget(pred) {
  writeSaved(loadSaved().filter((e) => !pred(e)));
  renderMine();
}

// ---------- "your photo on the wall" sketch ----------
// Only this fan's own photos, from this device's list, on a rough color grid of the wall's
// picture (public/js/hint.js). Nothing about other fans, and nothing in it counts.
let hintPromise = null;
function getHint() {
  hintPromise ??= api(`/api/fan/${encodeURIComponent(eid)}/${encodeURIComponent(cid)}/hint`)
    .then((r) => readHint(r.hint))
    .catch(() => { hintPromise = null; return readHint(null); }); // plain grid now, try again next time
  return hintPromise;
}

const sketchStop = { done: () => {}, mine: () => {} };
const sketchRun = { done: 0, mine: 0 };
async function renderSketch(which, { fresh = false } = {}) {
  const run = ++sketchRun[which];
  const fig = $(`${which}-sketch`);
  const mine = loadSaved()
    .filter((e) => e.eid === eid && e.cid === cid && typeof e.tile === 'string' && e.tile.startsWith('data:image/') && Array.isArray(e.rgb))
    .sort((a, b) => a.at - b.at);
  if (STATIC || !info || !mine.length || (which === 'mine' && current() === 'done')) {
    sketchStop[which]();
    fig.hidden = true;
    return;
  }
  const grid = await getHint();
  const imgs = await Promise.all(mine.map((e) => loadTileImage(e.tile)));
  if (run !== sketchRun[which]) return; // a newer render started meanwhile
  const cells = placeTiles(grid, mine.map((e) => e.rgb));
  setText($(`${which}-sketch-caption`), which === 'done' ? 'fan.sketch.caption' : 'fan.sketch.mine', { name: info.cosplayer.name });
  fig.hidden = false; // before drawing: the canvas takes its width from the page
  sketchStop[which]();
  sketchStop[which] = drawSketch($(`${which}-sketch-canvas`), grid,
    mine.map((e, i) => ({ img: imgs[i], cell: cells[i] })), { fresh: fresh ? mine.length - 1 : -1 });
}

function renderMine() {
  const mine = loadSaved().filter((e) => e.eid === eid && e.cid === cid).reverse();
  $('mine-empty').hidden = mine.length > 0;
  $('mine-list').replaceChildren(...mine.map((e) => el('li', {},
    el('div', {},
      el('strong', { text: t(e.kind === 'photo' ? 'fan.mine.photo' : 'fan.mine.note') }),
      el('span', { class: 'muted small', text: ` · ${formatDateTime(e.at)}` }),
      el('div', { class: 'small mono', text: e.code })),
    el('button', { type: 'button', class: 'link small', text: t('common.delete'), onclick: () => deleteSaved(e) }))));
  renderSketch('mine');
}

async function deleteSaved(e) {
  if (!confirm(t('fan.mine.confirmDelete'))) return;
  try {
    await api('/api/fan/delete', { method: 'POST', json: { id: e.id, code: e.code } });
    toast(t('common.deleted'));
    forget((x) => x.id === e.id);
  } catch (err) {
    if (err.status === 404) {
      toast(t('fan.mine.alreadyRemoved'));
      forget((x) => x.id === e.id);
    } else {
      toast(err.message, { error: true });
    }
  }
}

$('code-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const code = $('code-input').value.trim();
  if (!code) return;
  try {
    await api('/api/fan/delete', { method: 'POST', json: { code } });
    toast(t('common.deleted'));
    $('code-input').value = '';
    const norm = (c) => c.toUpperCase().replace(/[^0-9A-Z]/g, '');
    forget((x) => norm(x.code) === norm(code));
  } catch (err) {
    toast(err.message, { error: true });
  }
});

// ---------- photo ----------
// Same alphabet and length as the server's codes. Sent with the upload so a retry after a lost
// response is recognized as the same submission instead of creating a duplicate.
const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
function newDeleteCode() {
  const s = [...crypto.getRandomValues(new Uint8Array(12))].map((b) => CODE_ALPHABET[b & 31]).join('');
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
}

function setPhoto(p) {
  if (photo) URL.revokeObjectURL(photo.url);
  photo = p ? { ...p, url: URL.createObjectURL(p.blob) } : null;
  $('preview').hidden = !photo;
  $('photo-edit').hidden = !photo?.editable;
  setText($('photo-edit'), photo?.edit ? 'fan.photo.changeEdit' : 'fan.photo.edit');
  $('photo-pick').hidden = Boolean(photo);
  $('preview-missing').hidden = true;
  $('preview-img').hidden = false;
  if (photo) $('preview-img').src = photo.url;
  else $('preview-img').removeAttribute('src');
}

$('preview-img').addEventListener('error', () => {
  if (!photo) return;
  $('preview-img').hidden = true;
  $('preview-missing').hidden = false;
});

for (const input of [$('photo-camera'), $('photo-library')]) {
  input.addEventListener('change', async () => {
    const file = input.files[0];
    input.value = '';
    if (!file) return;
    if (file.type && !file.type.startsWith('image/')) return formError('error.not_image');
    formError('');
    $('photo-busy').hidden = false;
    try {
      const base = await prepareImage(file);
      setPhoto({ base: base ?? file, edit: null, blob: base ?? file, editable: Boolean(base) });
    } finally {
      $('photo-busy').hidden = true;
    }
    $('photo-remove').focus();
  });
}

// The fan edits their own photo before sending, so the cosplayer doesn't have to fix every photo later.
// The edit is applied to the photo that gets sent; the cosplayer can still edit on top of it.
$('photo-edit').addEventListener('click', () => {
  const p = photo;
  let blob = null;
  openEditor({ load: () => createImageBitmap(p.base), edit: p.edit, title: t('fan.editor.title'), saveLabel: t('fan.editor.done') }, {
    save: async (edit) => {
      if (edit) {
        const bmp = await createImageBitmap(p.base);
        try { blob = await canvasBlob(renderEdited(bmp, edit), JPEG_QUALITY); } finally { bmp.close(); }
      }
      return edit;
    },
    onClose: (saved, edit) => {
      if (saved && photo === p) setPhoto({ ...p, edit, blob: edit ? blob : p.base });
      $('photo-edit').focus();
    },
  });
});

$('photo-remove').addEventListener('click', () => {
  setPhoto(null);
  $('photo-library').focus();
});

// ---------- form ----------
function updateCounter() {
  const n = [...$('message').value].length;
  $('counter').textContent = `${n} / ${MAX_MESSAGE}`;
  $('counter').classList.toggle('near', n > MAX_MESSAGE - 20 && n <= MAX_MESSAGE);
  $('counter').classList.toggle('over', n > MAX_MESSAGE);
}
$('message').addEventListener('input', updateCounter);

// key is a catalog key (or '' to clear), so the message follows a language switch.
function formError(key, vars) {
  setText($('form-error'), key, vars);
}

function resetForm() {
  setPhoto(null);
  $('message').value = '';
  $('consent').checked = false; // consent is given per submission
  updateCounter();
  formError('');
}

function restoreForm(item) {
  setPhoto(item.photo);
  $('message').value = item.message;
  $('name').value = item.name;
  $('credit').checked = item.credit;
  updateCounter();
}

$('view-form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (STATIC) return formError('fan.form.demoOff');
  const message = $('message').value.trim();
  if (!photo && !message) return formError('fan.form.empty');
  if ([...message].length > MAX_MESSAGE) return formError('fan.form.tooLong', { max: MAX_MESSAGE });
  if (!$('consent').checked) {
    formError('fan.form.needConsent');
    return $('consent').focus();
  }
  const item = {
    message, name: $('name').value.trim(), credit: $('credit').checked,
    photo: photo && { base: photo.base, edit: photo.edit, blob: photo.blob, editable: photo.editable },
    blob: photo?.blob ?? null, kind: photo ? 'photo' : 'note', code: newDeleteCode(), consentLang,
  };
  // The tile for the sketch, made now while the upload runs. Stays on this device.
  item.look = item.blob ? makeTile(item.blob).catch(() => null) : Promise.resolve(null);
  queue.push(item);
  foreground = item;
  resetForm();
  show(retryTimer ? 'waiting' : 'sending');
  $('progress').removeAttribute('value');
  processQueue();
});

// ---------- upload queue ----------
function upload(item, onProgress) {
  return new Promise((resolve) => {
    const form = new FormData();
    form.append('consent', '1');
    form.append('consentLang', item.consentLang);
    form.append('code', item.code);
    if (item.message) form.append('message', item.message);
    if (item.name) form.append('name', item.name);
    if (item.credit) form.append('credit', '1');
    if (item.blob) form.append('photo', item.blob, 'photo');
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/fan/${encodeURIComponent(eid)}/${encodeURIComponent(cid)}/submit`);
    xhr.responseType = 'json';
    xhr.timeout = 120e3;
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    xhr.onload = () => {
      const body = xhr.response ?? {};
      if (xhr.status === 201) return resolve({ ok: true, body });
      // error: { key, vars } for the server's error code, ready for t() or setText().
      if (xhr.status === 429 || xhr.status >= 500) {
        return resolve({
          transient: true, retryAfter: Number(xhr.getResponseHeader('Retry-After')) || 0,
          error: body.error ? errorKey(body, xhr.status) : null,
        });
      }
      resolve({ error: errorKey(body, xhr.status) });
    };
    xhr.onerror = xhr.ontimeout = () => resolve({ transient: true, retryAfter: 0 });
    xhr.send(form);
  });
}

async function processQueue() {
  if (sending || !queue.length) return renderBanner();
  clearTimeout(retryTimer);
  retryTimer = null;
  sending = true;
  const item = queue[0];
  if (item === foreground && current() === 'waiting') show('sending');
  const r = await upload(item, (p) => { if (item === foreground) $('progress').value = p; });
  sending = false;

  if (r.ok) {
    queue.shift();
    retryDelay = 0;
    const look = await item.look; // { tile, rgb } for a photo, else null
    remember({ id: r.body.id, code: r.body.deleteCode, eid, cid, kind: item.kind, at: Date.now(), ...look });
    if (item === foreground) {
      foreground = null;
      setText($('done-text'), 'fan.done.text', { name: info.cosplayer.name });
      $('done-code').textContent = r.body.deleteCode;
      $('done-code-details').open = false;
      show('done');
      if (look) renderSketch('done', { fresh: true });
      else { sketchStop.done(); $('done-sketch').hidden = true; }
      $('send-another').focus();
    } else {
      toast(t('fan.queue.sentLater'));
    }
    return processQueue();
  }

  if (r.transient) {
    retryDelay = Math.min(60, retryDelay ? retryDelay * 2 : 5);
    retryTimer = setTimeout(processQueue, Math.max(r.retryAfter, retryDelay) * 1000);
    if (r.error) setText($('waiting-text'), 'fan.waiting.retryWith', { message: t(r.error.key, r.error.vars) });
    else setText($('waiting-text'), 'fan.waiting.text');
    if (item === foreground || current() === 'sending') show('waiting');
    return renderBanner();
  }

  // Permanent failure (validation, closed, full): give the content back so nothing is lost.
  queue.shift();
  if (item === foreground) {
    foreground = null;
    restoreForm(item);
    show('form');
    formError(r.error.key, r.error.vars);
    $('form-error').scrollIntoView({ block: 'center' });
  } else {
    toast(t('fan.queue.failed', { message: t(r.error.key, r.error.vars) }), { error: true });
  }
  processQueue();
}

// The fan's own uploads still waiting for a connection; nothing about anyone else's.
function renderBanner() {
  const waiting = queue.length;
  const banner = $('queue-banner');
  const onScreen = ['form', 'done'].includes(current());
  banner.hidden = !(waiting && onScreen);
  setText(banner, 'fan.queue.banner', { count: waiting });
}

window.addEventListener('online', () => { retryDelay = 0; processQueue(); });
window.addEventListener('beforeunload', (e) => {
  if (queue.length) { e.preventDefault(); e.returnValue = ''; }
});

$('retry-now').addEventListener('click', () => { retryDelay = 0; processQueue(); });
$('write-another').addEventListener('click', () => { foreground = null; show('form'); });
$('send-another').addEventListener('click', () => { show('form'); $('photo-library').focus(); });
$('copy-code').addEventListener('click', () => copyText($('done-code').textContent, 'code'));

// ---------- start ----------
function renderInfo() {
  const { event, cosplayer } = info;
  const name = cosplayer.name;
  setTitle('fan.docTitleFor', { name });
  $('event-name').textContent = event.name;
  setText($('title'), 'fan.titleFor', { name });
  setText($('lead'), 'fan.leadFor', { name });
  $('character').textContent = cosplayer.character;
  $('character').hidden = !cosplayer.character;
  renderFollow(cosplayer);
  setText($('credit-text'), 'fan.creditFor', { name });
  setText($('send'), 'fan.sendTo', { name });
  renderConsent();
}

// "Follow {name}" with where it goes (instagram.com/name), so fans can see the address before tapping.
// The server only hands out http(s) links; checked again here before it becomes an href.
function renderFollow(cosplayer) {
  let u = null;
  try { u = cosplayer.link ? new URL(cosplayer.link) : null; } catch {}
  const ok = u && /^https?:$/.test(u.protocol);
  $('follow').hidden = !ok;
  if (!ok) return $('follow').removeAttribute('href');
  $('follow').href = u.href;
  setText($('follow-text'), 'fan.followFor', { name: cosplayer.name });
  $('follow-host').textContent = (u.hostname.replace(/^www\./, '') + decodeURIComponentSafe(u.pathname)).replace(/\/$/, '');
}
const decodeURIComponentSafe = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

// The consent text in the page language. The fan agrees to the words on screen, so a language
// switch clears the box and the submission records the language they ticked it in.
function renderConsent() {
  const next = info.consent[lang] ? lang : 'en';
  if (consentLang && consentLang !== next) $('consent').checked = false;
  consentLang = next;
  const consent = info.consent[next];
  $('consent-title').textContent = consent.title;
  $('consent-points').replaceChildren(...consent.points.map((p) =>
    el('div', {}, el('dt', { text: p.h }), el('dd', { text: p.t }))));
  $('consent-text').textContent = consent.checkbox;
}

onLangChange(() => {
  renderMine();
  if (info) renderConsent();
});

renderMine();
try {
  info = await api(`/api/fan/${encodeURIComponent(eid)}/${encodeURIComponent(cid)}`);
  await useEventLang(info.event.lang);
  renderInfo();
  if (info.open) getHint(); // ready for the Sent screen
  if (info.open) show('form');
  else showError('fan.closed.title', 'fan.closed.text', { name: info.cosplayer.name });
} catch (err) {
  // fetch rejects with TypeError when offline; anything else is the server saying no.
  if (err instanceof TypeError) showError('offline.title', 'offline.text');
  else showError('fan.invalid.title', 'fan.invalid.text');
}
