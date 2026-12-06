// The sunny-day bouquets, drawn as their own layer (life/bloom.js). Garden and hedgerow flowers of Britain and Ireland, in
// the manner of a vintage plate: flat printed pigment with a dark ink line, then alive. Needs only the shared helpers in
// common.js (hash11/21/22, vnoise, sq, PI, TAU) and the T_* pigments from palette.js.
//
// Each colony wears a small composed bouquet, not a pattern of identical flowers. Back to front, ten slots:
//   4 foliage   broad leaf, fern frond, shamrock, strap leaves   (each in green, dark, celadon or olive)
//   2 sprigs    berries (hips, blackberries), heather, thistle
//   3 companions + 1 filler bloom, then the hero bloom on top
// Seven bloom shapes share one petal engine (count, sharpness, layers, notch, throat, centre):
//   0 wild rose   1 primrose / forget-me-not   2 corn poppy   3 daisy   4 Tudor / cabbage rose   5 daffodil
//   6 a hanging spike: foxglove, bluebell or fuchsia (the va digit picks which)
// Which bouquet a colony wears is floor(seed*6), so six colonies give six different bouquets (BQ_* below).
//
// Per element, "al" 0..1 is how awake it is (it wakes at its own sun threshold, so the bouquet fills in stage by stage):
//   al = 0   the printed plate: flat pigment, hard bands, a dark ink outline, a little out of register
//   al = 1   alive: shaded petals and veins, layers lift into relief, stamens rise, the heads sway
//
// Returns rgb + coverage, and H = height in colony radii (the layer turns H into relief with more calls).

export const GLSL_BLOSSOMS = /* glsl */`
// one element's result (set by the e* painters below)
float bA, bInk, bH;                     // coverage, ink-outline coverage, height (colony radii)
vec3  bC;                               // albedo

float wSeg(vec2 p, vec2 a, vec2 b){ vec2 pa = p - a, ba = b - a; float h = clamp(dot(pa, ba)/dot(ba, ba), 0., 1.); return length(pa - ba*h); }
float wLens(vec2 p, float ang, float len, float wd){      // pointed leaf from the origin; signed distance (<0 inside)
  vec2 d = vec2(cos(ang), sin(ang));
  float t = dot(p, d)/len, s = dot(p, vec2(-d.y, d.x));
  float prof = wd*pow(max(sin(PI*clamp(t, 0., 1.)), 0.), .8);
  return max(abs(s) - prof, max(-t, t - 1.)*len*.8);
}
vec2  bRot(vec2 p, float a){ float c = cos(a), s = sin(a); return vec2(c*p.x + s*p.y, -s*p.x + c*p.y); }   // p as seen from a frame turned by +a
float bAA(float sd, float w){ return 1. - smoothstep(-w, w, sd); }
float bK(float e0, float e1, float x, float al){ return mix(step(.5*(e0 + e1), x), smoothstep(e0, e1, x), al); }   // printed: a hard step, alive: a soft ramp

// ---------------------------------------------------------------- pigments
// colourways: petal edge, petal body, throat
void bCW(int cw, out vec3 ce, out vec3 cm, out vec3 ct){
  if (cw == 0){ ce = T_ROSEPALE; cm = T_ROSE;     ct = T_CREAM; }                 // dog rose, pink
  else if (cw == 1){ ce = T_CREAM; cm = T_CREAM*.98; ct = T_BUTTER; }              // white rose
  else if (cw == 2){ ce = T_RED; cm = T_RED*.84;  ct = T_THROAT; }                 // red rose
  else if (cw == 3){ ce = T_BUTTER; cm = T_BUTTER*.97; ct = T_MARIGOLD; }          // primrose
  else if (cw == 4){ ce = T_RED*1.04; cm = T_RED; ct = T_NAVY; }                   // corn poppy: red, black at the base
  else if (cw == 5){ ce = T_ROSEPALE; cm = T_CREAM; ct = T_SAFFRON; }              // daisy, tipped with pink
  else if (cw == 6){ ce = T_BUTTER*.98; cm = T_MARIGOLD; ct = T_TANGERINE; }       // daffodil
  else if (cw == 7){ ce = T_RED; cm = T_RED*.92; ct = T_SAFFRON; }                 // Tudor rose: red outside, white within
  else if (cw == 8){ ce = T_ROSEPALE; cm = T_ROSE*.96; ct = T_MAGENTA; }           // cabbage rose
  else             { ce = T_DELFT*1.08; cm = T_DELFT; ct = T_SAFFRON; }            // forget-me-not
}
void bLeafPal(int va, out vec3 lo, out vec3 hi){
  if (va == 1){ lo = T_LEAFDEEP*.62; hi = T_LEAFDEEP*1.30; }
  else if (va == 2){ lo = T_CELADONDEEP; hi = T_CELADON; }
  else if (va == 3){ lo = T_LEAF*.85; hi = T_OLIVE; }
  else { lo = T_LEAFDEEP; hi = T_LEAF*1.18; }
}

// ---------------------------------------------------------------- blooms
// d is in the bloom's own frame (colony radii, origin at its heart), R its radius.
void eBloom(vec2 d, float R, int sp, int cw, float h1, float al, float t, bool full, float aaw){
  bA = 0.; bInk = 0.; bH = 0.; bC = vec3(0.);
  float r = length(d), a = atan(d.y, d.x), rb = r/R, sc = R/.40;
  // species: petals N, sharpness pw, floor fl (fraction of R where petals meet), pinwheel twist tw, throat size thr, inner layers
  float N = 5., pw = .45, fl = .70, tw = 0., thr = .22, l2 = 0., l3 = 0., nt = .10;     // nt: the notch at each petal tip
  if (sp == 1){ pw = .50; fl = .56; thr = .30; nt = cw == 9 ? 0. : .22; }                // primrose: five heart-shaped petals
  else if (sp == 2){ N = 4.; pw = .30; fl = .74; thr = .30; l2 = .72; nt = 0.; }          // corn poppy: four crumpled petals, a second pair beneath
  else if (sp == 3){ N = 17.; pw = 1.1; fl = .30; thr = 0.; nt = 0.; }
  else if (sp == 4){ pw = .45; fl = .72; thr = .16; l2 = .78; l3 = .52; nt = .06; }       // Tudor / cabbage rose: layers of petals
  else if (sp == 5){ N = 6.; pw = .75; fl = .40; thr = 0.; nt = 0.; }                    // daffodil: six pointed petals round a trumpet
  vec3 ce, cm, ct; bCW(cw, ce, cm, ct);
  float ap = a + tw*rb;
  float cov = 0., ink = 0., hh = 0.; vec3 col = cm;
  for (int L = 0; L < 3; L++){
    float lf = L == 0 ? 1. : (L == 1 ? l2 : l3);
    if (lf < .01) break;
    float off = L == 1 ? PI/N : (L == 2 ? .5*PI/N : 0.);
    float c = .5 + .5*cos(N*(ap + off));
    float e = R*lf*(fl + (1. - fl)*pow(c, pw));
    e *= 1. - nt*pow(c, 14.);                                                       // the notch
    float dc = -.5*N*sin(N*(ap + off));
    float de = R*lf*(1. - fl)*pw*pow(max(c, .02), pw - 1.)*dc;
    float sd = (r - e)/sqrt(1. + sq(de/max(r, 1e-3)));                              // distance, not just r - e, so thin rays stay crisp
    float cL = bAA(sd, aaw);
    ink = max(ink, (1. - smoothstep(0., 2.6*aaw, abs(sd)))*(1. - al)*(L == 0 ? 1. : .8));
    float hL = (.30 + .70*pow(c, .8))*(1. - .5*smoothstep(.2, 1., r/max(e, 1e-3))) + .6*(1. - smoothstep(0., .35, rb));
    hh = mix(hh, .075*sc*hL + .02*sc*float(L), cL);
    if (full){
      float u = 1. - clamp(r/max(e, 1e-3), 0., 1.);
      vec3 pc = mix(ce, cm, bK(0., .38, u, al));
      pc = mix(pc, ct, .22*float(L)*al);                                            // inner layers are deeper in colour
      if (cw == 7 && L > 0) pc = mix(T_CREAM, T_BUTTER, smoothstep(.5, 1., 1. - u));   // the Tudor rose: white petals inside the red
      pc *= mix(1., .87 + .15*pow(c, .7), al);                                      // each petal brighter along its middle
      if (L > 0) pc *= 1. - .26*al*(1. - smoothstep(0., 3.5*aaw, abs(sd)));         // a soft shadow where it overlaps the layer below
      col = mix(col, pc, cL);
    }
    cov = max(cov, cL);
  }
  if (full){
    float tm = thr > 0. ? 1. - bK(thr*.35, thr*1.25, rb, al) : 0.;
    float ray = (sp == 0) ? pow(.5 + .5*cos(N*a + PI), 2.)*(1. - smoothstep(0., .8, rb)) : 0.;
    col = mix(col, ct, clamp(tm*.96 + ray*.55, 0., 1.));
    col *= 1. - .12*al*(.5 + .5*cos(a*N*8.))*smoothstep(.15, .7, rb);              // fine veins
  }
  // the heart of each species
  if (sp == 0 && al > .02){                                                         // wild rose: a ring of gold stamens round a pale boss
    float ring = 0.;
    for (int k = 0; k < 10; k++){
      float ak = float(k)*TAU/10. + h1*6.;
      vec2 pp = vec2(cos(ak), sin(ak))*(.17 + .03*hash11(float(k) + h1*5.))*R*(.55 + .45*al);
      ring = max(ring, bAA(length(d - pp) - .034*R, aaw));
    }
    float boss = bAA(r - .09*R, aaw);
    hh = max(hh, (ring*.10 + boss*.05)*sc);
    if (full){ col = mix(col, T_SAFFRON, boss*.6); col = mix(col, T_POLLEN, ring); }
    cov = max(cov, ring);
  } else if (sp == 2){                                                              // poppy: a dark boss ringed with stamens
    float hm = 1. - bK(.15, .22, rb, al);
    float an = mod(a + PI/14., TAU/14.) - PI/14.;
    float sdot = bAA(length(r*vec2(cos(an), sin(an)) - vec2(.30*R, 0.)) - .034*R, aaw)*smoothstep(.05, .3, al + .25);
    if (full) col = mix(col, T_NAVY, max(hm, sdot*.9));
    hh = max(hh, max(hm*.055, sdot*.07)*sc*(.4 + .6*hm + sdot));
  } else if (sp == 3){                                                              // daisy: a dotted yellow disc
    float dm = 1. - bK(.24, .32, rb, al);
    if (full){
      vec3 dcol = mix(T_SAFFRON, T_POLLEN, vnoise(d/R*16. + h1*9.))*mix(1., .86 + .2*vnoise(d/R*40.), al);
      col = mix(col, dcol*(1. - .18*bK(.20, .32, rb, al)*dm), dm);
    }
    hh = max(hh, dm*.07*sc*(1. - .5*smoothstep(0., .3, rb)));
  } else if (sp == 5){                                                              // daffodil: the trumpet, seen end on, with a frilled orange rim
    float rc = R*.40*(1. + .07*sin(a*12. + h1*5.));
    float cup = bAA(r - rc, aaw), inn = bAA(r - rc*.80, aaw);
    float rim = cup*(1. - inn);
    if (full) col = mix(col, mix(T_MARIGOLD*.96, T_TANGERINE, smoothstep(.0, .8, rb/.28))*(.92 + .10*inn), cup);
    if (full) col = mix(col, T_TANGERINE, rim*.85);
    hh = max(hh, (rim*.11 + inn*.02)*sc);
    cov = max(cov, cup);
  }
  bA = cov;
  bInk = ink;
  bH = al*(hh + .02*sc);
  bC = col;
}

// a hanging spike of bells drawn from the side, as in a botanical plate: foxglove (va 0), bluebell (1) or fuchsia (2).
// The stem runs along +x; the bells hang off it, one-sided for foxglove and bluebell, alternate for fuchsia.
void eSpike(vec2 d, float R, int va, float al, float h1, bool full, float aaw){
  bA = 0.; bInk = 0.; bH = 0.; bC = vec3(0.);
  const float SC = .60;                                                              // the spike is drawn smaller than R, so it needs the room
  vec2 p = d/R*SC + vec2(.55, 0.);
  float aw = aaw/R*SC;
  float L = 1.12;
  p.y -= va == 1 ? .30*p.x*p.x : .07*(h1 - .5)*p.x*p.x;                              // bluebells nod over; the others stand
  float sdS = max(abs(p.y) - .012, max(-p.x, p.x - L*.97));
  float sdB = 1e3, tb = 0., idb = 0., cor = 0.; vec2 pb = vec2(0.);
  for (int k = 0; k < 7; k++){
    float fk = float(k), tk = .17 + .115*fk;
    float sg = va == 2 && mod(fk, 2.) > .5 ? -1. : 1.;
    float Lb = .36*(1. - .50*tk)*(va == 2 ? 1.0 : (va == 1 ? .82 : 1.));
    vec2 pl = bRot(p - vec2(tk*L, 0.), sg*(.95 + .20*(hash11(fk + h1*13.) - .5)));
    float s1 = wLens(pl, 0., Lb, Lb*(va == 2 ? .20 : (va == 1 ? .27 : .36)));
    float s2 = va == 2 ? wLens(pl - vec2(Lb*.30, 0.), 0., Lb*.64, Lb*.15) : 1e3;     // fuchsia: the purple corolla inside the sepals
    float s = min(s1, s2);
    if (s < sdB){ sdB = s; tb = clamp(pl.x/Lb, 0., 1.); idb = fk; cor = s2 < s1 ? 1. : 0.; pb = pl/Lb; }
  }
  float sdE = 1e3;
  for (int k = 0; k < 3; k++) sdE = min(sdE, length(p - vec2(L*(.84 + .075*float(k)), 0.)) - .034*(1. - .22*float(k)));   // buds at the tip
  float aS = bAA(sdS, aw), aB = bAA(sdB, aw), aE = bAA(sdE, aw);
  float sdU = min(sdS, min(sdB, sdE));
  bA = max(aS, max(aB, aE));
  bInk = (1. - smoothstep(0., 2.6*aw, abs(sdU)))*(1. - al);
  bH = al*(R/.40)*mix(.03, .075, aB);
  if (full){
    vec3 body, mouth, spot;
    if (va == 0){ body = mix(T_MAUVE, T_ROSE, .55); mouth = T_ROSEPALE; spot = T_PLUM; }
    else if (va == 1){ body = mix(T_DELFT, T_MAUVE, .30); mouth = mix(T_CELADON, T_DELFT, .35); spot = T_DELFTDEEP; }
    else { body = mix(T_MAGENTA, T_RED, .25); mouth = T_PLUM; spot = T_MAGENTA; }
    float tm = smoothstep(.20, .95, tb);
    vec3 cb = va == 2 ? mix(body, mouth, cor) : mix(body, mouth, tm*.85);
    float dots = va == 0 ? step(.80, hash21(floor(pb*vec2(16., 20.)) + idb*5.))*smoothstep(.35, .65, tb)*(1. - smoothstep(.55, .90, abs(pb.y)/.25 - .0)) : 0.;
    cb = mix(cb, spot, dots*.75*al);
    cb *= mix(1., .84 + .22*(1. - abs(pb.y)*1.8), al);                                // shaded across the bell
    vec3 cs = mix(T_LEAFDEEP, T_LEAF, .5);
    vec3 c = mix(cs, mix(T_LEAF, T_OLIVE, .5), aE);
    bC = mix(c, mix(body, cb, al), aB);
  }
}

// ---------------------------------------------------------------- foliage
// d is in the leaf's frame: base at the origin, axis +x, length len (colony radii).
void eLeaf(vec2 d, float len, int ty, int va, float h1, float al, bool full, float aaw){
  bA = 0.; bInk = 0.; bH = 0.; bC = vec3(0.);
  d.y -= (h1 - .5)*.5*d.x*d.x/len;                                                  // leaves arch
  float t = clamp(d.x/len, 0., 1.);
  float sd = 1e3, rib = 0., vn = 0., sideK = step(0., d.y), fillK = .5, lite = 1.;
  if (ty == 0){                                                                     // broad leaf, herringbone veins
    float wd = len*(va == 1 ? .35 : .27);
    float prof = max(wd*pow(max(sin(PI*t), 0.), .85), 1e-3);
    prof *= 1. + .075*(abs(fract(t*11. + .3) - .5)*2. - .5)*smoothstep(.1, .3, t)*(1. - smoothstep(.8, .97, t));   // saw-toothed, like a rose leaf
    sd = max(abs(d.y) - prof, max(-d.x, d.x - len)*.8);
    vn = 1. - smoothstep(0., .08, abs(fract(t*10. - abs(d.y)/prof*1.4 + .5) - .5));
    rib = 1. - smoothstep(0., .010 + .014*(1. - t), abs(d.y));
    fillK = 1. - abs(d.y)/prof;
  } else if (ty == 1){                                                              // pinnate frond: paired leaflets swept to the tip
    const float NL = 10.;
    float cell = len/NL, k0 = floor(d.x/cell), yy = abs(d.y);
    float best = 1e3, lt = 0., lk = .5;
    for (int j = 0; j < 2; j++){
      float k = k0 - float(j);
      if (k < 0. || k > NL - 1.) continue;
      float tk = (k + .5)/NL;
      float Ll = len*.30*(1. - .70*pow(tk, 1.5));
      vec2 pl = bRot(vec2(d.x - k*cell, yy), .95);
      float s = wLens(pl, 0., Ll, Ll*.15);
      if (s < best){ best = s; lt = clamp(pl.x/Ll, 0., 1.); lk = hash11(k + h1*31.); }
    }
    float rach = max(abs(d.y) - .010, max(-d.x, d.x - len*.96)*.8);
    sd = min(best, rach);
    rib = 1. - smoothstep(0., .012, abs(d.y));
    fillK = lt; lite = .88 + .24*lk;
  } else if (ty == 2){                                                              // shamrock: a stalk and three heart-shaped leaflets
    vec2 J = vec2(len*.44, 0.);
    float rl = len*.215, best = 1e3;
    for (int k = 0; k < 3; k++){
      float an = (float(k) - 1.)*2.0944;
      vec2 dv = vec2(cos(an), sin(an)), cc = J + dv*rl*1.02;
      float sdl = length(d - cc) - rl;
      float sdn = length(d - (cc + dv*rl*1.12)) - rl*.40;                             // the notch at the outer end
      float sk = max(sdl, -sdn);
      if (sk < best){
        best = sk; fillK = clamp(1. - length(d - cc)/rl, 0., 1.);
        vn = (1. - smoothstep(0., .035*len, abs(length(d - cc + dv*rl*.55) - rl*.62)))*smoothstep(0., .02*len, -sk);   // the pale chevron
      }
    }
    float sdSt = max(abs(d.y) - len*.012, max(-d.x, d.x - J.x));
    sd = min(best, sdSt);
    rib = 1. - smoothstep(0., .012*len, abs(d.y));
    rib *= step(d.x, J.x + .01);
  } else {                                                                          // strap leaves (bluebell, daffodil): narrow blades fanning from the base
    float tt = 0.; rib = 0.;
    for (int k = 0; k < 5; k++){
      float fk = float(k), an = (fk - 2.)*.20 + (hash11(fk + h1*9.) - .5)*.10;
      float Lk = len*(.78 + .22*hash11(fk*3. + h1*7.));
      vec2 pl = bRot(d, an);
      float s = wLens(pl, 0., Lk, len*.085);
      if (s < sd){ sd = s; tt = clamp(pl.x/Lk, 0., 1.); rib = 1. - smoothstep(0., .010*len, abs(pl.y)); }
    }
    fillK = 1. - tt*.6; lite = .94 + .12*hash11(h1*11.);
    vn = 0.;
  }
  bA = bAA(sd, aaw);
  bInk = (1. - smoothstep(0., 2.6*aaw, abs(sd)))*(1. - al);
  bH = al*(.022*(.45 + .55*clamp(fillK, 0., 1.)) + .010*rib);
  if (full){
    vec3 lo, hi; bLeafPal(va, lo, hi);
    vec3 c = mix(lo, hi, clamp(.18 + .55*t + .35*fillK, 0., 1.));
    c *= mix(.86, 1.08, sideK)*lite;
    c = mix(c, hi*1.3 + .03, vn*.28 + rib*.65);
    bC = mix(mix(lo, hi, .5), c, al);
  }
}

// ---------------------------------------------------------------- sprigs: berries, buds, heliconia. Stem along +x.
void eSprig(vec2 d, float len, int ty, float h1, float al, bool full, float aaw){
  bA = 0.; bInk = 0.; bH = 0.; bC = vec3(0.);
  d.y -= (h1 - .5)*.8*d.x*d.x/len;
  float sdS = max(abs(d.y) - .007, max(-d.x, d.x - len));                           // stem
  float sdB = 1e3, bt = 0., sdL = 1e3;                                              // fruit / buds / bracts, where along each, and small leaves
  if (ty == 0){
    for (int k = 0; k < 6; k++){
      float fk = float(k), tk = .28 + .12*fk, sg = mod(fk, 2.) < .5 ? 1. : -1.;
      vec2 bp = vec2(tk*len + .02, sg*(.05 + .02*hash11(fk + h1*20.)));
      sdS = min(sdS, wSeg(d, vec2(tk*len, 0.), bp) - .005);
      sdB = min(sdB, length(d - bp) - .042*(1. + .3*hash11(fk*3. + h1*9.)));
    }
    sdL = min(wLens(bRot(d - vec2(.14*len, 0.), .8), 0., .26*len, .06*len), wLens(bRot(d - vec2(.14*len, 0.), -.8), 0., .22*len, .055*len));
  } else if (ty == 1){
    for (int k = 0; k < 5; k++){
      float fk = float(k), tk = .30 + .12*fk, sg = mod(fk, 2.) < .5 ? 1. : -1.;
      sdB = min(sdB, wLens(bRot(d - vec2(tk*len, 0.), sg*.75), 0., .20*len*(1. - .4*tk), .05*len));
    }
    for (int k = 0; k < 5; k++){                                                    // the tuft at the tip
      float ak = float(k)*TAU/5. + h1*6.;
      sdB = min(sdB, length(d - vec2(len*.98, 0.) - vec2(cos(ak), sin(ak))*.028) - .017);
    }
  } else {                                                                          // thistle: a green prickly bulb under a purple brush
    vec2 hc = vec2(len*.80, 0.);
    float sdBulb = length((d - hc)*vec2(1., 1.22)) - len*.115;
    float sdTuft = 1e3;
    for (int k = 0; k < 7; k++)
      sdTuft = min(sdTuft, wLens(bRot(d - hc - vec2(len*.05, 0.), (float(k) - 3.)*.27), 0., len*.21, len*.022));
    sdB = min(sdBulb, sdTuft);
    bt = sdTuft < sdBulb ? 1. : 0.;
    sdL = min(wLens(bRot(d - vec2(.26*len, 0.), .85), 0., .24*len, .05*len), wLens(bRot(d - vec2(.40*len, 0.), -.85), 0., .20*len, .045*len));
  }
  float aS = bAA(sdS, aaw), aB = bAA(sdB, aaw), aL = bAA(sdL, aaw);
  bA = max(aS, max(aB, aL));
  bInk = (1. - smoothstep(0., 2.6*aaw, abs(min(sdS, min(sdB, sdL)))))*(1. - al);
  bH = al*mix(.020, .055, aB);
  if (full){
    vec3 cB = ty == 0 ? mix(T_NAVY, T_RED*.9, step(.6, h1)) : (ty == 1 ? mix(mix(T_ROSE, T_MAUVE, .55), T_PLUM, step(.7, h1)) : mix(T_LEAF*1.1, mix(T_MAUVE, T_ROSE, .38), bt));
    vec3 cS = mix(T_LEAFDEEP, T_LEAF, clamp(d.x/len, 0., 1.));
    vec3 c = mix(cS, T_LEAF*1.05, aL);
    bC = mix(c, cB, aB);
  }
}

// ---------------------------------------------------------------- bouquets
// recipes: BQ_B = bloom (shape*10 + colourway) for hero, companion, companion, filler
//          BQ_F = leaf (type*10 + variety) x4, BQ_S = sprig type x2 (0 berries, 1 heather, 2 thistle)
// colourways: 0 pink 1 white 2 red rose, 3 primrose, 4 poppy, 5 daisy, 6 daffodil, 7 Tudor, 8 cabbage rose, 9 forget-me-not;
// for the spike (shape 6) the digit is the kind: 0 foxglove 1 bluebell 2 fuchsia
const int BQ_B[24] = int[24](  0,19,35,13,   62,48,35,19,   24,35,13,19,   47,61,13,35,   56,13,60,19,   1,24,61,35);
const int BQ_F[24] = int[24](  0,12,20,1,    12,20,0,31,    30,0,10,21,    0,13,22,30,    31,20,12,0,   10,0,32,21);
const int BQ_S[12] = int[12](  0,2,  1,0,  2,1,  0,2,  2,0,  1,2);

vec4 bouquet(vec2 q, int rc, float seed, float life, float t, float aaw, bool full, out float H){
  H = 0.;
  if (length(q) > .98) return vec4(0.);
  vec2 hs = hash22(vec2(seed*57.3 + 1.7, 3.1));
  float A0 = hs.x*TAU;
  vec3 acc = vec3(0.); float cov = 0., Hh = 0.;
  for (int k = 0; k < 10; k++){                                                     // back to front
    float fk = float(k);
    vec2 h2 = hash22(vec2(fk*7.13 + seed*29., seed*13. + fk));
    float h1 = h2.x, hb = h2.y;
    vec2 pos = (hs - .5)*.10; float ang = 0., sz = .5, th = .3;
    int ty = 0, va = 0;
    if (k < 4){
      int ent = BQ_F[rc*4 + k]; ty = ent/10; va = ent - ty*10;
      ang = A0 + .35 + fk*1.5708 + (h1 - .5)*.8; sz = .60 + .16*hb; th = .06 + .14*h1;
    } else if (k < 6){
      ty = BQ_S[rc*2 + k - 4];
      ang = A0 + .35 + (float(k - 4)*2. + 1.)*.7854 + (h1 - .5)*.6; sz = .52 + .14*hb; th = .26 + .22*h1;
    } else {
      int bi = 9 - k;
      int ent = BQ_B[rc*4 + bi]; ty = ent/10; va = ent - ty*10;                     // species, colourway
      ang = h1*TAU;
      if (bi == 0){ pos = (hs - .5)*.18; sz = .31 + .06*hb; th = .14 + .10*h1; }
      else {
        float a2 = A0 + (bi == 1 ? 1.1 : (bi == 2 ? 3.4 : 5.0)) + (h1 - .5)*.8;
        float dd = bi == 1 ? .44 + .06*hb : (bi == 2 ? .47 + .05*hb : .60 + .04*hb);
        pos = vec2(cos(a2), sin(a2))*dd;
        sz = bi == 1 ? .20 + .04*hb : (bi == 2 ? .19 + .04*hb : .115 + .03*hb);
        th = bi == 1 ? .28 + .12*h1 : (bi == 2 ? .36 + .14*h1 : .46 + .14*h1);
      }
    }
    float bound = k < 6 ? sz*1.15 + .06 : sz*1.32;
    if (length(q - pos) > bound) continue;
    float al = smoothstep(th, th + .30, life);
    float sway = al*(.09*sin(t*.55 + h1*40.) + .04*sin(t*.31 + h1*17.));
    if (k < 4) eLeaf(bRot(q - pos, ang + .4*sway), sz, ty, va, h1, al, full, aaw);
    else if (k < 6) eSprig(bRot(q - pos, ang + .6*sway), sz, ty, h1, al, full, aaw);
    else {
      float R = sz*(1. + .035*al*sin(t*.7 + h1*30.));
      if (ty == 6) eSpike(bRot(q - pos, ang + sway), R, va, al, h1, full, aaw);
      else eBloom(bRot(q - pos, ang + sway), R, ty, va, h1, al, t, full, aaw);
    }
    Hh = mix(Hh, bH, bA);
    if (full){
      acc = acc*(1. - bA) + bC*bA; cov = cov*(1. - bA) + bA;                        // over, premultiplied
      acc = acc*(1. - bInk) + T_THROAT*bInk; cov = cov*(1. - bInk) + bInk;
    } else cov = max(cov, max(bA, bInk));
  }
  H = Hh;
  float pa = smoothstep(.02, .20, life);
  return vec4(acc/max(cov, 1e-3), cov*pa);
}

// dev: one element on its own (the specimen sheet). al is set directly. kind 0 bloom, 1 leaf, 2 sprig
vec4 bloomSpecimen(vec2 q, int kind, int a, int b, float al, float t, float aaw, bool full, out float H){
  if (kind == 0){
    if (a == 6) eSpike(q, .74, b, al, .37, full, aaw); else eBloom(q, .72, a, b, .37, al, t, full, aaw);
  } else if (kind == 1) eLeaf(q + vec2(.88, 0.), 1.76, a, b, .37, al, full, aaw);
  else eSprig(q + vec2(.88, 0.), 1.76, a, .37, al, full, aaw);
  H = bH*bA;
  vec3 c = mix(bC, T_THROAT, bInk);
  float cov = 1. - (1. - bA)*(1. - bInk);
  return vec4(c, cov);
}
`;
