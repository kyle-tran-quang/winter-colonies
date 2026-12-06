// Fauna shaders: one instanced quad per organism, wings drawn procedurally in the fragment shader.
// Coordinates inside the fragment are "local": units of S (half wingspan), +y = forward (head), x = lateral.
// Wings are polygon SDFs in a "spread frame"; folding = lateral compression + sweep back about the wing root,
// so a wingbeat and a moth's roof-fold are the same transform with different parameters.

export const VS = `#version 300 es
precision highp float;
layout(location=0) in vec4 aA;   // x, y (css px), heading (rad), wingspan (css px)
layout(location=1) in vec4 aB;   // form 0 moth..1 butterfly, shimmer 0..1, open 0..1, lift 0..1
layout(location=2) in vec4 aC;   // seed, butterfly species, moth species, station
layout(location=3) in vec4 aD;   // alpha, dust (cloud), 0, 0
uniform vec2 uView;              // css px
uniform vec2 uShadow;            // screen offset (css px, y down) per unit S per unit lift
uniform vec3 uLight;             // toward light, screen space, y up
out vec2 vL;
flat out vec2 vOff;
flat out vec2 vLd;
flat out vec4 vB;
flat out vec4 vC;
flat out vec4 vD;
flat out float vS;
void main(){
  vec2 corner = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1)) * 2.0 - 1.0;
  float S = aA.w * 0.5;
  if (S < 0.5 || aD.x < 0.002) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vL = vec2(0.0); vOff = vec2(0.0); vLd = vec2(0.0); vB = aB; vC = aC; vD = aD; vS = 1.0;
    return;
  }
  vec2 off = uShadow * (0.5 + aB.w) * S;
  vec2 c = aA.xy + off * 0.5;
  float hs = S * 1.22 + length(off) * 0.5 + 3.0;
  vec2 sp = c + corner * hs;
  float cs = cos(aA.z), sn = sin(aA.z);
  vec2 f = vec2(cs, sn), r = vec2(-sn, cs);
  vec2 d = sp - aA.xy;
  vL = vec2(dot(d, r), dot(d, f)) / S;
  vOff = vec2(dot(off, r), dot(off, f)) / S;
  vec2 Ls = vec2(uLight.x, -uLight.y);
  vLd = vec2(dot(Ls, r), dot(Ls, f));
  gl_Position = vec4(sp.x / uView.x * 2.0 - 1.0, 1.0 - sp.y / uView.y * 2.0, 0.0, 1.0);
  vB = aB; vC = aC; vD = aD; vS = S;
}`;

export const FS = `#version 300 es
precision highp float;
in vec2 vL;
flat in vec2 vOff;
flat in vec2 vLd;
flat in vec4 vB;
flat in vec4 vC;
flat in vec4 vD;
flat in float vS;
uniform vec3 uPal[21];
uniform float uDpr, uTime, uDay, uDusk, uGlobalA;
out vec4 outc;

const float PI = 3.14159265;

float h21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
vec2 h22(vec2 p){ float n = h21(p); return vec2(n, h21(p + n + 17.17)); }
float vnoise(vec2 p){
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), f.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), f.x), f.y);
}
float sdSeg(vec2 p, vec2 a, vec2 b){ vec2 pa = p - a, ba = b - a; float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0); return length(pa - ba * h); }
float sdEll(vec2 p, vec2 c, vec2 r){ p -= c; float k0 = length(p / r); float k1 = length(p / (r * r)); return k1 < 1e-5 ? -min(r.x, r.y) : k0 * (k0 - 1.0) / k1; }
float cov(float d, float px){ return 1.0 - smoothstep(-px, px, d); }

// ---------------------------------------------------------------- wing outlines (spread frame)
vec2 FW[8]; vec2 HW[8];
float gRF, gRH, gScN, gScA, gFN, gFA;

void setShape(int sp){
  gFN = 0.0; gFA = 0.0;
  if (sp == 0) {          // peacock: angular, notched forewing, lobed hindwing
    FW[0]=vec2(0.03,0.15); FW[1]=vec2(0.30,0.35); FW[2]=vec2(0.62,0.50); FW[3]=vec2(0.94,0.44);
    FW[4]=vec2(0.97,0.24); FW[5]=vec2(0.84,0.03); FW[6]=vec2(0.72,-0.14); FW[7]=vec2(0.03,-0.06);
    HW[0]=vec2(0.03,0.04); HW[1]=vec2(0.52,0.04); HW[2]=vec2(0.82,-0.10); HW[3]=vec2(0.80,-0.38);
    HW[4]=vec2(0.60,-0.64); HW[5]=vec2(0.34,-0.60); HW[6]=vec2(0.12,-0.38); HW[7]=vec2(0.03,-0.20);
    gRF = 0.05; gRH = 0.04; gScN = 7.0; gScA = 0.03; gFN = 5.0; gFA = 0.012;
  } else if (sp == 1) {   // small tortoiseshell: wavier margin
    FW[0]=vec2(0.03,0.14); FW[1]=vec2(0.32,0.34); FW[2]=vec2(0.64,0.47); FW[3]=vec2(0.92,0.42);
    FW[4]=vec2(0.98,0.24); FW[5]=vec2(0.88,0.02); FW[6]=vec2(0.70,-0.13); FW[7]=vec2(0.03,-0.06);
    HW[0]=vec2(0.03,0.04); HW[1]=vec2(0.50,0.04); HW[2]=vec2(0.80,-0.10); HW[3]=vec2(0.82,-0.34);
    HW[4]=vec2(0.64,-0.58); HW[5]=vec2(0.36,-0.58); HW[6]=vec2(0.12,-0.38); HW[7]=vec2(0.03,-0.20);
    gRF = 0.06; gRH = 0.05; gScN = 11.0; gScA = 0.026; gFN = 9.0; gFA = 0.014;
  } else if (sp == 2) {   // brimstone: pointed, leaf-like, hooked tips
    FW[0]=vec2(0.03,0.14); FW[1]=vec2(0.34,0.38); FW[2]=vec2(0.70,0.53); FW[3]=vec2(1.00,0.50);
    FW[4]=vec2(0.90,0.26); FW[5]=vec2(0.80,0.02); FW[6]=vec2(0.64,-0.14); FW[7]=vec2(0.03,-0.06);
    HW[0]=vec2(0.03,0.04); HW[1]=vec2(0.50,0.05); HW[2]=vec2(0.78,-0.12); HW[3]=vec2(0.72,-0.40);
    HW[4]=vec2(0.50,-0.74); HW[5]=vec2(0.28,-0.58); HW[6]=vec2(0.12,-0.36); HW[7]=vec2(0.03,-0.18);
    gRF = 0.025; gRH = 0.025; gScN = 0.0; gScA = 0.0;
  } else if (sp == 3) {   // common blue: small, rounded
    FW[0]=vec2(0.03,0.13); FW[1]=vec2(0.30,0.30); FW[2]=vec2(0.60,0.38); FW[3]=vec2(0.88,0.32);
    FW[4]=vec2(0.99,0.13); FW[5]=vec2(0.93,-0.07); FW[6]=vec2(0.74,-0.18); FW[7]=vec2(0.03,-0.06);
    HW[0]=vec2(0.03,0.02); HW[1]=vec2(0.55,0.00); HW[2]=vec2(0.84,-0.12); HW[3]=vec2(0.86,-0.36);
    HW[4]=vec2(0.68,-0.56); HW[5]=vec2(0.40,-0.60); HW[6]=vec2(0.14,-0.40); HW[7]=vec2(0.03,-0.20);
    gRF = 0.08; gRH = 0.09; gScN = 8.0; gScA = 0.012;
  } else if (sp == 4) {   // orange tip: pointed forewing apex, round hindwing
    FW[0]=vec2(0.03,0.15); FW[1]=vec2(0.32,0.35); FW[2]=vec2(0.66,0.47); FW[3]=vec2(0.97,0.50);
    FW[4]=vec2(1.00,0.30); FW[5]=vec2(0.88,0.04); FW[6]=vec2(0.72,-0.10); FW[7]=vec2(0.03,-0.06);
    HW[0]=vec2(0.03,0.04); HW[1]=vec2(0.52,0.02); HW[2]=vec2(0.80,-0.12); HW[3]=vec2(0.80,-0.38);
    HW[4]=vec2(0.60,-0.60); HW[5]=vec2(0.34,-0.58); HW[6]=vec2(0.12,-0.38); HW[7]=vec2(0.03,-0.20);
    gRF = 0.045; gRH = 0.07; gScN = 8.0; gScA = 0.012;
  } else if (sp == 5) {   // winter moth: broad round forewing, small hindwing
    FW[0]=vec2(0.04,0.12); FW[1]=vec2(0.34,0.31); FW[2]=vec2(0.68,0.34); FW[3]=vec2(0.94,0.20);
    FW[4]=vec2(0.99,-0.06); FW[5]=vec2(0.86,-0.30); FW[6]=vec2(0.60,-0.40); FW[7]=vec2(0.04,-0.14);
    HW[0]=vec2(0.04,0.00); HW[1]=vec2(0.50,0.00); HW[2]=vec2(0.76,-0.18); HW[3]=vec2(0.76,-0.44);
    HW[4]=vec2(0.56,-0.60); HW[5]=vec2(0.30,-0.58); HW[6]=vec2(0.10,-0.38); HW[7]=vec2(0.04,-0.18);
    gRF = 0.12; gRH = 0.12; gScN = 18.0; gScA = 0.012; gFN = 22.0; gFA = 0.01;
  } else {                // mottled beauty: larger, rounder, slightly scalloped
    FW[0]=vec2(0.04,0.14); FW[1]=vec2(0.34,0.34); FW[2]=vec2(0.70,0.38); FW[3]=vec2(0.96,0.22);
    FW[4]=vec2(1.00,-0.06); FW[5]=vec2(0.88,-0.32); FW[6]=vec2(0.62,-0.44); FW[7]=vec2(0.04,-0.16);
    HW[0]=vec2(0.04,0.00); HW[1]=vec2(0.52,0.00); HW[2]=vec2(0.80,-0.18); HW[3]=vec2(0.80,-0.46);
    HW[4]=vec2(0.58,-0.64); HW[5]=vec2(0.30,-0.62); HW[6]=vec2(0.10,-0.40); HW[7]=vec2(0.04,-0.18);
    gRF = 0.11; gRH = 0.11; gScN = 14.0; gScA = 0.018; gFN = 16.0; gFA = 0.014;
  }
}

float sdPolyF(vec2 p){
  float d = dot(p - FW[0], p - FW[0]); float s = 1.0;
  for (int i = 0; i < 8; i++) {
    int j = (i + 7) & 7;
    vec2 e = FW[j] - FW[i], w = p - FW[i];
    vec2 b = w - e * clamp(dot(w, e) / max(dot(e, e), 1e-5), 0.0, 1.0);
    d = min(d, dot(b, b));
    bvec3 c = bvec3(p.y >= FW[i].y, p.y < FW[j].y, e.x * w.y > e.y * w.x);
    if (all(c) || all(not(c))) s = -s;
  }
  return s * sqrt(d);
}
float sdPolyH(vec2 p){
  float d = dot(p - HW[0], p - HW[0]); float s = 1.0;
  for (int i = 0; i < 8; i++) {
    int j = (i + 7) & 7;
    vec2 e = HW[j] - HW[i], w = p - HW[i];
    vec2 b = w - e * clamp(dot(w, e) / max(dot(e, e), 1e-5), 0.0, 1.0);
    d = min(d, dot(b, b));
    bvec3 c = bvec3(p.y >= HW[i].y, p.y < HW[j].y, e.x * w.y > e.y * w.x);
    if (all(c) || all(not(c))) s = -s;
  }
  return s * sqrt(d);
}
float dFore(vec2 w){
  float d = sdPolyF(w) - gRF;
  if (gFA > 0.0) {
    vec2 r = w - vec2(0.03, 0.02);
    d += gFA * (0.5 + 0.5 * cos(atan(r.y, r.x) * gFN)) * smoothstep(0.55, 0.85, length(r));
  }
  return d;
}
float dHind(vec2 w){
  float d = sdPolyH(w) - gRH;
  if (gScA > 0.0) {
    vec2 r = w - vec2(0.03, -0.08);
    d += gScA * (0.5 + 0.5 * cos(atan(r.y, r.x) * gScN)) * smoothstep(0.40, 0.65, length(r));
  }
  return d;
}

// body-frame -> spread frame of the right wing
vec2 toWing(vec2 q, float open, float phi){
  vec2 w = vec2(abs(q.x), q.y);
  w.x /= max(open, 0.10);
  vec2 pv = vec2(0.05, 0.08);
  vec2 r = w - pv;
  float c = cos(phi), s = sin(phi);
  return vec2(c * r.x - s * r.y, s * r.x + c * r.y) + pv;
}

// ---------------------------------------------------------------- body
// returns x: abdomen distance, y: thorax+head distance
vec2 bodyD(vec2 q, float isM){
  float tw = mix(0.050, 0.100, isM), aw = mix(0.030, 0.072, isM), hr = mix(0.044, 0.062, isM);
  float al = mix(0.34, 0.30, isM);
  float dA = sdEll(q, vec2(0.0, -0.16), vec2(aw, al));
  float dT = sdEll(q, vec2(0.0, 0.14), vec2(tw, 0.125));
  float dH = length(q - vec2(0.0, 0.27)) - hr;
  return vec2(dA, min(dT, dH));
}

// ---------------------------------------------------------------- pigments
vec3 cPearl = vec3(0.92, 0.88, 0.80);

vec3 dotsOn(vec3 c, vec2 p, vec3 dc, float cell, float dens, float rad, float amt, float px, float sd){
  vec2 g = p / cell, id = floor(g), f = fract(g) - 0.5;
  vec2 h = h22(id + sd);
  vec2 jc = (h - 0.5) * 0.4;
  float r = rad * (0.6 + 0.5 * h21(id * 1.7 + sd));
  float on = step(h21(id * 3.1 + 7.0 + sd), dens);
  float aa = px / cell;
  float k = on * (1.0 - smoothstep(-aa, aa, length(f - jc) - r));
  return mix(c, dc, k * amt);
}

vec3 paintButterfly(int sp, bool hind, vec2 w, float m, vec3 cW, vec3 cE, vec3 cS, float px, float sd, float cell){
  vec3 c = cW;
  float rb = length(w - vec2(0.03, 0.04));
  float mw;
  if (sp == 0) {                       // ---- peacock
    c = mix(c, cE, 0.62 * (1.0 - smoothstep(0.08, 0.60, rb)));
    c = mix(c, cE * 1.1, 0.25 * smoothstep(0.35, 0.9, rb) * (1.0 - smoothstep(0.0, 0.2, m) ));
    mw = max(0.085, px * 2.0);
    c = mix(c, cE, 1.0 - smoothstep(mw * 0.5, mw, m));
    // pale dusting on the outer margin
    c = dotsOn(c, w, mix(cS, vec3(0.78, 0.78, 0.82), 0.6), cell, 0.55 * (1.0 - smoothstep(0.0, 0.22, m)), 0.27, 0.55, px, sd);
    vec2 ep = hind ? vec2(0.52, -0.36) : vec2(0.69, 0.31);
    float rs = hind ? 0.155 : 0.20;
    vec2 e = (w - ep) * vec2(1.0, hind ? 1.0 : 1.12);
    float er = length(e);
    vec3 cream = mix(vec3(0.93, 0.80, 0.50), cS, 0.10);
    if (!hind) {
      c = mix(c, cream, (1.0 - smoothstep(rs - px, rs + px, er)) * 0.9);
      // costal pale blotches
      float cb = (1.0 - smoothstep(0.0, 0.07, abs(w.y - (0.43 + 0.13 * (w.x - 0.6)) - 0.0))) * smoothstep(0.55, 0.7, w.x);
      c = mix(c, cream, cb * 0.45 * smoothstep(0.1, 0.0, -m + 0.0) );
    }
    c = mix(c, cE, 1.0 - smoothstep(rs * (hind ? 0.88 : 0.74) - px, rs * (hind ? 0.88 : 0.74) + px, er));
    c = mix(c, cS, 1.0 - smoothstep(rs * 0.52 - px, rs * 0.52 + px, er));
    c = mix(c, cE, 1.0 - smoothstep(rs * 0.22 - px, rs * 0.22 + px, er));
    c = mix(c, vec3(0.96, 0.93, 0.85), 0.8 * (1.0 - smoothstep(rs * 0.07 - px, rs * 0.07 + px, length(e - vec2(-0.02, 0.025)))));
  } else if (sp == 1) {                // ---- small tortoiseshell
    c = mix(c, cE, hind ? 0.85 * (1.0 - smoothstep(0.22, 0.60, rb)) : 0.30 * (1.0 - smoothstep(0.05, 0.4, rb)));
    mw = max(0.12, px * 2.2);
    float bm = 1.0 - smoothstep(mw * 0.55, mw, m);
    c = mix(c, cE, bm);
    // row of pale lunules inside the dark border
    vec2 r = w - vec2(0.03, -0.05);
    float ang = atan(r.y, r.x);
    float lun = 1.0 - smoothstep(0.0, 0.10, abs(ang * 26.0 - floor(ang * 26.0 + 0.5)) * 0.04 + abs(m - mw * 0.55) * 1.2 - 0.016);
    c = mix(c, mix(cS, vec3(0.5, 0.62, 0.78), 0.55), lun * 0.8 * step(0.04, m));
    if (!hind) {
      // costal blotches: dark, cream, dark, dark
      vec2 b1 = vec2(0.30, 0.30), b2 = vec2(0.58, 0.40), b3 = vec2(0.80, 0.34);
      c = mix(c, cE, 1.0 - smoothstep(0.075 - px, 0.075 + px, length((w - b1) * vec2(0.8, 1.0))));
      c = mix(c, cS, 1.0 - smoothstep(0.075 - px, 0.075 + px, length((w - vec2(0.50, 0.42)) * vec2(0.6, 1.0))));
      c = mix(c, cE, 1.0 - smoothstep(0.085 - px, 0.085 + px, length((w - b2 - vec2(0.12, -0.02)) * vec2(0.7, 1.0))));
      c = mix(c, cE, 1.0 - smoothstep(0.07 - px, 0.07 + px, length(w - vec2(0.30, -0.03))));
      c = mix(c, cE, 1.0 - smoothstep(0.045 - px, 0.045 + px, length(w - vec2(0.45, 0.08))));
    }
    c = dotsOn(c, w, cE, cell, 0.5, 0.25, 0.5, px, sd);
  } else if (sp == 2) {                // ---- brimstone
    c = mix(c, cE, 0.18 * smoothstep(0.1, 0.9, rb));
    vec2 r = w - vec2(0.03, 0.04);
    float ang = atan(r.y, r.x);
    float vv = abs(fract(ang * (hind ? 6.5 : 7.5) / PI) - 0.5) * rb * (PI / 6.5);
    c = mix(c, cE, 0.35 * (1.0 - smoothstep(0.0, 0.013 + px, vv)) * smoothstep(0.1, 0.25, rb));
    mw = max(0.045, px * 1.4);
    c = mix(c, cE, 0.9 * (1.0 - smoothstep(mw * 0.4, mw, m)));
    vec2 ep = hind ? vec2(0.44, -0.20) : vec2(0.50, 0.20);
    c = mix(c, cS, 1.0 - smoothstep(0.045 - px, 0.045 + px, length(w - ep)));
    c = mix(c, cE, 0.5 * (1.0 - smoothstep(0.075 - px, 0.075 + px, length(w - ep))) * step(0.045, length(w - ep)));
    c = dotsOn(c, w, mix(cE, cW, 0.2), cell, 0.28, 0.22, 0.45, px, sd);
  } else if (sp == 3) {                // ---- common blue
    float sh = 1.0 - smoothstep(0.0, 0.8, length(w - vec2(0.45, 0.05)));
    c = mix(c, mix(cW, vec3(0.80, 0.87, 0.97), 0.5), 0.40 * sh);
    c = mix(c, cE, 0.45 * (1.0 - smoothstep(0.0, 0.5, rb)) * 0.6);
    float fr = max(0.05, px * 1.6);
    float inFr = 1.0 - smoothstep(fr * 0.8, fr, m);
    c = mix(c, cE, (1.0 - smoothstep(fr, fr * 2.0, m)) - inFr * 0.0);
    vec2 r = w - vec2(0.03, -0.05);
    float dash = step(0.5, fract(atan(r.y, r.x) * 11.0 / PI * 1.0));
    c = mix(c, mix(cS, vec3(0.95), 0.2), inFr);
    c = mix(c, cE * 0.9, inFr * dash * 0.55);
    c = dotsOn(c, w, mix(cS, cW, 0.5), cell, 0.4, 0.25, 0.4, px, sd);
  } else {                             // ---- orange tip
    c = mix(cE, vec3(0.98, 0.96, 0.9), 0.20);       // creamy white
    c = mix(c, mix(cS, cE, 0.4), 0.18 * (1.0 - smoothstep(0.0, 0.5, rb)));
    mw = max(0.05, px * 1.5);
    if (!hind) {
      vec2 ap = vec2(0.97, 0.38);
      float tip = 1.0 - smoothstep(0.34, 0.50, length((w - ap) * vec2(1.0, 0.85)));
      c = mix(c, cW, tip * 0.96);
      c = mix(c, cS, 0.8 * (1.0 - smoothstep(0.0, 0.07, m)) * smoothstep(0.55, 0.85, w.x) * (1.0 - smoothstep(0.1, 0.2, w.y - 0.05)));
      c = mix(c, cS, 1.0 - smoothstep(0.036 - px, 0.036 + px, length(w - vec2(0.44, 0.22))));
    } else {
      c = dotsOn(c, w, mix(cS, cE, 0.3), cell, 0.55 * smoothstep(0.1, 0.5, rb), 0.25, 0.55, px, sd);
    }
    c = mix(c, cS, 0.55 * (1.0 - smoothstep(mw * 0.4, mw, m)));
  }
  return c;
}

vec3 paintMoth(int mp, bool hind, vec2 w, float m, vec3 cW, vec3 cE, vec3 cS, float px, float sd, float cell, float dust, float detail){
  // Pale, dusty, matte: wing fill sits just darker and warmer than the substrate. Cloud desaturates; edges stay crisp.
  // Pattern (cross-line, stipple) only resolves when zoomed (detail), at 1x it is a soft tonal wash.
  vec3 tone = cE * 0.92;                            // pattern tone: the wing's own darker hue
  vec3 c = mix(cW, vec3(0.86, 0.83, 0.76), 0.30);
  c *= 0.97 + 0.07 * vnoise(w * 3.2 + sd * 11.0);
  float lum = dot(c, vec3(0.30, 0.59, 0.11));
  c = mix(c, vec3(lum), 0.35 * dust);
  float lw = max(0.035, 1.2 * px);
  float amt = mp == 1 ? 1.0 : 0.8;
  if (!hind) {
    float wv = 0.045 * sin(w.y * 9.0 + sd * 6.0) + 0.02 * sin(w.y * 22.0 + sd * 3.0);
    float x1 = 0.31 + wv, x2 = 0.68 - wv * 0.8;
    float band = smoothstep(x1, x1 + 0.08, w.x) * (1.0 - smoothstep(x2 - 0.08, x2, w.x));
    c = mix(c, tone, band * (mp == 1 ? 0.20 : 0.10));                   // soft tonal band, no line at 1x
    float L1 = 1.0 - smoothstep(lw * 0.5, lw, abs(w.x - x1));
    float L2 = 1.0 - smoothstep(lw * 0.5, lw, abs(w.x - x2));
    c = mix(c, tone, (L1 * 0.5 + L2 * 0.4) * amt * detail);
    c = dotsOn(c, w, tone, max(3.6 * px, 0.07), 0.45 * (1.0 - smoothstep(0.06, 0.22, m)), 0.28, 0.55 * detail, px, sd + 9.0);
    if (mp == 1) {
      float bl = smoothstep(0.58, 0.74, vnoise(w * 6.0 + sd * 5.0 + 3.0));
      c = mix(c, tone, bl * 0.20 * smoothstep(0.1, 0.3, w.x));
    }
    float ds = length((w - vec2(0.50, 0.05)) * vec2(1.0, 1.25));      // faint discal spot
    c = mix(c, tone, 0.34 * (1.0 - smoothstep(0.045 - px, 0.045 + px, ds)));
  } else {
    c = mix(c, cS, 0.18);
    float x3 = 0.52 + 0.04 * sin(w.y * 8.0 + sd * 4.0);
    c = mix(c, tone, 0.35 * detail * (1.0 - smoothstep(lw * 0.5, lw, abs(w.x - x3))) * amt);
  }
  return c;
}

void over(inout vec3 col, inout float a, vec3 c, float ca){
  col = c * ca + col * (1.0 - ca);
  a = ca + a * (1.0 - ca);
}

void main(){
  vec2 q = vL;
  float form = vB.x, shim = vB.y, open = vB.z;
  float seed = vC.x;
  int bSp = int(vC.y + 0.5), mSp = int(vC.z + 0.5);
  float dust = vD.y;
  float S = vS;
  float px = 1.0 / (S * uDpr);
  bool isB = form > 0.5;
  float isM = isB ? 0.0 : 1.0;

  float r0 = dot(q, q), r1 = dot(q - vOff, q - vOff);
  if (r0 > 1.55 && r1 > 1.55) discard;

  int sp = isB ? bSp : 5 + mSp;
  setShape(sp);
  float phi = mix(0.55, 1.15, isM) * (1.0 - open);
  float kk = mix(1.0, max(open, 0.12), 0.5);

  // ---- ambient light (never black at night)
  vec3 amb = mix(vec3(0.40, 0.45, 0.42), vec3(1.0), uDay);
  amb = mix(amb, amb * vec3(1.0, 0.88, 0.76), uDusk * 0.55);

  // moths at night are pale specks catching the lichen light
  vec3 ambM = mix(amb, vec3(0.50, 0.55, 0.47), (1.0 - uDay) * (1.0 - uDusk * 0.6));
  if (!isB) amb = ambM;
  float nightA = isB ? 1.0 : mix(1.0, 0.62, (1.0 - uDay) * (1.0 - uDusk * 0.6));

  vec3 col = vec3(0.0); float a = 0.0;

  // ---- soft contact shadow, offset away from the light
  {
    vec2 qs = q - vOff;
    vec2 ws = toWing(qs, open, phi);
    float ds = min(min(dFore(ws), dHind(ws)) * kk, bodyD(qs, isM).x);
    float blur = 0.02 + 0.03 * dust;
    float sa = (1.0 - smoothstep(-blur, blur, ds + 0.035)) * (0.17 - 0.05 * dust) * mix(0.35, 1.0, uDay) * mix(0.55, 1.0, isB ? 1.0 : 0.0);
    vec3 shc = vec3(0.045, 0.040, 0.030);
    col = shc * sa; a = sa;
  }

  // ---- pigments
  int pi0 = isB ? bSp * 3 : 15 + mSp * 3;
  vec3 cW = uPal[pi0], cE = uPal[pi0 + 1], cS = uPal[pi0 + 2];
  int po = isB ? 15 + mSp * 3 : bSp * 3;
  vec3 oW = uPal[po];
  float cell = clamp(2.3 / (S * uDpr), 0.075, 0.2);

  vec2 w = toWing(q, open, phi);
  float dFr = dFore(w), dHr = dHind(w);
  float covF = cov(dFr * kk, px), covH = cov(dHr * kk, px);
  vec2 bd = bodyD(q, isM);
  float covA = cov(bd.x, px), covT = cov(bd.y, px);

  float dlight = dot(vLd, vec2(sign(q.x) * 0.9, 0.35));
  float tilt = 1.0 + 0.22 * (1.0 - open) * dlight;

  // shimmer: a slow band of pale pigment travelling across the wing
  float shw = 0.5 + 0.5 * sin(w.y * 11.0 - w.x * 7.0 - uTime * 1.6 + seed * 20.0);

  vec3 bodyC = isB ? mix(cE, vec3(0.10, 0.085, 0.07), 0.6) : mix(cE, cW, 0.45);
  bodyC *= amb;

  if (isM > 0.5 && covA > 0.0) over(col, a, bodyC * 0.9, covA * 0.75);

  float detail = smoothstep(14.0, 26.0, S * uDpr);
  vec3 inkB = mix(cE * 0.5, vec3(0.15, 0.12, 0.10), 0.5);
  vec3 inkM = cW * 0.66;                              // the wing's own hue, a touch deeper
  vec3 inkC = isB ? inkB : inkM;
  float inkA = isB ? 0.6 : 0.42;
  float inkLo = isB ? 0.9 * px : 0.3 * px, inkHi = isB ? 1.9 * px : 1.3 * px;
  float wingA = isB ? 1.0 : 0.9;
  if (covH > 0.0) {
    vec3 c = isB ? paintButterfly(sp, true, w, -dHr, cW, cE, cS, px, seed, cell)
                 : paintMoth(mSp, true, w, -dHr, cW, cE, cS, px, seed, cell, dust, detail);
    if (isB) { float l = dot(c, vec3(0.30, 0.59, 0.11)); c = mix(vec3(l), c, 1.28) * 0.94; }
    c = mix(c, inkC, inkA * (1.0 - smoothstep(inkLo, inkHi, -dHr * kk)));
    c = mix(c, oW * 0.95, 0.30 * shim);
    c = mix(c, cPearl * dot(c, vec3(0.33)) * 1.5, 0.20 * shim * shw);
    c *= amb * tilt;
    over(col, a, c, covH * wingA);
  }
  if (covF > 0.0) {
    vec3 c = isB ? paintButterfly(sp, false, w, -dFr, cW, cE, cS, px, seed, cell)
                 : paintMoth(mSp, false, w, -dFr, cW, cE, cS, px, seed, cell, dust, detail);
    if (isB) { float l = dot(c, vec3(0.30, 0.59, 0.11)); c = mix(vec3(l), c, 1.28) * 0.94; }
    c = mix(c, inkC, inkA * (1.0 - smoothstep(inkLo, inkHi, -dFr * kk)));
    c = mix(c, oW * 0.95, 0.30 * shim);
    c = mix(c, cPearl * dot(c, vec3(0.33)) * 1.5, 0.20 * shim * shw);
    c *= amb * tilt;
    over(col, a, c, covF * wingA);
  }
  if (isM < 0.5 && covA > 0.0) over(col, a, bodyC, covA);
  if (isM > 0.5) {
    float dl = sdSeg(q, vec2(0.0, 0.22), vec2(0.0, -0.38)) - max(0.03, 0.8 * px);
    over(col, a, mix(cE, cW, 0.2) * 0.8 * amb, cov(dl, px) * 0.42);
  }
  if (covT > 0.0) over(col, a, bodyC, covT * (isM > 0.5 ? 0.8 : 1.0));

  // antennae
  {
    vec2 aq = vec2(abs(q.x), q.y);
    float dAnt;
    if (isM > 0.5) dAnt = sdSeg(aq, vec2(0.03, 0.31), vec2(0.20, 0.56)) - 0.011;
    else {
      dAnt = sdSeg(aq, vec2(0.02, 0.31), vec2(0.17, 0.63)) - 0.008;
      dAnt = min(dAnt, length(aq - vec2(0.175, 0.645)) - 0.026);
    }
    float ca = cov(dAnt, px) * (isM > 0.5 ? 0.5 : 0.85);
    if (ca > 0.0) over(col, a, bodyC * 0.9, ca);
  }

  outc = vec4(col, a) * (vD.x * uGlobalA * nightA);
}`;
