const { invoke } = window.__TAURI__.core;
// CSP что-то заблокировал — пишем в лог, чтобы не сломалось молча
window.addEventListener('securitypolicyviolation', (e) => invoke('log', { msg: `CSP settings: ${e.violatedDirective} ${e.blockedURI}` }));
const { listen } = window.__TAURI__.event;
const $ = (id) => document.getElementById(id);

const ROWS = [3, 4, 5, 6, 7, 8, 9, 10];
let prefs = null;
let recording = false;

$('rows').innerHTML = ROWS.map((n) => `<button data-n="${n}">${n}</button>`).join('');

// «Command+Shift+V» → ⌘ ⇧ V
const SYM = { command: '⌘', cmd: '⌘', super: '⌘', commandorcontrol: '⌘', cmdorctrl: '⌘', shift: '⇧', alt: '⌥', option: '⌥', control: '⌃', ctrl: '⌃' };
const KEY_SYM = { space: 'Space', backquote: '`', minus: '−', equal: '=', comma: ',', period: '.', slash: '/', backslash: '\\', semicolon: ';', quote: "'", bracketleft: '[', bracketright: ']', enter: '↩', tab: '⇥', arrowup: '↑', arrowdown: '↓', arrowleft: '←', arrowright: '→' };
function keysOf(hk) {
  return hk.split('+').map((p) => {
    const l = p.toLowerCase();
    if (SYM[l]) return SYM[l];
    if (KEY_SYM[l]) return KEY_SYM[l];
    return p.replace(/^Key/, '').replace(/^Digit/, '');
  });
}
const kbd = (keys) => keys.map((k) => `<kbd>${k}</kbd>`).join('');

function show(p) {
  prefs = p;
  document.querySelectorAll('#rows button').forEach((b) => b.classList.toggle('on', +b.dataset.n === p.rows));
  if (!recording) $('hk').innerHTML = kbd(keysOf(p.hotkey));
  $('glass').checked = p.glass;
  $('float').checked = p.float;
  $('guard').checked = p.guard;
  $('plain').checked = p.plain;
  // в тёмной теме стекла и качки нет — эти тумблеры неактивны
  document.documentElement.classList.toggle('plain', p.plain);
  for (const id of ['glass', 'float']) {
    $(id).disabled = p.plain;
    $(id + '-row').classList.toggle('locked', p.plain);
  }
}

async function save(next) {
  try {
    show(await invoke('set_prefs', { prefs: next }));
    $('hk-err').hidden = true;
  } catch (e) {
    $('hk-err').textContent = String(e);
    $('hk-err').hidden = false;
    show(prefs);
  }
}

$('rows').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b) save({ ...prefs, rows: +b.dataset.n });
});
$('glass').addEventListener('change', () => save({ ...prefs, glass: $('glass').checked }));
$('float').addEventListener('change', () => save({ ...prefs, float: $('float').checked }));
$('plain').addEventListener('change', () => save({ ...prefs, plain: $('plain').checked }));
$('guard').addEventListener('change', async () => {
  const on = $('guard').checked;
  if (on) { save({ ...prefs, guard: true }); return; }
  // выключают защиту: если секреты уже спрятаны — спрашиваем, показать ли их
  const n = await invoke('secret_count');
  await save({ ...prefs, guard: false });
  if (!n) return;
  $('ask-text').textContent = `Сейчас спрятано: ${n}. «Показать» — они станут обычными записями и сохранятся в историю. «Оставить скрытыми» — останутся под •••• до перезапуска Quasar.`;
  $('ask').hidden = false;
});
$('ask-yes').addEventListener('click', () => { $('ask').hidden = true; invoke('unmask_secrets'); });
$('ask-no').addEventListener('click', () => { $('ask').hidden = true; });

// ---------- запись горячей клавиши ----------
function startRec() {
  recording = true;
  $('hk-err').hidden = true;
  $('hk-row').classList.add('rec');
  $('hk').innerHTML = '<span class="wait">Нажми сочетание… (esc — отмена)</span>';
  $('hk-btn').textContent = 'Отмена';
  invoke('pause_hotkey', { pause: true });
}
function stopRec() {
  recording = false;
  $('hk-row').classList.remove('rec');
  $('hk-btn').textContent = 'Изменить';
  invoke('pause_hotkey', { pause: false });
  show(prefs);
}
$('hk-btn').addEventListener('click', () => (recording ? stopRec() : startRec()));

const MOD_CODES = /^(Meta|Shift|Alt|Control|OS)(Left|Right)?$/;
document.addEventListener('keydown', async (e) => {
  if (!recording) return;
  e.preventDefault();
  if (e.key === 'Escape') { stopRec(); return; }
  const mods = [];
  if (e.metaKey) mods.push('Command');
  if (e.ctrlKey) mods.push('Control');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  // пока зажаты только модификаторы — показываем их
  if (MOD_CODES.test(e.code)) { $('hk').innerHTML = mods.length ? kbd(keysOf(mods.join('+'))) : ''; return; }
  const fKey = /^F\d+$/.test(e.code);
  if (!mods.length && !fKey) {
    $('hk-err').textContent = 'Нужен хотя бы один модификатор: ⌘, ⌥, ⌃ или ⇧';
    $('hk-err').hidden = false;
    return;
  }
  const key = e.code.replace(/^Key/, '').replace(/^Digit/, '');
  recording = false;
  $('hk-row').classList.remove('rec');
  $('hk-btn').textContent = 'Изменить';
  await save({ ...prefs, hotkey: [...mods, key].join('+') });
  invoke('pause_hotkey', { pause: false });
});

// ---------- запуск при входе (Объекты входа macOS) ----------
const LOGIN_HINT = 'Quasar сам появится в строке меню после включения мака';
function showLogin(state) {
  $('login').checked = state === 'on' || state === 'approve';
  $('login').disabled = state === 'unavailable';
  $('login-row').classList.toggle('locked', state === 'unavailable');
  $('login-hint').innerHTML = state === 'approve'
    ? 'Ждёт разрешения: <a href="#" id="login-open">открыть Объекты входа</a>'
    : state === 'unavailable' ? 'Нужна macOS 13 или новее' : LOGIN_HINT;
  $('login-open')?.addEventListener('click', (e) => { e.preventDefault(); invoke('open_login_settings'); });
}
$('login').addEventListener('change', async () => {
  try { showLogin(await invoke('set_login', { on: $('login').checked })); }
  catch (e) { showLogin(await invoke('login_status')); $('login-hint').textContent = String(e); }
});

(async () => {
  show(await invoke('get_prefs'));
  showLogin(await invoke('login_status'));
  // окно — ровно по высоте содержимого
  invoke('fit_settings', { h: Math.ceil(document.querySelector('.settings').getBoundingClientRect().height) });
  await listen('prefs', (e) => show(e.payload));
  await listen('visible', async (e) => {
    if (!e.payload && recording) stopRec();
    if (e.payload) showLogin(await invoke('login_status')); // могли поменять в Системных настройках
  });
})();
