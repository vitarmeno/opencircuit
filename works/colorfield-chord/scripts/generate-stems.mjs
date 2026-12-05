// APIFrame · ElevenLabs Music 으로 색상군마다 한 음짜리 드론 스템과, 모든 색이 켜질 때의 선율을 만든다.
// 실행: APIFRAME_KEY=afk_... node scripts/generate-stems.mjs [red cyan ... melody]
// 비용: 30초 이하 1곡 9크레딧 × (7색 + 선율) = 72크레딧 ≈ $0.72 (2026-12 apiframe.ai/docs 기준)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MELODY, VOICES } from "../src/voices.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASE = "https://api.apiframe.ai/v2";
const KEY = (process.env.APIFRAME_KEY || process.env.APIFRAME_API_KEY || "").trim();
const LENGTH_MS = 30000;

if (!KEY) {
  console.error("APIFrame 키가 없습니다. APIFRAME_KEY 환경변수에 afk_ 로 시작하는 키를 넣고 다시 실행하세요.");
  process.exit(1);
}

function prompt(v) {
  if (v.prompt) return v.prompt;
  return [
    `Minimal ambient sound-art drone: one single sustained note, ${v.pitch} (${v.hz.toFixed(1)} Hz), played by ${v.timbre}.`,
    "The same pitch is held continuously from the first second to the last, with a slow breathing swell.",
    "No melody, no chord changes, no other notes, no rhythm, no percussion, no vocals.",
    "Dry close-miked recording, no reverb, steady tuning, constant texture, suitable for seamless looping.",
  ].join(" ");
}

async function api(method, p, body) {
  const res = await fetch(BASE + p, {
    method,
    headers: { "X-API-Key": KEY, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`APIFrame ${res.status}: ${json.error || json.message || "알 수 없는 오류"}`);
  return json;
}

async function generate(v) {
  const text = prompt(v);
  const { jobId } = await api("POST", "/music/generate", {
    prompt: text,
    model: "elevenlabs-music",
    elevenlabsParams: { music_length_ms: LENGTH_MS, force_instrumental: true, output_format: "mp3_high_quality" },
  });
  console.log(`${v.id}: 접수 ${jobId}`);
  const deadline = Date.now() + 300000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 4000));
    const job = await api("GET", `/jobs/${jobId}`);
    if (job.status === "FAILED") throw new Error(`${v.id}: 생성 실패 — ${job.error || "이유 없음"}`);
    if (job.status === "COMPLETED") {
      const url = job.result?.tracks?.[0]?.audioUrl;
      if (!url) throw new Error(`${v.id}: 완료됐지만 오디오 주소가 없습니다.`);
      const audio = Buffer.from(await (await fetch(url)).arrayBuffer());
      fs.writeFileSync(path.join(ROOT, "audio", `${v.id}.mp3`), audio);
      console.log(`${v.id}: 저장 (${(audio.length / 1024).toFixed(0)}KB, ${job.creditCost ?? "?"}크레딧)`);
      return { id: v.id, jobId, prompt: text, creditCost: job.creditCost ?? null };
    }
  }
  throw new Error(`${v.id}: 5분 안에 끝나지 않았습니다. 작업 ID ${jobId} 를 나중에 확인하세요.`);
}

const only = process.argv.slice(2);
const targets = [...VOICES, MELODY].filter((v) => !only.length || only.includes(v.id));
const logFile = path.join(ROOT, "audio", "generation.json");
const log = fs.existsSync(logFile) ? JSON.parse(fs.readFileSync(logFile, "utf8")) : {};
// ElevenLabs Music 는 동시에 2개까지만 받는다 (429 concurrent_limit_exceeded).
const queue = [...targets];
async function worker() {
  for (let v = queue.shift(); v; v = queue.shift()) {
    try {
      const r = await generate(v);
      log[r.id] = r;
    } catch (err) {
      console.error(err.message);
    }
  }
}
await Promise.all([worker(), worker()]);
fs.writeFileSync(logFile, JSON.stringify(log, null, 2) + "\n");
