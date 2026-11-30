const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const $ = (id) => document.getElementById(id);
window.addEventListener('error', (e) => invoke('log', { msg: `${e.message} @${e.lineno}` }));
// CSP что-то заблокировал — пишем в лог, чтобы не сломалось молча
window.addEventListener('securitypolicyviolation', (e) => invoke('log', { msg: `CSP: ${e.violatedDirective} ${e.blockedURI}` }));
window.addEventListener('unhandledrejection', (e) => invoke('log', { msg: String(e.reason) }));

let FLEET = 6;     // сколько кораблей-записей видно сразу (из настроек)
let all = [];      // вся история (новые сверху)
let found = [];    // после поиска
let sel = 0;       // выбранная запись (индекс в found)
let pos = 0, goal = 0; // прокрутка списка в px: где он сейчас и куда плавно доезжает
let axOk = true;
let glassMode = false;
let allSel = false;     // ⌘A — выбраны все найденные записи
let altHeld = false;    // зажат ⌥ — подсматриваем выбранный секрет
let revealed = null;    // { id, text } — открытый сейчас секрет // Liquid Glass: под кораблями системное стекло macOS
const thumbs = new Map(); // id → data URL (подгружаем по требованию)

// ---------- форматирование ----------
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const base = (p) => p.split('/').filter(Boolean).pop() || p;

function ago(t) {
  const s = (Date.now() - t) / 1000;
  if (s < 45) return 'только что';
  if (s < 3600) return `${Math.round(s / 60)} мин`;
  if (s < 86400) return `${Math.round(s / 3600)} ч`;
  const d = new Date(t);
  const y = new Date(); y.setDate(y.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return 'вчера';
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
}

const isLink = (s) => /^https?:\/\/\S+$/.test(s.trim());
const isCode = (s) => s.includes('\n') && /[{};=<>()]/.test(s) && /^\s{2,}|\t/m.test(s);

// Класс корабля: маркировка на борту и цвет
function kindOf(it) {
  if (it.secret) return { mark: 'SECRET', c: '--c-secret' };
  if (it.kind === 'image') return { mark: 'IMAGE', c: '--c-image' };
  if (it.kind === 'files') return { mark: it.files.length > 1 ? 'FILES' : 'FILE', c: '--c-files' };
  if (isLink(it.text)) return { mark: 'LINK', c: '--c-link' };
  if (isCode(it.text)) return { mark: 'CODE', c: '--c-code' };
  return { mark: 'TEXT', c: '--c-text' };
}

function titleOf(it) {
  if (it.kind === 'image') return `${it.w} × ${it.h}`;
  if (it.kind === 'files') {
    const n = it.files.length;
    return n === 1 ? base(it.files[0]) : `${base(it.files[0])} и ещё ${n - 1}`;
  }
  const t = it.text.trim();
  const line = t.split('\n').find((l) => l.trim()) || t;
  return line.trim().slice(0, 200);
}

// ---------- флот ----------
function filter() {
  const q = $('q').value.trim().toLowerCase();
  found = !q ? all : all.filter((it) =>
    (it.kind === 'text' && it.text.toLowerCase().includes(q)) ||
    (it.secret && it.secret.includes(q)) ||
    (it.kind === 'files' && it.files.some((f) => f.toLowerCase().includes(q))) ||
    (it.kind === 'image' && 'картинка изображение скриншот image'.includes(q)) ||
    it.app.toLowerCase().includes(q));
  sel = Math.min(sel, Math.max(0, found.length - 1));
}

// ---------- прокрутка: список едет попиксельно, выделение при этом не трогаем ----------
let rowH = 54, P = 68; // высота корабля и шаг строя (корабль + промежуток), меряем по факту
let shown = '';        // какие строки сейчас в DOM: «первая:сколько»
const scrolls = () => found.length > FLEET;
const maxPos = () => Math.max(0, (found.length - FLEET) * P);
const clampPos = (v) => Math.max(0, Math.min(maxPos(), v));
const jump = (v) => { pos = goal = clampPos(v); vel = 0; slot = -1; hl = NaN; };
// Прокрутка держит место выделения в окне: была выделена 3-я видимая строка — при прокрутке
// выделенной остаётся 3-я, под неё по очереди подъезжают записи (как стрелками). -1 — не держим
let slot = -1;
// первая отрисованная строка и сколько строк нужно: пока список между строками — на одну больше
function rowsWanted() {
  const o = Math.max(0, Math.floor(pos / P + 1e-4));
  return [o, Math.min(found.length - o, betweenRows() ? FLEET + 1 : FLEET)];
}
// список стоит между строками: рисуем лишнюю строку и включаем маску — одно условие на оба
// (раньше пороги расходились, и лишняя строка без маски вылезала поверх поиска)
const betweenRows = () => pos - Math.max(0, Math.floor(pos / P + 1e-4)) * P > 0.5;
// от этой строки считаются ⌘1…⌘0 и «ещё N ниже»: первая видимая почти целиком
const baseRow = () => Math.min(Math.round(pos / P), Math.max(0, found.length - FLEET));
// подкатить список так, чтобы запись i была видна целиком
function showRow(i) {
  if (!scrolls()) return;
  const top = i * P;
  if (top < goal) goal = top;
  else if (top > goal + (FLEET - 1) * P) goal = top - (FLEET - 1) * P;
  goal = clampPos(goal);
}

function render() {
  pos = clampPos(pos); goal = clampPos(goal);
  const [o, cnt] = rowsWanted();
  shown = `${o}:${cnt}`;
  const q = $('q').value.trim();
  $('count').textContent = all.length ? (q ? `${found.length} / ${all.length}` : `${all.length}`) : '';
  const list = $('list');
  if (!found.length) {
    list.innerHTML = `<div class="ship clip empty">${all.length ? 'Ничего не нашлось' : 'Буфер пуст — скопируй что-нибудь ⌘C'}</div>`;
  } else {
    // Строки переиспользуем по записи, создаём только въезжающие: новый элемент со стеклом
    // (backdrop-filter) WebKit рисует не с первого кадра — при пересоздании цвет строки мигал
    list.querySelectorAll('.clip.empty').forEach((e) => e.remove());
    const old = new Map([...list.querySelectorAll('.clip[data-id]')].map((e) => [e.dataset.id, e]));
    let prev = null;
    found.slice(o, o + cnt).forEach((it, k) => {
      const i = o + k, id = String(it.id);
      let el = old.get(id);
      if (el) old.delete(id); else el = document.createElement('div');
      const { mark, c } = kindOf(it);
      const meta = [ago(it.t), it.app].filter(Boolean).join(' · ');
      const thumb = it.kind === 'image' && thumbs.get(it.id) ? `<img class="thumb" src="${thumbs.get(it.id)}">` : '';
      const cls = `ship clip${i === sel || allSel ? ' sel' : ''}`;
      if (el.className !== cls) el.className = cls;
      el.dataset.i = i; el.dataset.id = id;
      if (el._c !== c) { el.style.setProperty('--c', `var(${c})`); el._c = c; el._rgb = null; }
      const html = `<span class="nav l"></span><span class="nav r"></span>
          <div class="info">
            <span class="mark">${mark}<kbd class="hk"></kbd><em>${esc(meta)}</em></span>
            ${titleHtml(it, mark)}
          </div>
          ${thumb}`;
      if (el._html !== html) { el.innerHTML = html; el._html = html; }
      const next = prev ? prev.nextSibling : list.firstChild;
      if (el !== next) list.insertBefore(el, next);
      prev = el;
    });
    old.forEach((e) => e.remove());
    found.slice(o, o + cnt).forEach((it) => { if (it.kind === 'image') loadThumb(it.id); });
  }
  $('hint').innerHTML = hintHtml();
  closeGap();
  const c = list.querySelectorAll('.clip[data-id]');
  // шаг из CSS, а не из offsetTop: при дробном сдвиге offsetTop округляется
  if (c.length) { rowH = c[0].offsetHeight; P = rowH + (parseFloat(getComputedStyle(list).rowGap) || 0); }
  applyScroll();
  paintHk();
  paintSel(0);
  // корабли перестроились: сразу ставим их в текущую фазу покачивания, без кадра «на месте»
  measurePanels();
  swayPanels(0);
  syncGlass();
  fit();
}

// ---------- анимации: удаление, смыкание строя, закрытие ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let flip = null; // id → где корабль стоял до перестройки (offsetTop)
let gapTimer = 0;
// После удаления корабли не прыгают, а плавно подтягиваются на освободившееся место;
// новый, приплывший снизу, мягко проявляется
function closeGap() {
  if (!flip) return;
  for (const el of $('list').querySelectorAll('.clip[data-id]')) {
    const old = flip.get(el.dataset.id);
    el.style.transition = 'none';
    if (old == null) {
      el.style.opacity = '0';
      void el.offsetWidth;
      el.style.transition = 'opacity .4s ease';
      el.style.opacity = '';
    } else if (Math.abs(old - el.offsetTop) > 0.5) {
      el.style.translate = `0 ${old - el.offsetTop}px`;
      void el.offsetWidth;
      el.style.transition = 'translate .42s cubic-bezier(.2, .8, .2, 1)';
      el.style.translate = '0 0';
    }
  }
  flip = null;
  // после анимации возвращаем обычные переходы (подсветка выбора и т. п.)
  clearTimeout(gapTimer);
  gapTimer = setTimeout(() => $('list').querySelectorAll('.clip[data-id]').forEach((el) => { el.style.transition = ''; el.style.translate = ''; }), 480);
}

// Текущий сдвиг, масштаб и прозрачность от CSS-анимаций — чтобы стекло Liquid Glass шло следом
function animOf(el) {
  const cs = getComputedStyle(el);
  let tx = 0, ty = 0, sc = 1;
  if (cs.translate && cs.translate !== 'none') { const [a, b] = cs.translate.split(' '); tx = parseFloat(a) || 0; ty = parseFloat(b) || 0; }
  if (cs.scale && cs.scale !== 'none') sc = parseFloat(cs.scale) || 1;
  return { tx, ty, sc, a: parseFloat(cs.opacity) };
}

// ---------- Liquid Glass ----------
// Без своей подкраски — как у системных меню: прозрачность и тонировку стекла берёт из настроек macOS
// (Оформление → Liquid Glass, «Уменьшить прозрачность») и меняет на лету. Выбор рисует CSS поверх стекла.
function tintOf(el) {
  if (el.classList.contains('ax')) return [1, 0.72, 0.47, 0.2];
  // выделение — цвет самого стекла, сила по --k (перелив между строками)
  const k = el._k || 0;
  if (k > 0.01) {
    if (!el._rgb) {
      const hex = getComputedStyle(el).getPropertyValue('--c').trim().replace('#', '');
      el._rgb = [0, 2, 4].map((j) => parseInt(hex.slice(j, j + 2), 16) / 255);
    }
    return [...el._rgb, r2(k * GLASS_TINT)];
  }
  return null;
}
const GLASS_TINT = 0.5; // насыщенность цвета стекла у выделенной строки

// ---------- выделение цветом ----------
// hl — где сейчас «подсветка» в индексах строк (дробная). Пока прокрутка держит место выделения,
// подсветка стоит на этом месте окна, а строки проезжают сквозь неё; иначе мягко догоняет sel.
// Сила цвета строки = 1 − расстояние до hl (в строках): уходящая гаснет, подъезжающая наливается.
let hl = NaN;
// Значки ⌘1…⌘0 — от первой видимой строки; пересчитываем, как только она сменилась
let hkBase = -1;
function paintHk() {
  hkBase = baseRow();
  const n = Math.min(10, FLEET);
  for (const el of $('list').querySelectorAll('.clip[data-i]')) {
    const k = +el.dataset.i - hkBase, hk = el.querySelector('.hk');
    hk.hidden = k < 0 || k >= n;
    if (!hk.hidden) hk.textContent = `⌘${(k + 1) % 10}`;
  }
}
function paintSel(dt) {
  if (slot >= 0) hl = pos / P + slot;
  else if (!Number.isFinite(hl) || !dt) { if (!Number.isFinite(hl)) hl = sel; }
  else hl = Math.abs(sel - hl) < 0.002 ? sel : hl + (sel - hl) * (1 - Math.exp(-dt * SCROLL_EASE));
  for (const el of $('list').querySelectorAll('.clip[data-i]')) {
    const k = allSel ? 1 : Math.max(0, 1 - Math.abs(+el.dataset.i - hl));
    if (Math.abs(k - (el._k ?? -1)) < 0.004) continue;
    el._k = k;
    el.style.setProperty('--k', k.toFixed(3));
  }
}
const r2 = (v) => Math.round(v * 100) / 100;
let glassSent = '';
function syncGlass() {
  if (!glassMode || !panels) return;
  const f = animOf($('fleet'));
  // корабли списка срезаются по окошку прокрутки
  const clip = scrolls() ? vpClip().map((v) => r2(v + f.ty)) : null;
  const panes = panels.map((p) => {
    const m = animOf(p.el);
    const s = p.s * m.sc;
    const w = p.w * s, h = p.h * s;
    return {
      x: r2(p.x + m.tx + f.tx + (p.w - w) / 2), y: r2(p.y + m.ty + f.ty + (p.h - h) / 2),
      w: r2(w), h: r2(h), r: r2(18 * s), tint: tintOf(p.el), a: r2(m.a * f.a),
      clip: clip && p.el.parentNode === $('list') ? clip : null,
    };
  });
  // высота окна тоже в ключе: стёкла AppKit считаются от низа окна, после fit их надо переставить
  const key = JSON.stringify(panes) + innerHeight;
  if (key === glassSent) return; // ничего не сдвинулось — не дёргаем AppKit
  glassSent = key;
  invoke('glass_layout', { panes });
}
// Тёмная тема: системные серые панели, без неба, качки, стекла и свечения
let plainMode = false;
function setPlain(on) {
  plainMode = on;
  document.documentElement.classList.toggle('plain', on);
  if (on) { swayOn = swayAmp = 0; if (panels) for (const p of panels) p.el.style.transform = ''; }
}
// применить настройки стиля (тема важнее стекла и качки)
async function applyStyle(p) {
  setPlain(p.plain);
  swayOn = p.float && !p.plain ? 1 : 0;
  if (p.plain) swayAmp = 0;
  const g = p.glass && !p.plain;
  if (g !== glassMode) await setGlass(g);
}
async function setGlass(on) {
  glassMode = on && (await invoke('glass_available'));
  document.documentElement.classList.toggle('glass', glassMode);
  swayRot = glassMode ? 0 : 1;
  glassSent = '';
  if (glassMode) syncGlass(); else invoke('glass_layout', { panes: [] });
}

// Окно — ровно по высоте флота
let lastH = 0;
function fit() {
  const h = Math.ceil($('fleet').getBoundingClientRect().height);
  if (h && Math.abs(h - lastH) > 1) { lastH = h; invoke('fit', { h }); }
}

async function loadThumb(id) {
  if (thumbs.has(id)) return;
  thumbs.set(id, null);
  const url = await invoke('thumb', { id });
  if (!url) return;
  thumbs.set(id, url);
  render();
}

function titleHtml(it, mark) {
  if (!it.secret) return `<span class="title${mark === 'CODE' ? ' mono' : ''}">${esc(titleOf(it))}</span>`;
  if (revealed && revealed.id === it.id) return `<span class="title mono shown">${esc(revealed.text.trim().split('\n')[0])}</span>`;
  return `<span class="title"><span class="dots">••••••••••</span><span class="slabel">${esc(it.secret)}</span></span>`;
}
function hintHtml() {
  if (allSel) return `выбрано все: <b>${found.length}</b> · <b>⌫</b> удалить · <b>Esc</b> отмена`;
  const more = found.length - (baseRow() + FLEET);
  const secret = found[sel]?.secret ? ' · <b>⌥</b> показать' : '';
  return `${more > 0 ? `ещё <b>${more}</b> ниже · ` : ''}<b>↑↓</b> выбрать · <b>⌘C</b> копировать${secret || ' · <b>⌫</b> удалить'}`;
}

// Секрет виден, только пока зажат ⌥ и он выбран
async function updateReveal() {
  const it = found[sel];
  const want = altHeld && it && it.secret ? it.id : null;
  if ((revealed?.id ?? null) === want) return;
  revealed = want ? { id: want, text: (await invoke('reveal', { id: want })) || '' } : null;
  render();
}

function select(i) {
  if (!found.length) return;
  if (allSel) { allSel = false; sel = Math.max(0, Math.min(found.length - 1, i)); render(); return; }
  sel = Math.max(0, Math.min(found.length - 1, i));
  slot = -1; // стрелки и клик: теперь список едет за выделением, а не наоборот
  showRow(sel); // список плавно подъезжает к выделению (кадр за кадром в scrollStep)
  document.querySelectorAll('.clip').forEach((el) => el.classList.toggle('sel', +el.dataset.i === sel));
  const h = $('hint'); if (h) h.innerHTML = hintHtml();
  if (altHeld || revealed) updateReveal();
}

// ---------- действия ----------
// Вставка: выбранный корабль чуть «вспыхивает», флот растворяется, уходя вверх, — и вставляем
let closing = false;
async function use(mode, i = sel) {
  const it = found[i];
  if (!it || closing) return;
  closing = true;
  if (allSel) { allSel = false; render(); }
  if (i !== sel) select(i);
  $('fleet').classList.add('closing');
  await sleep(190);
  await invoke('pick', { id: it.id, mode }); // есть ли доступ для вставки — решает Rust в момент вставки
}
// Удаление: корабль мягко уплывает вправо и тает, остальные смыкают строй
let removing = false;
async function removeSel() {
  const it = found[sel];
  if (!it || removing) return;
  removing = true;
  const el = document.querySelector('.clip.sel');
  if (el) { el.classList.add('leaving'); await sleep(300); }
  flip = new Map([...$('list').querySelectorAll('.clip[data-id]')].map((e) => [e.dataset.id, e.offsetTop]));
  await invoke('remove', { id: it.id });
  removing = false;
}

// ⌘A: выбираем весь найденный флот; ⌫ — удаляем его целиком
function selectAll() {
  if (!found.length) return;
  allSel = true;
  render();
}
async function removeAll() {
  if (removing || !found.length) return;
  removing = true;
  const ids = found.map((it) => it.id);
  // корабли уплывают по очереди, сверху вниз
  $('list').querySelectorAll('.clip[data-id]').forEach((el, k) => setTimeout(() => el.classList.add('leaving'), k * 45));
  await sleep(300 + Math.min(FLEET, found.length) * 45);
  allSel = false;
  sel = 0; jump(0);
  await invoke('remove_many', { ids });
  removing = false;
}

document.addEventListener('keyup', (e) => { if (e.key === 'Alt') { altHeld = false; updateReveal(); } });
window.addEventListener('blur', () => { altHeld = false; updateReveal(); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Alt') { altHeld = true; updateReveal(); return; }
  const k = e.key, code = e.code;
  if (e.metaKey && code === 'KeyA') { e.preventDefault(); selectAll(); return; }
  if (allSel) {
    if (k === 'Backspace' || k === 'Delete') { e.preventDefault(); removeAll(); return; }
    if (k === 'Escape') { e.preventDefault(); allSel = false; render(); return; }
  }
  if (k === 'ArrowDown') { e.preventDefault(); select(sel + 1); }
  else if (k === 'ArrowUp') { e.preventDefault(); select(sel - 1); }
  else if (k === 'PageDown') { e.preventDefault(); select(sel + FLEET); }
  else if (k === 'PageUp') { e.preventDefault(); select(sel - FLEET); }
  else if (k === 'Enter' || (e.metaKey && code === 'KeyV')) { e.preventDefault(); use('paste'); }
  else if (e.metaKey && code === 'KeyC' && !window.getSelection().toString()) { e.preventDefault(); use('copy'); }
  else if (k === 'Backspace' && (e.metaKey || !$('q').value)) { e.preventDefault(); removeSel(); } // в поиске ⌫ стирает текст
  else if (e.metaKey && /^Digit\d$/.test(code)) { // ⌘1…⌘9, ⌘0 — видимые корабли сверху вниз
    e.preventDefault();
    const n = +code.slice(5) || 10;
    const b = baseRow();
    if (b + n - 1 < Math.min(found.length, b + FLEET)) use('paste', b + n - 1);
  }
  else if (k === 'Escape') {
    e.preventDefault();
    if ($('q').value) { $('q').value = ''; sel = 0; filter(); render(); } else invoke('hide_window');
  }
});
$('gear').addEventListener('click', () => invoke('open_settings'));
$('q').addEventListener('input', () => { allSel = false; sel = 0; jump(0); filter(); render(); });
$('list').addEventListener('click', (e) => { const r = e.target.closest('.clip[data-i]'); if (r) select(+r.dataset.i); });
$('list').addEventListener('dblclick', (e) => { const r = e.target.closest('.clip[data-i]'); if (r) use('paste', +r.dataset.i); });
// ---------- прокрутка: колёсико/трекпад и ползунок ----------
// Окошко списка: высота ровно FLEET кораблей, лишнее срезается; пока список между строками — края мягко тают
// Окошко шире места строк на промежуток сверху и снизу (--vpad): затухание идёт только там,
// строки на своих местах всегда целые. vpSlots — [верх, низ] мест строк, vpClip — где срезать стекло
const vpPad = () => parseFloat(getComputedStyle($('vp')).paddingTop) || 0;
function vpClip() {
  const vp = $('vp'), d = vpPad() / 2;
  return [vp.offsetTop + d, vp.offsetTop + vp.offsetHeight - d];
}
function applyScroll() {
  const on = scrolls(), o = +shown.split(':')[0];
  $('vp').classList.toggle('scroll', on);
  $('vp').style.height = on ? `${(FLEET - 1) * P + rowH + 2 * vpPad()}px` : '';
  $('list').style.marginTop = on ? `${-(pos - o * P).toFixed(2)}px` : '';
  $('vp').classList.toggle('moving', on && betweenRows());
  edgeRows(on, o);
  layoutSb();
}
// Уезжающая строка срезается и тает сама (clip-path + прозрачность на ней же). Маску на окошко
// не вешаем: в WebKit маска родителя отрезает стеклу строк небо позади — backdrop-filter терял
// голубой оттенок неба, и на время прокрутки все строки сереели
function edgeRows(on, o) {
  const vp = $('vp'), pad = vpPad();
  const top0 = vp.offsetTop + pad, bot0 = top0 + (FLEET - 1) * P + rowH, frac = pos - o * P;
  for (const el of $('list').querySelectorAll('.clip[data-i]')) {
    let clip = '', fade = '';
    if (on) {
      const top = top0 - frac + (+el.dataset.i - o) * P, bot = top + rowH;
      const over = Math.max(0, top0 - top, bot - bot0); // насколько строка ушла с места в промежуток
      if (over > 0.5) {
        const t = Math.max(0, top0 - pad / 2 - top), b = Math.max(0, bot - (bot0 + pad / 2));
        if (t || b) clip = `inset(${t.toFixed(1)}px -60px ${b.toFixed(1)}px -60px)`;
        fade = Math.max(0, 1 - over / (rowH * 0.75)).toFixed(3);
      }
    }
    if (el._clip !== clip) { el.style.clipPath = clip; el._clip = clip; }
    if (el._fade !== fade) { el.style.setProperty('--fade', fade); el._fade = fade; }
  }
}
// кадр: pos плавно догоняет goal; сменились строки — перерисовка, иначе только сдвиг
function scrollStep(dt) {
  if (pos === goal && !vel) return;
  // пружина с критическим затуханием: старт с нулевой скорости, без рывка в первом кадре и без отскока;
  // новый шаг посреди перехода подхватывает текущую скорость — цепочка шагов идёт одним движением
  for (let t = dt; t > 0; t -= 1 / 240) {
    const h = Math.min(t, 1 / 240);
    vel += (SPRING * SPRING * (goal - pos) - 2 * SPRING * vel) * h;
    pos += vel * h;
  }
  if (Math.abs(goal - pos) < 0.25 && Math.abs(vel) < 6) { pos = goal; vel = 0; }
  followSlot();
  const [o, cnt] = rowsWanted();
  if (`${o}:${cnt}` !== shown) { render(); return; }
  applyScroll();
  if (baseRow() !== hkBase) paintHk(); // номера переключаются на середине перехода, а не после его конца
  document.querySelectorAll('.clip[data-i]').forEach((el) => el.classList.toggle('sel', allSel || +el.dataset.i === sel));
  measurePanels();
  if (!plainMode) swayPanels(0);
  const h = $('hint'); if (h) h.innerHTML = hintHtml();
}
// при прокрутке выделение остаётся на своём месте в окне
function followSlot() {
  if (slot < 0) return;
  const i = Math.min(found.length - 1, baseRow() + slot);
  if (i === sel) return;
  sel = i;
  if (altHeld || revealed) updateReveal();
}
// начало прокрутки колесом/ползунком: запоминаем, на каком месте окна выделение
function holdSlot() {
  if (slot < 0) slot = Math.max(0, Math.min(FLEET - 1, sel - baseRow()));
}
const SCROLL_EASE = 16; // догон цвета выделения при стрелках: больше — быстрее
const SPRING = 24;      // жёсткость пружины прокрутки: больше — быстрее (переход на строку ≈ 0.25 с)
let vel = 0;            // скорость прокрутки, px/с
// Строки всегда стоят на своих местах: колесо/трекпад листают по целой строке, переход анимируется
const snapRow = (v) => clampPos(Math.round(v / P) * P);
function settle() { if (!sbDrag) goal = snapRow(goal); }
let wheelAcc = 0, wheelIdle = 0;
window.addEventListener('wheel', (e) => {
  if (sbDrag || closing || !scrolls()) return;
  holdSlot();
  const step = P * 0.75; // столько пикселей жеста — одна строка
  wheelAcc += e.deltaMode === 1 ? e.deltaY * step / 3 : e.deltaY;
  const n = Math.trunc(wheelAcc / step);
  if (n) {
    wheelAcc -= n * step;
    const g = snapRow(goal + n * P);
    if (g === goal) wheelAcc = 0; // упёрлись в край — не копим
    goal = g;
  }
  clearTimeout(wheelIdle);
  wheelIdle = setTimeout(() => { wheelAcc = 0; }, 180);
}, { passive: true });

// Ползунок справа от строя: длина — доля видимого, положение — где мы во всём списке
let sbDrag = null; // { y, top } — откуда тянем
function sbGeom() {
  const h = $('sb').clientHeight, n = found.length;
  const th = Math.max(16, Math.round(h * FLEET / n * 0.6));
  return { h, th, span: Math.max(1, h - th) };
}
function layoutSb() {
  const sb = $('sb'), vp = $('vp'), a = $('list').querySelector('.clip[data-id]');
  if (!scrolls() || !a) { sb.hidden = true; return; }
  sb.hidden = false;
  const pad = vpPad();
  sb.style.top = `${vp.offsetTop + pad}px`;
  sb.style.height = `${vp.offsetHeight - 2 * pad}px`;
  sb.style.left = `${a.offsetLeft + a.offsetWidth + 3}px`;
  const g = sbGeom();
  $('sb-thumb').style.height = `${g.th}px`;
  $('sb-thumb').style.translate = `0 ${(g.span * pos / Math.max(1, maxPos())).toFixed(2)}px`;
}
$('sb').addEventListener('mousedown', (e) => e.preventDefault()); // фокус остаётся в поиске
$('sb-thumb').addEventListener('pointerdown', (e) => {
  e.preventDefault(); e.stopPropagation();
  $('sb-thumb').setPointerCapture(e.pointerId);
  holdSlot();
  sbDrag = { y: e.clientY, top: sbGeom().span * pos / Math.max(1, maxPos()) };
  $('sb').classList.add('drag');
});
// тянем — список едет следом попиксельно (с тем же мягким догоном)
$('sb-thumb').addEventListener('pointermove', (e) => {
  if (!sbDrag) return;
  const g = sbGeom();
  goal = snapRow((sbDrag.top + e.clientY - sbDrag.y) / g.span * maxPos()); // и ползунок — по целым строкам
});
const sbEnd = () => { if (!sbDrag) return; sbDrag = null; $('sb').classList.remove('drag'); settle(); };
$('sb-thumb').addEventListener('pointerup', sbEnd);
$('sb-thumb').addEventListener('pointercancel', sbEnd);
// клик по дорожке — страница вверх/вниз
$('sb').addEventListener('pointerdown', (e) => {
  if (e.target !== $('sb')) return;
  holdSlot();
  const r = $('sb-thumb').getBoundingClientRect();
  goal = clampPos(Math.round(goal / P) * P + (e.clientY < r.top ? -FLEET : FLEET) * P);
});
$('ax-btn').addEventListener('click', async () => {
  await invoke('ax_status', { prompt: true });
  checkAx();
});

// ---------- анимация (только пока окно видно) ----------
let visible = false, rafId = 0, lastFrame = 0, selfTested = false;
function frame(now) {
  if (!visible || document.hidden) { rafId = 0; return; }
  const dt = Math.min(0.25, (now - lastFrame) / 1000);
  lastFrame = now;
  scrollStep(dt);
  paintSel(dt);
  if (!plainMode) drawSky(dt);
  syncGlass();
  rafId = requestAnimationFrame(frame);
}

// Плашка про «Универсальный доступ»: пока она видна, перепроверяем раз в 2 секунды —
// исчезает сама, как только разрешение включат в Системных настройках
let axTimer = 0;
async function checkAx() {
  axOk = await invoke('ax_status', { prompt: false });
  if ($('ax').hidden !== axOk) { $('ax').hidden = axOk; render(); }
  clearTimeout(axTimer);
  if (!axOk && visible) axTimer = setTimeout(checkAx, 2000);
}

// Сброс делаем при закрытии, пока окна не видно: к следующему открытию всё уже на месте
// (пустой поиск, выбрана самая свежая запись, высота окна подогнана) — ничего не дёргается
function resetFleet() {
  altHeld = false; revealed = null; allSel = false;
  closing = false; removing = false; flip = null; sbDrag = null; $('sb').classList.remove('drag');
  // флот возвращается на место мгновенно — пока окно скрыто
  const fl = $('fleet');
  fl.style.transition = 'none';
  fl.classList.remove('closing');
  void fl.offsetWidth;
  fl.style.transition = '';
  $('q').value = '';
  sel = 0; jump(0);
  filter(); render();
}
function onShown() {
  $('q').focus();
  checkAx();
}

// QUASAR_SELFTEST=stars: космос + плавающие панели без стекла, листаем — для записи экрана
async function starsTest() {
  const p0 = await invoke('get_prefs');
  await applyStyle({ ...p0, glass: false, plain: false, float: true }); render();
  const mark = (m) => invoke('log', { msg: `stars ${performance.now().toFixed(0)} ${m}` });
  await sleep(2000); mark('arrows');
  for (let i = 0; i < 3; i++) { select(sel + 1); await sleep(500); }
  mark('wheel');
  for (let j = 0; j < 4; j++) { for (let i = 0; i < 12; i++) { window.dispatchEvent(new WheelEvent('wheel', { deltaY: 6 })); await sleep(16); } await sleep(450); }
  mark('idle'); await sleep(2000);
  mark('done'); await applyStyle(p0); render();
}

// Самотест прокрутки (QUASAR_SELFTEST=1): трекпад, доводка до строки, стрелки, края — состояние в log
async function selfTest() {
  // обход режимов: в каждом выделена 2-я строка, в лог — вычисленные цвета надписей (для screencapture)
  const tour = async (name) => {
    await sleep(700);
    const el = document.querySelector('.clip.sel'), cs = (q) => getComputedStyle(el.querySelector(q)).color;
    invoke('log', { msg: `tour ${name}: k=${el.style.getPropertyValue('--k')} mark=${cs('.mark')} meta=${cs('.mark em')} hk=${cs('.hk')}/${getComputedStyle(el.querySelector('.hk')).backgroundColor}` });
    await sleep(1600);
  };
  await sleep(900); select(1);
  const p0 = await invoke('get_prefs');
  await setGlass(true); await tour('glass');
  await setGlass(false); render(); await tour('stars');
  setPlain(true); render(); await tour('plain');
  await applyStyle(p0); render();
  // значки на середине перехода: строка прошла половину пути — номер уже у неё
  const hks = () => [...document.querySelectorAll('.clip[data-i]')].map((e) => `${e.dataset.i}:${e.querySelector('.hk').hidden ? '-' : e.querySelector('.hk').textContent}`).join(' ');
  holdSlot(); goal = P * 0.6; await sleep(600); invoke('log', { msg: `hk at 0.6 row: base=${baseRow()} ${hks()} (want 1:⌘1 2:⌘2 3:⌘3)` });
  goal = 0; await sleep(600); invoke('log', { msg: `hk back: ${hks()}` });
  const st = (tag) => invoke('log', { msg: `selftest ${tag}: n=${found.length} fleet=${FLEET} pos=${pos.toFixed(1)} goal=${goal.toFixed(1)} rows=${shown} base=${baseRow()} sel=${sel} P=${P} vp=${$('vp').style.height} moving=${$('vp').classList.contains('moving')} thumb=${$('sb-thumb').style.translate}` });
  const wheel = async (dy, k) => { for (let i = 0; i < k; i++) { window.dispatchEvent(new WheelEvent('wheel', { deltaY: dy })); await sleep(16); } };
  await sleep(900); select(2); await sleep(300); st('start sel=2 (3-я строка)');
  holdSlot(); goal = P * 2.5; await sleep(2500); st(`hold half row: k=${[...document.querySelectorAll('.clip[data-i]')].map((e) => e.dataset.i + ':' + (e._k ?? 0).toFixed(2)).join(' ')}`); // кадр для screencapture: перелив
  goal = snapRow(goal); await sleep(500);
  await wheel(5, 20); st('wheel +100px: goal must be 68 (1 row)');
  await sleep(600); st('settled');
  await wheel(-4, 30); await sleep(600); st('wheel -120px: goal must be 0');
  await wheel(6, 60); await sleep(700); st('wheel +360px: goal must be 7*68=476');
  // остановка в 0.2px от строки — раньше тут лишняя строка вылезала на поиск
  holdSlot(); goal = pos = 5 * P - 0.2; render(); await sleep(50); st('almost row (moving must be true if rows=…:4)');
  goal = 5 * P; await sleep(400); st('row 5: sel must be base+2 = 7');
  holdSlot(); goal = maxPos(); await sleep(900); st('end: sel must be last');
  select(sel + 1); await sleep(900); st('arrow down → back to sel');
  holdSlot(); goal = 0; await sleep(900); st('top: sel must be base+2 = 2');
  // CSP: миниатюры приходят как data:-картинки — должны грузиться; окно настроек — открываться без нарушений
  await new Promise((ok) => { const im = new Image(); im.onload = () => { invoke('log', { msg: 'selftest csp data-img ok' }); ok(); }; im.onerror = () => { invoke('log', { msg: 'selftest csp data-img BLOCKED' }); ok(); }; im.src = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='; });
  invoke('open_settings'); await sleep(1500);
  invoke('log', { msg: 'selftest done' });
}

(async () => {
  const p0 = await invoke('get_prefs');
  FLEET = p0.rows;
  swayOn = swayAmp = p0.float && !p0.plain ? 1 : 0;
  all = await invoke('items');
  filter(); render();
  await applyStyle(p0);
  checkAx(); // при запуске: доступ уже есть — плашки не будет и при первом открытии
  await listen('prefs', async (e) => {
    FLEET = e.payload.rows;
    await applyStyle(e.payload);
    render();
  });
  await listen('items', (e) => {
    const keepId = found[sel]?.id;
    all = e.payload;
    filter();
    const j = found.findIndex((it) => it.id === keepId);
    // выбранную запись удалили — выделение остаётся на том же месте (на следующей)
    sel = !visible ? 0 : j >= 0 ? j : Math.min(sel, Math.max(0, found.length - 1));
    if (!visible) jump(0);
    render();
  });
  await listen('visible', (e) => {
    visible = e.payload;
    if (!visible) resetFleet();
    if (visible) {
      onShown();
      if (!selfTested && (selfTested = true)) invoke('selftest').then((m) => m === 'stars' ? starsTest() : m && selfTest());
      if (!rafId) { lastFrame = performance.now(); rafId = requestAnimationFrame(frame); }
    }
  });
})();
