import { MELODY, VOICES } from "./voices.js";
import { createVisual } from "./visual.js";
import { createAudio } from "./audio.js";

const SCAN_SECONDS = 64;
const SPREAD_SPEED = 0.85;
const MAX_RADIUS = 2.2;

const canvas = document.getElementById("field");
const playBtn = document.getElementById("play");
const resetBtn = document.getElementById("reset");
const indicator = document.getElementById("indicator");
const caption = document.getElementById("caption");
const captionBtn = document.getElementById("caption-toggle");

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(src));
    img.src = src;
  });
}

function pixels(img, w, h) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d", { willReadFrequently: true });
  g.drawImage(img, 0, 0, w, h);
  return g.getImageData(0, 0, w, h).data;
}

const [field, stems, painting, famImg, maskImg] = await Promise.all([
  fetch("assets/field.json").then((r) => r.json()),
  fetch("audio/stems.json").then((r) => r.json()),
  loadImage("assets/painting.jpg"),
  loadImage("assets/families.png"),
  loadImage("assets/black-field.png"),
]);

// 스템은 미리 받아 두고, 오디오 컨텍스트는 첫 사용자 동작에서 연다(브라우저 자동재생 정책).
const fetched = {};
const stemsReady = Promise.all(
  [...VOICES, MELODY].map(async (v) => {
    try {
      const res = await fetch(stems[v.id]?.file ?? `audio/${v.id}.mp3`);
      if (res.ok) fetched[v.id] = await res.arrayBuffer();
    } catch { /* 합성음으로 대체 */ }
  }),
);

const [W, H] = field.size;
const famRGBA = pixels(famImg, W, H);
const maskRGBA = pixels(maskImg, W, H);
const paintRGBA = pixels(painting, W, H);
const familyIds = new Uint8Array(W * H);
const mask = new Uint8Array(W * H);
for (let i = 0; i < W * H; i++) {
  const v = famRGBA[i * 4];
  familyIds[i] = v >= 240 ? 255 : Math.round(v / 32) * 32;
  mask[i] = maskRGBA[i * 4];
}

// 열 프로필을 스캔에 쓰기 좋게 정규화: 경계 밀도는 최댓값 기준, 색상군 점유율은 색상군별 최댓값 기준.
const maxEdges = Math.max(...field.columns.map((c) => c.edges));
const famMax = VOICES.map((_, f) => Math.max(1e-4, ...field.columns.map((c) => c.fam[f])));
const columns = field.columns.map((c) => ({
  black: c.black,
  edgesNorm: c.edges / maxEdges,
  presence: c.fam.map((p, f) => p / famMax[f]),
}));

const visual = createVisual(canvas, { painting, mask, familyIds, mapSize: field.size, families: field.families });

const state = {
  families: VOICES.map(() => ({ on: false, origin: { x: 0.5, y: 0.5 }, radius: MAX_RADIUS, start: -Infinity })),
  hover: -1,
  scan: 0,
  scanAlpha: 0,
  time: 0,
  playing: true,
  complete: false,
  captionHidden: false,
};

function renderCaption() {
  caption.classList.toggle("show", state.complete && !state.captionHidden);
  captionBtn.classList.toggle("available", state.complete);
  captionBtn.classList.toggle("hidden-caption", state.captionHidden);
  captionBtn.setAttribute("aria-pressed", String(state.captionHidden));
  captionBtn.setAttribute("aria-label", state.captionHidden ? "show caption" : "hide caption");
}

// 완성된 동안에는 악보를 다 읽은 것으로 보고 스캔 줄을 감추며, 소리도 스캔의 감쇠·떨림 없이 온전히 울린다.
const NEUTRAL_COLUMN = { black: 0, edgesNorm: 0, presence: VOICES.map(() => 1) };

// 일곱 색이 모두 켜지고 번짐이 그림 전체를 덮으면 캡션이 올라오고 선율이 한 번 흐른다.
const COMPLETE_RADIUS = 1.8;
function updateCompletion() {
  const done = state.families.every((f) => f.on && f.radius >= COMPLETE_RADIUS);
  const allOn = state.families.every((f) => f.on);
  if (done && !state.complete) {
    state.complete = true;
    renderCaption();
    audio?.scan(NEUTRAL_COLUMN, NEUTRAL_COLUMN.presence);
    audio?.playMelody();
  } else if (!allOn && state.complete) {
    state.complete = false;
    renderCaption();
    lastColumn = -1;
    audio?.stopMelody();
  }
}

let audio = null;
let audioPending = null;
function ensureAudio() {
  if (!audioPending) {
    audioPending = stemsReady
      .then(() => createAudio({ voices: VOICES, stems, families: field.families, fetched }))
      .then((a) => {
        audio = a;
        if (!state.playing) a.pause();
        return a;
      });
  }
  return audioPending;
}

function familyAt(uv) {
  const x = Math.min(W - 1, Math.floor(uv.x * W));
  const y = Math.min(H - 1, Math.floor(uv.y * H));
  const id = familyIds[y * W + x];
  return id === 255 ? -1 : id / 32;
}

// 클릭한 자리의 밝기를 그 색상군 안에서 견줘 옥타브를 정한다: 어두우면 아래, 밝으면 위.
function octaveAt(uv, f) {
  const cx = Math.floor(uv.x * W), cy = Math.floor(uv.y * H);
  let sum = 0, n = 0;
  for (let dy = -3; dy <= 3; dy++) {
    for (let dx = -3; dx <= 3; dx++) {
      const x = cx + dx, y = cy + dy;
      if (x < 0 || y < 0 || x >= W || y >= H) continue;
      const i = (y * W + x) * 4;
      sum += Math.max(paintRGBA[i], paintRGBA[i + 1], paintRGBA[i + 2]) / 255;
      n++;
    }
  }
  const v = sum / n;
  const { p20, median, p80 } = field.families[f].value;
  if (v < (p20 + median) / 2) return -1;
  if (v > (median + p80) / 2) return 1;
  return 0;
}

function toggle(f, uv, octave = octaveAt(uv, f)) {
  const fam = state.families[f];
  fam.on = !fam.on;
  fam.origin = { ...uv };
  fam.start = performance.now() / 1000;
  syncIndicator();
  ensureAudio().then((a) => {
    if (!state.playing) setPlaying(true);
    a.setVoice(f, fam.on, octave);
  });
}

function reset() {
  for (const fam of state.families) {
    if (!fam.on) continue;
    fam.on = false;
    fam.origin = { x: 0.5, y: 0.5 };
    fam.start = performance.now() / 1000;
  }
  state.scan = 0;
  syncIndicator();
  audio?.clear();
}

// 하단 중앙 인디케이터: 색상환(= 5도 순환) 순서의 색 막대. 꺼진 색은 흐리고, 클릭하면 그림 클릭과 같다.
// 인디케이터에서 켜면 그 색상군의 무게중심에서 번지고, 옥타브는 기본 음역 그대로다.
const segments = field.families.map((f, i) => {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "seg";
  b.setAttribute("aria-label", f.id);
  b.style.setProperty("--c", `rgb(${f.color.map((c) => Math.round(c * 255)).join(",")})`);
  b.addEventListener("click", () => toggle(i, { x: f.centroid[0], y: f.centroid[1] }, 0));
  b.addEventListener("pointerenter", () => { state.hover = i; });
  b.addEventListener("pointerleave", () => { if (state.hover === i) state.hover = -1; });
  indicator.appendChild(b);
  return b;
});

function syncIndicator() {
  state.families.forEach((fam, i) => {
    segments[i].classList.toggle("on", fam.on);
    segments[i].setAttribute("aria-pressed", String(fam.on));
  });
}
syncIndicator();

function setPlaying(on) {
  state.playing = on;
  playBtn.classList.toggle("paused", !on);
  playBtn.setAttribute("aria-label", on ? "pause" : "play");
  if (on) ensureAudio().then((a) => a.resume());
  else audio?.pause();
}

canvas.addEventListener("pointermove", (e) => {
  const uv = visual.toImageUV(e.clientX, e.clientY);
  state.hover = uv ? familyAt(uv) : -1;
  canvas.style.cursor = state.hover >= 0 ? "pointer" : "default";
});
canvas.addEventListener("pointerleave", () => { state.hover = -1; });
canvas.addEventListener("click", (e) => {
  const uv = visual.toImageUV(e.clientX, e.clientY);
  if (!uv) return;
  const f = familyAt(uv);
  if (f >= 0) toggle(f, uv);
});
playBtn.addEventListener("click", () => setPlaying(!state.playing));
captionBtn.addEventListener("click", () => {
  state.captionHidden = !state.captionHidden;
  renderCaption();
});
resetBtn.addEventListener("click", () => {
  ensureAudio();
  reset();
});
window.addEventListener("resize", () => visual.resize());

let last = performance.now();
let lastColumn = -1;
function frame(t) {
  const dt = Math.min(0.1, (t - last) / 1000);
  last = t;
  state.time += dt;
  const scanTarget = state.complete ? 0 : 1;
  state.scanAlpha += Math.sign(scanTarget - state.scanAlpha) * Math.min(Math.abs(scanTarget - state.scanAlpha), dt * 0.5);
  // 번짐은 실제 경과 시간으로 잰다. 프레임이 느린 기기에서도 같은 속도로 퍼진다.
  const nowSec = t / 1000;
  for (const fam of state.families) fam.radius = Math.min(MAX_RADIUS, (nowSec - fam.start) * SPREAD_SPEED);
  updateCompletion();
  if (state.playing) {
    state.scan = (state.scan + dt / SCAN_SECONDS) % 1;
    const c = Math.min(columns.length - 1, Math.floor(state.scan * columns.length));
    if (audio && c !== lastColumn && !state.complete) {
      audio.scan(columns[c], columns[c].presence);
      lastColumn = c;
    }
  }
  visual.draw(state);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
