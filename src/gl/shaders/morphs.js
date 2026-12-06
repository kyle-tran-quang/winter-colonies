// The six colony forms. Each returns a surface description (height in px, albedo, gloss, fuzz,
// thickness, cavity, translucency) for one pixel of one colony; the field shader lights it.
//
// Ring "diary": ringS(rho, station) samples the 63-day profile baked by model.js.
//   R weekly ridge (sawtooth: slow swell, sharp drop)   -> relief and band tone
//   G that day's sunshine fraction                      -> pigment saturation / warmth
//   B day-boundary hairline                             -> fine concentric lines (when resolvable)

export const GLSL_MORPHS = /* glsl */`
float gDay, gDusk, gCloud, gGain, gKeyI;
float gPx = .01;                       // ~one screen px in rho units for the current colony
vec3  gL, gIllum, gKey, gSky, gN;
vec2  gLd;

float fbm3(vec2 x){
  float a = .5, s = 0.;
  mat2 m = mat2(1.6, 1.2, -1.2, 1.6);
  for (int i = 0; i < 3; i++){ s += a*vnoise(x); x = m*x; a *= .5; }
  return s/.875;
}
float smin(float a, float b, float k){ float h = max(k - abs(a - b), 0.)/k; return min(a, b) - h*h*k*.25; }

vec3 shadeTint(float rel){
  vec3 cool = vec3(.95,.975,1.02), warm = vec3(1.02,1.0,.975);
  vec3 t = mix(cool, warm, smoothstep(-.35, .35, rel));
  return mix(vec3(1.), t, (.35 + .65*gDay)*(1. - gCloud*.45));
}

vec2 windTo(float fromDeg){           // direction the wind blows TOWARD, in p-space (x right, y down)
  float a = fromDeg*PI/180.;
  return vec2(-sin(a), cos(a));
}

float breathe(float seed, float st){  // the colony's slow breath: +-0.6 % of its radius
  return .006*sin(uTime*.42 + seed*6.2831 + st);
}

float bodyHeight(int m){
  if (m == 0) return .20; if (m == 1) return .17; if (m == 2) return .10;
  if (m == 3) return .24; if (m == 4) return .18; return .13;
}

// radius factor of the irregular outline: baked on the CPU per frame (see field.js outlineK) into uOut,
// one row per colony slot, 256 angular samples around the circle, wrapped.
float outlineSlot(float th, int slot){
  return texture(uOut, vec2((th/TAU + .5), (float(slot) + .5)/18.)).r;
}

struct CP { vec2 q; float d; float th; float ro; float rho; };
CP prepCP(vec2 p, vec4 cc, float seed, float br, int slot){
  CP s; s.q = p - cc.xy; s.d = length(s.q); s.th = atan(s.q.y, s.q.x);
  float kk = outlineSlot(s.th, slot), kb = .93*(1. + br);
  float wc = smoothstep(.15, .95, s.d/(cc.z*.93));
  s.ro = cc.z*(kb + (kk - kb)*wc);                     // outline wiggles fade out toward the heart: no spokes
  s.rho = s.d/max(s.ro, 1e-3);
  gPx = 1./max(s.ro, 8.);
  return s;
}

struct Sf { float h; vec3 alb; float gloss; float fuzz; float thick; float cav; float tr; };

// Band-limited read of the diary. The weekly ridge drops sharply and the day hairlines are one-sample
// spikes, so at 63 rings across a colony each ring is only a few device pixels wide. The relief shading
// differentiates this signal with dFdx/dFdy, which the GPU evaluates over 2x2 pixel quads, and a feature
// narrower than a quad aliases into visible stair-steps and torn dashes. So the filter's footprint is tied
// to the device pixel (gPx is one CSS px in rho units; uDpr converts) and kept wider than a quad:
// a 5-tap tent about +/-3 device pixels wide.
vec4 ringS(float x, int st){
  float v = (float(st) + .5)/6.;
  float dx = gPx*3.0/max(uDpr, 1.);
  vec4 a = vec4(0.);
  a += texture(uRings, vec2(clamp(x - 2.*dx, 0., 1.)*(511./512.) + .5/512., v))*.12;
  a += texture(uRings, vec2(clamp(x -    dx, 0., 1.)*(511./512.) + .5/512., v))*.24;
  a += texture(uRings, vec2(clamp(x,          0., 1.)*(511./512.) + .5/512., v))*.28;
  a += texture(uRings, vec2(clamp(x +    dx, 0., 1.)*(511./512.) + .5/512., v))*.24;
  a += texture(uRings, vec2(clamp(x + 2.*dx, 0., 1.)*(511./512.) + .5/512., v))*.12;
  return a;
}
float hairVis(float R){ return smoothstep(1.0, 3.2, R*uDpr/63.); }

// the diary tinting a colony's pigment: sunnier days run warmer and more saturated, hairlines dim it
vec3 diary(vec3 a, vec4 rg, float amt, float R){
  float g = rg.g - .30;
  a = satur(a, 1. + amt*g*1.9);
  a *= vec3(1. + amt*.10*g, 1., 1. - amt*.12*g);
  a *= 1. - amt*.15*rg.b*hairVis(R);
  return a;
}

// colour response to today's sun and temperature
vec3 pigment(vec3 a, float sun, float temp){
  a = satur(a, 1. + .40*sun);
  float wm = clamp((temp - 4.)/14., 0., 1.);
  a *= mix(vec3(.985,.995,1.02), vec3(1.025,1.0,.965), wm);
  a *= vec3(1. + .05*sun, 1. + .01*sun, 1. - .05*sun);
  return a;
}

float vorEdge(vec2 x){                // distance to the nearest Voronoi cell boundary
  vec2 n = floor(x), f = fract(x), mg = vec2(0.), mr = vec2(0.);
  float md = 8.;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++){
    vec2 g = vec2(float(i), float(j));
    vec2 r = g + hash22(n + g) - f;
    float d = dot(r, r);
    if (d < md){ md = d; mr = r; mg = g; }
  }
  md = 8.;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++){
    vec2 g = mg + vec2(float(i), float(j));
    vec2 r = g + hash22(n + g) - f;
    vec2 dr = r - mr;
    if (dot(dr, dr) > 1e-5) md = min(md, dot(.5*(mr + r), normalize(dr)));
  }
  return md;
}

// Turing-like labyrinth: iso-lines of warped noise read as a reaction-diffusion coral pattern. Returns 0..1 ridges.
float turing(vec2 q, float sc, float seed){
  vec2 x = q*sc + seed*17.;
  x += .9*vec2(vnoise(x*.8 + 3.), vnoise(x*.8 + 11.));
  float n = vnoise(x)*.65 + vnoise(x*2.1 + 5.)*.35;
  float l = abs(fract(n*5.) - .5)*2.;
  return smoothstep(.15, .85, l);
}
// soft shoulder so bright pigment never clips to flat white
vec3 softclip(vec3 x){ vec3 t = max(x - .78, 0.); return min(x, vec3(.78)) + .22*tanh(t/.22); }

float rim(float rho, float at, float w){ return exp(-sq((rho - at)/w)); }


// ---------------------------------------------------------------- living micro-pattern (baked Gray-Scott atlas)
// uAtlas layer 0: RGBA = spots / labyrinth / coral / holes (1 = the feature); layer 1: R felt fibres, G felt mottle,
// B A two low-frequency warp fields. No loops, no noise: a warp read, one pattern read per height sample, one felt read.
const float AT_N = 256.;
vec2 mpWarp(vec2 q, int st, float seed){
  vec4 pb = uPB[st];
  vec2 c = q/(pb.x*AT_N)*.75 + vec2(seed*3.7, seed*1.9) + uTime*pb.y*vec2(.37,.29);
  return textureLod(uAtlas, vec3(c, 1.), 0.).ba - .5;
}
vec2 mpCoord(vec2 q, vec2 wv, int st, float seed){
  vec4 pb = uPB[st], pc = uPC[st];
  vec2 u = q/pb.x;
  u -= pc.xy*dot(u, pc.xy)*(pc.z/(1. + pc.z));            // wind draws the pattern out downwind
  float a = seed*TAU;
  u = mat2(cos(a), sin(a), -sin(a), cos(a))*u;
  return u + wv*26. + seed*131.;
}
// pattern ridge 0..1 (raised where the chemistry is): soft-thresholded with a width set by humidity
float mpRidge(vec2 u, vec4 rw, int st, float seed, float lod){
  vec4 pb = uPB[st];
  float f = dot(textureLod(uAtlas, vec3(u/AT_N, 0.), lod), rw);
  float th = .52 - pb.w - .045*sin(uTime*pb.z + seed*TAU + float(st));        // temperature fattens it, the colony breathes it
  float wd = mix(.085, .24, uPC[st].w);
  return smoothstep(th - wd, th + wd, f);
}
// felt: fibres (R) + mottle (G) at ~1 css px per texel
const float FELT_PX = .52;                 // css px per felt texel: ~one device pixel at 2x
vec2 mpFelt(vec2 q, float seed, float lodUnused){
  float lod = max(-log2(FELT_PX*uDpr), 0.);
  return textureLod(uAtlas, vec3(q/(FELT_PX*AT_N) + seed*7.3, 1.), lod).rg;
}
float mpMask(int m, float rho){
  if (m == 0) return smoothstep(.46, .68, rho)*(1. - smoothstep(.93, 1., rho));
  if (m == 1) return smoothstep(.12, .40, rho)*(1. - .5*smoothstep(.85, 1., rho));
  if (m == 2) return smoothstep(.10, .30, rho)*(1. - smoothstep(.90, 1., rho));
  if (m == 3) return smoothstep(.15, .40, rho);
  if (m == 4) return smoothstep(.07, .25, rho)*(1. - smoothstep(.90, 1., rho));
  return smoothstep(.20, .45, rho)*(1. - smoothstep(.80, .95, rho));
}
// relief height of the pattern in px (negative where the pattern is a pit, as in the pore regime)
float mpHeight(int m, float ridge, float sgn, float R){
  float a = m == 0 ? .0048 : (m == 1 ? .0040 : (m == 2 ? .0085 : (m == 3 ? .0130 : (m == 4 ? .0080 : .0075))));
  return R*a*ridge*sgn;
}
// (ridge * mask * strength, sign (+1 raised / -1 pit), pit weight for cavity shading)
vec3 gMp = vec3(0.); vec2 gFt = vec2(.5);   // set once per morphAt (not per morph: keeps the inlined code small)
vec2 gWv = vec2(0.);                 // warp is ~100 px wide: read once on the full evaluation, reused by the 1-px finite differences
vec3 mpEval(CP s, int m, int st, float seed, bool full){
  vec4 pe = uPE[st];
  float mk = mpMask(m, s.rho)*pe.x;
  if (mk < .004) return vec3(0., pe.z, 0.);
  vec4 rw = uPD[st];
  if (full) gWv = mpWarp(s.q, st, seed);
  float rr = mpRidge(mpCoord(s.q, gWv, st, seed), rw, st, seed, pe.y);
  return vec3(rr*mk, pe.z, mix(1. - rr, rr, rw.w));
}
float mpFelting(int m){ return m == 4 ? 1. : (m == 1 ? .55 : (m == 2 ? .45 : (m == 3 ? .12 : (m == 0 ? .0 : 0.)))); }

// ---------------------------------------------------------------- 0 Dublin: pearl dome, scalloped skirt
Sf m0(CP s, int st, float seed, vec4 w, vec4 w2, bool full){
  Sf o; float rho = s.rho, R = s.ro;
  vec4 rg = ringS(rho, st);
  float body = 1. - pow(clamp(rho, 0., 1.), 3.2);
  float edge = smoothstep(1.02, .90, rho);
  float dome = pow(max(1. - sq(rho/.50), 0.), 1.5);
  float skirt = smoothstep(.50, .95, rho);
  // a glossy central button sitting on the dome, with its own meniscus lip
  float bump = pow(max(1. - sq(rho/.175), 0.), .8);
  float bumpLip = rim(rho, .180, .020);
  // ruffled skirt: broad lobes + a finer frill that grows toward the margin, both wandering a little
  float wob = pn(s.th, 6., seed);
  float flute = sin(s.th*13. + 2.4*wob + seed*TAU);
  float frill = sin(s.th*31. + 5.*pn(s.th, 9., seed + 4.) + rho*9. + seed*9.)*smoothstep(.62, .98, rho);
  float hv = hairVis(R);
  vec3 mp = gMp;
  o.h = R*(.080*body*edge + .120*dome + .052*bump + .007*bumpLip + .016*rim(rho, .95, .035)
           + .010*rg.r*edge*(1. - dome) + .020*flute*skirt*edge + .011*frill*edge - .003*rg.b*hv)
      + mpHeight(0, mp.x, mp.y, R)*.8;
  o.h -= R*.006*flute*skirt*edge*mp.x;       // the pattern calms the frill rather than adding to it
  o.gloss = 1.0 + .55*dome + .6*bump; o.fuzz = 0.; o.thick = 1.; o.tr = smoothstep(.90, 1.0, rho)*.30;
  o.cav = rim(rho, .545, .06)*.16 + .08*skirt*(.5 - .5*flute) + .06*skirt*(.5 - .5*frill) + .14*bumpLip + mp.z*.12*mp.x;
  o.alb = vec3(0.);
  if (full){
    vec3 a = mix(mix(C_PEARL, C_BONE, .25), vec3(.90,.86,.78), dome*.85);
    a = mix(a, C_OAT*.98, skirt*.30);
    a = mix(a, vec3(.93,.89,.82), bump*.6);
    float sec = pn(s.th, 3., seed + 2.)*smoothstep(.2, .7, rho);      // sectoring: wedges of different pigment
    a *= 1. + .05*sec;
    a = mix(a, a*vec3(1.05,.96,.90), step(0., sec)*.7*smoothstep(.2,.7,rho));
    a = diary(a, rg, 1.15, R);
    a *= 1. - .09*rg.r*edge*(1. - dome);                                 // each week a faint growth line
    a = mix(a, a*vec3(.93,.90,.86), mp.x*mp.z*.40);                      // the pores read a little darker and warmer
    a = mix(a, a*vec3(1.03,1.02,.99), mp.x*(1. - mp.z)*.30);
    o.alb = a;
  }
  return o;
}

// ---------------------------------------------------------------- 1 Malin: blue-grey velvet, radial sectors
Sf m1(CP s, int st, float seed, vec4 w, vec4 w2, bool full){
  Sf o; float rho = s.rho, R = s.ro;
  vec4 rg = ringS(rho, st);
  const float N = 7.;
  float tw = s.th + .035*sin(rho*4. + seed*5.) + .05*(vnoise(vec2(rho*3., seed)) - .5);
  float u = (tw/TAU + .5)*N, id = floor(u), fu = fract(u);
  float hid = hash21(vec2(mod(id, N), seed));
  float wedge = smoothstep(0., .24, fu)*smoothstep(1., .76, fu);
  float rise = smoothstep(.10, .50, rho)*(1. - .55*smoothstep(.82, 1., rho));
  float dome = 1. - smoothstep(.0, 1.0, rho*rho);
  o.h = R*(.075*dome + .055*wedge*(.55 + .45*hid)*rise - .010*(1. - wedge)*rise
           + .055*exp(-sq(rho/.095)) + .020*rg.r*rise*wedge);
  float fib = vnoise(vec2(u*16., rho*22. + seed)) - .5;
  o.h += R*.0035*fib*rise;
  vec3 mp = gMp;
  o.h += mpHeight(1, mp.x, mp.y, R);
  o.gloss = .02; o.fuzz = 1.6; o.thick = wedge; o.tr = 0.;
  o.cav = (1. - wedge)*.32*smoothstep(.08, .4, rho) + mp.z*.10*mp.x;
  o.alb = vec3(0.);
  if (full){
    float frost = smoothstep(.74, 1.0, rho)*(.55 + .45*vnoise(vec2(u*30., rho*14.)));
    vec3 a = mix(C_VELVET*.82, C_VELMIST*.80, wedge*.65 + .1);
    a *= vec3(.93,1.0,1.07);
    a *= mix(vec3(.86,.95,1.06), vec3(1.10,1.05,.95), hid);          // wedge-to-wedge pigment (sectoring)
    a = mix(a, vec3(.84,.89,.89), frost*.80);
    a = mix(a, C_VELMIST*1.05, exp(-sq(rho/.10))*.75);               // pale tuft in the heart
    float fibr = vnoise(vec2(u*38., rho*60. + seed*9.))*.55 + vnoise(s.q*1.3)*.45;
    a *= .84 + .32*fibr;
    a = mix(a, vec3(.78,.86,.90), .22*smoothstep(.5,1.,fibr)*(.4 + .6*wedge));   // frosted hair tips
    vec2 ft = gFt;
    a *= .90 + .20*ft.y;                                              // mottled felt: dense and sparse hair
    a = mix(a, vec3(.80,.87,.90), .16*smoothstep(.62, 1., ft.x)*smoothstep(.15, .6, rho));
    a *= 1. - .10*mp.x*mp.z;
    a = diary(a, rg, .85, R);
    a = mix(a, vec3(.88,.92,.92), rg.b*hairVis(R)*.22*smoothstep(.2, .9, rho));   // frosted day lines
    o.alb = a;
  }
  return o;
}

// ---------------------------------------------------------------- 2 Shannon: zonate Liesegang bands
Sf m2(CP s, int st, float seed, vec4 w, vec4 w2, bool full){
  Sf o; float rho = s.rho, R = s.ro;
  vec4 rg = ringS(rho, st);
  float plateau = 1. - smoothstep(.86, 1.02, rho);
  float cen = smoothstep(.03, .22, rho);
  float wob = .5 + .5*vnoise(vec2(s.th*1.5 + 4., rho*3.));                 // bands are not perfect machines
  o.h = R*(.034*plateau + .040*rg.r*plateau*cen*(.75 + .25*wob) + .030*exp(-sq(rho/.10))
           + .010*rim(rho, .965, .03)) - R*.004*rg.b*hairVis(R);
  vec3 mp = gMp;
  o.h += mpHeight(2, mp.x, mp.y, R);
  o.gloss = .05; o.fuzz = .9; o.thick = rg.r; o.tr = 0.;
  o.cav = smoothstep(.80, 1., rg.r)*.30*cen + mp.z*.14*mp.x;
  o.alb = vec3(0.);
  if (full){
    float wk = rg.r;
    vec3 a = mix(C_BONE*1.04, C_TAN*.98, smoothstep(.05, .95, wk));
    a = mix(a, C_TAN*.52, smoothstep(.80, 1.0, wk)*.70);             // the dark shoulder before each drop
    a = mix(a, C_TAN*.50, exp(-sq(rho/.10))*.8);                     // dark button
    a = diary(a, rg, 1.25, R);
    a *= .96 + .06*vnoise(vec2(s.th*9. + seed, rho*40.));
    vec2 ft = gFt;
    a *= .92 + .16*ft.y;
    a = mix(a, a*vec3(.86,.84,.78), mp.x*mp.z*.55);                    // dark conidial specks in the valleys of each band
    a = mix(a, a*vec3(1.05,1.04,1.0), mp.x*(1. - mp.z)*.35);
    o.alb = a;
  }
  return o;
}

// ---------------------------------------------------------------- 3 Valentia: cerebriform ruffle
Sf m3(CP s, int st, float seed, vec4 w, vec4 w2, bool full){
  Sf o; float rho = s.rho, R = s.ro;
  vec4 rg = ringS(rho, st);
  float hum = w.z, depth = mix(.38, 1., hum);                         // humidity -> fold depth
  vec2 cs = vec2(cos(s.th), sin(s.th));
  vec2 base = cs*(1.15 + rho*1.55) + vec2(seed*11., seed*5.);
  vec2 wq = base + 1.15*(vec2(vnoise(base*1.35 + 3.), vnoise(base*1.35 + 9.)) - .5);
  float n = vnoise(wq*1.45)*.84 + vnoise(wq*2.9 + 5.)*.16;
  float ridge = 1. - abs(2.*n - 1.);
  ridge = smoothstep(.0, 1., ridge);
  ridge = pow(ridge, mix(.9, 1.7, hum));
  float swirl = .5 + .5*sin(5.*s.th - rho*15. + seed*TAU + 2.*vnoise(cs*2. + rho*3.));
  float inner = smoothstep(.10, .45, rho);
  float f = mix(swirl, ridge, inner);
  float grow = .30 + .70*smoothstep(.05, .80, rho);
  float droop = 1. - .45*smoothstep(.90, 1.0, rho);
  vec3 mp = gMp;
  o.h = R*(.070*(1. - smoothstep(.2, 1., rho)) + depth*.20*f*grow*droop
           + .020*rg.r*smoothstep(.1, .9, rho)) - R*.003*rg.b*hairVis(R)
      + mpHeight(3, mp.x, mp.y, R)*(.45 + .55*f);
  o.gloss = .05 + .10*hum; o.fuzz = .45; o.thick = f; o.tr = smoothstep(.97, 1., rho)*.15;
  o.cav = sq(1. - f)*.55*depth*smoothstep(.06, .40, rho) + mp.z*.08*mp.x;
  o.alb = vec3(0.);
  if (full){
    vec3 a = mix(mix(C_RUFFLE, C_BONE, .55)*.97, vec3(.93,.915,.87), smoothstep(.2, .95, f));
    a = mix(a, mix(C_RUFFLE, C_BONE, .4)*.93, .3*(1. - f));
    a = diary(a, rg, .55, R);
    a *= 1. - .10*mp.x*mp.z*(.4 + .6*f);
    a = mix(a, a*vec3(1.04,1.03,.99), mp.x*(1. - mp.z)*.28);
    o.alb = a;
  }
  return o;
}

// ---------------------------------------------------------------- 4 Cork: sage ribbed rosette
Sf m4(CP s, int st, float seed, vec4 w, vec4 w2, bool full){
  Sf o; float rho = s.rho, R = s.ro;
  vec4 rg = ringS(rho, st);
  const float N = 11.;
  float tw = s.th + .06*sin(rho*7. + seed*3.) + .05*(vnoise(vec2(rho*4., seed)) - .5);
  float u = (tw/TAU + .5)*N, id = floor(u), fu = fract(u);
  float hid = hash21(vec2(mod(id, N), seed + 4.));
  // flat-topped wedges with creased valleys, not round pumpkin ribs
  float rib = pow(sin(PI*fu), .34);
  float ribEnv = smoothstep(.06, .34, rho)*(1. - .30*smoothstep(.88, 1., rho));
  float crown = mix(1., rib, ribEnv);
  float body = 1. - smoothstep(.5, 1.02, rho);
  vec3 mp = gMp;
  vec2 ft = gFt;
  float fk = mix(.4, 1., clamp(uDpr - 1., 0., 1.));      // felt strength: calm at 1x, full at 2x
  o.h = R*(.052*body + .074*crown*ribEnv*(.65 + .35*hid) + .020*rg.r*ribEnv*crown
           - .026*exp(-sq(rho/.09)) + .010*rim(rho, .96, .03)) - R*.004*rg.b*hairVis(R)
      + mpHeight(4, mp.x, mp.y, R) + ((ft.x - .5)*.75 + (ft.y - .5)*.30)*fk;       // felt: fibres + tufts
  o.gloss = .02; o.fuzz = 1.5; o.thick = crown; o.tr = 0.;
  o.cav = (1. - crown)*.62*ribEnv + mp.z*.10*mp.x;
  o.alb = vec3(0.);
  if (full){
    vec3 a = mix(C_SAGED*.80, C_SAGE*1.02, crown);
    a *= mix(vec3(.95,1.02,.98), vec3(1.04,1.0,.92), hid);
    float frost = smoothstep(.80, 1.0, rho)*(.5 + .5*vnoise(vec2(u*26., rho*12.)));
    a = mix(a, vec3(.80,.85,.80), frost*.65);
    a = mix(a, C_SAGED*.62, exp(-sq(rho/.10))*.5);
    // felt: dense and sparse tufts of velvet, pale hair tips catching the light
    a *= 1. + fk*(-.10 + .16*ft.y + .10*(ft.x - .5));
    a = mix(a, vec3(.80,.86,.81), smoothstep(.55, .95, ft.x)*.36*fk*(.35 + .65*smoothstep(.2, .8, rho)));
    a = mix(a, a*vec3(.86,.90,.84), mp.x*mp.z*.5);
    a = mix(a, a*vec3(1.05,1.05,1.0), mp.x*(1. - mp.z)*.35);
    // phyllotaxis heart: florets on a Vogel spiral (golden angle), a tiny sunflower of pigment
    if (rho < .16){
      float rr = s.d/(R*.0165);
      float kf = floor(rr*rr + .5), best = 1e3;
      for (int j = -1; j <= 1; j++){
        float kk = max(kf + float(j), 0.);
        vec2 c = sqrt(kk)*vec2(cos(kk*GA), sin(kk*GA));
        best = min(best, length(vec2(cos(s.th), sin(s.th))*rr - c));
      }
      a = mix(a, C_SAGE*1.1, (1. - smoothstep(.25, .62, best))*(1. - smoothstep(.10, .16, rho))*.55);
    }
    a = diary(a, rg, .9, R);
    o.alb = a;
  }
  return o;
}

// ---------------------------------------------------------------- 5 Belmullet: amber honey drop
Sf m5(CP s, int st, float seed, vec4 w, vec4 w2, bool full){
  Sf o; float rho = s.rho, R = s.ro;
  vec4 rg = ringS(rho, st);
  float th = pow(clamp(1. - pow(clamp(rho, 0., 1.), 2.6), 0., 1.), .62);
  // exudate beads: small lenses of liquid sitting on the surface
  vec2 g = s.q/(R*.17) + seed*9.; vec2 id = floor(g), f = fract(g);
  float bd = 0.;
  if (hash21(id + 3.) > .70){
    vec2 c = .30 + .40*hash22(id + 7.); float rr = .16 + .12*hash21(id + 11.);
    float r2 = dot((f - c)/rr, (f - c)/rr);
    bd = sqrt(max(1. - r2, 0.))*smoothstep(.30, .70, rho)*(1. - smoothstep(.78, .95, rho));
  }
  float hv = hairVis(R);
  vec3 mp = gMp;
  o.h = R*(.108*th + .014*rg.r*th + .020*bd*(.5 + .5*hash21(id + 5.))) - R*.003*rg.b*hv*th + mpHeight(5, mp.x, mp.y, R)*th;
  o.gloss = 1.; o.fuzz = 0.; o.cav = 0.; o.tr = 0.;
  o.thick = clamp(th*(1. + .30*(rg.g - .30) + .14*rg.r - .22*rg.b*hv) + .35*bd, 0., 1.4);
  o.alb = C_AMBER;
  return o;
}

Sf morphAt(int m, CP s, int st, float seed, vec4 w, vec4 w2, bool full){
  gMp = mpEval(s, m, st, seed, full);
  gFt = (m == 0 || m == 5) ? vec2(.5) : mpFelt(s.q, seed, 0.);
  if (m == 0) return m0(s, st, seed, w, w2, full);
  if (m == 1) return m1(s, st, seed, w, w2, full);
  if (m == 2) return m2(s, st, seed, w, w2, full);
  if (m == 3) return m3(s, st, seed, w, w2, full);
  if (m == 4) return m4(s, st, seed, w, w2, full);
  return m5(s, st, seed, w, w2, full);
}
`;
