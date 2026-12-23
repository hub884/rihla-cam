// Rihla Cam: offline camera coach. Everything runs on the phone.
import { FilesetResolver, ObjectDetector, FaceDetector, ImageClassifier } from './vendor/mediapipe/vision_bundle.mjs';

const $ = (id) => document.getElementById(id);
const SPOTS = window.SPOTS || [];
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/* ---------- state ---------- */
const S = {
  stream: null, facing: 'environment', fmt: 'auto', activeFmt: 'post',
  roll: null, pitch: null, landscape: false,
  pos: null, near: null, sun: null,
  dets: [], faces: [], labels: [], models: {},
  frame: null, last: null, tipKey: '', tipCount: 0, shown: null, readySince: 0,
  view: 'camView', shots: [],
};
try { S.pos = JSON.parse(localStorage.getItem('rihla.pos') || 'null'); } catch {}

/* ---------- offline install ---------- */
async function setupOffline() {
  const box = $('offlineBox'), bar = $('offlineBar'), txt = $('offlineText');
  const done = () => { box.classList.add('ok'); bar.style.width = '100%'; txt.textContent = '✓ Ready for offline use. You can switch to airplane mode.'; };
  if (!('serviceWorker' in navigator)) { txt.textContent = 'This browser cannot save the app for offline use.'; return; }
  navigator.serviceWorker.addEventListener('message', (e) => {
    const m = e.data || {};
    if (m.type === 'progress') { bar.style.width = Math.round(100 * m.done / m.total) + '%'; txt.textContent = `Saving for offline use… ${m.done}/${m.total} files`; }
    if (m.type === 'ready') done();
    if (m.type === 'failed') txt.textContent = 'Could not save every file. Stay online and reopen the app to retry.';
  });
  try {
    const reg = await navigator.serviceWorker.register('sw.js');
    if (reg.active && !reg.installing && !reg.waiting) reg.active.postMessage({ type: 'status' });
    else txt.textContent = 'Saving for offline use… keep this open on Wi-Fi';
    if (navigator.storage?.persist) navigator.storage.persist();
  } catch (e) { txt.textContent = 'Offline setup failed: ' + e.message; }
}

/* ---------- camera ---------- */
async function startCamera() {
  if (S.stream) S.stream.getTracks().forEach((t) => t.stop());
  const tryGet = (c) => navigator.mediaDevices.getUserMedia({ audio: false, video: c });
  try {
    S.stream = await tryGet({ facingMode: { ideal: S.facing }, width: { ideal: 2560 }, height: { ideal: 1440 } });
  } catch { S.stream = await tryGet({ facingMode: S.facing }); }
  const v = $('cam');
  v.srcObject = S.stream;
  v.style.transform = S.facing === 'user' ? 'scaleX(-1)' : '';
  await v.play();
}

async function askMotion() {
  try {
    if (typeof DeviceMotionEvent !== 'undefined' && DeviceMotionEvent.requestPermission) {
      if (await DeviceMotionEvent.requestPermission() !== 'granted') return;
    }
  } catch { return; }
  window.addEventListener('devicemotion', (e) => {
    const g = e.accelerationIncludingGravity; if (!g || g.x == null) return;
    const k = isIOS ? -1 : 1, x = g.x * k, y = g.y * k, z = g.z * k; // Android convention: +y up when upright
    const land = Math.abs(x) > Math.abs(y) * 1.4;
    let roll = land ? Math.atan2(y * Math.sign(x), Math.abs(x)) : Math.atan2(-x, y);
    roll *= 180 / Math.PI;
    const pitch = Math.atan2(z, Math.hypot(x, y)) * 180 / Math.PI; // >0 = lens pointing down
    S.landscape = land;
    S.roll = S.roll == null ? roll : S.roll * 0.8 + roll * 0.2;
    S.pitch = S.pitch == null ? pitch : S.pitch * 0.8 + pitch * 0.2;
  });
}

/* ---------- location + sun ---------- */
const R = Math.PI / 180;
function dist(a, b, c, d) { // metres
  const x = (d - b) * R * Math.cos((a + c) / 2 * R), y = (c - a) * R;
  return Math.hypot(x, y) * 6371000;
}
function sunAlt(date, lat, lon) { // degrees above horizon
  const d = date / 864e5 - 10957.5; // days since J2000
  const M = (357.5291 + 0.98560028 * d) * R;
  const L = M + (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M)) * R + 102.9372 * R + Math.PI;
  const dec = Math.asin(Math.sin(L) * Math.sin(23.4397 * R));
  const ra = Math.atan2(Math.sin(L) * Math.cos(23.4397 * R), Math.cos(L));
  const H = (280.16 + 360.9856235 * d) * R + lon * R - ra;
  return Math.asin(Math.sin(lat * R) * Math.sin(dec) + Math.cos(lat * R) * Math.cos(dec) * Math.cos(H)) / R;
}
function lightInfo() {
  if (!S.pos) return null;
  const now = Date.now(), alt = sunAlt(now, S.pos.lat, S.pos.lon);
  const kind = alt < -6 ? 'night' : alt < -1 ? 'blue' : alt < 8 ? 'golden' : alt > 45 ? 'harsh' : 'day';
  let next = null;
  if (kind !== 'golden') for (let m = 5; m <= 24 * 60; m += 5) {
    const a = sunAlt(now + m * 6e4, S.pos.lat, S.pos.lon);
    if (a > -1 && a < 8) { next = m; break; }
  }
  return { alt, kind, next };
}
function updatePlace() {
  S.sun = lightInfo();
  const lc = $('lightChip');
  if (S.sun) {
    const t = S.sun.next == null ? '' : S.sun.next < 60 ? `${S.sun.next} min` : `${Math.floor(S.sun.next / 60)}h ${S.sun.next % 60}m`;
    lc.textContent = { golden: '🌅 Golden hour now', blue: '🌆 Blue hour now', night: `🌙 Night · golden in ${t}`, harsh: `☀️ Harsh sun · golden in ${t}`, day: `⛅ Golden in ${t}` }[S.sun.kind];
  }
  const chip = $('spotChip');
  if (!S.pos) { chip.textContent = '📍 No GPS yet · tap for spots'; S.near = null; return; }
  let best = null;
  for (const s of SPOTS) { const d = dist(S.pos.lat, S.pos.lon, s.lat, s.lon); if (!best || d < best.d) best = { s, d }; }
  S.near = best && best.d < 1500 ? best : null;
  chip.textContent = S.near ? `📍 ${S.near.s.n} · ${fmtDist(S.near.d)}` : best ? `📍 Nearest: ${best.s.n} · ${fmtDist(best.d)}` : '📍 Located';
}
const fmtDist = (d) => d < 1000 ? `${Math.round(d / 10) * 10} m` : d < 100000 ? `${(d / 1000).toFixed(1)} km` : `${Math.round(d / 1000)} km`;
function startGPS() {
  if (!navigator.geolocation) return updatePlace();
  navigator.geolocation.watchPosition((p) => {
    S.pos = { lat: p.coords.latitude, lon: p.coords.longitude, t: Date.now() };
    try { localStorage.setItem('rihla.pos', JSON.stringify(S.pos)); } catch {}
    updatePlace();
  }, () => updatePlace(), { enableHighAccuracy: true, maximumAge: 30000, timeout: 60000 });
  updatePlace(); setInterval(updatePlace, 60000);
}

/* ---------- models ---------- */
async function loadModels() {
  const fs = await FilesetResolver.forVisionTasks('./vendor/mediapipe/wasm');
  const make = async (Cls, file, extra) => {
    for (const delegate of ['GPU', 'CPU']) {
      try { return await Cls.createFromOptions(fs, { baseOptions: { modelAssetPath: './models/' + file, delegate }, runningMode: 'IMAGE', ...extra }); } catch (e) { console.warn(file, delegate, e); }
    }
    return null;
  };
  S.models.obj = await make(ObjectDetector, 'efficientdet_lite0.tflite', { scoreThreshold: 0.4, maxResults: 6 });
  S.models.face = await make(FaceDetector, 'blaze_face_short_range.tflite', { minDetectionConfidence: 0.6 });
  S.models.cls = await make(ImageClassifier, 'efficientnet_lite0.tflite', { maxResults: 5 });
}

/* ---------- geometry: the framed region ---------- */
const ASPECT = { post: 3 / 4, story: 9 / 16 };
function geometry() {
  const v = $('cam'), W = v.clientWidth, H = v.clientHeight, vw = v.videoWidth, vh = v.videoHeight;
  if (!vw || !W) return null;
  const a = ASPECT[S.activeFmt];
  const top = 92, bottom = S.activeFmt === 'story' ? 0 : 150; // keep post frame clear of the coach panel
  let mh = Math.min(H, W / a), mw = mh * a;
  if (mw > W) { mw = W; mh = W / a; }
  let my = (H - mh) / 2;
  if (S.activeFmt === 'post') my = Math.max(Math.min(top, H - mh), Math.min(my, H - bottom - mh));
  const mx = (W - mw) / 2;
  const s = Math.max(W / vw, H / vh), ox = (W - vw * s) / 2, oy = (H - vh * s) / 2;
  return { W, H, mx, my, mw, mh, sx: (mx - ox) / s, sy: (my - oy) / s, sw: mw / s, sh: mh / s };
}

/* ---------- pixel analysis ---------- */
const small = document.createElement('canvas'); const sctx = small.getContext('2d', { willReadFrequently: true });
const med = document.createElement('canvas'); const mctx = med.getContext('2d', { willReadFrequently: true });
let prevLum = null;
function analysePixels(g) {
  const v = $('cam'), w = 96, h = Math.round(96 * g.sh / g.sw);
  small.width = w; small.height = h;
  sctx.drawImage(v, g.sx, g.sy, g.sw, g.sh, 0, 0, w, h);
  const d = sctx.getImageData(0, 0, w, h).data, n = w * h, lum = new Float32Array(n), satA = new Float32Array(n), eMap = new Float32Array(n);
  let sum = 0, hi = 0, lo = 0, rg = 0, yb = 0, rg2 = 0, yb2 = 0;
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const r = d[p], gg = d[p + 1], b = d[p + 2], l = 0.299 * r + 0.587 * gg + 0.114 * b;
    lum[i] = l; sum += l; if (l > 247) hi++; if (l < 10) lo++; satA[i] = Math.max(r, gg, b) - Math.min(r, gg, b);
    const a = r - gg, c = 0.5 * (r + gg) - b; rg += a; yb += c; rg2 += a * a; yb2 += c * c;
  }
  const mean = sum / n;
  let varr = 0, lap = 0, motion = 0, cen = 0, cn = 0, edge = 0, en = 0, topSum = 0;
  let salX = 0, salY = 0, salW = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, l = lum[i]; varr += (l - mean) ** 2;
    const inC = x > w * .3 && x < w * .7 && y > h * .3 && y < h * .7;
    if (inC) { cen += l; cn++; } else if (x < w * .12 || x > w * .88 || y < h * .12) { edge += l; en++; }
    if (y < h * 0.25) topSum += l;
    if (x > 0 && y > 0 && x < w - 1 && y < h - 1) {
      const e = Math.abs(4 * l - lum[i - 1] - lum[i + 1] - lum[i - w] - lum[i + w]);
      lap += e * e; salX += x * e; salY += y * e; salW += e; eMap[i] = e + 0.25 * satA[i];
    }
    if (prevLum && prevLum.length === n) motion += Math.abs(l - prevLum[i]);
  }
  motion = prevLum && prevLum.length === n ? motion / n : 0; prevLum = lum;
  // mirror symmetry: best vertical axis near the centre
  let bestS = 0, bestD = 1e9, zeroD = 0, sumD = 0, cnt = 0;
  for (let sft = -10; sft <= 10; sft += 2) {
    let df = 0, m = 0; const c = w / 2 + sft, half = Math.floor(w / 2 - Math.abs(sft)) - 1;
    for (let y = 0; y < h; y += 2) for (let k = 1; k < half; k += 2) { df += Math.abs(lum[y * w + Math.floor(c - k)] - lum[y * w + Math.floor(c + k)]); m++; }
    df /= m; sumD += df; cnt++; if (sft === 0) zeroD = df; if (df < bestD) { bestD = df; bestS = sft; }
  }
  const contrast = Math.sqrt(varr / n);
  const symScore = contrast > 12 ? 1 - bestD / (contrast * 1.1) : 0; // ~>0.45 = clearly symmetric
  // sharpness on a larger crop of the centre
  const mw = 224, mh = Math.round(224 * g.sh / g.sw); med.width = mw; med.height = mh;
  mctx.drawImage(v, g.sx, g.sy, g.sw, g.sh, 0, 0, mw, mh);
  const md = mctx.getImageData(0, 0, mw, mh).data; let sh = 0, sn = 0;
  const L = (x, y) => { const p = (y * mw + x) * 4; return 0.299 * md[p] + 0.587 * md[p + 1] + 0.114 * md[p + 2]; };
  for (let y = 2; y < mh - 2; y += 2) for (let x = 2; x < mw - 2; x += 2) { const e = 4 * L(x, y) - L(x - 1, y) - L(x + 1, y) - L(x, y - 1) - L(x, y + 1); sh += e * e; sn++; }
  const mrg = rg / n, myb = yb / n;
  const colour = Math.sqrt(rg2 / n - mrg * mrg + yb2 / n - myb * myb) + 0.3 * Math.hypot(mrg, myb);
  return {
    lum, w, h, eMap,
    mean, hi: hi / n, lo: lo / n, contrast, sharp: sh / sn, motion, colour,
    backlit: en && cn ? edge / en - cen / cn : 0, skyBright: topSum / (w * Math.floor(h * 0.25) || 1),
    sal: salW ? { x: salX / salW / w, y: salY / salW / h } : null,
    sym: symScore, symShift: bestS / w, symGain: (sumD / cnt - bestD) / (sumD / cnt + 1e-6), zeroD,
  };
}

/* ---------- detection ---------- */
const detCanvas = document.createElement('canvas'); const dctx = detCanvas.getContext('2d');
let detTick = 0;
function runModels(g) {
  if (!S.models.obj && !S.models.face && !S.models.cls) return;
  const w = 320, h = Math.round(320 * g.sh / g.sw);
  detCanvas.width = w; detCanvas.height = h;
  dctx.drawImage($('cam'), g.sx, g.sy, g.sw, g.sh, 0, 0, w, h);
  const box = (b) => ({ x: b.originX / w, y: b.originY / h, w: b.width / w, h: b.height / h });
  try {
    if (detTick % 2 === 0 && S.models.obj) S.dets = S.models.obj.detect(detCanvas).detections.map((d) => ({ ...box(d.boundingBox), name: d.categories[0].categoryName, score: d.categories[0].score }));
    if (detTick % 2 === 1 && S.models.face) S.faces = S.models.face.detect(detCanvas).detections.map((d) => box(d.boundingBox));
    if (detTick % 4 === 0 && S.models.cls) S.labels = S.models.cls.classify(detCanvas).classifications[0].categories.filter((c) => c.score > 0.08).map((c) => ({ name: c.categoryName.toLowerCase(), score: c.score }));
  } catch (e) { console.warn('model run', e); }
  detTick++;
}

/* ---------- scene understanding ---------- */
const KW = {
  sacred: ['mosque', 'dome', 'minaret', 'church', 'monastery', 'altar', 'stupa', 'bell cote', 'vault'],
  arch: ['palace', 'castle', 'triumphal arch', 'obelisk', 'pier', 'bridge', 'viaduct', 'tower', 'fountain', 'megalith', 'cliff dwelling', 'tile roof', 'column', 'pedestal', 'steel arch', 'beacon', 'planetarium', 'library', 'cinema', 'boathouse', 'dam', 'water tower', 'fortress', 'totem'],
  land: ['valley', 'alp', 'cliff', 'seashore', 'lakeside', 'promontory', 'sandbar', 'volcano', 'geyser', 'coral', 'balloon', 'parachute', 'mountain', 'desert', 'dune', 'canyon', 'hay', 'park bench', 'daisy'],
  food: ['plate', 'pizza', 'cheeseburger', 'hotdog', 'burrito', 'espresso', 'cup', 'coffee', 'teapot', 'ice cream', 'bagel', 'pretzel', 'dough', 'meat loaf', 'potpie', 'soup', 'consomme', 'guacamole', 'trifle', 'french loaf', 'carbonara', 'mashed', 'pomegranate', 'fig', 'orange', 'lemon', 'banana', 'strawberry', 'eggnog', 'chocolate', 'hot pot', 'wok', 'frying pan', 'dutch oven', 'bakery', 'confectionery'],
  street: ['grocery', 'shop', 'butcher', 'restaurant', 'streetcar', 'cab', 'minibus', 'trolleybus', 'traffic light', 'street sign', 'tobacco', 'barbershop', 'bookshop', 'toyshop', 'market', 'jinrikisha', 'moped', 'motor scooter', 'bicycle', 'passenger car', 'bullet train', 'ferry', 'gondola', 'crate', 'prayer rug', 'carpet', 'vase', 'lampshade', 'spotlight', 'turnstile', 'airliner', 'plane', 'wing'],
};
const FOOD_OBJ = ['bowl', 'cup', 'fork', 'knife', 'spoon', 'banana', 'apple', 'sandwich', 'orange', 'broccoli', 'carrot', 'hot dog', 'pizza', 'donut', 'cake', 'dining table', 'wine glass'];
const STREET_OBJ = ['car', 'bus', 'truck', 'motorcycle', 'bicycle', 'train', 'boat', 'traffic light', 'airplane'];
const CATMAP = { mosque: 'sacred', landmark: 'arch', museum: 'arch', modern: 'arch', viewpoint: 'land', nature: 'land', market: 'street', street: 'street', food: 'food' };

function understand(px) {
  const people = S.dets.filter((d) => d.name === 'person');
  const faces = S.faces;
  const score = { sacred: 0, arch: 0, land: 0, food: 0, street: 0 };
  for (const l of S.labels) for (const k in KW) if (KW[k].some((w) => l.name.includes(w))) score[k] += l.score;
  for (const d of S.dets) { if (FOOD_OBJ.includes(d.name)) score.food += 0.35 * d.score; if (STREET_OBJ.includes(d.name)) score.street += 0.25 * d.score; }
  if (S.near && S.near.d < 400) { const c = CATMAP[S.near.s.cat]; if (c) score[c] += 0.12; }
  let cat = 'general', top = 0.14;
  for (const k in score) if (score[k] > top) { top = score[k]; cat = k; }
  const bigFace = faces.reduce((m, f) => Math.max(m, f.w * f.h), 0);
  const bigPerson = people.reduce((m, p) => Math.max(m, p.h), 0);
  let subject = null, mode = cat;
  if (faces.length && bigFace > 0.012) {
    const f = faces.reduce((a, b) => (a.w * a.h > b.w * b.h ? a : b));
    subject = { x: f.x + f.w / 2, y: f.y + f.h / 2, w: f.w, h: f.h, kind: 'face' };
    mode = faces.length > 2 ? 'group' : 'portrait';
  } else if (people.length && bigPerson > 0.35) {
    const p = people.reduce((a, b) => (a.h > b.h ? a : b));
    subject = { x: p.x + p.w / 2, y: p.y + p.h / 2, w: p.w, h: p.h, kind: 'person', box: p };
    mode = 'portrait';
  } else if (cat === 'food') {
    const f = S.dets.filter((d) => FOOD_OBJ.includes(d.name) && d.name !== 'dining table').sort((a, b) => b.w * b.h - a.w * a.h)[0];
    if (f) subject = { x: f.x + f.w / 2, y: f.y + f.h / 2, w: f.w, h: f.h, kind: 'food' };
  } else if (people.length) {
    const p = people.reduce((a, b) => (a.h > b.h ? a : b));
    subject = { x: p.x + p.w / 2, y: p.y + p.h / 2, w: p.w, h: p.h, kind: 'scale' };
  }
  const symmetric = px.sym > 0.45 && px.symGain > 0.12 && (cat === 'sacred' || cat === 'arch' || px.sym > 0.6);
  return { cat, mode, subject, people: people.length, faces: faces.length, symmetric, crowd: people.length >= 4 };
}

/* ---------- the coach ---------- */
function coach(px, sc) {
  const issues = []; // {key, tip, why, cost}
  const add = (key, cost, tip, why) => issues.push({ key, cost, tip, why });
  const dark = S.sun && (S.sun.kind === 'night' || S.sun.kind === 'blue');

  if (S.landscape) add('rot', 30, 'Turn the phone upright', 'Instagram is vertical. Stories are 9:16 and feed posts show best at 3:4.');
  if (px.mean < 8 && px.contrast < 6) add('cover', 60, 'Lens is covered or it is pitch dark', 'Move your finger or find some light.');
  if (px.motion > 14) add('steady', 22, 'Hold still…', 'The frame is moving too much for a sharp photo. Brace your elbows against your body.');
  if (S.roll != null && !S.landscape && Math.abs(S.pitch) < 55) {
    const r = S.roll;
    if (Math.abs(r) > 2 && Math.abs(r) < 20) add('level', Math.min(24, 5 + Math.abs(r) * 2), r > 0 ? `Rotate left ↺ ${Math.abs(r).toFixed(0)}°` : `Rotate right ↻ ${Math.abs(r).toFixed(0)}°`, 'Level the horizon. Crooked buildings and skylines are the first thing people notice.');
  }
  if ((sc.cat === 'sacred' || sc.cat === 'arch') && S.pitch != null && S.pitch < -22 && !sc.subject) add('pitch', 10, 'Step back and hold the phone upright', 'Tilting up makes minarets and walls lean inward. More distance keeps them straight.');
  if (px.mean < 45 && px.lo > 0.35 && !(px.mean < 8)) add('dark', dark ? 12 : 20, dark ? 'Very dark. Find a lit subject' : 'Too dark. Face the light', dark ? 'At night, frame lit domes, lamps or shop fronts and keep the phone braced.' : 'Move toward a window or doorway, or turn so the light falls on your subject.');
  if (px.hi > 0.22) add('blown', 16, 'Too bright. Sky is washing out', 'Tilt down to show less sky, or turn so the sun is at your side or behind you.');
  if (sc.subject && (sc.subject.kind === 'face' || sc.subject.kind === 'person') && px.backlit > 55) add('backlit', 18, 'Subject is backlit. Swap sides', 'The background is much brighter than the face. Turn them toward the light, or move so the sun is behind you.');
  if (px.sharp < 18 && px.motion <= 14 && px.mean > 30 && px.contrast > 14) add('blur', 14, 'Looks soft. Wipe the lens, then hold still', 'Tap your subject in your camera app to lock focus when you shoot the real frame.');

  // composition
  const s = sc.subject;
  if (s && (s.kind === 'face' || s.kind === 'person')) {
    if (s.kind === 'face' && s.w > 0.55) add('close', 14, 'Step back a little', 'The face fills the frame. Leave shoulders and some of the place in the shot.');
    if (s.kind === 'face' && sc.mode === 'portrait' && s.w < 0.09 && (sc.cat === 'general' || sc.cat === 'street')) add('far', 8, 'Move closer to your subject', 'They are small in the frame without a landmark to justify it.');
    const top = s.y - s.h / 2;
    if (s.kind === 'face' && top < 0.07) add('head', 14, 'Tilt up. Leave room above the head', S.activeFmt === 'story' ? 'The top of a Story is covered by your name and the progress bar.' : 'Hair is touching the top edge.');
    else if (s.kind === 'face' && s.y > 0.6 && s.w < 0.4) add('low', 12, 'Tilt down. Too much empty space above', 'Put the eyes on the upper third line.');
    const tx = sc.symmetric ? 0.5 : [1 / 3, 0.5, 2 / 3].reduce((a, b) => (Math.abs(b - s.x) < Math.abs(a - s.x) ? b : a));
    const dx = s.x - tx;
    if (Math.abs(dx) > 0.07) add('place', 10, dx < 0 ? 'Pan left a touch' : 'Pan right a touch', sc.symmetric ? 'Centre them in the symmetric background.' : 'Put your subject on a third line or dead centre, not in between.');
    if (s.box && (s.box.x < 0.015 || s.box.x + s.box.w > 0.985)) add('cut', 12, s.box.x < 0.015 ? 'Pan left. They are cut off' : 'Pan right. They are cut off', 'The edge of the frame is slicing through your subject.');
  } else if (sc.symmetric || ((sc.cat === 'sacred' || sc.cat === 'arch') && px.symGain > 0.2 && px.sym > 0.35)) {
    if (Math.abs(px.symShift) > 0.035) add('sym', 12, px.symShift > 0 ? 'Step right to centre it' : 'Step left to centre it', 'This scene is symmetric. Line the dome or doorway up with the middle line for a clean, powerful frame.');
  } else if (s && s.kind === 'food') {
    if (s.w < 0.3) add('foodclose', 10, 'Get closer to the dish', 'Fill at least half the frame with the food.');
    if (S.pitch != null && S.pitch > 25 && S.pitch < 65) add('foodangle', 6, 'Go straight overhead, or drop to 45°', 'Flat-lay from directly above for spreads; 45° for a single dish or a glass.');
  } else if (sc.cat === 'land' && px.sal) {
    if (px.skyBright > 215 && px.sal.y > 0.6) add('sky', 8, 'Tilt down. Less blank sky', 'Put the horizon on the upper third unless the sky is dramatic.');
  }
  if (S.activeFmt === 'story' && s && s.y + s.h / 2 > 0.84) add('storylow', 8, 'Tilt down a little', 'The bottom of a Story is covered by the reply bar.');

  issues.sort((a, b) => b.cost - a.cost);
  const quality = Math.max(0, Math.min(100, Math.round(100 - issues.reduce((t, i) => t + i.cost, 0))));
  return { issues, quality, verdict: verdict(px, sc, quality) };
}

function verdict(px, sc, q) {
  const golden = S.sun && (S.sun.kind === 'golden' || S.sun.kind === 'blue');
  const near = S.near && S.near.d < 400 && (S.near.s.q === 'V' || S.near.s.q === 'R') ? S.near.s : null;
  const lit = px.mean > 60 && px.hi < 0.2;
  const V = (k, label, why) => ({ k, label, why });
  if (q < 45) return V('skip', 'FIX FIRST', 'Follow the tip above, then decide.');
  if (sc.mode === 'portrait' || sc.mode === 'group') {
    if (q >= 75 && (near || sc.cat === 'sacred' || sc.cat === 'arch' || sc.cat === 'land')) return V('post', 'FEED POST', `You plus a place is the strongest travel photo there is. ${near ? 'Cover slide for your ' + near.city + ' carousel.' : 'Use it as a carousel cover.'}`);
    if (q >= 80 && lit) return V('carousel', 'CAROUSEL SLIDE', 'Clean portrait. Put it second or third in a carousel behind a landmark shot.');
    return V('story', 'STORY', 'Casual people moment. Stories are for the in-between, tag who you are with.');
  }
  if (sc.cat === 'food') return q >= 85 && lit ? V('carousel', 'CAROUSEL SLIDE', 'Good enough for the feed, but as a supporting slide, not the cover.') : V('story', 'STORY', 'Food is a right-now moment. Post it to your Story and add the place sticker.');
  if (sc.cat === 'street') return sc.crowd || px.motion > 6 ? V('reel', 'REEL CLIP', 'Lots of movement here. Record a steady 5 to 8 second clip in your camera app for a Reel, and Story this frame.') : V('story', 'STORY', 'Street and market scenes are behind-the-scenes material. Story it now; save only your best one for a carousel.');
  if (sc.cat === 'sacred' || sc.cat === 'arch' || sc.cat === 'land') {
    if (q >= 78 && (golden || lit)) return V('post', 'FEED POST', golden ? 'Landmark in golden light, level and sharp. This is your hero shot.' : `Strong, clean frame${near ? ' of ' + near.n : ''}. Lead your carousel with it.`);
    if (q >= 62) return V('carousel', 'CAROUSEL SLIDE', 'Solid supporting shot. Pair it with a wider hero frame and a close detail.');
    return V('story', 'STORY', 'Good enough to share the moment, not sharp or clean enough for the grid yet.');
  }
  if (q >= 85 && px.colour > 45 && px.sharp > 60) return V('carousel', 'CAROUSEL SLIDE', 'Colourful, sharp detail. Details make carousels feel complete.');
  return V('story', 'STORY', 'No clear hero subject. Fine for a quick Story; for the feed, find a landmark, a person or a strong detail.');
}


/* ---------- find the shot: pick the best crop inside the view, then track it ---------- */
function findShot(px, sc) {
  const { w, h, eMap } = px, W1 = w + 1;
  const I = new Float64Array(W1 * (h + 1)), IX = new Float64Array(W1 * (h + 1)), IY = new Float64Array(W1 * (h + 1));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const e = eMap[y * w + x], a = (y + 1) * W1 + x + 1, b = y * W1 + x + 1, c = (y + 1) * W1 + x, d0 = y * W1 + x;
    I[a] = e + I[b] + I[c] - I[d0]; IX[a] = e * x + IX[b] + IX[c] - IX[d0]; IY[a] = e * y + IY[b] + IY[c] - IY[d0];
  }
  const box = (A, x0, y0, x1, y1) => { // normalised rect
    const a = Math.max(0, Math.min(w, Math.round(x0 * w))), b = Math.max(0, Math.min(h, Math.round(y0 * h))), c = Math.max(0, Math.min(w, Math.round(x1 * w))), d0 = Math.max(0, Math.min(h, Math.round(y1 * h)));
    return A[d0 * W1 + c] - A[b * W1 + c] - A[d0 * W1 + a] + A[b * W1 + a];
  };
  const total = box(I, 0, 0, 1, 1) || 1;
  const things = [...S.faces.map((f) => ({ ...f, wgt: 3, face: true, name: 'your subject' })), ...S.dets.filter((d) => d.name !== 'dining table').map((d) => ({ ...d, wgt: d.name === 'person' ? 2 : 1 }))];
  const PTS = [[1 / 3, 1 / 3], [2 / 3, 1 / 3], [1 / 3, 2 / 3], [2 / 3, 2 / 3], [0.5, 0.5]];
  let best = null;
  for (const s of [0.45, 0.55, 0.65, 0.75, 0.85]) for (let cy = s / 2; cy <= 1 - s / 2 + 1e-6; cy += 0.05) for (let cx = s / 2; cx <= 1 - s / 2 + 1e-6; cx += 0.05) {
    const x0 = cx - s / 2, y0 = cy - s / 2, x1 = cx + s / 2, y1 = cy + s / 2;
    const inside = box(I, x0, y0, x1, y1); if (inside <= 0) continue;
    const frac = inside / total;
    let score = 1.2 * frac + 0.35 * Math.min(frac / (s * s), 2.5);
    const m = 0.04 * s, edge = (inside - box(I, x0 + m, y0 + m, x1 - m, y1 - m)) / inside;
    score -= Math.max(0, edge - 0.153) * 2; // busy borders mean something is being cut
    const mx = (box(IX, x0, y0, x1, y1) / inside / w - x0) / s, my = (box(IY, x0, y0, x1, y1) / inside / h - y0) / s;
    const dmin = Math.min(...PTS.map(([a, b]) => Math.hypot(mx - a, my - b)));
    score += 0.5 * (1 - Math.min(1, dmin * 3));
    let held = null;
    for (const t of things) {
      const ix = Math.max(0, Math.min(x1, t.x + t.w) - Math.max(x0, t.x)), iy = Math.max(0, Math.min(y1, t.y + t.h) - Math.max(y0, t.y));
      const ov = (ix * iy) / (t.w * t.h || 1);
      if (ov > 0.97) {
        score += t.wgt * (0.25 + 0.3 * Math.min(1, (t.w * t.h) / (s * s) / 0.25));
        if (t.face) score += 0.3 * (1 - Math.min(1, Math.abs((t.y + t.h / 2 - y0) / s - 0.36) * 3));
        if (!held || t.wgt > held.wgt) held = t;
      } else if (ov > 0.05) score -= t.wgt * 0.6 * (1 - ov);
    }
    if (sc.symmetric) score -= 2 * Math.abs(cx - (0.5 + px.symShift));
    if (!best || score > best.score) best = { score, x: cx, y: cy, s, held };
  }
  if (!best) return null;
  best.why = best.held ? `Tighter on ${best.held.name}, with the cluttered edges cropped out.` : sc.symmetric ? 'Centred on the symmetry, with clean edges.' : 'The strongest part of this scene, placed on a third, dead space cropped out.';
  return best;
}
const TW = 24;
function patch(px, x, y, s, th) {
  const out = new Float32Array(TW * th);
  for (let j = 0; j < th; j++) for (let i = 0; i < TW; i++) {
    const X = Math.floor((x - s / 2 + (i + 0.5) / TW * s) * px.w), Y = Math.floor((y - s / 2 + (j + 0.5) / th * s) * px.h);
    out[j * TW + i] = X < 0 || Y < 0 || X >= px.w || Y >= px.h ? NaN : px.lum[Y * px.w + X];
  }
  return out;
}
function ncc(a, b) {
  let n = 0, sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
  for (let i = 0; i < a.length; i++) { const u = a[i], v = b[i]; if (v !== v || u !== u) continue; n++; sa += u; sb += v; saa += u * u; sbb += v * v; sab += u * v; }
  if (n < a.length * 0.6) return -2;
  const den = Math.sqrt((saa - sa * sa / n) * (sbb - sb * sb / n));
  return den > 1e-6 ? (sab - sa * sb / n) / den : -2;
}
function startFind() {
  const L = S.last; if (!L) return;
  const t = findShot(L.px, L.sc);
  if (!t) return toast('Nothing stands out here. Point at something with a clear subject.');
  const th = Math.round(TW * L.px.h / L.px.w);
  S.find = { x: t.x, y: t.y, s: t.s, why: t.why, th, tpl: patch(L.px, t.x, t.y, t.s, th), lost: 0 };
  $('findBtn').classList.add('on'); $('findBtn').textContent = '✕';
}
function stopFind() { S.find = null; $('findBtn').classList.remove('on'); $('findBtn').textContent = '✦'; }
function trackFind(px) {
  const f = S.find; let best = { c: -2 };
  const scan = (cx, cy, s0, range, step) => {
    for (const k of [0.92, 1, 1.09]) { const s = Math.max(0.3, Math.min(1.25, s0 * k));
      for (let dy = -range; dy <= range + 1e-6; dy += step) for (let dx = -range; dx <= range + 1e-6; dx += step) {
        const c = ncc(f.tpl, patch(px, cx + dx, cy + dy, s, f.th)); if (c > best.c) best = { c, x: cx + dx, y: cy + dy, s };
      } }
  };
  scan(f.x, f.y, f.s, 0.2, 0.04);
  if (best.c > -2) scan(best.x, best.y, f.s, 0.03, 0.01);
  if (best.c < 0.35) { if (++f.lost > 7) { stopFind(); toast('Lost the shot. Tap ✦ to find it again.'); } return; }
  f.lost = 0; f.x = f.x * 0.3 + best.x * 0.7; f.y = f.y * 0.3 + best.y * 0.7; f.s = f.s * 0.3 + best.s * 0.7;
  if (best.c > 0.75) { const cur = patch(px, f.x, f.y, f.s, f.th); for (let i = 0; i < cur.length; i++) if (cur[i] === cur[i] && f.tpl[i] === f.tpl[i]) f.tpl[i] = f.tpl[i] * 0.75 + cur[i] * 0.25; }
}
function findGuide(px, c) {
  const f = S.find, dx = f.x - 0.5, dy = f.y - 0.5, front = S.facing === 'user', parts = [];
  if (Math.abs(dx) > 0.06) parts.push(front ? 'Move toward the box' : dx < 0 ? 'Pan left' : 'Pan right');
  if (Math.abs(dy) > 0.06) parts.push(dy < 0 ? 'tilt up' : 'tilt down');
  const centred = !parts.length, close = f.s >= 0.88, ready = centred && close && px.motion < 12;
  let tip = parts.join(', '); tip = tip.charAt(0).toUpperCase() + tip.slice(1);
  if (centred) tip = !close ? 'Move closer' : ready ? 'Shoot now ✓' : 'Hold still…';
  const why = !centred ? f.why : !close ? 'Walk in until the box fills the frame. Or shoot now and the photo is cropped to the box.' : 'Lined up. ' + c.verdict.why;
  const score = Math.max(0, Math.min(100, Math.round(100 - (Math.abs(dx) + Math.abs(dy)) * 150 - Math.max(0, 1 - f.s) * 80)));
  return { tip, why, ready, score };
}

const NEXT = {
  sacred: ['Next: a close detail of tiles or calligraphy', 'Next: step back and frame it through an arch or doorway', 'Next: a person walking through for scale'],
  arch: ['Next: find a leading line (path, wall, railing) into it', 'Next: a tight detail of the texture', 'Next: go low and shoot upward from a corner'],
  land: ['Next: put something in the foreground (rock, person, plant)', 'Next: a person small in the frame for scale', 'Next: pan slowly for a 6 second Reel clip'],
  food: ['Next: a wide shot of the table and the room', 'Next: hands reaching in, mid-pour or mid-bite'],
  street: ['Next: one seller or one stall, tight', 'Next: a detail of colours, spices or lamps', 'Next: a doorway or sign that says where you are'],
  portrait: ['Next: same pose, landmark behind, step back 3 paces', 'Next: a candid walking-away shot', 'Next: a tight detail of hands or what they are holding'],
  general: ['Look for: a landmark, a person, or one strong detail', 'Try the 💡 button for ideas at this place'],
};

/* ---------- main loop ---------- */
let tick = 0;
function loop() {
  if (S.view === 'camView' && !document.hidden) {
    const g = geometry();
    if (g) {
      const px = analysePixels(g);
      if (S.find) trackFind(px);
      if (tick % (S.find ? 5 : 2) === 0) runModels(g);
      const sc = understand(px);
      const c = coach(px, sc);
      if (S.fmt === 'auto') {
        const want = c.verdict.k === 'story' || c.verdict.k === 'reel' ? 'story' : c.verdict.k === 'skip' ? S.activeFmt : 'post';
        S.wantFmt = S.wantFmt === want ? want : (S.fmtVotes = 0, want);
        if (++S.fmtVotes > 5) S.activeFmt = want;
      } else S.activeFmt = S.fmt;
      S.last = { px, sc, c, g };
      render(c, sc);
    }
    tick++;
  }
  setTimeout(loop, S.find ? 130 : 280);
}

function render(c, sc) {
  const top = c.issues[0];
  const key = top ? top.key : 'ok:' + c.verdict.k;
  if (key === S.tipKey) S.tipCount++; else { S.tipKey = key; S.tipCount = 0; }
  if (S.tipCount >= 2 || !S.shown) { // hysteresis: a tip must hold for 3 ticks before it replaces the last one
    const ready = !top || c.quality >= 82;
    const nx = NEXT[sc.mode === 'group' ? 'portrait' : sc.mode] || NEXT.general;
    const ask = S.facing === 'environment' && (sc.people || sc.faces) && S.pos && S.pos.lat > 16 && S.pos.lat < 32.5 && S.pos.lon > 34.5 && S.pos.lon < 56 ? ' Ask before photographing people here: doing it without consent is fined in Saudi Arabia.' : '';
    S.shown = { ready, tip: ready ? 'Shoot now ✓' : top.tip, why: (ready ? c.verdict.why : top.why) + ask, v: c.verdict, next: nx[Math.floor(Date.now() / 9000) % nx.length] };
  }
  let sh = S.shown, q = c.quality;
  if (S.find) { const fg = findGuide(S.last.px, c); sh = { ...sh, tip: fg.tip, why: fg.why, ready: fg.ready }; q = fg.score; }
  $('tip').textContent = sh.tip;
  $('why').textContent = sh.why;
  const v = $('verdict'); v.textContent = sh.v.label; v.className = 'verdict ' + sh.v.k;
  $('score').textContent = q;
  $('ring').style.strokeDashoffset = 289 * (1 - q / 100);
  const btn = $('shutter'), was = btn.classList.contains('ready');
  btn.classList.toggle('ready', sh.ready);
  if (sh.ready && !was && navigator.vibrate) navigator.vibrate(30);
  drawOverlay(sc, sh.ready);
}

function drawOverlay(sc, ready) {
  const g = S.last.g, cv = $('overlay'), dpr = Math.min(2, devicePixelRatio || 1);
  if (cv.width !== Math.round(g.W * dpr)) { cv.width = Math.round(g.W * dpr); cv.height = Math.round(g.H * dpr); }
  const x = cv.getContext('2d'); x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, g.W, g.H);
  // dim outside the frame
  x.fillStyle = 'rgba(0,0,0,.55)'; x.fillRect(0, 0, g.W, g.my); x.fillRect(0, g.my + g.mh, g.W, g.H - g.my - g.mh);
  x.fillRect(0, g.my, g.mx, g.mh); x.fillRect(g.mx + g.mw, g.my, g.W - g.mx - g.mw, g.mh);
  x.strokeStyle = ready ? '#35d07f' : 'rgba(255,255,255,.9)'; x.lineWidth = ready ? 3 : 1.5; x.strokeRect(g.mx, g.my, g.mw, g.mh);
  // thirds, or a centre line for symmetric scenes
  x.strokeStyle = 'rgba(255,255,255,.28)'; x.lineWidth = 1; x.beginPath();
  if (S.find) { /* no grid while a target is shown */ } else if (sc.symmetric && !sc.subject) { x.moveTo(g.mx + g.mw / 2, g.my); x.lineTo(g.mx + g.mw / 2, g.my + g.mh); }
  else for (const t of [1 / 3, 2 / 3]) { x.moveTo(g.mx + g.mw * t, g.my); x.lineTo(g.mx + g.mw * t, g.my + g.mh); x.moveTo(g.mx, g.my + g.mh * t); x.lineTo(g.mx + g.mw, g.my + g.mh * t); }
  x.stroke();
  // story safe zones
  if (S.activeFmt === 'story') { x.fillStyle = 'rgba(255,79,139,.10)'; x.fillRect(g.mx, g.my, g.mw, g.mh * 0.13); x.fillRect(g.mx, g.my + g.mh * 0.82, g.mw, g.mh * 0.18); }
  // subject marker
  const s = sc.subject;
  if (s) {
    const flip = S.facing === 'user', sx = flip ? 1 - s.x : s.x;
    x.strokeStyle = ready ? '#35d07f' : '#ffb020'; x.lineWidth = 2;
    const bw = s.w * g.mw, bh = s.h * g.mh, bx = g.mx + sx * g.mw - bw / 2, by = g.my + s.y * g.mh - bh / 2, k = Math.min(bw, bh) * 0.25;
    x.beginPath();
    for (const [cx, cy, dx, dy] of [[bx, by, 1, 1], [bx + bw, by, -1, 1], [bx, by + bh, 1, -1], [bx + bw, by + bh, -1, -1]]) { x.moveTo(cx + dx * k, cy); x.lineTo(cx, cy); x.lineTo(cx, cy + dy * k); }
    x.stroke();
  }
  // the shot the app found
  if (S.find) {
    const f = S.find, fx = S.facing === 'user' ? 1 - f.x : f.x;
    const bw = f.s * g.mw, bh = f.s * g.mh, bx = g.mx + fx * g.mw - bw / 2, by = g.my + f.y * g.mh - bh / 2;
    x.save(); x.beginPath(); x.rect(g.mx, g.my, g.mw, g.mh); x.rect(bx, by, bw, bh); x.fillStyle = 'rgba(0,0,0,.38)'; x.fill('evenodd');
    x.strokeStyle = ready ? '#35d07f' : '#ffb020'; x.lineWidth = 3; x.setLineDash(f.lost ? [6, 6] : []); x.strokeRect(bx, by, bw, bh); x.setLineDash([]);
    x.fillStyle = x.strokeStyle; x.font = '700 13px -apple-system,sans-serif'; x.fillText('✦ THE SHOT', Math.max(g.mx + 4, bx + 6), Math.max(g.my + 16, by + 18));
    const cx = g.mx + g.mw / 2, cy = g.my + g.mh / 2, tx = bx + bw / 2, ty = by + bh / 2, d = Math.hypot(tx - cx, ty - cy);
    if (d > 24) { const ux = (tx - cx) / d, uy = (ty - cy) / d, ex = cx + ux * Math.min(d - 8, 70), ey = cy + uy * Math.min(d - 8, 70);
      x.lineWidth = 4; x.lineCap = 'round'; x.beginPath(); x.moveTo(cx + ux * 14, cy + uy * 14); x.lineTo(ex, ey); x.moveTo(ex, ey); x.lineTo(ex - ux * 12 - uy * 8, ey - uy * 12 + ux * 8); x.moveTo(ex, ey); x.lineTo(ex - ux * 12 + uy * 8, ey - uy * 12 - ux * 8); x.stroke(); }
    x.restore();
  }
  // level line
  if (S.roll != null && !S.landscape) {
    const cx = g.mx + g.mw / 2, cy = g.my + g.mh / 2, ok = Math.abs(S.roll) <= 2, len = g.mw * 0.22;
    x.save(); x.translate(cx, cy); x.rotate(-S.roll * R);
    x.strokeStyle = ok ? '#35d07f' : '#ffb020'; x.lineWidth = 2; x.beginPath(); x.moveTo(-len, 0); x.lineTo(-12, 0); x.moveTo(12, 0); x.lineTo(len, 0); x.stroke(); x.restore();
    x.strokeStyle = 'rgba(255,255,255,.6)'; x.beginPath(); x.moveTo(cx - 10, cy); x.lineTo(cx + 10, cy); x.stroke();
  }
}

/* ---------- storage (IndexedDB) ---------- */
let dbp;
function db() {
  return dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open('rihla', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('shots', { keyPath: 'id' });
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function tx(mode, fn) {
  const d = await db();
  return new Promise((res, rej) => { const t = d.transaction('shots', mode), rq = fn(t.objectStore('shots')); t.oncomplete = () => res(rq && rq.result); t.onerror = () => rej(t.error); });
}

/* ---------- capture ---------- */
async function capture() {
  const L = S.last; if (!L) return;
  const v = $('cam'), c = document.createElement('canvas'); let g = L.g;
  if (S.find) { const f = S.find, s = Math.min(1, f.s), x0 = Math.max(0, Math.min(1 - s, f.x - s / 2)), y0 = Math.max(0, Math.min(1 - s, f.y - s / 2)); g = { ...g, sx: g.sx + x0 * g.sw, sy: g.sy + y0 * g.sh, sw: s * g.sw, sh: s * g.sh }; stopFind(); }
  c.width = Math.round(g.sw); c.height = Math.round(g.sh);
  const x = c.getContext('2d');
  if (S.facing === 'user') { x.translate(c.width, 0); x.scale(-1, 1); }
  x.drawImage(v, g.sx, g.sy, g.sw, g.sh, 0, 0, c.width, c.height);
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.93));
  const t = document.createElement('canvas'); t.width = 300; t.height = Math.round(300 * c.height / c.width); t.getContext('2d').drawImage(c, 0, 0, t.width, t.height);
  const near = S.near && S.near.d < 600 ? S.near.s : null;
  const kind = L.sc.mode === 'portrait' || L.sc.mode === 'group' ? 'people' : L.sc.cat === 'food' ? 'food' : L.sc.cat === 'street' ? 'street' : (L.sc.cat === 'sacred' || L.sc.cat === 'arch' || L.sc.cat === 'land') ? 'wide' : 'detail';
  const shot = { id: Date.now(), blob, thumb: t.toDataURL('image/jpeg', 0.7), k: L.c.verdict.k === 'skip' ? 'story' : L.c.verdict.k, label: L.c.verdict.k === 'skip' ? 'STORY' : L.c.verdict.label, why: L.c.verdict.why, q: L.c.quality, kind, spot: near ? near.n : '', city: near ? near.city : '', fmt: S.activeFmt, w: c.width, h: c.height };
  try { await tx('readwrite', (s) => s.put(shot)); } catch (e) { return toast('Could not save: ' + e.message); }
  v.classList.remove('flash'); void v.offsetWidth; v.classList.add('flash');
  toast(`Saved for ${shot.label.toLowerCase()} · score ${shot.q}`);
}

/* ---------- pages ---------- */
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function spotCard(s, d) {
  return `<div class="card"><h3>${esc(s.n)}</h3><div class="meta">${esc(s.city)} · ${esc(s.cat)}${d != null ? ' · ' + fmtDist(d) + ' away' : ''}</div>
  <ul>${s.shots.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>${s.best ? `<div class="best">🕐 ${esc(s.best)}</div>` : ''}${s.rule ? `<div class="rule">⚠️ ${esc(s.rule)}</div>` : ''}</div>`;
}
let spotTab = 'near';
function renderSpots() {
  const el = $('spotList');
  let list = SPOTS.map((s) => ({ s, d: S.pos ? dist(S.pos.lat, S.pos.lon, s.lat, s.lon) : null }));
  if (spotTab === 'near') {
    if (!S.pos) { el.innerHTML = '<div class="empty">No GPS fix yet. GPS works without Wi-Fi or data but can take a minute outdoors. Meanwhile, browse by country above.</div>'; return; }
    list = list.sort((a, b) => a.d - b.d).slice(0, 12);
    el.innerHTML = list.map((o) => spotCard(o.s, o.d)).join('');
  } else {
    list = list.filter((o) => o.s.c === spotTab);
    const cities = [...new Set(list.map((o) => o.s.city))];
    el.innerHTML = cities.map((c) => `<div class="city">${esc(c)}</div>` + list.filter((o) => o.s.city === c).map((o) => spotCard(o.s, o.d)).join('')).join('');
  }
}
const PLAN = [['wide', 'Wide hero'], ['people', 'You / people'], ['detail', 'Detail'], ['street', 'Street life'], ['food', 'Food']];
async function renderShots() {
  S.shots = ((await tx('readonly', (s) => s.getAll())) || []).sort((a, b) => b.id - a.id);
  const today = new Date().toDateString(), td = S.shots.filter((s) => new Date(s.id).toDateString() === today);
  const have = new Set(td.map((s) => s.kind));
  $('plan').innerHTML = PLAN.map(([k, n]) => `<span class="${have.has(k) ? 'done' : ''}">${have.has(k) ? '✓' : '○'} ${n}</span>`).join('');
  const missing = PLAN.filter(([k]) => !have.has(k)).map(([, n]) => n.toLowerCase());
  const stories = td.filter((s) => s.k === 'story' || s.k === 'reel').length;
  $('planLine').textContent = `Today: ${td.length} shots, ${stories} for Stories (aim for 3 to 5 across the day). ` + (missing.length ? `For a full carousel you still need: ${missing.join(', ')}.` : 'You have every shot type for a complete carousel.');
  $('gallery').innerHTML = S.shots.length ? S.shots.map((s) => `<button data-id="${s.id}"><img src="${s.thumb}" alt=""><span class="tag ${s.k}">${esc(s.label.split(' ')[0])}</span></button>`).join('') : '<div class="empty">No shots yet. Photos you take with the coach land here, sorted into Story and feed.</div>';
}
function captionFor(s) {
  const place = s.spot ? `${s.spot}, ${s.city}` : 'somewhere along the way';
  if (s.k === 'story' || s.k === 'reel') return `Story: add the location sticker${s.spot ? ` “${s.spot}”` : ''} and one line of text in the middle of the frame, away from the top and bottom edges.`;
  return `📍 ${place}\n(One honest line about how it felt to stand here.)\n\n#${(s.city || 'travel').replace(/[^A-Za-z]/g, '')} #travel`;
}
function openShot(id) {
  const s = S.shots.find((o) => o.id === id); if (!s) return;
  const url = URL.createObjectURL(s.blob);
  sheet(`<h3><span class="tag ${s.k}">${esc(s.label)}</span></h3><div class="meta" style="color:var(--mut);font-size:14px">${esc(s.why)} Score ${s.q}${s.spot ? ' · ' + esc(s.spot) : ''}</div>
    <img class="big" src="${url}" alt=""><div class="caption">${esc(captionFor(s)).replace(/\n/g, '<br>')}</div>
    <div class="row"><button class="primary" id="shShare">Share / Save to Photos</button></div>
    <div class="row"><button id="shFlip">Move to ${s.k === 'story' ? 'Feed' : 'Story'}</button><button class="danger" id="shDel">Delete</button></div>`);
  $('shShare').onclick = async () => {
    const file = new File([s.blob], `rihla-${s.id}.jpg`, { type: 'image/jpeg' });
    try { if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file] }); return; } } catch (e) { if (e.name === 'AbortError') return; }
    const a = document.createElement('a'); a.href = url; a.download = file.name; a.click();
  };
  $('shFlip').onclick = async () => { const st = s.k === 'story'; s.k = st ? 'post' : 'story'; s.label = st ? 'FEED POST' : 'STORY'; await tx('readwrite', (o) => o.put(s)); closeSheet(); renderShots(); };
  $('shDel').onclick = async () => { await tx('readwrite', (o) => o.delete(s.id)); closeSheet(); renderShots(); };
}
function openIdeas() {
  const L = S.last, parts = [];
  if (S.near) parts.push(`<h3>${esc(S.near.s.n)}</h3>` + spotCard(S.near.s, S.near.d));
  else parts.push('<h3>Shot ideas</h3><p style="color:var(--mut)">No listed spot within 1.5 km. Here is what works anywhere:</p>');
  const k = L ? (L.sc.mode === 'group' ? 'portrait' : L.sc.mode) : 'general';
  const gen = [...(NEXT[k] || []), ...NEXT.general].map((t) => t.replace(/^(Next|Look for|Try the 💡 button for ideas at this place): ?/, '')).filter((t, i, arr) => t && !t.startsWith('Try the') && arr.indexOf(t) === i);
  parts.push(`<div class="card" style="margin-top:10px"><h3>For what the camera sees now</h3><ul>${gen.map((t) => `<li>${esc(t)}</li>`).join('')}</ul></div>`);
  if (S.sun) parts.push(`<div class="card" style="margin-top:10px"><h3>Light</h3><div class="meta">${esc($('lightChip').textContent)}</div><ul><li>${{ golden: 'Best light of the day. Shoot your hero landmark and portraits now.', blue: 'Blue hour: lit mosques and skylines against deep blue sky. Brace the phone.', night: 'Night: shoot lit buildings, lamps, markets. Avoid zoom.', harsh: 'Midday sun is harsh. Shoot interiors, shade, details and food now; save landmarks for golden hour.', day: 'Decent light. Keep the sun at your side or behind you.' }[S.sun.kind]}</li></ul></div>`);
  sheet(parts.join(''));
}
const GUIDE = [
  ['✦ Find the shot', ['Point at a scene and tap ✦. The app picks the strongest framing inside what the camera sees and draws a box around it.', 'Follow the arrow: pan and tilt until the box is centred, then walk closer until it fills the frame. The shutter turns green when you are lined up.', 'Cannot get closer? Shoot anyway and the photo is cropped to the box.', 'Tap ✕ to cancel and go back to live coaching.']],
  ['How the verdict works', ['<b>Feed post</b>: a clean, level, sharp frame of a landmark or of you at a place. One hero per location.', '<b>Carousel slide</b>: good supporting shots (details, portraits, food done well). Carousels out-engage single photos, so collect a wide, a medium and a detail at each stop.', '<b>Story</b>: in-the-moment things (food, markets, transit, anything imperfect). Aim for 3 to 5 across the day.', '<b>Reel clip</b>: scenes with movement. Record 5 to 8 steady seconds in your normal camera app.']],
  ['Sizes', ['Feed: 3:4 (1080×1440). The profile grid crops to 3:4 too.', 'Story and Reel: 9:16 (1080×1920). Keep faces and text out of the tinted top and bottom bands.', 'A carousel holds up to 20 slides and every slide takes the first slide’s shape.']],
  ['The score ring', ['It drops for tilt, shake, bad exposure, soft focus and awkward subject placement. Green ring means shoot.', 'The level line in the middle turns green when the horizon is straight.', 'A centre line replaces the grid when the scene is symmetric (mosque fronts, courtyards, corridors).']],
  ['Respect', ['Do not photograph people praying, or women and families, without asking. In Saudi Arabia photographing people without consent can be a legal offence.', 'In the Haramain, keep the phone down during prayer, never block the flow of worshippers, and follow staff instructions. Rules tighten in Ramadan and Hajj.', 'No flash in mosques or museums. Never photograph military, police or government buildings.', 'Drones need permits in both countries. Leave it at home unless you have one.']],
  ['Offline', ['Open the app once on Wi-Fi until the start screen says “Ready for offline use”. After that it runs in airplane mode.', 'GPS does not need data, but the first fix outdoors can take a minute.', 'Photos live inside this app. Use “Share / Save to Photos” on anything you want to keep, and do that before clearing browser data.', 'On iPhone, add the app to your Home Screen from Safari’s share menu. Open it at least once a week so iOS keeps the offline files.']],
];
function renderGuide() { $('guide').innerHTML = GUIDE.map(([h, li]) => `<div class="card"><h3>${h}</h3><ul>${li.map((t) => `<li>${t}</li>`).join('')}</ul></div>`).join(''); }

function sheet(html) { $('sheetBody').innerHTML = html; $('sheet').hidden = false; }
function closeSheet() { $('sheet').hidden = true; $('sheetBody').innerHTML = ''; }
let toastT;
function toast(m) { const t = $('toast'); t.textContent = m; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), 2200); }

function show(view) {
  S.view = view;
  for (const v of ['camView', 'spotsView', 'shotsView', 'guideView']) $(v).hidden = v !== view;
  document.querySelectorAll('#nav button').forEach((b) => b.classList.toggle('on', b.dataset.v === view));
  if (view === 'spotsView') renderSpots();
  if (view === 'shotsView') renderShots();
  if (view === 'guideView') renderGuide();
}

/* ---------- wire up ---------- */
$('startBtn').onclick = async () => {
  const btn = $('startBtn'), err = $('startErr'); btn.disabled = true; err.hidden = true;
  const motion = askMotion(); // must be called inside the tap on iOS
  try { await startCamera(); } catch (e) {
    err.textContent = e.name === 'NotAllowedError' ? 'Camera access was blocked. Allow the camera for this site in your browser settings, then try again.' : 'Could not open the camera: ' + e.message;
    err.hidden = false; btn.disabled = false; return;
  }
  await motion;
  $('start').hidden = true; $('nav').hidden = false;
  startGPS(); loop();
  $('tip').textContent = 'Loading the on-device vision…';
  loadModels().catch((e) => { console.error(e); toast('Vision models failed to load. Light, level and framing tips still work.'); });
};
$('shutter').onclick = capture;
$('flipBtn').onclick = async () => { S.facing = S.facing === 'user' ? 'environment' : 'user'; try { await startCamera(); } catch (e) { toast('No other camera'); } };
$('ideasBtn').onclick = openIdeas;
$('findBtn').onclick = () => (S.find ? stopFind() : startFind());
$('spotChip').onclick = openIdeas;
$('sheetClose').onclick = closeSheet;
$('sheet').onclick = (e) => { if (e.target.id === 'sheet') closeSheet(); };
document.querySelectorAll('.formats button').forEach((b) => (b.onclick = () => { S.fmt = b.dataset.fmt; if (S.fmt !== 'auto') S.activeFmt = S.fmt; document.querySelectorAll('.formats button').forEach((o) => o.classList.toggle('on', o === b)); }));
document.querySelectorAll('#nav button').forEach((b) => (b.onclick = () => show(b.dataset.v)));
document.querySelectorAll('#countrySeg button').forEach((b) => (b.onclick = () => { spotTab = b.dataset.c; document.querySelectorAll('#countrySeg button').forEach((o) => o.classList.toggle('on', o === b)); renderSpots(); }));
$('gallery').onclick = (e) => { const b = e.target.closest('button[data-id]'); if (b) openShot(+b.dataset.id); };
document.addEventListener('visibilitychange', () => { // iOS can freeze the stream after backgrounding
  if (!document.hidden && S.stream && $('start').hidden) { const t = S.stream.getVideoTracks()[0]; if (!t || t.readyState !== 'live' || $('cam').paused) startCamera().catch(() => {}); }
});
window.__rihla = S;
setupOffline();
