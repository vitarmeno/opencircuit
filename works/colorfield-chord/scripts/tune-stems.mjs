// 생성된 스템의 실제 음높이와 음량을 재서, 웹에서 쓸 보정값(배속·게인)을 audio/stems.json 에 쓴다.
// 생성 음악은 요청한 음을 정확히 지키지 않으므로, 모든 색이 한 화음으로 맞물리려면 이 단계가 필요하다.
// 필요: ffmpeg.  실행: node scripts/tune-stems.mjs
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MELODY_SCALE, VOICES } from "../src/voices.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SR = 22050;
const FFT = 16384;

function decode(file) {
  const buf = execFileSync("ffmpeg", ["-v", "error", "-i", file, "-ac", "1", "-ar", String(SR), "-f", "f32le", "-"], {
    maxBuffer: 1 << 28,
  });
  return new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4);
}

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < len / 2; k++) {
        const wr = Math.cos(ang * k), wi = Math.sin(ang * k);
        const ar = re[i + k + len / 2], ai = im[i + k + len / 2];
        const tr = ar * wr - ai * wi, ti = ar * wi + ai * wr;
        re[i + k + len / 2] = re[i + k] - tr;
        im[i + k + len / 2] = im[i + k] - ti;
        re[i + k] += tr;
        im[i + k] += ti;
      }
    }
  }
}

function spectrum(x) {
  const mag = new Float64Array(FFT / 2);
  let frames = 0;
  for (let start = 0; start + FFT <= x.length; start += FFT / 2) {
    const re = new Float64Array(FFT), im = new Float64Array(FFT);
    for (let i = 0; i < FFT; i++) re[i] = x[start + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FFT - 1)));
    fft(re, im);
    for (let i = 0; i < FFT / 2; i++) mag[i] += Math.hypot(re[i], im[i]);
    frames++;
  }
  for (let i = 0; i < mag.length; i++) mag[i] /= frames;
  return mag;
}

function magAt(mag, f) {
  const b = (f * FFT) / SR;
  const i = Math.floor(b);
  let m = 0;
  for (let k = i - 1; k <= i + 2; k++) if (k >= 0 && k < mag.length) m = Math.max(m, mag[k]);
  return m;
}

// 배음 합으로 기본음을 찾는다. 1/k 가중이라 한 옥타브 위 오검출을 줄인다.
function fundamental(mag) {
  let best = 0, bestF = 0;
  for (let c = 0; c < 6 * 1200; c += 2) {
    const f = 40 * 2 ** (c / 1200);
    let s = 0;
    for (let k = 1; k <= 8; k++) s += magAt(mag, f * k) / k;
    if (s > best) { best = s; bestF = f; }
  }
  return bestF;
}

const out = {};
for (const v of VOICES) {
  const file = path.join(ROOT, "audio", `${v.id}.mp3`);
  if (!fs.existsSync(file)) { console.log(`${v.id}: 파일 없음, 건너뜀`); continue; }
  const x = decode(file);
  let sum = 0;
  for (let i = 0; i < x.length; i++) sum += x[i] * x[i];
  const rms = Math.sqrt(sum / x.length);
  const f0 = fundamental(spectrum(x));
  // 음이름만 맞춘다(±6반음 안). 종소리·크로탈레스처럼 옥타브 성분이 함께 센 음색은
  // 옥타브를 하나로 정할 수 없고, 큰 배속은 음색을 무너뜨린다.
  let rate = v.hz / f0;
  while (rate > Math.SQRT2) rate /= 2;
  while (rate < Math.SQRT1_2) rate *= 2;
  out[v.id] = {
    file: `audio/${v.id}.mp3`,
    detectedHz: +f0.toFixed(2),
    targetHz: +v.hz.toFixed(2),
    rate: +rate.toFixed(5),
    gain: +Math.min(4, 0.12 / Math.max(rms, 1e-4)).toFixed(3),
    durationSec: +(x.length / SR).toFixed(2),
  };
  const cents = 1200 * Math.log2(rate);
  console.log(`${v.id.padEnd(7)} 목표 ${v.pitch.padEnd(3)} ${v.hz.toFixed(1)}Hz  검출 ${f0.toFixed(1)}Hz  보정 ${cents >= 0 ? "+" : ""}${cents.toFixed(0)}센트  rms ${rms.toFixed(3)}`);
}

// 선율: 0.25초마다 가장 센 음을 10센트 단위로 찾아, 화음의 음 모음 밖 음 비율과 평균 조율 오차를 잰다.
function goertzel(seg, f) {
  const c = 2 * Math.cos((2 * Math.PI * f) / SR);
  let s1 = 0, s2 = 0;
  for (let i = 0; i < seg.length; i++) {
    const s = seg[i] + c * s1 - s2;
    s2 = s1;
    s1 = s;
  }
  return s1 * s1 + s2 * s2 - c * s1 * s2;
}

const melodyFile = path.join(ROOT, "audio", "melody.mp3");
if (fs.existsSync(melodyFile)) {
  const x = decode(melodyFile);
  const hop = Math.floor(SR / 4);
  let inScale = 0, total = 0, centsSum = 0, loud = 0, loudN = 0;
  for (let start = 0; start + hop <= x.length; start += hop) {
    const seg = x.subarray(start, start + hop);
    let r = 0;
    for (const v of seg) r += v * v;
    r = Math.sqrt(r / seg.length);
    if (r < 0.01) continue;
    let best = 0, bestM = 0;
    for (let m = 48; m < 96; m += 0.1) {
      const p = goertzel(seg, 440 * 2 ** ((m - 69) / 12));
      if (p > best) { best = p; bestM = m; }
    }
    const note = Math.round(bestM);
    if (MELODY_SCALE.includes(note % 12)) inScale += r;
    total += r;
    centsSum += (bestM - note) * 100 * r;
    loud += r * r;
    loudN++;
  }
  const cents = centsSum / total;
  const rms = Math.sqrt(loud / loudN);
  out.melody = {
    file: "audio/melody.mp3",
    inScale: +(inScale / total).toFixed(3),
    rate: +(2 ** (-cents / 1200)).toFixed(5),
    gain: +Math.min(4, 0.12 / Math.max(rms, 1e-4)).toFixed(3),
    durationSec: +(x.length / SR).toFixed(2),
  };
  console.log(`melody  음 모음 안 ${(out.melody.inScale * 100).toFixed(0)}%  조율 ${cents >= 0 ? "+" : ""}${cents.toFixed(0)}센트  rms ${rms.toFixed(3)}`);
}
fs.writeFileSync(path.join(ROOT, "audio", "stems.json"), JSON.stringify(out, null, 2) + "\n");
