// Web Audio 엔진. ElevenLabs Music 스템을 색마다 하나의 음으로 루프시키고,
// 선택된 색의 수에 따라 공간(잔향·폭·지연·회전)을 넓힌다.
const XFADE = 2.5;
const TRIM = 1.2;

function impulse(ctx, seconds, { predelay = 0, damp = 0.5 } = {}) {
  const sr = ctx.sampleRate;
  const len = Math.floor(sr * (seconds + predelay));
  const ir = ctx.createBuffer(2, len, sr);
  const tau = seconds / 6.9;
  for (let ch = 0; ch < 2; ch++) {
    const d = ir.getChannelData(ch);
    let lp = 0;
    for (let i = Math.floor(predelay * sr); i < len; i++) {
      const t = i / sr - predelay;
      // 시간이 갈수록 고역이 먼저 사라지는 공기 흡수
      const k = 1 - Math.min(0.97, damp * (t / seconds) + 0.05);
      lp += k * ((Math.random() * 2 - 1) - lp);
      d[i] = lp * Math.exp(-t / tau);
    }
  }
  return ir;
}

// 앞뒤 무음을 잘라내고 꼬리를 머리에 겹쳐 이음새 없는 루프로 만든다.
function seamless(ctx, buf) {
  const sr = buf.sampleRate;
  const a = Math.floor(TRIM * sr);
  const x = Math.floor(XFADE * sr);
  const body = buf.length - 2 * a;
  const len = body - x;
  const out = ctx.createBuffer(buf.numberOfChannels, len, sr);
  for (let ch = 0; ch < buf.numberOfChannels; ch++) {
    const src = buf.getChannelData(ch);
    const dst = out.getChannelData(ch);
    for (let i = 0; i < len; i++) dst[i] = src[a + i];
    for (let i = 0; i < x; i++) {
      const t = i / x;
      dst[i] = src[a + i] * Math.sin((t * Math.PI) / 2) + src[a + len + i] * Math.cos((t * Math.PI) / 2);
    }
  }
  return out;
}

export async function createAudio({ voices, stems, families, fetched }) {
  const ctx = new AudioContext({ latencyHint: "playback" });
  const now = () => ctx.currentTime;
  const glide = (param, v, tau = 0.3) => param.setTargetAtTime(v, now(), tau);

  const master = ctx.createGain();
  master.gain.value = 0.9;
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -14;
  limiter.knee.value = 10;
  limiter.ratio.value = 6;
  limiter.attack.value = 0.01;
  limiter.release.value = 0.4;
  master.connect(limiter).connect(ctx.destination);

  // 스캔 줄: 검은 색면을 지날수록 어둡고(저역 통과) 작아지며, 경계가 촘촘할수록 떨린다.
  const scanGain = ctx.createGain();
  const scanTone = ctx.createBiquadFilter();
  scanTone.type = "lowpass";
  scanTone.frequency.value = 6000;
  scanTone.Q.value = 0.5;
  scanGain.connect(scanTone).connect(master);

  const dry = ctx.createGain();
  const flutter = ctx.createGain();
  const flutterLfo = ctx.createOscillator();
  const flutterDepth = ctx.createGain();
  flutterLfo.type = "triangle";
  flutterLfo.frequency.value = 2;
  flutterDepth.gain.value = 0;
  flutterLfo.connect(flutterDepth).connect(flutter.gain);
  flutterLfo.start();
  dry.connect(flutter).connect(scanGain);

  const room = ctx.createConvolver();
  room.buffer = impulse(ctx, 2.2, { damp: 0.55 });
  const roomIn = ctx.createGain();
  roomIn.connect(room).connect(scanGain);

  const hall = ctx.createConvolver();
  hall.buffer = impulse(ctx, 11, { predelay: 0.04, damp: 0.75 });
  const hallIn = ctx.createGain();
  const hallOut = ctx.createGain();
  hallIn.connect(hall).connect(hallOut).connect(scanGain);

  const delayIn = ctx.createGain();
  const dl = ctx.createDelay(2), dr = ctx.createDelay(2);
  dl.delayTime.value = 0.43;
  dr.delayTime.value = 0.61;
  const fb = ctx.createGain();
  const fbTone = ctx.createBiquadFilter();
  fbTone.type = "lowpass";
  fbTone.frequency.value = 2400;
  const merger = ctx.createChannelMerger(2);
  const splitter = ctx.createChannelSplitter(2);
  delayIn.connect(splitter);
  splitter.connect(dl, 0);
  splitter.connect(dr, 1);
  dl.connect(merger, 0, 1);
  dr.connect(merger, 0, 0);
  merger.connect(fbTone).connect(fb);
  fb.connect(delayIn);
  merger.connect(hallIn);
  const delayOut = ctx.createGain();
  delayOut.gain.value = 0.5;
  merger.connect(delayOut).connect(scanGain);

  // 소리의 좌우 자리는 색상군 무게중심의 가로 순서를 따른다.
  const order = families.map((f, i) => [f.centroid[0], i]).sort((a, b) => a[0] - b[0]).map((p) => p[1]);
  const homePan = new Array(families.length);
  order.forEach((idx, rank) => { homePan[idx] = -0.9 + (1.8 * rank) / (families.length - 1); });

  const decoded = await Promise.all(
    voices.map(async (v) => {
      const raw = fetched[v.id];
      if (!raw) return null;
      try {
        return seamless(ctx, await ctx.decodeAudioData(raw.slice(0)));
      } catch {
        return null;
      }
    }),
  );

  const voiceNodes = voices.map((v, i) => {
    const tune = stems[v.id] ?? { rate: 1, gain: 1 };
    const env = ctx.createGain();
    env.gain.value = 0;
    const presence = ctx.createGain();
    const pan = ctx.createStereoPanner();
    const panLfo = ctx.createOscillator();
    const panDepth = ctx.createGain();
    panLfo.frequency.value = 0.031 + i * 0.013;
    panDepth.gain.value = 0;
    panLfo.connect(panDepth).connect(pan.pan);
    panLfo.start();
    const toDry = ctx.createGain(), toRoom = ctx.createGain(), toHall = ctx.createGain(), toDelay = ctx.createGain();
    env.connect(presence).connect(pan);
    pan.connect(toDry).connect(dry);
    pan.connect(toRoom).connect(roomIn);
    pan.connect(toHall).connect(hallIn);
    pan.connect(toDelay).connect(delayIn);
    const shimmer = ctx.createGain();
    shimmer.gain.value = 0;
    shimmer.connect(hallIn);
    return { v, tune, buffer: decoded[i], env, presence, pan, panDepth, toDry, toRoom, toHall, toDelay, shimmer, sources: [], level: Math.min(1.6, tune.gain) * 0.75 };
  });

  function startSources(node, rate) {
    const make = (r, offset, dest) => {
      let s;
      if (node.buffer) {
        s = ctx.createBufferSource();
        s.buffer = node.buffer;
        s.loop = true;
        s.playbackRate.value = r;
        s.connect(dest);
        s.start(now(), offset % node.buffer.duration);
      } else {
        // 스템을 못 읽었을 때만: 같은 음의 사인 드론
        s = ctx.createOscillator();
        s.frequency.value = node.v.hz * (r / node.tune.rate);
        const g = ctx.createGain();
        g.gain.value = 0.15;
        s.connect(g).connect(dest);
        s.start();
      }
      return s;
    };
    const half = node.buffer ? node.buffer.duration / 2 : 0;
    const head = ctx.createGain();
    head.gain.value = 0.62;
    head.connect(node.env);
    node.head = head;
    node.sources = [make(rate, 0, head), make(rate, half, head), make(rate * 2, half * 0.5, node.shimmer)];
  }

  function stopSources(node, after) {
    const { sources, head } = node;
    for (const s of sources) {
      try { s.stop(now() + after); } catch { /* 이미 멈춤 */ }
    }
    sources[sources.length - 1]?.addEventListener("ended", () => head?.disconnect());
    node.sources = [];
  }

  const active = new Set();

  function applySpace() {
    const n = active.size;
    const k = n / voices.length;
    const full = n === voices.length ? 1 : 0;
    const width = 0.12 + 0.88 * k;
    voiceNodes.forEach((node, i) => {
      glide(node.pan.pan, homePan[i] * width, 1.2);
      glide(node.panDepth.gain, 0.08 + 0.3 * k * k + 0.15 * full, 2);
      glide(node.toDry.gain, 1 - 0.55 * k, 1);
      glide(node.toRoom.gain, 0.4 * (1 - k) + 0.1, 1);
      glide(node.toHall.gain, 0.08 + 0.9 * Math.pow(k, 1.4), 1.5);
      glide(node.toDelay.gain, 0.03 + 0.22 * k, 1.5);
      glide(node.shimmer.gain, active.has(i) ? 0.05 + 0.3 * full : 0, 3);
    });
    glide(fb.gain, 0.12 + 0.5 * k, 1.5);
    glide(hallOut.gain, 0.6 + 0.6 * k + 0.3 * full, 2);
  }

  function setVoice(i, on, octave = 0) {
    const node = voiceNodes[i];
    const t = now();
    node.env.gain.cancelScheduledValues(t);
    node.env.gain.setValueAtTime(node.env.gain.value, t);
    if (on) {
      if (node.sources.length) stopSources(node, 0.05);
      startSources(node, node.tune.rate * 2 ** octave);
      // 클릭의 어택: 짧게 솟았다가 지속음으로 가라앉는다.
      node.env.gain.linearRampToValueAtTime(node.level * 1.7, t + 0.12);
      node.env.gain.setTargetAtTime(node.level, t + 0.15, 1.1);
      active.add(i);
    } else {
      node.env.gain.setTargetAtTime(0, t, 0.9);
      stopSources(node, 7);
      active.delete(i);
    }
    applySpace();
  }

  function scan(column, presence) {
    const color = 1 - column.black;
    glide(scanGain.gain, 0.32 + 0.68 * Math.pow(color, 0.8), 0.4);
    glide(scanTone.frequency, 500 + 9000 * color * color, 0.5);
    const e = column.edgesNorm;
    glide(flutterLfo.frequency, 0.4 + 11 * e, 0.6);
    glide(flutterDepth.gain, 0.04 + 0.42 * Math.pow(e, 1.3), 0.6);
    glide(flutter.gain, 1 - (0.04 + 0.42 * Math.pow(e, 1.3)), 0.6);
    voiceNodes.forEach((node, i) => glide(node.presence.gain, 0.28 + 0.72 * Math.pow(presence[i], 0.7), 0.5));
  }

  // 선율은 스캔 줄의 필터·떨림을 거치지 않고 화음 위에 또렷이 떠 있되, 잔향과 지연은 공유한다.
  let melodyBuffer = null;
  if (fetched.melody) {
    try { melodyBuffer = await ctx.decodeAudioData(fetched.melody.slice(0)); } catch { /* 선율 없이 */ }
  }
  const melodyTune = stems.melody ?? { rate: 1, gain: 1 };
  const melodyBus = ctx.createGain();
  melodyBus.gain.value = 0;
  const melodyDry = ctx.createGain();
  melodyDry.gain.value = 0.7;
  const melodyHall = ctx.createGain();
  melodyHall.gain.value = 0.55;
  const melodyDelay = ctx.createGain();
  melodyDelay.gain.value = 0.18;
  melodyBus.connect(melodyDry).connect(master);
  melodyBus.connect(melodyHall).connect(hallIn);
  melodyBus.connect(melodyDelay).connect(delayIn);
  let melodySource = null;

  function playMelody() {
    if (!melodyBuffer) return;
    stopMelody(0.05);
    const s = ctx.createBufferSource();
    s.buffer = melodyBuffer;
    s.playbackRate.value = melodyTune.rate;
    s.connect(melodyBus);
    const t = now() + 0.4;
    melodyBus.gain.cancelScheduledValues(now());
    melodyBus.gain.setValueAtTime(Math.min(1.6, melodyTune.gain) * 0.8, t);
    s.start(t);
    melodySource = s;
  }

  function stopMelody(fade = 2.5) {
    if (!melodySource) return;
    melodyBus.gain.cancelScheduledValues(now());
    melodyBus.gain.setValueAtTime(melodyBus.gain.value, now());
    melodyBus.gain.setTargetAtTime(0, now(), fade / 4);
    try { melodySource.stop(now() + fade); } catch { /* 이미 멈춤 */ }
    melodySource = null;
  }

  function clear() {
    stopMelody();
    for (const i of [...active]) setVoice(i, false);
  }

  applySpace();
  return {
    ctx,
    setVoice,
    scan,
    clear,
    playMelody,
    stopMelody,
    pause: () => ctx.suspend(),
    resume: () => ctx.resume(),
  };
}
