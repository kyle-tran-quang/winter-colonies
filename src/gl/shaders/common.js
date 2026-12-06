// Shared GLSL: uniforms, hashes, noise (value / analytic-derivative / periodic), small helpers.
// Everything is written for GLSL ES 3.00 and highp. No texture lookups except the ring profile.

export const GLSL_COMMON = /* glsl */`
#define PI 3.14159265359
#define TAU 6.28318530718
#define GA 2.39996322973

uniform vec2  uRes;        // drawing buffer px
uniform float uDpr;
uniform float uScale;      // base colony radius R in CSS px
uniform vec4  uSky;        // day, dusk, time, 0
uniform vec3  uL;          // light direction toward the sun in p-space (x right, y DOWN, z out)
uniform vec4  uCol[18];    // colony: x,y,r (CSS px), morph       (0..5 stations, 6..17 buds)
uniform vec4  uCB[18];     // colony: seed, station index, grow 0..1, alpha
uniform vec4  uW[6];       // station: sun, cloud, humidity, temp
uniform vec4  uW2[6];      // station: wind km/h, wind-from deg, precip mm, pressure hPa
uniform sampler2D uRings;  // 512 x 6 RGBA8: R weekly ridge, G sunshine, B day hairline
uniform sampler2D uOut;    // 256 x 18 R16F: baked outline radius factor per colony slot (CPU, per frame)
uniform highp sampler2DArray uAtlas;  // 128x128x2 RGBA8 baked Gray-Scott atlas (see gl/rd-core.js)
uniform vec4  uPA[6];      // station micro-pattern: regime lo, regime hi, blend, strength
uniform vec4  uPB[6];      // texel css px, drift rate, breath rate, threshold shift
uniform vec4  uPC[6];      // wind dir xy, wind stretch, wetness
uniform vec4  uPD[6];      // regime weights (spots, labyrinth, coral, holes)
uniform vec4  uPE[6];      // strength, mip lod, raised(+1)/pit(-1), 0
uniform vec4  uPtr;        // pointer lamp: x, y, strength, radius px
uniform vec4  uBr;         // breath: x, y, age s (<0 none), station index
uniform vec4  uLt[6];      // station light after dark: x own glow 0..1, y hover lift 0..1, z, w unused
uniform int   uN;          // live colony slots (stations + active buds), compacted on the CPU
#define uTime uSky.z

float sq(float x){ return x*x; }
float sat1(float x){ return clamp(x, 0., 1.); }

float hash11(float p){ p = fract(p*.1031); p *= p + 33.33; p *= p + p; return fract(p); }
float hash21(vec2 p){ vec3 p3 = fract(vec3(p.xyx)*.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y)*p3.z); }
vec2  hash22(vec2 p){ vec3 p3 = fract(vec3(p.xyx)*vec3(.1031,.1030,.0973)); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.xx + p3.yz)*p3.zy); }

float vnoise(vec2 x){
  vec2 i = floor(x), f = fract(x);
  vec2 u = f*f*(3. - 2.*f);
  return mix(mix(hash21(i), hash21(i + vec2(1,0)), u.x),
             mix(hash21(i + vec2(0,1)), hash21(i + vec2(1,1)), u.x), u.y);
}

// value noise + analytic gradient: (value, d/dx, d/dy)
vec3 noised(vec2 x){
  vec2 i = floor(x), f = fract(x);
  vec2 u = f*f*f*(f*(f*6. - 15.) + 10.);
  vec2 du = 30.*f*f*(f*(f - 2.) + 1.);
  float a = hash21(i), b = hash21(i + vec2(1,0)), c = hash21(i + vec2(0,1)), d = hash21(i + vec2(1,1));
  float k1 = b - a, k2 = c - a, k4 = a - b - c + d;
  return vec3(a + k1*u.x + k2*u.y + k4*u.x*u.y, du*vec2(k1 + k4*u.y, k2 + k4*u.x));
}

float fbm(vec2 x){
  float a = .5, s = 0.;
  mat2 m = mat2(1.6, 1.2, -1.2, 1.6);
  for (int i = 0; i < 4; i++){ s += a*vnoise(x); x = m*x; a *= .5; }
  return s/.9375;
}

// periodic 1-D value noise on the circle: th in [-pi, pi], n integer cells, returns -1..1
float pn(float th, float n, float s){
  float x = (th/TAU + .5)*n;
  float i = floor(x), f = fract(x);
  f = f*f*(3. - 2.*f);
  float a = hash21(vec2(mod(i, n), s)), b = hash21(vec2(mod(i + 1., n), s));
  return mix(a, b, f)*2. - 1.;
}

vec3 satur(vec3 c, float s){ float l = dot(c, vec3(.299,.587,.114)); return mix(vec3(l), c, s); }
`;
