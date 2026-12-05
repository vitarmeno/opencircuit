// WebGL2 렌더러. 원본 그림·색상군 맵·검은 색면 마스크 세 장을 받아
// 선택된 색이 클릭 지점에서 번져 나가는 모습을 그린다.
const FAMILY_COUNT = 7;

const VERT = `#version 300 es
in vec2 aPos;
out vec2 vScreen;
void main() {
  vScreen = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
#define F ${FAMILY_COUNT}
in vec2 vScreen;
out vec4 outColor;

uniform sampler2D uPaint;
uniform sampler2D uMask;
uniform highp usampler2D uFam;
uniform vec4 uRect;          // 화면 uv → 그림 uv: (offset.xy, scale.xy)
uniform vec2 uAspect;        // 번짐 거리를 원으로 재기 위한 그림 비율
uniform vec2 uMapSize;
uniform vec3 uPalette[F];
uniform float uHue[F];
uniform vec2 uOrigin[F];
uniform float uRadius[F];
uniform float uDir[F];       // 1 = 켜지는 중/켜짐, 0 = 꺼지는 중/꺼짐
uniform int uHover;
uniform float uScan;
uniform float uScanAlpha;
uniform float uTime;
uniform vec2 uPixel;         // 그림 uv 기준 화면 한 픽셀 크기

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p) { return noise(p) * 0.6 + noise(p * 2.3) * 0.3 + noise(p * 5.1) * 0.1; }

vec3 rgb2hsv(vec3 c) {
  vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y);
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + 1e-10)), d / (q.x + 1e-10), q.x);
}

// 번짐: 클릭 지점에서 원이 퍼지되, 가장자리는 물감처럼 흔들린다.
float coverage(int f, vec2 uv) {
  float d = length((uv - uOrigin[f]) * uAspect);
  float edge = (fbm(uv * 9.0 + float(f) * 3.7) - 0.5) * 0.12;
  float a = smoothstep(0.0, 0.05, uRadius[f] - d + edge);
  return uDir[f] > 0.5 ? a : 1.0 - a;
}

void main() {
  vec2 uv = (vScreen - uRect.xy) / uRect.zw;
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) { outColor = vec4(0, 0, 0, 1); return; }
  vec2 tuv = vec2(uv.x, 1.0 - uv.y);

  vec3 C = texture(uPaint, tuv).rgb;
  float mask = texture(uMask, tuv).r;
  vec3 hsv = rgb2hsv(C);
  float L = dot(C, vec3(0.2126, 0.7152, 0.0722));

  float a[F];
  float cover = 0.0;
  for (int f = 0; f < F; f++) { a[f] = coverage(f, uv); cover = max(cover, a[f]); }

  // 색상군 맵을 2x2 로 읽어 경계가 계단지지 않게 한다.
  vec2 p = tuv * uMapSize - 0.5;
  ivec2 i0 = ivec2(floor(p));
  vec2 fr = fract(p);
  float own[F];
  for (int f = 0; f < F; f++) own[f] = 0.0;
  float ownA = 0.0, hoverW = 0.0;
  for (int k = 0; k < 4; k++) {
    ivec2 o = ivec2(k & 1, k >> 1);
    ivec2 q = clamp(i0 + o, ivec2(0), ivec2(uMapSize) - 1);
    uint id = texelFetch(uFam, q, 0).r;
    float w = (o.x == 1 ? fr.x : 1.0 - fr.x) * (o.y == 1 ? fr.y : 1.0 - fr.y);
    int fi = int(id) / 32;
    if (id < 240u && fi < F) {
      own[fi] += w;
      ownA += w * a[fi];
      if (fi == uHover) hoverW += w;
    }
  }

  // 아직 켜지지 않은 색 자리는 켜진 색 가운데 색상환에서 가장 가까운 색으로 물든다.
  // 밝기(L)는 원본 그대로라 양감이 남는다.
  vec3 tint = vec3(0.0);
  float tw = 0.0;
  for (int f = 0; f < F; f++) {
    float dh = abs(hsv.x * 360.0 - uHue[f]);
    dh = min(dh, 360.0 - dh);
    float w = a[f] * (1.0 - own[f]) * (exp(-pow(dh / 45.0, 2.0)) + 0.03);
    vec3 col = uPalette[f] * L * 1.35;
    col = mix(col, vec3(1.0), smoothstep(0.72, 1.0, L) * 0.35);
    tint += col * w;
    tw += w;
  }
  tint = tw > 1e-5 ? tint / tw : C;

  vec3 lit = mix(tint, C, clamp(ownA / max(cover, 1e-4), 0.0, 1.0));
  vec3 ghost = vec3(L) * 0.075 + C * 0.035;
  float breath = 0.5 + 0.5 * sin(uTime * 2.2);
  ghost += C * hoverW * (0.16 + 0.06 * breath) * (1.0 - ownA);
  vec3 col = mix(ghost, lit, cover);

  float band = exp(-pow((uv.x - uScan) / 0.012, 2.0));
  col *= 1.0 + band * 0.22 * uScanAlpha;
  col *= 1.0 - mask;

  float line = 1.0 - smoothstep(0.0, uPixel.x * 1.2, abs(uv.x - uScan));
  col = mix(col, vec3(1.0), line * uScanAlpha * mix(0.55, 0.22, mask));

  outColor = vec4(col, 1.0);
}`;

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
  return s;
}

function texture(gl, unit, setup) {
  const t = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, t);
  setup();
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}

export function createVisual(canvas, { painting, mask, familyIds, mapSize, families }) {
  const gl = canvas.getContext("webgl2", { antialias: false, preserveDrawingBuffer: false });
  if (!gl) throw new Error("WebGL2 unavailable");

  const prog = gl.createProgram();
  gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERT));
  gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAG));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  gl.useProgram(prog);

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, "aPos");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  texture(gl, 0, () => {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, painting);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  });
  texture(gl, 1, () => {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, mapSize[0], mapSize[1], 0, gl.RED, gl.UNSIGNED_BYTE, mask);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  });
  texture(gl, 2, () => {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8UI, mapSize[0], mapSize[1], 0, gl.RED_INTEGER, gl.UNSIGNED_BYTE, familyIds);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  });

  const u = (n) => gl.getUniformLocation(prog, n);
  gl.uniform1i(u("uPaint"), 0);
  gl.uniform1i(u("uMask"), 1);
  gl.uniform1i(u("uFam"), 2);
  gl.uniform2f(u("uMapSize"), mapSize[0], mapSize[1]);
  gl.uniform3fv(u("uPalette"), families.flatMap((f) => f.color));
  gl.uniform1fv(u("uHue"), families.map((f) => f.hue));

  const imgAspect = painting.width / painting.height;
  gl.uniform2f(u("uAspect"), imgAspect, 1);
  let rect = { x: 0, y: 0, w: 1, h: 1 };

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(canvas.clientWidth * dpr);
    const h = Math.round(canvas.clientHeight * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    gl.viewport(0, 0, w, h);
    const screenAspect = w / h;
    const sw = screenAspect > imgAspect ? imgAspect / screenAspect : 1;
    const sh = screenAspect > imgAspect ? 1 : screenAspect / imgAspect;
    rect = { x: (1 - sw) / 2, y: (1 - sh) / 2, w: sw, h: sh };
    gl.uniform4f(u("uRect"), rect.x, rect.y, rect.w, rect.h);
    gl.uniform2f(u("uPixel"), 1 / (sw * w), 1 / (sh * h));
  }

  // 화면 좌표(CSS px) → 그림 uv (y 아래쪽이 1). 그림 밖이면 null.
  function toImageUV(clientX, clientY) {
    const r = canvas.getBoundingClientRect();
    const sx = (clientX - r.left) / r.width;
    const sy = 1 - (clientY - r.top) / r.height;
    const x = (sx - rect.x) / rect.w;
    const y = (sy - rect.y) / rect.h;
    if (x < 0 || y < 0 || x > 1 || y > 1) return null;
    return { x, y: 1 - y };
  }

  function draw(state) {
    const origins = [], radius = [], dir = [];
    for (const f of state.families) {
      origins.push(f.origin.x, 1 - f.origin.y);
      radius.push(f.radius);
      dir.push(f.on ? 1 : 0);
    }
    gl.uniform2fv(u("uOrigin"), origins);
    gl.uniform1fv(u("uRadius"), radius);
    gl.uniform1fv(u("uDir"), dir);
    gl.uniform1i(u("uHover"), state.hover);
    gl.uniform1f(u("uScan"), state.scan);
    gl.uniform1f(u("uScanAlpha"), state.scanAlpha);
    gl.uniform1f(u("uTime"), state.time);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  resize();
  return { resize, draw, toImageUV };
}
