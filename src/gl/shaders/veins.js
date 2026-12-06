import { GLSL_VEIN_MOSS } from './moss.js';

// Shaders for the slime-mould vein network. See ../veins.js.
// Geometry is baked once on the CPU as ribbons (two vertices per sample, offset ±side across the tube).
// Everything dynamic (pulse swell, tint, colour, growth reveal) happens here, driven by a few per-edge uniforms.

export const VEINS_VS = `#version 300 es
precision highp float;
layout(location=0) in vec4 aPN;   // pos.xy, unit normal.xy (CSS px, y down)
layout(location=1) in vec4 aW;    // half-width px, side -1..1, s (px along the edge's flow axis), t 0..1 (A->B)
layout(location=2) in vec4 aM;    // edge index, seed, class (0 trunk, 1 branch, 2 capillary), end-fade 0..1
layout(location=3) in float aG;   // growth threshold: appears when uGrow passes this
uniform vec2  uView;              // CSS px
uniform vec4  uEa[16];            // per edge: wave phase 1 (px), wave phase 2 (px), swell (humidity), sunA
uniform vec4  uEb[16];            // per edge: sunB, mottle flow 1, mottle flow 2, moss wetness
uniform float uLam;               // pulse wavelength px
uniform float uGrow;
uniform float uPass;              // 0 = soft relief shadow, 1 = pigment
uniform vec2  uShadowOff;         // px
uniform float uPulseAmp;
out float vAlong; out float vMoss;
out float vSide; out float vHw; out float vWave; out float vSun;
out float vCls; out float vFade; out float vSeed; out float vA;
out vec2 vN; out vec2 vM;

void main() {
  int e = int(aM.x + 0.5);
  vec4 Ea = uEa[e], Eb = uEb[e];
  float cls = aM.z, seed = aM.y, s = aW.z;
  float sh = cls > 0.5 ? seed * 0.25 : 0.0;

  // two slow, interfering swells; the second is shorter and a little slower so the pattern never repeats exactly
  float a1 = fract((s - Ea.x) / uLam + sh);
  float w1 = pow(0.5 + 0.5 * cos(6.2831853 * a1), 2.6);
  float a2 = fract((s - Ea.y) / (uLam * 0.57) + sh * 1.7 + 0.31);
  float w2 = pow(0.5 + 0.5 * cos(6.2831853 * a2), 3.2);
  float w = clamp(0.84 * w1 + 0.28 * w2, 0.0, 1.0);
  w *= cls < 0.5 ? 1.0 : (cls < 1.5 ? 0.75 : 0.55);

  float g = smoothstep(aG, aG + 0.22, uGrow);
  float hw = aW.x * Ea.z * (1.0 + uPulseAmp * 0.55 * w) * g;
  float aS = 1.0;
  if (hw < 0.55) { aS = hw / 0.55; hw = 0.55; }
  vec2 pos = aPN.xy;
  if (uPass < 0.5) { hw = hw * 1.9 + 0.9; pos += uShadowOff; }
  else if (uPass > 1.5) { hw = hw * 3.0 + 3.0; }          // moss pass: a wider ribbon, so tufts can sit outside the tube wall
  pos += aPN.zw * aW.y * hw;

  gl_Position = vec4(pos.x / uView.x * 2.0 - 1.0, 1.0 - pos.y / uView.y * 2.0, 0.0, 1.0);
  vAlong = s; vMoss = Eb.w; vSide = aW.y; vHw = hw; vWave = w;
  vSun = mix(Ea.w, Eb.x, smoothstep(0.0, 1.0, aW.w));
  vCls = cls; vFade = aM.w * g; vSeed = seed; vA = aS; vN = aPN.zw;
  // streaming-texture coordinates: they travel with the pulse (periodic lattice, see fragment shader)
  vM = vec2((s - Eb.y) * 0.045 + seed * 40.0, (s - Eb.z) * 0.13 + seed * 13.0);
}`;

export const VEINS_FS = `#version 300 es
precision highp float;
in float vAlong; in float vMoss; in float vSide; in float vHw; in float vWave; in float vSun;
in float vCls; in float vFade; in float vSeed; in float vA;
in vec2 vN; in vec2 vM;
uniform float uPass; uniform float uDpr; uniform float uMossLit;
uniform vec3 uInkT; uniform vec3 uInkC; uniform vec3 uPulse; uniform vec3 uWarm;
uniform vec3 uAlpha;                 // trunk, branch, capillary
uniform vec3 uShadow; uniform float uShadowA;
uniform vec3 uLight;                 // toward the light, screen space y-down
out vec4 o;

${GLSL_VEIN_MOSS}
float h1(float n) { return fract(sin(n) * 43758.5453); }
float hc(vec2 c) { return h1(mod(c.x, 64.0) * 12.9898 + c.y * 78.233); }   // 64-cell period along the vein
float vn(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hc(i), hc(i + vec2(1, 0)), f.x), mix(hc(i + vec2(0, 1)), hc(i + vec2(1, 1)), f.x), f.y);
}

void main() {
  float a = abs(vSide);
  if (uPass > 1.5) {                      // moss pass
    float tubeHw = max((vHw - 3.0) / 3.0, 0.4);
    float aw = a * vHw / tubeHw;          // offset in tube half-widths
    vec4 mv = veinMoss(vAlong, aw, vCls, vSeed, vMoss, tubeHw);
    o = vec4(mv.rgb * uMossLit, mv.a * vFade * vA * (vCls < 0.5 ? 1.0 : (vCls < 1.5 ? 0.85 : 0.6)));
    return;
  }
  float ca = vCls < 0.5 ? uAlpha.x : (vCls < 1.5 ? uAlpha.y : uAlpha.z);

  if (uPass < 0.5) {                      // soft relief shadow / ink bleed on the ground
    float f = 1.0 - smoothstep(0.0, 1.0, a);
    o = vec4(uShadow, uShadowA * f * f * vFade * vA * (0.5 + 0.5 * ca));
    return;
  }

  float aa = clamp(1.3 / (vHw * uDpr), 0.10, 1.0);
  float edge = 1.0 - smoothstep(1.0 - aa, 1.0, a);
  float wall = smoothstep(0.55, 0.97, a);

  // pigment: trunks carry denser ink, capillaries are paler, each vein a touch different
  vec3 col = mix(uInkT, uInkC, clamp(vCls, 0.0, 1.0));
  col *= 0.93 + 0.14 * h1(vSeed * 91.7);

  // cytoplasm streaming: slow mottling that travels with the flow
  float mott = vn(vec2(vM.x, vSide * 0.9 + vSeed * 7.0));
  float mott2 = vn(vec2(vM.y, vSide * 2.1 + 3.0));

  float pulse = vWave;
  col = mix(col, uPulse, pulse * 0.62);
  float warm = vSun * (0.12 + 0.88 * pulse);
  col = mix(col, uWarm, clamp(warm * 0.85, 0.0, 1.0));

  // matte relief from the raking light (tube cross-section normal)
  vec3 n = normalize(vec3(vSide * vN.x, vSide * vN.y, sqrt(max(1.0 - a * a, 0.05))));
  float lam = dot(n, uLight) - uLight.z;
  col += lam * 0.12;
  col *= 1.0 - 0.12 * wall;            // darker membrane wall, lighter translucent core

  float alpha = ca * (0.78 + 0.22 * wall) * (0.78 + 0.34 * mott + 0.12 * mott2);
  alpha *= 0.82 + 0.62 * pulse + 0.20 * warm;
  alpha *= edge * vFade * vA;
  o = vec4(col, clamp(alpha, 0.0, 0.92));
}`;
