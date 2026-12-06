// Flora shaders: one instanced quad per plant / fungus, painted procedurally in the fragment shader.
// Everything is seen from above, like the colonies. Each organism is a small height field + albedo; it is
// lit with the same raking-light formulas as gl/shaders/field-frag.js so it sits in the same light.
//
// Local coordinates `p` are in units of the organism's radius R (CSS px), screen-aligned, y down. Each painter
// rotates into the plant's own frame (q = gRot * p) for petals and leaves, but light always comes from screen space.
//
// Per-instance state (all 0..1, eased on the CPU from real weather, see life/flora.js):
//   gG growth / emergence   gW wetness (hydration)   gO open (flowers, earthstar rays)
//   gB bloom / sporophytes  gF aux (glow, lichen sun-exposure, cup fill, egg height)   gP puff / splash age
//
// Kinds: 0 moss  1 lichen  2 snowdrop  3 celandine  4 daisy  5 mycena  6 earthstar  7 bird's-nest cup  8 cup egg

import { FLORA, rgb01 } from '../../palette.js';

const c = (n, hex) => `const vec3 ${n} = vec3(${rgb01(hex).map(x => x.toFixed(4)).join(',')});`;
const PAL = [
  c('F_MOSS', FLORA.moss), c('F_MOSSD', FLORA.mossDeep), c('F_MOSSL', FLORA.mossLit), c('F_MOSSDRY', FLORA.mossDry),
  c('F_LGREY', FLORA.lichenGrey), c('F_LWET', FLORA.lichenWet), c('F_USNIC', FLORA.usnic), c('F_LORANGE', FLORA.lichenOrange),
  c('F_LEAF', FLORA.leaf), c('F_LEAFS', FLORA.leafSilver),
  c('F_CEL', FLORA.celandine), c('F_CELD', FLORA.celandineDeep), c('F_CELB', FLORA.celandineBack),
  c('F_DAISY', FLORA.daisy), c('F_DTIP', FLORA.daisyTip), c('F_DEYE', FLORA.daisyEye),
  c('F_SNOW', FLORA.snowdrop), c('F_SNOWG', FLORA.snowGreen), c('F_SNOWL', FLORA.snowLeaf),
  c('F_MYC', FLORA.mycena), c('F_MYCD', FLORA.mycenaDeep), c('F_FOX', FLORA.foxfire),
  c('F_SETA', FLORA.seta), c('F_CAPS', FLORA.capsule),
  c('F_STAR', FLORA.star), c('F_STARIN', FLORA.starIn), c('F_SAC', FLORA.sac),
  c('F_NEST', FLORA.nest), c('F_EGG', FLORA.egg), c('F_TUN', FLORA.tunica),
].join('\n');

export const VS = `#version 300 es
precision highp float;
layout(location=0) in vec4 aA;   // x, y (css px), R (css px), rotation
layout(location=1) in vec4 aB;   // kind, seed, alpha, cloud
layout(location=2) in vec4 aC;   // growth, wet, open, bloom
layout(location=3) in vec4 aD;   // sun, aux, puff age, 0
layout(location=4) in vec4 aE;   // wind x, wind y (blow-to, y down, 0..1), dew, luminous
uniform vec2 uView;
out vec2 vP;
flat out vec4 vA; flat out vec4 vB; flat out vec4 vC; flat out vec4 vD; flat out vec4 vE;
void main(){
  vec2 corner = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1)) * 2.0 - 1.0;
  vA = aA; vB = aB; vC = aC; vD = aD; vE = aE;
  if (aA.z < 0.5 || aB.z < 0.002) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vP = vec2(0.0); return; }
  float ext = aB.x > 7.5 ? 3.4 : 1.9;                 // half-size of the quad in R units (shadow + sporophytes + puffs)
  vec2 sp = aA.xy + corner * ext * aA.z;
  vP = corner * ext;
  gl_Position = vec4(sp.x / uView.x * 2.0 - 1.0, 1.0 - sp.y / uView.y * 2.0, 0.0, 1.0);
}`;

export const FS = `#version 300 es
precision highp float;
in vec2 vP;
flat in vec4 vA; flat in vec4 vB; flat in vec4 vC; flat in vec4 vD; flat in vec4 vE;
uniform vec3  uLight;        // toward the light, screen space, x right, y UP, z out (model.lightVector)
uniform vec2  uShadow;       // direction the shadows fall (screen, y down), length <= 1.2
uniform vec2  uView;
uniform vec4  uPtr;          // the borrowed-sun lamp: x, y, strength, radius (css px)
uniform float uDpr, uTime, uDay, uDusk;
out vec4 oCol;

const float PI = 3.14159265, TAU = 6.2831853, GA = 2.39996323;
${PAL}

float sq(float x){ return x*x; }
float sat1(float x){ return clamp(x, 0., 1.); }
float hash21(vec2 p){ vec3 p3 = fract(vec3(p.xyx)*.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y)*p3.z); }
vec2  hash22(vec2 p){ vec3 p3 = fract(vec3(p.xyx)*vec3(.1031,.1030,.0973)); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.xx + p3.yz)*p3.zy); }
float vnoise(vec2 x){
  vec2 i = floor(x), f = fract(x); vec2 u = f*f*(3. - 2.*f);
  return mix(mix(hash21(i), hash21(i + vec2(1,0)), u.x), mix(hash21(i + vec2(0,1)), hash21(i + vec2(1,1)), u.x), u.y);
}
float pn(float th, float n, float s){            // periodic noise on the circle, -1..1
  float x = (th/TAU + .5)*n, i = floor(x), f = fract(x); f = f*f*(3. - 2.*f);
  return mix(hash21(vec2(mod(i, n), s)), hash21(vec2(mod(i + 1., n), s)), f)*2. - 1.;
}
float sdSeg(vec2 p, vec2 a, vec2 b){ vec2 pa = p - a, ba = b - a; float h = clamp(dot(pa, ba)/dot(ba, ba), 0., 1.); return length(pa - ba*h); }
float sdEll(vec2 p, vec2 c, vec2 r){ p -= c; float k0 = length(p/r), k1 = length(p/(r*r)); return k1 < 1e-5 ? -min(r.x, r.y) : k0*(k0 - 1.)/k1; }
float vorEdge(vec2 x){                           // distance to the nearest Voronoi cell boundary
  vec2 n = floor(x), f = fract(x), mg = vec2(0.), mr = vec2(0.); float md = 8.;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++){
    vec2 g = vec2(float(i), float(j)); vec2 r = g + hash22(n + g) - f; float d = dot(r, r);
    if (d < md){ md = d; mr = r; mg = g; }
  }
  md = 8.;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++){
    vec2 g = mg + vec2(float(i), float(j)); vec2 r = g + hash22(n + g) - f; vec2 dr = r - mr;
    if (dot(dr, dr) > 1e-5) md = min(md, dot(.5*(mr + r), normalize(dr)));
  }
  return md;
}
// a pointed leaf from the origin along angle 'ang': signed distance (<0 inside)
float lensD(vec2 p, float ang, float len, float wd){
  vec2 d = vec2(cos(ang), sin(ang));
  float t = dot(p, d)/len, s = dot(p, vec2(-d.y, d.x));
  float prof = wd*pow(max(sin(PI*clamp(t, 0., 1.)), 0.), .8);
  return max(abs(s) - prof, max(-t, t - 1.)*len*.8);
}
// a kidney / heart leaf: circle of radius rl centred rc along 'ang', with a notch where the stalk joins
float heartD(vec2 p, float ang, float rc, float rl){
  vec2 d = vec2(cos(ang), sin(ang));
  return max(length(p - d*rc) - rl, -(length(p - d*(rc - rl*1.05)) - rl*.42));
}

// ---------------------------------------------------------------- state + light (same model as the field)
float gG, gW, gO, gB, gF, gP, gSun, gDew, gCloud, gSeed, gLum, gPx;
float gDay, gDusk, gGain, gKeyI;
vec2  gWind;
mat2  gRot;
vec3  gL, gIllum, gKey, gSky;

struct Sf { float a; float h; vec3 alb; float gloss; float emit; float halo; float dust; };
Sf nul(){ Sf o; o.a = 0.; o.h = 0.; o.alb = vec3(0.); o.gloss = 0.; o.emit = 0.; o.halo = 0.; o.dust = 0.; return o; }
float aa(float d){ return 1. - smoothstep(-gPx, gPx, d); }

vec3 shadeTint(float rel){
  vec3 t = mix(vec3(.95,.975,1.02), vec3(1.02,1.0,.975), smoothstep(-.35, .35, rel));
  return mix(vec3(1.), t, (.35 + .65*gDay)*(1. - gCloud*.45));
}
vec3 softclip(vec3 x){ vec3 t = max(x - .78, 0.); return min(x, vec3(.78)) + .22*tanh(t/.22); }
vec3 dewBeads(vec3 a, vec2 q, float amt){          // night dew and mist: tiny bright beads on the leaf surface
  if (amt < .02) return a;
  vec2 c = q*11. + gSeed*17., id = floor(c), f = fract(c);
  float on = step(.84, hash21(id + 3.));
  float b = on*(1. - smoothstep(.06, .17, length(f - (.3 + .4*hash22(id + 9.)))));
  return mix(a, vec3(.86,.92,.90), b*.55*amt);
}

// ---------------------------------------------------------------- 0 MOSS: a cushion of rosette tufts
// wet: plump, saturated, leaves flat and open. dry: the cushion contracts, leaves curl and twist, ochre-grey.
Sf pMoss(vec2 p, bool full){
  Sf o = nul(); vec2 q = gRot*p;
  float g = gG, w = gW;
  float rr = (.40 + .60*g)*mix(.74, 1., w)*(1. + .012*sin(uTime*.4 + gSeed*6.3));
  float rq = length(q), th = atan(q.y, q.x);
  float edge = 1. + .14*pn(th, 5., gSeed*9.) + .07*pn(th, 11., gSeed*9. + 3.) + .035*pn(th, 23., gSeed*9. + 7.);
  float R2 = rr*edge, rad = rq/max(R2, 1e-3);
  float cov = aa(rq - R2)*smoothstep(0., .10, g);
  vec2 cc = q*6.5 + gSeed*41., id = floor(cc), f = fract(cc), mr = vec2(0.);
  float md = 9., mh = 0.;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++){
    vec2 gg = vec2(float(i), float(j)); vec2 r = gg + hash22(id + gg) - f; float d = dot(r, r);
    if (d < md){ md = d; mr = r; mh = hash21(id + gg + 7.3); }
  }
  float d1 = sqrt(md), tuft = 1. - smoothstep(0., .65, d1);
  float dome = 1. - smoothstep(0., 1., rad*rad);
  o.a = cov;
  o.h = .15*dome*(.45 + .55*tuft)*mix(.78, 1., w) + .015*tuft*cov;
  // sporophytes: thin brown stalks with capsules, leaning downwind (seen from above they are short lines)
  float spA = 0., spH = 0.; vec3 spC = F_SETA;
  if (gB > .03){
    vec2 wq = gRot*gWind; float wl = length(wq);
    for (int k = 0; k < 3; k++){
      float fk = float(k);
      float on = smoothstep(fk*.25, fk*.25 + .18, gB);
      vec2 b = (hash22(vec2(fk + 1., gSeed*13.)) - .5)*1.1*rr;
      float len = (.15 + .12*hash21(vec2(fk, gSeed*5.)))*(.55 + .45*w)*smoothstep(.2, .9, g);
      vec2 rd = normalize(hash22(vec2(fk, gSeed*3. + 5.))*2. - 1. + 1e-3);
      vec2 dir = normalize(mix(rd, wq/max(wl, 1e-3), .55*clamp(wl, 0., 1.)) + 1e-3);
      vec2 tip = b + dir*len;
      float ds = sdSeg(q, b, tip) - .014;
      vec2 rel = q - tip; vec2 u = vec2(dot(rel, dir), dot(rel, vec2(-dir.y, dir.x)));
      float dc = sdEll(u, vec2(.04, 0.), vec2(.072, .044));
      float cs = aa(ds)*on, ck = aa(dc)*on;
      float both = max(cs, ck);
      spC = mix(spC, mix(F_SETA, F_CAPS, ck), both);
      spH = max(spH, both*(.10 + .10*ck + .05*sat1(dot(q - b, dir)/max(len, 1e-3))));
      spA = max(spA, both);
    }
  }
  o.h = max(o.h, spH); o.a = max(o.a, spA);
  if (full){
    float tth = atan(-mr.y, -mr.x), N = 6. + floor(mh*4.), curl = 1. - w;
    float sp = .5 + .5*cos(N*tth + curl*11.*d1 + mh*6.);
    sp = pow(sp, mix(.8, 2.4, curl));
    vec3 wetC = mix(F_MOSSD, F_MOSS, .35 + .65*tuft);
    wetC = mix(wetC, F_MOSSL, sp*(1. - smoothstep(0., .6, d1))*(.20 + .55*gSun));        // sunlit leaf tips
    vec3 dryC = F_MOSSDRY*1.12*(.90 + .20*sp)*(.92 + .14*tuft);
    vec3 a = mix(dryC, wetC, smoothstep(.15, .75, w));
    a *= .90 + .14*sp*(.4 + .6*curl);
    a *= .80 + .20*smoothstep(1.05, .55, rad);
    a = dewBeads(a, q, gDew*(.4 + .6*w));
    o.alb = mix(a, spC, spA);
    o.gloss = .04 + .30*w*w;
  }
  return o;
}

// ---------------------------------------------------------------- 1 LICHEN: lobed rosette
// wet: the cortex goes transparent, so it swells and turns green and glossy. dry: grey, matte, cracked.
// sun-exposed lichen takes on usnic yellow / orange (gF = how much sun it has had).
Sf pLichen(vec2 p, bool full){
  Sf o = nul(); vec2 q = gRot*p;
  float g = gG, w = gW, th = atan(q.y, q.x), rq = length(q);
  float N = 7. + floor(gSeed*6.);
  float lobe = pow(abs(sin(th*N*.5 + gSeed*6.)), .55);
  float rr = (.46 + .54*g)*mix(.95, 1.02, w);
  float m = rr*(.84 + .16*lobe + .05*pn(th, 6., gSeed*7.));
  float rad = rq/max(m, 1e-3);
  o.a = aa(rq - m)*smoothstep(0., .1, g);
  float rim = exp(-sq((rad - .94)/.10));
  vec2 gc = q*5.5 + gSeed*23., gid = floor(gc), gf = fract(gc);
  float apOn = step(.66, hash21(gid + 3.))*(1. - smoothstep(.55, .70, rad));
  vec2 apC = .30 + .40*hash22(gid + 5.);
  float apD = length(gf - apC);
  float ap = apOn*(1. - smoothstep(.10, .16, apD));
  o.h = .05*smoothstep(1.02, .72, rad)*o.a + .035*rim + .04*ap*o.a;
  if (full){
    float typ = hash21(vec2(gSeed*91., 3.));
    float bands = .5 + .5*cos(rad*TAU*3. + 1.7*vnoise(q*7. + gSeed*5.));
    vec3 foli = mix(F_LGREY*(.90 + .12*bands), F_LWET*(.95 + .10*bands), smoothstep(.1, .7, w));
    foli = mix(foli, F_USNIC*.9, .38*gF*(1. - w*.5));
    vec3 crust = mix(F_USNIC, F_LORANGE, hash21(vec2(gSeed*57., 9.)))*(.75 + .25*bands);
    crust = mix(F_LGREY*.95, crust, .30 + .70*gF)*mix(.92, 1.10, w);
    vec3 a = mix(foli, crust, step(.58, typ));
    float ed = vorEdge(q*8. + gSeed*13.);
    float crack = (1. - smoothstep(.03, .12, ed))*smoothstep(.95, .30, rad);
    a *= 1. - .34*crack*mix(1., .40, w);
    a = mix(a, a*1.18 + .02, rim*.5);
    vec3 apC2 = mix(vec3(.27,.20,.14), F_LORANGE*.9, step(.58, typ));
    a = mix(a, apC2*(.85 + .3*(1. - smoothstep(.0, .10, apD))), ap*.9);
    o.alb = dewBeads(a, q, gDew*.5*w);
    o.gloss = .02 + .26*w*w;
  }
  return o;
}

// ---------------------------------------------------------------- 2 SNOWDROP: two grey-green leaves, one nodding bell
Sf pSnow(vec2 p, bool full){
  Sf o = nul(); vec2 q = gRot*p*.80 + vec2(.36, -.02);
  float g = gG, b = smoothstep(.04, .6, gB);
  float L1 = (.30 + .70*g)*.98, L2 = L1*.86;
  float d1 = lensD(q, .55, L1, .078), d2 = lensD(q, -.42, L2, .07);
  float cl = max(aa(d1), aa(d2))*smoothstep(0., .1, g);
  vec2 hd = vec2(cos(.08), sin(.08));
  vec2 hp = hd*(.10 + .30*b);
  float ped = aa(sdSeg(q, vec2(0.), hp) - .018)*b;
  float hr = .19 + .07*gO;
  vec2 rl = q - hp;
  vec2 ru = vec2(dot(rl, hd), dot(rl, vec2(-hd.y, hd.x)));
  float closed = sdEll(ru, vec2(.07, 0.), vec2(hr*1.15, hr*.78));
  float tp = 1e3;
  for (int k = 0; k < 3; k++){
    float a0 = .08 + float(k)*TAU/3. + .5;
    tp = min(tp, lensD(rl, a0, mix(.14, .31, gO), mix(.070, .105, gO)));
  }
  float dh = mix(closed, min(tp, length(rl) - .06), smoothstep(.15, .7, gO));
  float fl = aa(dh)*b;
  o.a = max(cl, max(ped, fl));
  float isFl = step(.001, fl);
  o.h = max(.06*cl, max(.10*ped, fl*(.16 + .07*(1. - smoothstep(0., .3, length(rl))))));
  if (full){
    float mid = 1. - smoothstep(0., .022, abs(dot(q, vec2(-sin(.55), cos(.55)))));
    vec3 lc = mix(F_SNOWL, F_LEAFS, .35 + .25*mid)*(.92 + .10*vnoise(q*9. + gSeed*7.));
    vec3 hc = mix(F_SNOW, F_SNOWG, smoothstep(.14, .02, length(rl))*.6 + (1. - gO)*.12*smoothstep(.1, .3, length(rl)));
    vec3 a = lc; a = mix(a, F_SNOWG, ped*.8); a = mix(a, hc, isFl);
    o.alb = dewBeads(a, q, gDew*.35);
    o.gloss = .08 + .35*isFl;
  }
  return o;
}

// ---------------------------------------------------------------- 3 CELANDINE: heart leaves, glossy star flower
Sf pCel(vec2 p, bool full){
  Sf o = nul(); vec2 q = gRot*p;
  float g = gG, b = smoothstep(.04, .6, gB);
  float rl = .13 + .17*g, rc = .12 + .22*g;
  float dl = 1e3; float lid = 0.;
  for (int k = 0; k < 3; k++){
    float an = float(k)*TAU/3. + .4;
    float d = heartD(q, an, rc, rl);
    if (d < dl){ dl = d; lid = float(k); }
  }
  float cl = aa(dl)*smoothstep(0., .1, g);
  vec2 ls = gRot*normalize(uLight.xy*vec2(1., -1.) + 1e-3);              // toward the sun, in the plant's frame
  vec2 hc = vec2(.02, .01) + ls*.05*gO*gSun;
  vec2 r = q - hc; float rq = length(r), th = atan(r.y, r.x);
  float open = smoothstep(.1, .8, gO);
  float Lo = mix(.19, .50, open)*smoothstep(0., .5, b);
  float pet = .5 + .5*cos(9.*th + gSeed*6.);
  float Lp = Lo*(.62 + .38*pow(pet, .6));
  float fl = aa(rq - Lp)*step(.02, b);
  o.a = max(cl, fl);
  float cup = (1. - smoothstep(0., Lp, rq));
  o.h = max(.05*cl, fl*(.10 + .06*cup*(1. - open) + .04*open*smoothstep(.0, .5, rq/max(Lp, 1e-3))));
  if (full){
    float mott = smoothstep(.45, .72, vnoise(q*14. + gSeed*11. + lid*3.));
    vec3 lcol = mix(F_LEAF, F_LEAFS, .50*mott)*(.9 + .2*vnoise(q*5.));
    vec3 petC = mix(F_CELB, F_CEL, smoothstep(.15, .7, gO));
    petC = mix(petC, F_CELD, (1. - smoothstep(.0, .55, rq/max(Lp, 1e-3)))*.55*open);
    petC *= .92 + .12*pn(th, 9., gSeed + 3.)*0. + .10*pet;
    float st = open*smoothstep(.72, 1., .5 + .5*cos(th*14.))*(1. - smoothstep(.10, .14, abs(rq - .12)));
    petC = mix(petC, F_CELD*.8, st*.7);
    o.alb = mix(lcol, petC, fl);
    o.gloss = .10 + .75*fl*open;
  }
  return o;
}

// ---------------------------------------------------------------- 4 DAISY: leaf rosette, a head that opens to the sun
Sf pDaisy(vec2 p, bool full){
  Sf o = nul(); vec2 q = gRot*p;
  float g = gG, b = smoothstep(.04, .6, gB);
  float dl = 1e3;
  for (int k = 0; k < 6; k++) dl = min(dl, lensD(q, float(k)*TAU/6. + .3, (.34 + .62*g), .12));
  float cl = aa(dl)*smoothstep(0., .1, g);
  vec2 ls = gRot*normalize(uLight.xy*vec2(1., -1.) + 1e-3);
  vec2 hc = ls*.07*gO*gSun;                                           // the head tilts toward the sun
  vec2 r = q - hc; float rq = length(r), th = atan(r.y, r.x);
  float Lo = mix(.20, .52, gO)*smoothstep(0., .5, b);
  float ray = .5 + .5*cos(26.*th + gSeed*6.);
  float Lr = Lo*(.70 + .30*pow(ray, .45));
  float fl = aa(rq - Lr)*step(.02, b);
  o.a = max(cl, fl);
  o.h = max(.05*cl, fl*(mix(.24*(1. - smoothstep(0., .30, rq)) + .06, .08 + .05*(1. - smoothstep(.0, .22, rq)), gO)));
  if (full){
    vec3 lcol = F_LEAF*1.18*(.88 + .22*vnoise(q*11. + gSeed*5.));
    float rr = rq/max(Lr, 1e-3);
    vec3 pc = F_DAISY;
    float tipPink = (1. - smoothstep(.25, .9, gO))*smoothstep(.55, 1., rr) + .10*smoothstep(.85, 1., rr)*gO*(1. - gO + .2);
    pc = mix(pc, F_DTIP, sat1(tipPink)*.9);
    pc *= .92 + .10*ray;
    float discR = mix(.075, .165, gO);
    float dsk = (1. - smoothstep(discR - .012, discR + .012, rq))*smoothstep(.3, .75, gO);
    vec3 eye = F_DEYE*(.85 + .25*vnoise(r*40.));
    pc = mix(pc, eye, dsk);
    o.alb = mix(lcol, pc, fl);
    o.gloss = .06 + .22*fl;
  }
  return o;
}

// ---------------------------------------------------------------- 5 MYCENA: a cluster of striate bell caps; they glow at night
Sf pMyc(vec2 p, bool full){
  Sf o = nul(); vec2 q = gRot*p;
  float g = gG;
  float sdMin = 1e3; vec3 col = F_MYC; float glowRim = 0., glowBody = 0.;
  for (int k = 0; k < 3; k++){
    float fk = float(k);
    float an = fk*2.1 + gSeed*6.28;
    vec2 base = k == 0 ? vec2(0.) : vec2(cos(an), sin(an))*(.34 + .14*hash21(vec2(fk, gSeed*3.)));
    float cr = (.40 - .075*fk)*(.12 + .88*smoothstep(0., 1., clamp(g*1.25 - fk*.12, 0., 1.)));
    vec2 tilt = vec2(cos(an + 1.6), sin(an + 1.6))*.09*g;
    vec2 cp = base + tilt;
    vec2 r = q - cp; float rq = length(r), rad = rq/max(cr, 1e-3);
    float sdc = rq - cr;
    float st = aa(sdSeg(q, base, cp) - .022)*step(.05, g);
    float ck = aa(sdc)*step(.04, g);
    float hk = .30*g*pow(max(1. - rad*rad, 0.), .6);
    float k2 = max(ck, st*.8);
    if (full && k2 > 0.){
      float th = atan(r.y, r.x);
      float stri = 1. - .22*pow(abs(cos(th*16. + fk*2.)), 3.)*smoothstep(.2, .95, rad);
      vec3 cc = mix(F_MYCD, F_MYC, smoothstep(.0, .55, rad))*stri;
      cc = mix(F_MYC*1.08, cc, ck);
      col = mix(col, cc, k2);
    }
    o.h = max(o.h, max(hk*ck, st*.10));
    o.a = max(o.a, k2);
    sdMin = min(sdMin, sdc);
    glowRim = max(glowRim, ck*exp(-sq((rad - .88)/.14)));
    glowBody = max(glowBody, ck*(1. - rad)*.55);
  }
  if (full){
    o.alb = col; o.gloss = .08;
    float lum = gLum*smoothstep(.1, .8, g);
    o.emit = lum*(glowRim*.50 + glowBody*.50 + o.a*.24)*(.92 + .08*sin(uTime*.5 + gSeed*20.));
    o.halo = lum*exp(-max(sdMin, 0.)/.50)*.22*smoothstep(.05, .30, g)*(1. - smoothstep(1.0, 1.7, length(p)));
  }
  return o;
}

// ---------------------------------------------------------------- 6 EARTHSTAR: a puffball in a star of rays
// the rays are hygroscopic: they open and lay flat when wet, and fold back over the spore sac when dry.
Sf pStar(vec2 p, bool full){
  Sf o = nul(); vec2 q = gRot*p;
  float g = gG, op = gO;
  float N = 6. + floor(gSeed*3.);
  float rq = length(q), th = atan(q.y, q.x);
  float fu = fract((th/TAU + .5)*N + gSeed);
  float tri = 1. - abs(2.*fu - 1.);
  float sz = .35 + .65*g;
  float Lm = mix(.58, 1.0, op)*sz, Lc = mix(.46, .36, op)*sz;
  float Lr = mix(Lc, Lm, pow(tri, .75));
  o.a = aa(rq - Lr)*smoothstep(0., .1, g);
  float rad = rq/max(Lr, 1e-3);
  float sacR = .27*sz;
  float hClosed = .32*sqrt(max(1. - sq(rq/(Lm*1.02)), 0.))*(.65 + .35*tri);
  float sacH = .30*sqrt(max(1. - sq(rq/sacR), 0.));
  float hOpen = (.045 + .04*smoothstep(.65, 1., rad)*tri) + sacH*step(rq, sacR);
  o.h = mix(hClosed, hOpen, smoothstep(.15, .6, op))*o.a;
  if (full){
    vec3 outer = F_STAR*(.80 + .32*tri)*(.94 + .10*vnoise(vec2(th*9., rq*14.)));
    float ed = vorEdge(q*7. + gSeed*9.);
    vec3 inner = F_STARIN*(.90 + .12*tri)*(1. - .30*(1. - smoothstep(.03, .11, ed))*smoothstep(.3, .55, rq/sz));
    inner = mix(inner, F_STAR*.85, smoothstep(.80, 1., rad)*.55);
    vec3 a = mix(outer, inner, smoothstep(.2, .65, op));
    float sac = (1. - smoothstep(sacR - .02, sacR + .02, rq))*smoothstep(.2, .65, op);
    vec3 sc = F_SAC*(.94 + .12*vnoise(q*22. + gSeed*3.));
    sc = mix(sc, F_EGG*1.15, exp(-sq(rq/(.035*sz + 1e-3)))*.9);                   // the mouth
    o.alb = mix(a, sc, sac);
    o.gloss = .05 + .10*sac;
    if (gP < 3.){                                                                  // a puff of spores when rain strikes the sac
      float prog = 1. - exp(-gP*1.15), fade = (1. - smoothstep(.8, 3., gP))*smoothstep(0., .15, gP);
      float N2 = 40., u2 = (th/TAU + .5)*N2, id2 = floor(u2), fu2 = fract(u2);
      float h1 = hash21(vec2(id2, 3. + gSeed*9.));
      float rs = (.22 + .95*prog)*(.55 + .7*h1);
      float dd = length(vec2((fu2 - .5)*TAU*max(rq, .05)/N2, rq - rs));
      o.dust = smoothstep(.05, .012, dd)*fade*(.5 + .5*h1);
    }
  }
  return o;
}

// ---------------------------------------------------------------- 7 BIRD'S-NEST CUP: a tiny cup of lens-shaped 'eggs'
// a raindrop striking the cup throws an egg out (CPU spawns it as kind 8). gF = how full the cup is, gP = splash age.
Sf pNest(vec2 p, bool full){
  Sf o = nul(); vec2 q = gRot*p;
  float g = gG, w = gW;
  float cr = (.50 + .50*g)*.74, rq = length(q), rad = rq/cr;
  o.a = aa(rq - cr)*smoothstep(0., .1, g);
  float wall = smoothstep(.45, .80, rad)*(1. - smoothstep(.95, 1.02, rad));
  float rimH = exp(-sq((rad - .88)/.09));
  o.h = (.05 + .17*wall + .02*rimH)*o.a;
  float eggA = 0., eggH = 0.; float shade = 0.;
  for (int k = 0; k < 6; k++){
    float fk = float(k);
    vec2 ep = .13*sqrt(fk + .5)*vec2(cos(fk*GA + gSeed*6.), sin(fk*GA + gSeed*6.));
    float ek = clamp(gF*6. - fk, 0., 1.);
    vec2 rl = q - ep;
    float ea = fk*1.3 + gSeed*5.;
    vec2 u = vec2(dot(rl, vec2(cos(ea), sin(ea))), dot(rl, vec2(-sin(ea), cos(ea))));
    float d = sdEll(u, vec2(0.), vec2(.17, .125)*(.6 + .4*ek));
    float cv = aa(d)*ek*step(.02, o.a);
    float hh = .10 + .09*sqrt(max(1. - sq(length(u/vec2(.17, .125))), 0.));
    eggH = max(eggH, cv*hh); eggA = max(eggA, cv);
    shade += cv*.0;
  }
  o.h = max(o.h, eggH*.9);
  if (full){
    vec3 outer = F_NEST*(.82 + .26*vnoise(q*20. + gSeed*7.));
    vec3 bowl = F_NEST*mix(.42, .30, w)*(.85 + .3*vnoise(q*15. + 3.));
    vec3 a = mix(bowl, outer, smoothstep(.62, .86, rad));
    a = mix(a, F_NEST*1.20, rimH*.55);
    a = mix(a, F_TUN*(.90 + .12*vnoise(q*30. + gSeed)), eggA);
    if (gP < 1.2){                                                                // the ring of a drop
      float rs = .10 + .50*gP/1.2;
      a = mix(a, vec3(.80,.84,.82), (1. - smoothstep(.0, .035, abs(rq - rs)))*(1. - gP/1.2)*.6*step(rq, cr*.84));
    }
    o.alb = a;
    o.gloss = (.05 + .45*w*(1. - smoothstep(.45, .8, rad)))*(1. - eggA*.5) + .12*eggA;
  }
  return o;
}

// ---------------------------------------------------------------- 8 EGG in flight or resting where it landed
Sf pEgg(vec2 p, bool full){
  Sf o = nul(); vec2 q = gRot*p;
  vec2 rr = vec2(.80, .56);
  float d = sdEll(q, vec2(0.), rr);
  o.a = aa(d);
  o.h = (.20 + .45*sqrt(max(1. - sq(length(q/rr)), 0.)))*o.a;
  if (full){
    o.alb = F_TUN*(.88 + .16*vnoise(q*6. + gSeed*9.))*mix(1., .78, smoothstep(.4, .0, length(q/rr)));
    o.gloss = .30;
  }
  return o;
}

Sf paint(int k, vec2 p, bool full){
  if (k == 0) return pMoss(p, full);
  if (k == 1) return pLichen(p, full);
  if (k == 2) return pSnow(p, full);
  if (k == 3) return pCel(p, full);
  if (k == 4) return pDaisy(p, full);
  if (k == 5) return pMyc(p, full);
  if (k == 6) return pStar(p, full);
  if (k == 7) return pNest(p, full);
  return pEgg(p, full);
}
float kindH(int k){
  if (k == 0) return .26; if (k == 1) return .07; if (k == 2) return .20; if (k == 3) return .12;
  if (k == 4) return .17; if (k == 5) return .30; if (k == 6) return .28; if (k == 7) return .20;
  return .25 + 1.2*gF;
}

void main(){
  int kind = int(vB.x + .5);
  gSeed = vB.y; gCloud = vB.w;
  gG = vC.x; gW = vC.y; gO = vC.z; gB = vC.w;
  gSun = vD.x; gF = vD.y; gP = vD.z;
  gWind = vE.xy; gDew = vE.z; gLum = vE.w;
  float rt = vA.w; gRot = mat2(cos(rt), -sin(rt), sin(rt), cos(rt));
  gPx = 1./(vA.z*uDpr);
  gDay = uDay; gDusk = uDusk;
  gL = normalize(vec3(uLight.x, -uLight.y, uLight.z));
  float ll = length(gL.xy);
  gGain = (1.45 - .55*gCloud)*(.6 + .8*(1. - gL.z));
  gKeyI = mix(.30, 1., gDay);
  gIllum = mix(vec3(.46,.54,.50), vec3(1.), gDay);          // a little brighter than the field's night: small things need it to read
  gIllum = mix(gIllum, vec3(1.,.80,.62)*.97, gDusk*.8);
  gKey = mix(vec3(.55,.66,.62), vec3(1.,.97,.91), gDay);
  gKey = mix(gKey, vec3(1.,.74,.48), gDusk*.85);
  gSky = mix(vec3(.30,.36,.34), vec3(.90,.91,.90), gDay);
  gSky = mix(gSky, vec3(.95,.74,.55), gDusk*.7);

  vec2 p = vP;
  if (length(p) > (kind == 8 ? 3.3 : 1.75)) discard;
  Sf s0 = paint(kind, p, true);

  // cast shadow: march the height field toward the light; a point is shadowed if something upwind stands
  // taller than the ray to the sun. Uniform steps (no ghost copies), fading with distance, cool and soft.
  float sh = 0.;
  if (s0.a < .98 && length(p) < 2.2){            // under the plant itself the shadow can't show: skip the march
    vec2 Ls = normalize(vec2(uLight.x, -uLight.y) + 1e-4);
    float tanE = max(gL.z/max(ll, .08), .30);
    float jit = fract(52.9829189*fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715)))) - .5;   // interleaved gradient noise: bands become penumbra
    for (int k = 1; k <= 6; k++){
      float st = .09*(float(k) + jit);
      vec2 nrm2 = vec2(-Ls.y, Ls.x)*st*.12*(mod(float(k), 2.) < .5 ? 1. : -1.);   // alternate sides: blurs thin shapes without extra taps
      float hp = paint(kind, p + Ls*st + nrm2, false).h;
      sh = max(sh, smoothstep(st*tanE - .02, st*tanE + .09, hp)*(1. - st*.9));
    }
  }
  float shK = sh*(.50 - .17*gCloud)*(.35 + .65*gDay + .5*gDusk);

  vec3 lit = vec3(0.);
  if (s0.a > .002){
    // relief by forward difference (one css px), the same convention as the colonies in the field shader
    float e = 1./vA.z;
    float hx = paint(kind, p + vec2(e, 0.), false).h, hy = paint(kind, p + vec2(0., e), false).h;
    vec2 slope = vec2(hx - s0.h, -(hy - s0.h))/e;
    slope /= 1. + .9*length(slope);
    vec3 nrm = normalize(vec3(-slope*1.25, 1.));
    float rel = (dot(nrm, gL) - gL.z)/(.35 + ll);
    float shade = 1. + clamp(rel*gGain*.75, -.7, .6);
    lit = s0.alb*gIllum*max(shade, .12)*shadeTint(rel);
    float lum = dot(lit, vec3(.299,.587,.114));
    lit = lit/(1. + max(lum - .72, 0.)*1.4);
    vec3 Hh = normalize(gL + vec3(0., 0., 1.));
    float shin = mix(14., 150., sat1(1. - gCloud*.75));
    float spec = pow(max(dot(nrm, Hh), 0.), shin)*s0.gloss*(.30 + 1.1*gSun)*gKeyI;
    float fres = pow(1. - nrm.z, 2.2)*s0.gloss*.22;
    lit += spec*gKey + fres*gSky*.55;
  }

  // the borrowed sun under the cursor, and the mist veil, as in the field
  vec2 wp = vA.xy + p*vA.z;
  if (uPtr.z > .003){
    vec2 dq = wp - uPtr.xy; float sg = uPtr.w;
    float f = exp(-dot(dq, dq)/(2.*sg*sg))*uPtr.z;
    lit *= 1. + f*mix(.20, .07, gDay);
    lit += mix(vec3(1.,.80,.50), vec3(1.,.90,.72), gDay)*f*.03*mix(.9, .5, gDay)*s0.a;
  }
  lit = mix(lit, mix(vec3(.16,.20,.19), vec3(.94,.93,.89), gDay), gCloud*.08*mix(.35, 1., gDay));
  lit = softclip(lit*.985);

  float al = vB.z;
  float a = s0.a*al;
  float sa = shK*.62*(1. - s0.a)*al;
  vec3 shC = vec3(.045,.060,.095);
  vec3 rgb = lit*a + shC*sa;
  float alpha = a + sa;
  // foxfire: dim, bluish-green, additive, only on the fungus and a whisper onto the ground beside it
  rgb += F_FOX*(s0.emit*.95 + s0.halo)*al;
  // spore dust
  rgb += mix(vec3(.80,.78,.70), gIllum, .4)*s0.dust*.55*al;
  alpha = max(alpha, max(s0.dust*.40, (s0.emit + s0.halo)*.5)*al);
  oCol = vec4(rgb, clamp(alpha, 0., 1.));
}`;
