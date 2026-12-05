// 원본 그림 → 검은 색면 마스크, 색상군 맵, 스캔용 열 프로필.
// 필요: ffmpeg (디코드·인코드만 맡긴다).  실행: node scripts/analyze.mjs
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = path.join(ROOT, "assets/painting.jpg");
const W = 1071;
const H = 758;
const N = W * H;
const COLS = 320;

// 스크랴빈의 색-음 대응을 따른 색상군. 색상환 순서가 곧 5도 순환이다.
const FAMILIES = [
  { id: "red", note: "C", from: 345, to: 15 },
  { id: "orange", note: "G", from: 15, to: 40 },
  { id: "yellow", note: "D", from: 40, to: 70 },
  { id: "green", note: "A", from: 70, to: 150 },
  { id: "cyan", note: "E", from: 150, to: 200 },
  { id: "blue", note: "B", from: 200, to: 250 },
  { id: "violet", note: "F#", from: 250, to: 345 },
];

function familyOfHue(h) {
  for (let k = 0; k < FAMILIES.length; k++) {
    const { from, to } = FAMILIES[k];
    if (from > to ? h >= from || h < to : h >= from && h < to) return k;
  }
  return 0;
}

function decode(file, w, h, fmt, bpp) {
  const buf = execFileSync("ffmpeg", [
    "-v", "error", "-i", file, "-vf", `scale=${w}:${h}:flags=area`,
    "-f", "rawvideo", "-pix_fmt", fmt, "-",
  ], { maxBuffer: w * h * bpp + 1024 });
  return buf;
}

function encodeGray(buf, w, h, file) {
  execFileSync("ffmpeg", [
    "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "gray", "-s", `${w}x${h}`,
    "-i", "-", file,
  ], { input: buf });
}

function boxBlur(a, r) {
  const t = new Float32Array(N);
  const o = new Float32Array(N);
  const cl = (v, m) => (v < 0 ? 0 : v > m ? m : v);
  for (let y = 0; y < H; y++) {
    let s = 0;
    for (let x = -r; x <= r; x++) s += a[y * W + cl(x, W - 1)];
    for (let x = 0; x < W; x++) {
      t[y * W + x] = s / (2 * r + 1);
      s += a[y * W + cl(x + r + 1, W - 1)] - a[y * W + cl(x - r, W - 1)];
    }
  }
  for (let x = 0; x < W; x++) {
    let s = 0;
    for (let y = -r; y <= r; y++) s += t[cl(y, H - 1) * W + x];
    for (let y = 0; y < H; y++) {
      o[y * W + x] = s / (2 * r + 1);
      s += t[cl(y + r + 1, H - 1) * W + x] - t[cl(y - r, H - 1) * W + x];
    }
  }
  return o;
}

function components(on, visit) {
  const lab = new Int32Array(N).fill(-1);
  const stack = [];
  let id = 0;
  for (let i = 0; i < N; i++) {
    if (!on[i] || lab[i] >= 0) continue;
    const members = [];
    stack.push(i);
    lab[i] = id;
    while (stack.length) {
      const p = stack.pop();
      members.push(p);
      const x = p % W;
      const y = (p / W) | 0;
      if (x > 0 && on[p - 1] && lab[p - 1] < 0) { lab[p - 1] = id; stack.push(p - 1); }
      if (x < W - 1 && on[p + 1] && lab[p + 1] < 0) { lab[p + 1] = id; stack.push(p + 1); }
      if (y > 0 && on[p - W] && lab[p - W] < 0) { lab[p - W] = id; stack.push(p - W); }
      if (y < H - 1 && on[p + W] && lab[p + W] < 0) { lab[p + W] = id; stack.push(p + W); }
    }
    visit(members);
    id++;
  }
}

const rgb = decode(SRC, W, H, "rgb24", 3);
const V = new Float32Array(N);
const S = new Float32Array(N);
const chX = new Float32Array(N);
const chY = new Float32Array(N);
for (let i = 0; i < N; i++) {
  const r = rgb[i * 3] / 255, g = rgb[i * 3 + 1] / 255, b = rgb[i * 3 + 2] / 255;
  const M = Math.max(r, g, b), m = Math.min(r, g, b), c = M - m;
  let h = 0;
  if (c) {
    if (M === r) h = ((g - b) / c) % 6;
    else if (M === g) h = (b - r) / c + 2;
    else h = (r - g) / c + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  V[i] = M;
  S[i] = M ? c / M : 0;
  const a = (h * Math.PI) / 180;
  chX[i] = Math.cos(a) * c;
  chY[i] = Math.sin(a) * c;
}

// 검은 색면: 어둡거나, 어둡고 무채색인 캔버스 결. 작은 반점은 지우고 작은 구멍은 메운다.
const raw = new Float32Array(N);
for (let i = 0; i < N; i++) raw[i] = V[i] < 0.13 || (V[i] < 0.3 && S[i] * V[i] < 0.1) ? 1 : 0;
const smooth = boxBlur(raw, 2);
const dark = new Uint8Array(N);
for (let i = 0; i < N; i++) dark[i] = smooth[i] > 0.5 ? 1 : 0;
const black = new Uint8Array(N);
components(dark, (m) => { if (m.length >= 1500) for (const p of m) black[p] = 1; });
const notBlack = new Uint8Array(N);
for (let i = 0; i < N; i++) notBlack[i] = black[i] ? 0 : 1;
components(notBlack, (m) => { if (m.length < 400) for (const p of m) black[p] = 1; });

// 색상군: 하이라이트처럼 채도가 낮은 곳도 이웃의 색을 따르도록 색도 벡터를 흐려서 판정한다.
const bx = boxBlur(boxBlur(chX, 3), 3);
const by = boxBlur(boxBlur(chY, 3), 3);
const fam = new Uint8Array(N);
for (let i = 0; i < N; i++) {
  let h = (Math.atan2(by[i], bx[i]) * 180) / Math.PI;
  if (h < 0) h += 360;
  fam[i] = familyOfHue(h);
}

// 아주 작은 색상군 조각은 클릭할 수 없으니 둘러싼 색상군에 흡수한다.
for (let pass = 0; pass < 2; pass++) {
  for (let k = 0; k < FAMILIES.length; k++) {
    const on = new Uint8Array(N);
    for (let i = 0; i < N; i++) on[i] = !black[i] && fam[i] === k ? 1 : 0;
    components(on, (m) => {
      if (m.length >= 60) return;
      const votes = new Array(FAMILIES.length).fill(0);
      for (const p of m) {
        for (const q of [p - 1, p + 1, p - W, p + W]) {
          if (q >= 0 && q < N && !black[q] && fam[q] !== k) votes[fam[q]]++;
        }
      }
      const best = votes.indexOf(Math.max(...votes));
      if (votes[best] > 0) for (const p of m) fam[p] = best;
    });
  }
}

const stats = FAMILIES.map(() => ({ n: 0, sx: 0, sy: 0, hx: 0, hy: 0, vs: [], ss: [] }));
for (let i = 0; i < N; i++) {
  if (black[i]) continue;
  const s = stats[fam[i]];
  s.n++;
  s.sx += i % W;
  s.sy += (i / W) | 0;
  s.vs.push(V[i]);
  s.ss.push(S[i]);
  s.hx += chX[i];
  s.hy += chY[i];
}

function hsvToRgb(h, s, v) {
  const f = (n) => {
    const k = (n + h / 60) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return [f(5), f(3), f(1)];
}

const colored = N - black.reduce((a, b) => a + b, 0);
const families = FAMILIES.map((f, k) => {
  const s = stats[k];
  s.vs.sort((a, b) => a - b);
  s.ss.sort((a, b) => a - b);
  const q = (p) => s.vs[Math.min(s.vs.length - 1, Math.floor(p * s.vs.length))];
  let hue = (Math.atan2(s.hy, s.hx) * 180) / Math.PI;
  if (hue < 0) hue += 360;
  const sat = Math.max(0.5, s.ss[Math.floor(0.8 * s.ss.length)]);
  const mean = hsvToRgb(hue, sat, 1);
  const mx = Math.max(...mean);
  return {
    hue: Math.round(hue),
    id: f.id,
    note: f.note,
    area: +(s.n / colored).toFixed(4),
    centroid: [+(s.sx / s.n / W).toFixed(3), +(s.sy / s.n / H).toFixed(3)],
    color: mean.map((c) => +(c / mx).toFixed(3)),
    value: { p20: +q(0.2).toFixed(3), median: +q(0.5).toFixed(3), p80: +q(0.8).toFixed(3) },
  };
});

// 스캔 줄이 읽을 열 프로필: 검은 비율, 경계(색면↔검정) 밀도, 색상군별 점유율.
const columns = [];
for (let c = 0; c < COLS; c++) {
  const x0 = Math.floor((c * W) / COLS);
  const x1 = Math.max(x0 + 1, Math.floor(((c + 1) * W) / COLS));
  let blk = 0, edges = 0, total = 0;
  const per = new Array(FAMILIES.length).fill(0);
  for (let x = x0; x < x1; x++) {
    for (let y = 0; y < H; y++) {
      const i = y * W + x;
      total++;
      if (black[i]) blk++;
      else per[fam[i]]++;
      if (y > 0 && black[i] !== black[i - W]) edges++;
    }
  }
  columns.push({
    black: +(blk / total).toFixed(3),
    edges: +(edges / (x1 - x0)).toFixed(1),
    fam: per.map((n) => +(n / total).toFixed(3)),
  });
}

const famMap = Buffer.alloc(N);
for (let i = 0; i < N; i++) famMap[i] = black[i] ? 255 : fam[i] * 32;
encodeGray(famMap, W, H, path.join(ROOT, "assets/families.png"));

const soft = boxBlur(Float32Array.from(black), 1);
const maskBuf = Buffer.alloc(N);
for (let i = 0; i < N; i++) maskBuf[i] = Math.round(soft[i] * 255);
encodeGray(maskBuf, W, H, path.join(ROOT, "assets/black-field.png"));

const data = {
  size: [W, H],
  blackArea: +(1 - colored / N).toFixed(4),
  families,
  columns,
};
fs.writeFileSync(path.join(ROOT, "assets/field.json"), JSON.stringify(data));
console.log(`검은 색면 ${(data.blackArea * 100).toFixed(1)}%`);
for (const f of families) {
  console.log(`${f.id.padEnd(7)} ${f.note.padEnd(2)} 면적 ${(f.area * 100).toFixed(1).padStart(5)}%  밝기 중앙 ${f.value.median}  색 ${f.color.join(",")}  중심 ${f.centroid}`);
}
