const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const $ = (id) => document.getElementById(id);
window.addEventListener('error', (e) => invoke('log', { msg: `${e.message} @${e.lineno}` }));
window.addEventListener('unhandledrejection', (e) => invoke('log', { msg: String(e.reason) }));

const FLEET = 6;   // сколько кораблей-записей видно сразу
let all = [];      // вся история (новые сверху)
let found = [];    // после поиска
let sel = 0;       // выбранная запись (индекс в found)
let off = 0;       // первая видимая запись
let axOk = true;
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
    (it.kind === 'files' && it.files.some((f) => f.toLowerCase().includes(q))) ||
    (it.kind === 'image' && 'картинка изображение скриншот image'.includes(q)) ||
    it.app.toLowerCase().includes(q));
  sel = Math.min(sel, Math.max(0, found.length - 1));
}

function clampOff() {
  if (sel < off) off = sel;
  if (sel >= off + FLEET) off = sel - FLEET + 1;
  off = Math.max(0, Math.min(off, Math.max(0, found.length - FLEET)));
}

function render() {
  clampOff();
  const q = $('q').value.trim();
  $('count').textContent = all.length ? (q ? `${found.length} / ${all.length}` : `${all.length}`) : '';
  const list = $('list');
  if (!found.length) {
    list.innerHTML = `<div class="ship clip empty">${all.length ? 'Ничего не нашлось' : 'Буфер пуст — скопируй что-нибудь ⌘C'}</div>`;
  } else {
    list.innerHTML = found.slice(off, off + FLEET).map((it, k) => {
      const i = off + k;
      const { mark, c } = kindOf(it);
      const meta = [ago(it.t), it.app].filter(Boolean).join(' · ');
      const thumb = it.kind === 'image' && thumbs.get(it.id) ? `<img class="thumb" src="${thumbs.get(it.id)}">` : '';
      return `
        <div class="ship clip${i === sel ? ' sel' : ''}" data-i="${i}" style="--c: var(${c})">
          <span class="nav l"></span><span class="nav r"></span>
          <div class="info">
            <span class="mark">${mark}<i>· ${String(i + 1).padStart(2, '0')}</i><em>${esc(meta)}</em></span>
            <span class="title${mark === 'CODE' ? ' mono' : ''}">${esc(titleOf(it))}</span>
          </div>
          ${thumb}
        </div>`;
    }).join('');
    found.slice(off, off + FLEET).forEach((it) => { if (it.kind === 'image') loadThumb(it.id); });
  }
  const more = found.length - (off + FLEET);
  list.insertAdjacentHTML('beforeend', `<div class="hint">${more > 0 ? `ещё <b>${more}</b> ниже · ` : ''}<b>↑↓</b> выбрать · <b>⌘V</b> вставить · <b>⌘⌫</b> удалить</div>`);
  // корабли перестроились: сразу ставим их в текущую фазу покачивания, без кадра «на месте»
  measurePanels();
  swayPanels(0);
  fit();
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

function select(i) {
  if (!found.length) return;
  sel = Math.max(0, Math.min(found.length - 1, i));
  const before = off;
  clampOff();
  if (off !== before) { render(); return; }
  document.querySelectorAll('.clip').forEach((el) => el.classList.toggle('sel', +el.dataset.i === sel));
}

// ---------- действия ----------
async function use(mode, i = sel) {
  const it = found[i];
  if (!it) return;
  await invoke('pick', { id: it.id, mode }); // есть ли доступ для вставки — решает Rust в момент вставки
}
async function removeSel() {
  const it = found[sel];
  if (it) await invoke('remove', { id: it.id });
}

document.addEventListener('keydown', (e) => {
  const k = e.key, code = e.code;
  if (k === 'ArrowDown') { e.preventDefault(); select(sel + 1); }
  else if (k === 'ArrowUp') { e.preventDefault(); select(sel - 1); }
  else if (k === 'PageDown') { e.preventDefault(); select(sel + FLEET); }
  else if (k === 'PageUp') { e.preventDefault(); select(sel - FLEET); }
  else if (k === 'Enter' || (e.metaKey && code === 'KeyV')) { e.preventDefault(); use('paste'); }
  else if (e.metaKey && code === 'KeyC' && !window.getSelection().toString()) { e.preventDefault(); use('copy'); }
  else if (e.metaKey && k === 'Backspace') { e.preventDefault(); removeSel(); }
  else if (e.metaKey && /^Digit[1-9]$/.test(code)) { e.preventDefault(); use('paste', +code.slice(5) - 1); }
  else if (k === 'Escape') {
    e.preventDefault();
    if ($('q').value) { $('q').value = ''; sel = 0; filter(); render(); } else invoke('hide_window');
  }
});
$('q').addEventListener('input', () => { sel = 0; off = 0; filter(); render(); });
$('list').addEventListener('click', (e) => { const r = e.target.closest('.clip[data-i]'); if (r) select(+r.dataset.i); });
$('list').addEventListener('dblclick', (e) => { const r = e.target.closest('.clip[data-i]'); if (r) use('paste', +r.dataset.i); });
// колёсико/трекпад листают флот
let wheelAcc = 0;
window.addEventListener('wheel', (e) => {
  wheelAcc += e.deltaY;
  while (Math.abs(wheelAcc) >= 40) {
    const d = Math.sign(wheelAcc);
    wheelAcc -= d * 40;
    select(sel + d);
  }
}, { passive: true });
$('ax-btn').addEventListener('click', async () => {
  await invoke('ax_status', { prompt: true });
  checkAx();
});

// ---------- анимация (только пока окно видно) ----------
let visible = false, rafId = 0, lastFrame = 0;
function frame(now) {
  if (!visible || document.hidden) { rafId = 0; return; }
  const dt = Math.min(0.25, (now - lastFrame) / 1000);
  lastFrame = now;
  drawSky(dt);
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
  $('q').value = '';
  sel = 0; off = 0;
  filter(); render();
}
function onShown() {
  $('q').focus();
  checkAx();
}

(async () => {
  all = await invoke('items');
  filter(); render();
  await listen('items', (e) => {
    const keepId = found[sel]?.id;
    all = e.payload;
    filter();
    const j = found.findIndex((it) => it.id === keepId);
    sel = j >= 0 && visible ? j : 0;
    if (!visible) off = 0;
    render();
  });
  await listen('visible', (e) => {
    visible = e.payload;
    if (!visible) resetFleet();
    if (visible) {
      onShown();
      if (!rafId) { lastFrame = performance.now(); rafId = requestAnimationFrame(frame); }
    }
  });
})();
