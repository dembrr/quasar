// Звёздное небо, невесомость панелей, падающие звёзды и кометы — перенесено из Pulsar (ui/app.js)
const rnd = (a, b) => a + Math.random() * (b - a);
function drawStar(ctx, x, y, color, k, t) {
  const tw = 0.82 + 0.18 * Math.sin(t * 2.3) * Math.sin(t * 0.9 + 1);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';

  const halo = ctx.createRadialGradient(x, y, 0, x, y, 10 * k);
  halo.addColorStop(0, color + '66');
  halo.addColorStop(0.35, color + '1c');
  halo.addColorStop(1, color + '00');
  ctx.fillStyle = halo;
  ctx.beginPath(); ctx.arc(x, y, 10 * k, 0, Math.PI * 2); ctx.fill();

  // лучи: длинные по вертикали/горизонтали, короткие по диагонали
  const ray = (len, wid, ang) => {
    ctx.save();
    ctx.translate(x, y); ctx.rotate(ang);
    const g = ctx.createLinearGradient(-len, 0, len, 0);
    g.addColorStop(0, color + '00'); g.addColorStop(0.5, '#ffffff'); g.addColorStop(1, color + '00');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(-len, 0); ctx.quadraticCurveTo(0, -wid, len, 0); ctx.quadraticCurveTo(0, wid, -len, 0);
    ctx.fill();
    ctx.restore();
  };
  ray(6.5 * k * tw, 1.3 * k, 0);
  ray(6.5 * k * tw, 1.3 * k, Math.PI / 2);
  ray(3 * k * tw, 0.9 * k, Math.PI / 4);
  ray(3 * k * tw, 0.9 * k, -Math.PI / 4);

  ctx.shadowColor = color; ctx.shadowBlur = 3;
  ctx.fillStyle = '#fff';
  ctx.beginPath(); ctx.arc(x, y, 1.7 * k, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}


const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const STAR_TINTS = ['#ffffff', '#ffffff', '#ffffff', '#cfe3ff', '#ffe9c4', '#ffd6ec', '#d9d2ff'];
const EDGE = 22; // ширина зоны, где всё тает у краёв окна

let stars = [];
let skyW = 0, skyH = 0;
let panels = null; // прямоугольники видимых панелей

function measurePanels() {
  // offset* не учитывают transform — это «покоящееся» положение панели
  // корабли списка видны только в окошке прокрутки: clip — его [верх, низ]
  const vp = document.getElementById('vp');
  const vclip = vp && vp.style.height ? [vp.offsetTop, vp.offsetTop + vp.offsetHeight] : null;
  // Фаза покачивания привязана к самой записи (её номеру в списке), а не к месту в DOM:
  // при прокрутке строки перерисовываются, и с номером по DOM каждая прыгала бы в чужую фазу
  const els = [...document.querySelectorAll('.ship:not([hidden])')];
  const head = els.filter((el) => el.dataset.i == null).length;
  panels = els.map((el, n) => ({
    el, i: el.dataset.i != null ? head + +el.dataset.i : n, bx: el.offsetLeft, by: el.offsetTop, clip: vclip && vp.contains(el) ? vclip : null,
    x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight, rot: 0, s: 1, dx: 0, dy: 0,
  }));
}

// Невесомость: корабли плавно покачиваются, по строю бежит волна.
// Разница двух одинаковых синусов со сдвигом фазы Δφ не больше 2·A·sin(Δφ/2) — так соседи не сталкиваются
// z — «подлёт» к нам и обратно (масштаб ±1.5%)
const SWAY = { ax: 3, ay: 4, rot: 0.4, z: 0.015, fx: 0.45, fy: 0.55, fr: 0.35, fz: 0.3 };
const PANEL_GAP = 14; // как gap в style.css
const NEED_GAP = 5;   // меньше этого корабли не сближаются
const ROT_SLACK =
  2 * Math.sin((SWAY.rot * Math.PI) / 180) * 140 + // наклон двух кораблей у края
  54 * SWAY.z;
const PHASE_STEP = 2 * Math.asin(Math.min(1, Math.max(0.15, (PANEL_GAP - NEED_GAP - ROT_SLACK) / (2 * SWAY.ay))));

// У покачивания свои часы: идут только пока окно видно — после открытия панели
// продолжают движение с того же места, без рывка. При первом показе размах плавно нарастает
let swayT = 0;
let swayOn = 1;   // тумблер «Плавающие панели»: 1 — плавают, 0 — стоят
let swayAmp = 1;  // текущий размах: плавно догоняет swayOn, чтобы при переключении не было рывка
let swayRot = 1; // 0 в режиме Liquid Glass: системное стекло наклонять нельзя
function swayPanels(dt) {
  swayT += dt;
  const t = swayT;
  const e = Math.min(1, swayT / 1.5);
  swayAmp += (swayOn - swayAmp) * (1 - Math.exp(-dt * 2.5));
  const env = e * e * (3 - 2 * e) * swayAmp;
  for (const p of panels) {
    const ph = p.i * PHASE_STEP;
    p.dx = env * SWAY.ax * Math.sin(t * SWAY.fx + ph * 0.7 + 1.3);
    p.dy = env * SWAY.ay * Math.sin(t * SWAY.fy + ph);
    p.rot = swayRot * env * SWAY.rot * Math.sin(t * SWAY.fr + ph + 0.5); // градусы
    p.s = 1 + env * SWAY.z * Math.sin(t * SWAY.fz + ph * 1.3 + 2);
  }
  // Страховка: если всё же тесно — верхняя панель отходит вверх ровно на недостающее
  for (let i = panels.length - 1; i > 0; i--) {
    const a = panels[i - 1], b = panels[i];
    if (!a.clip !== !b.clip) continue; // корабль, уехавший под окошко прокрутки, поиск не толкает
    const gap = b.by + b.dy - (a.by + a.h + a.dy) - ROT_SLACK / 2;
    if (gap < NEED_GAP) a.dy -= NEED_GAP - gap;
  }
  for (const p of panels) {
    p.x = p.bx + p.dx; p.y = p.by + p.dy;
    p.el.style.transform = `translate(${p.dx.toFixed(2)}px, ${p.dy.toFixed(2)}px) rotate(${p.rot.toFixed(3)}deg) scale(${p.s.toFixed(4)})`;
  }
}

const underPanel = (x, y, m = 4) =>
  panels.some((p) => x > p.x - m && x < p.x + p.w + m && y > p.y - m && y < p.y + p.h + m);

// Точка в свободном месте (не под панелью)
function freePoint(w, h) {
  for (let i = 0; i < 30; i++) {
    const x = Math.random() * w, y = Math.random() * h;
    if (!underPanel(x, y)) return [x, y];
  }
  return [Math.random() * w, Math.random() * h];
}

function makeStar(w, h) {
  const kind = Math.random();
  const [x, y] = freePoint(w, h);
  // Невесомость: медленный дрейф в своём направлении + плавное покачивание по маленькой петле
  const dir = rnd(0, Math.PI * 2), v = rnd(0.25, 1.0);
  const base = {
    x, y, f: rnd(0.2, 1.0), p: rnd(0, Math.PI * 2), c: pick(STAR_TINTS),
    vx: Math.cos(dir) * v, vy: Math.sin(dir) * v,
    ax: rnd(1, 3.5), ay: rnd(1, 3.5), fx: rnd(0.25, 0.6), fy: rnd(0.25, 0.6), px: rnd(0, 6.3), py: rnd(0, 6.3),
    // редкая пульсация: звезда гаснет и снова проявляется (иногда — наоборот, вспыхивает)
    nb: rnd(3, 35), bt: -1, bd: 0, flare: false,
  };
  if (kind < 0.03) return { ...base, big: true, a: rnd(0.7, 0.9), r: 1.3 };         // редкая искорка с лучами
  if (kind < 0.10) return { ...base, a: rnd(0.55, 0.8), r: rnd(0.9, 1.3) };          // немного заметных
  return { ...base, a: rnd(0.16, 0.42), r: rnd(0.35, 0.75) };                         // много еле видимых
}

function drawSky(dt) {
  const cv = $('sky');
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth, h = cv.clientHeight;
  if (!w || !h) return;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
  }
  if (!panels) measurePanels();
  swayPanels(dt);
  if (w !== skyW || h !== skyH || !stars.length) {
    skyW = w; skyH = h;
    stars = []; // фоновых звёзд нет — небо пустое, по нему летают только кометы и падающие звёзды
  }
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const t = performance.now() / 1000;
  for (let i = 0; i < stars.length; i++) {
    const s = stars[i];
    s.x += s.vx * dt; s.y += s.vy * dt;
    // ушла за край — появляется с противоположной стороны (у краёв всё скрыто маской)
    if (s.x < -6) s.x += w + 12; else if (s.x > w + 6) s.x -= w + 12;
    if (s.y < -6) s.y += h + 12; else if (s.y > h + 6) s.y -= h + 12;
    const x = s.x + s.ax * Math.sin(t * s.fx + s.px);
    const y = s.y + s.ay * Math.cos(t * s.fy + s.py);
    let blink = 1;
    if (s.bt < 0 && (s.nb -= dt) <= 0) { s.bt = 0; s.bd = rnd(1.8, 3.5); s.flare = Math.random() < 0.25; }
    if (s.bt >= 0) {
      s.bt += dt;
      const k = s.bt / s.bd;
      if (k >= 1) { s.bt = -1; s.nb = rnd(12, 45); }
      else {
        const e = Math.sin(Math.PI * k);
        blink = s.flare ? 1 + 1.3 * e * e : 1 - 0.92 * e * e;
      }
    }
    const alpha = Math.min(1, s.a * (0.55 + 0.45 * Math.sin(t * s.f + s.p)) * blink);
    ctx.globalAlpha = alpha;
    if (s.big) {
      drawStar(ctx, x, y, s.c, 0.45, t + s.p);
    } else {
      if (s.r > 0.85) { // у заметных — мягкий ореол
        ctx.globalAlpha = alpha * 0.3;
        ctx.fillStyle = s.c;
        ctx.beginPath(); ctx.arc(x, y, s.r * 2.6, 0, Math.PI * 2); ctx.fill();
        ctx.globalAlpha = alpha;
      }
      ctx.fillStyle = s.c;
      ctx.beginPath(); ctx.arc(x, y, s.r, 0, Math.PI * 2); ctx.fill();
    }
  }
  ctx.globalAlpha = 1;

  drawMeteors(ctx, w, h, dt);

  // Под панелями — пусто
  ctx.save();
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillStyle = '#000';
  for (const p of panels) {
    ctx.save();
    if (p.clip) { ctx.beginPath(); ctx.rect(0, p.clip[0], w, p.clip[1] - p.clip[0]); ctx.clip(); }
    ctx.translate(p.x + p.w / 2, p.y + p.h / 2);
    ctx.rotate((p.rot * Math.PI) / 180);
    ctx.scale(p.s, p.s);
    ctx.beginPath(); ctx.roundRect(-p.w / 2 + 1, -p.h / 2 + 1, p.w - 2, p.h - 2, 17); ctx.fill();
    ctx.restore();
  }
  // Края окна: всё нарисованное плавно тает (одна маска на всё — хвосты не обрываются)
  ctx.globalCompositeOperation = 'destination-in';
  const e = (len) => Math.min(0.49, EDGE / len);
  const gx = ctx.createLinearGradient(0, 0, w, 0);
  gx.addColorStop(0, 'rgba(0,0,0,0)'); gx.addColorStop(e(w), '#000');
  gx.addColorStop(1 - e(w), '#000'); gx.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = gx; ctx.fillRect(0, 0, w, h);
  const gy = ctx.createLinearGradient(0, 0, 0, h);
  gy.addColorStop(0, 'rgba(0,0,0,0)'); gy.addColorStop(e(h), '#000');
  gy.addColorStop(1 - e(h), '#000'); gy.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = gy; ctx.fillRect(0, 0, w, h);
  ctx.restore();
}

// ---------- падающие звёзды и кометы ----------
let meteors = [];
let comets = [];
let dust = [];
let nextMeteor = rnd(1.5, 3.5); // первая — вскоре после открытия
let nextComet = rnd(2, 5); // первая — почти сразу

function spawnMeteor(w, h) {
  const [x, y] = freePoint(w, h);
  const ang = rnd(0.35, 0.8) + (Math.random() < 0.5 ? 0 : Math.PI - 1.15); // вниз-вправо или вниз-влево
  const speed = rnd(170, 250);
  meteors.push({ x, y, vx: Math.cos(ang) * speed, vy: Math.sin(ang) * speed, len: rnd(22, 38), life: 0, dur: rnd(0.45, 0.75) });
}

// Комета пересекает окно по пологой траектории; за панелями её скрывает стекло
function spawnComet(w, h) {
  const sp = rnd(16, 24);
  const fromRight = Math.random() < 0.5;
  const y0 = rnd(h * 0.05, h * 0.95), y1 = rnd(h * 0.05, h * 0.95);
  const x0 = fromRight ? w + 30 : -30, x1 = fromRight ? -30 : w + 30;
  const d = Math.hypot(x1 - x0, y1 - y0);
  comets.push({
    x: x0, y: y0, vx: ((x1 - x0) / d) * sp, vy: ((y1 - y0) / d) * sp,
    c: pick(['#bfe6ff', '#c9f7ff', '#ffe3c2', '#e3d4ff']), len: rnd(26, 40), t: rnd(0, 10), dustAcc: 0,
  });
}

const hexA = (a) => Math.round(Math.max(0, Math.min(1, a)) * 255).toString(16).padStart(2, '0');

function drawMeteors(ctx, w, h, dt) {
  // таймеры идут только пока окно открыто (dt), так что сюрпризы не копятся
  if ((nextMeteor -= dt) <= 0) { spawnMeteor(w, h); nextMeteor = rnd(6, 14); }
  if ((nextComet -= dt) <= 0) { if (comets.length < 2) spawnComet(w, h); nextComet = rnd(7, 14); }

  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineCap = 'round';

  // Падающая звезда: короткий тонкий росчерк, вспыхивает и гаснет
  meteors = meteors.filter((m) => {
    m.life += dt;
    const k = m.life / m.dur;
    if (k >= 1) return false;
    m.x += m.vx * dt; m.y += m.vy * dt;
    const env = Math.sin(Math.PI * k);
    const sp = Math.hypot(m.vx, m.vy);
    const tx = m.x - (m.vx / sp) * m.len * env, ty = m.y - (m.vy / sp) * m.len * env;
    const g = ctx.createLinearGradient(m.x, m.y, tx, ty);
    g.addColorStop(0, `rgba(255,255,255,${0.8 * env})`);
    g.addColorStop(0.3, `rgba(200,225,255,${0.3 * env})`);
    g.addColorStop(1, 'rgba(200,225,255,0)');
    ctx.strokeStyle = g; ctx.lineWidth = 1.1;
    ctx.beginPath(); ctx.moveTo(m.x, m.y); ctx.lineTo(tx, ty); ctx.stroke();
    return true;
  });

  // Комета: светящаяся голова, короткий мягкий хвост, немного пыли
  comets = comets.filter((c) => {
    c.t += dt;
    c.x += c.vx * dt; c.y += c.vy * dt;
    if (c.x < -60 || c.x > w + 60 || c.y < -60 || c.y > h + 60) return false;
    const sp = Math.hypot(c.vx, c.vy);
    const ux = c.vx / sp, uy = c.vy / sp, nx = -uy, ny = ux;

    c.dustAcc += dt;
    while (c.dustAcc > 0.12) {
      c.dustAcc -= 0.12;
      dust.push({
        x: c.x - ux * rnd(3, 10) + nx * rnd(-2, 2), y: c.y - uy * rnd(3, 10) + ny * rnd(-2, 2),
        vx: -ux * rnd(1, 4) + nx * rnd(-1.5, 1.5), vy: -uy * rnd(1, 4) + ny * rnd(-1.5, 1.5),
        life: 0, dur: rnd(1, 2), r: rnd(0.3, 0.7), c: c.c,
      });
    }

    const tx = c.x - ux * c.len, ty = c.y - uy * c.len;
    const wob = Math.sin(c.t * 1.3) * 1;
    const tail = ctx.createLinearGradient(c.x, c.y, tx, ty);
    tail.addColorStop(0, c.c + hexA(0.32));
    tail.addColorStop(0.45, c.c + hexA(0.1));
    tail.addColorStop(1, c.c + '00');
    ctx.fillStyle = tail;
    ctx.beginPath();
    ctx.moveTo(c.x + nx * 1.6, c.y + ny * 1.6);
    ctx.quadraticCurveTo(c.x - ux * c.len * 0.5 + nx * (3 + wob), c.y - uy * c.len * 0.5 + ny * (3 + wob), tx + nx * (5 + wob), ty + ny * (5 + wob));
    ctx.lineTo(tx - nx * (4 - wob), ty - ny * (4 - wob));
    ctx.quadraticCurveTo(c.x - ux * c.len * 0.5 - nx * (2.5 - wob), c.y - uy * c.len * 0.5 - ny * (2.5 - wob), c.x - nx * 1.6, c.y - ny * 1.6);
    ctx.closePath();
    ctx.fill();

    const halo = ctx.createRadialGradient(c.x, c.y, 0, c.x, c.y, 6);
    halo.addColorStop(0, c.c + hexA(0.6));
    halo.addColorStop(1, c.c + '00');
    ctx.fillStyle = halo;
    ctx.beginPath(); ctx.arc(c.x, c.y, 6, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.arc(c.x, c.y, 1.2, 0, Math.PI * 2); ctx.fill();
    return true;
  });

  dust = dust.filter((d) => {
    d.life += dt;
    if (d.life >= d.dur) return false;
    d.x += d.vx * dt; d.y += d.vy * dt;
    ctx.globalAlpha = (1 - d.life / d.dur) * 0.5;
    ctx.fillStyle = d.c;
    ctx.beginPath(); ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2); ctx.fill();
    return true;
  });
  ctx.globalAlpha = 1;
  ctx.restore();
}

