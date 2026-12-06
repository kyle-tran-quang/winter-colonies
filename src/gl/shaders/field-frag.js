// The ground: substrate + six colonies + buds, in one full-screen pass.
// Per pixel we find the nearest colony from cheap circle distances, evaluate its outline,
// and only then run the (heavier) morph for that single colony. Neighbours only contribute
// outline distances (for the inhibition gap and cast shadows).

import { GLSL_COMMON } from './common.js';
import { GLSL_PALETTE } from './palette-glsl.js';
import { GLSL_MORPHS } from './morphs.js';
import { GLSL_WEATHER } from './weather.js';
import { GLSL_MOSS } from './moss.js';

export const FIELD_FS = `#version 300 es
precision highp float;
precision highp int;
out vec4 oCol;
${GLSL_COMMON}
${GLSL_PALETTE}
${GLSL_MORPHS}
${GLSL_MOSS}
${GLSL_WEATHER}

// ---------------------------------------------------------------- ground
vec3 groundBase(vec2 p, out vec2 slope){
  vec3 n1 = noised(p*.0042 + 5.7);
  vec3 n2 = noised(p*.017 + 1.3);
  float m1 = fbm3(p*.0021 + 7.3);
  float m2 = n2.x;
  float grain = hash21(floor(p*uDpr*.75));
  float fib = vnoise(vec2(p.x*.05, p.y*.85) + 3.1)*.6 + vnoise(vec2(p.x*.9, p.y*.06) + 8.4)*.4;

  vec3 dayC = mix(C_AGAR, C_BONE, smoothstep(.3,.8,m1)*.45);
  dayC *= .975 + .05*m2;
  dayC *= .978 + .028*grain + .03*(fib - .5);
  vec3 duskC = mix(dayC*vec3(1.,.94,.86), C_DUSK*1.04, .5);
  vec3 ngtC = mix(C_PEAT*1.15, C_MOSS*1.2, smoothstep(.2,.8,m1))*(.84 + .32*m2 + (grain - .5)*.12);
  vec3 c = mix(ngtC, dayC, gDay);
  c = mix(c, duskC, gDusk*.85);

  // the faint lichen light that keeps the night alive
  float nightK = (1. - gDay)*(1. - gDusk*.6);
  float lg = smoothstep(.38,.9, fbm3(p*.0034 + vec2(uTime*.0025, 0.) + 9.));
  float spk = smoothstep(.987, 1., hash21(floor(p*uDpr*.5) + 41.));
  spk *= .5 + .5*sin(uTime*.45 + hash21(floor(p*uDpr*.5))*40.);
  c += C_LICHEN*nightK*(.022 + .060*lg*lg + .05*spk);

  // agar surface: broad swells + paper tooth, lit by the raking light
  slope = n1.yz*.0042*2.2 + n2.yz*.017*.45 + vec2(grain - .5, hash21(floor(p*uDpr*.75) + 7.) - .5)*.030 + (fib - .5)*.014;
  vec3 n = normalize(vec3(-slope*3., 1.));
  float rel = (dot(n, gL) - gL.z)/(.35 + length(gL.xy));
  c *= (1. + rel*gGain*.85) * shadeTint(rel);
  gN = n;
  return c;
}

float lineAA(float g, float wpx){
  float t = abs(fract(g + .5) - .5);
  float fw = fwidth(g) + 1e-5;
  return 1. - smoothstep(wpx*fw*.5 - fw*.7, wpx*fw*.5 + fw*.7, t);
}

// ---------------------------------------------------------------- droplets (condensation, lensing)
// returns (relief, specular, lens-brightness, rim)
vec4 drops(vec2 p, float dens, float cs, float sd){
  vec2 g = p/cs, id = floor(g), f = fract(g);
  if (hash21(id + sd) > dens) return vec4(0.);
  vec2 c = .28 + .44*hash22(id + sd*3.1);
  float rr = .13 + .13*hash21(id + sd*1.7);
  vec2 d = (f - c)/rr; float r2 = dot(d,d);
  if (r2 > 1.) return vec4(0.);
  vec3 n = normalize(vec3(d*.9, sqrt(1. - r2)));
  float rel = dot(n, gL) - gL.z;
  vec3 H = normalize(gL + vec3(0.,0.,1.));
  float spec = pow(max(dot(n,H), 0.), mix(30., 140., 1. - gCloud*.7));
  float rim = smoothstep(.6, 1., sqrt(r2));
  return vec4(rel, spec, (1. - r2)*.5, rim);
}

vec3 sporeTint(int m){
  if (m == 0) return C_BONE; if (m == 1) return C_VELMIST*1.2; if (m == 2) return C_OAT;
  if (m == 3) return C_AGAR*1.05; if (m == 4) return C_SAGE*1.1; return C_AMBER*1.15;
}

void main(){
  vec2 p = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y)/uDpr;
  gDay = uSky.x; gDusk = uSky.y;
  gL = normalize(uL);
  float ll = length(gL.xy); gLd = ll > 1e-3 ? gL.xy/ll : vec2(0.,1.);
  float R0 = uScale;

  // ---- local weather: inverse-distance blend of the six stations
  vec4 wl = vec4(0.); vec2 wl2 = vec2(0.); float ws = 0.;
  for (int i = 0; i < 6; i++){
    vec2 dq = p - uCol[i].xy;
    float wt = 1./(dot(dq,dq) + sq(R0*1.6));
    wl += uW[i]*wt; wl2 += vec2(uW2[i].z, uW2[i].x)*wt; ws += wt;
  }
  wl /= ws; wl2 /= ws;
  gCloud = wl.y;
  float precipL = wl2.x;
  float puddleG = smoothstep(.12, 2.6, precipL), puddleX = smoothstep(1.4, 3., precipL);   // rain: puddles, bigger in a storm
  gLamp = 0.;
  if (uPtr.z > .003){ vec2 dq0 = p - uPtr.xy; gLamp = exp(-dot(dq0, dq0)/(2.*uPtr.w*uPtr.w))*uPtr.z; }
  gGain = (1.45 - .55*gCloud)*(.6 + .8*(1. - gL.z));
  gKeyI = mix(.30, 1., gDay);
  gIllum = mix(vec3(.30,.36,.34), vec3(1.), gDay);
  gIllum = mix(gIllum, vec3(1.,.80,.62)*.97, gDusk*.8);
  gKey = mix(vec3(.55,.66,.62), vec3(1.,.97,.91), gDay);
  gKey = mix(gKey, vec3(1.,.74,.48), gDusk*.85);
  gSky = mix(vec3(.30,.36,.34), vec3(.90,.91,.90), gDay);
  gSky = mix(gSky, vec3(.95,.74,.55), gDusk*.7);

  // ---- nearest colonies
  float F = 1e4;                 // merged distance field (for marbling rings)
  float bestSd = 1e4, secSd = 1e4, rawSd = 1e4; int bi = -1;
  float shadow = 0.;
  float tanE = gL.z/max(ll, .08);
  for (int i = 0; i < 18; i++){
    if (i >= uN) break;
    vec4 cb = uCB[i];
    vec4 cc = uCol[i];
    vec2 dq = p - cc.xy;
    float dd = length(dq);
    F = smin(F, dd - cc.z*.93, 70.);
    if (dd > cc.z*1.75) continue;
    int m = int(cc.w + .5);
    float th = atan(dq.y, dq.x);
    float sd = dd - cc.z*outlineSlot(th, i);
    if (sd < bestSd){ secSd = bestSd; bestSd = sd; bi = i; } else if (sd < secSd) secSd = sd;
    // cast shadow of this colony: only on the side away from the light, marched with a cheap outline
    if (sd > -3. && dot(dq, gLd) < .3*dd){
      float Hm = cc.z*bodyHeight(m)*cb.w;
      for (int k = 0; k < 3; k++){
        float s = cc.z*(.05 + .13*float(k) + .09*float(k*k));
        vec2 tp = p + gLd*s - cc.xy;
        float tsd = length(tp) - cc.z*outlineSlot(atan(tp.y, tp.x), i);
        float hp = Hm*smoothstep(0., cc.z*.30, -tsd);
        float blk = smoothstep(s*tanE, s*tanE + cc.z*.03 + 1., hp);
        shadow = max(shadow, blk*(1. - float(k)*.15));
      }
    }
  }
  rawSd = bestSd;
  float gapW = R0*.075;
  float aa = .85/uDpr;
  float sdC = max(bestSd, gapW - secSd);          // inhibition gap against neighbours / buds

  // ---- ground
  vec2 gslope;
  vec3 col = groundBase(p, gslope);
  float mist = smoothstep(.30,.9, fbm3(p*.0016 + vec2(uTime*.0030, -uTime*.0021) + 3.));
  float rainK = .35 + .65*sat1(precipL/1.5);

  // suminagashi: warped contour ripples + concentric rings spreading from every colony
  {
    vec2 w0 = p*.0034; w0 += .55*vec2(fbm3(w0*2.1 + 3.), fbm3(w0*2.1 + 11.));
    float f = fbm3(w0*1.5 + vec2(uTime*.0025, 0.));
    float l1 = lineAA(f*8., 1.35);
    float rw = (fbm3(p*.011 + 4.) - .5)*R0*.34;
    float g2 = (F + rw)/(R0*.15);
    float l2 = lineAA(g2, 1.25 + .9*rainK);
    float fade = exp(-max(F, 0.)/(R0*1.15));
    float mar = max(l1*.60*(.25 + .75*smoothstep(.3,.7,fbm3(p*.0021 + 17.))), l2*fade)*rainK;
    vec3 ink = mix(vec3(.80,.78,.72), vec3(.74,.77,.7), gDusk*0.);
    vec3 dayInk = col*mix(vec3(1.), ink*.93, .50*mar);
    vec3 nightInk = col + C_LICHEN*.07*mar;
    col = mix(nightInk, dayInk, gDay);
  }

  // rain: real puddles on the agar, with ripples (replaces the droplets)
  col = puddleGround(col, p, puddleG, puddleX);

  // spore-print fans: radial fans of the colony's own pigment dusted on the agar, drifting downwind
  if (bi >= 0){
    vec4 cc = uCol[bi]; vec4 cb = uCB[bi]; int st = int(cb.y + .5);
    vec2 q = p - cc.xy; float th = atan(q.y, q.x);
    float out_ = max(rawSd, 0.)/cc.z;
    float wd = max(dot(normalize(q + 1e-3), windTo(uW2[st].y)), 0.);
    float fan = (.5 + .5*pn(th, 28., cb.x + 2.))*(.4 + .6*pn(th, 9., cb.x + 6.)*.5 + .3);
    float k = exp(-out_*4.5)*step(0., rawSd)*(1. - smoothstep(.0, .06, out_*.0))*(.25 + .75*wd*sat1(uW2[st].x/25. + .25))*fan*cb.w;
    k *= smoothstep(.10, .24, out_);                                       // keep the clear zone clear
    vec3 tint = sporeTint(int(cc.w + .5))*(mix(.55, .92, gDay));
    col = mix(col, col*.5 + tint*.5, k*.42*(.4 + .6*gDay) + k*.10*(1. - gDay));
  }

  // inhibition zone: a pale, cleaner halo with a hairline at its outer edge, plus meniscus relief
  if (bi >= 0){
    vec4 cc = uCol[bi]; vec4 cb = uCB[bi];
    float zw = cc.z*.12;
    float halo = (1. - smoothstep(0., zw, rawSd))*step(-1., rawSd)*cb.w;
    col = mix(col, mix(col, C_AGAR*1.04, .45), halo*gDay*(1. - gDusk*.4));
    col += C_LICHEN*halo*(1. - gDay)*.045;
    float hl = 1. - smoothstep(0., 1.4, abs(rawSd - zw));
    col *= 1. - .07*hl*cb.w*(.4 + .6*gDay);
    // soft contact shadow and the meniscus line against the colony edge
    float ao = exp(-max(sdC, 0.)/(cc.z*.035))*.26*cb.w;
    col *= 1. - ao*(.5 + .5*gDay);
  }
  // cast shadows (cool, soft; weaker under cloud, but never absent in winter)
  float shK = shadow*(.50 - .17*gCloud)*(.35 + .65*gDay + .5*gDusk);
  col *= mix(vec3(1.), vec3(.70,.75,.86), shK*1.15) * (1. - shK*.38);

  // ---- colonies
  if (bi >= 0 && sdC < 14.){
    vec4 cc = uCol[bi]; vec4 cb = uCB[bi];
    int m = int(cc.w + .5), st = int(cb.y + .5);
    vec4 w = uW[st]; vec4 w2 = uW2[st];
    float seed = cb.x;
    float br = breathe(seed, cb.y);
    CP s = prepCP(p, cc, seed, br, bi);

    // Malin: wind-bent frosted fringe, outside the body
    if (m == 1 && sdC > -2.){
      float Lf = cc.z*(.16 + .06*sat1(w2.x/40.));
      vec2 wt = windTo(w2.y);
      float lean = clamp(w2.x/32., 0., 1.5);
      float dn = sat1(sdC/Lf);
      vec2 dir = s.q/max(s.d, 1e-3);
      float dw = max(dot(dir, wt), 0.);
      vec2 pp = p - wt*lean*sdC*1.1;
      vec2 qq = pp - cc.xy;
      float tt = atan(qq.y, qq.x);
      float N = floor(s.ro*2.4);
      float u = (tt/TAU + .5)*N; float id = floor(u), fu = fract(u);
      float hh = hash21(vec2(mod(id, N), seed));
      float len = Lf*(.30 + .70*hh*hh)*(1. + .7*dw*sat1(w2.x/30.));
      float prof = 1. - abs(fu - .5)*2.*(1.4 - hh*.6);
      float a = sat1(prof*2.2)*(1. - smoothstep(0., len, max(sdC, 0.)))*step(-aa*2., sdC);
      a *= cb.w*smoothstep(-2., 1.5, sdC)*0.0 + cb.w;
      vec3 hc = mix(C_VELMIST*1.12, vec3(.93,.95,.94), .55 + .3*hh) * gIllum;
      float hs = dot(normalize(vec3(-dir*0.35 , 1.)), gL) - gL.z;
      hc *= 1. + hs*gGain*.5;
      col = mix(col, hc, a*.92*(1. - smoothstep(Lf*.85, Lf*1.0, sdC)));
    }

    // zonate + ribbed: a short pale fuzz
    if ((m == 2 || m == 4) && sdC > -2.){
      float Lf = cc.z*(m == 2 ? .045 : .035);
      float N = floor(s.ro*2.8);
      float u = (s.th/TAU + .5)*N; float id = floor(u), fu = fract(u);
      float hh = hash21(vec2(mod(id, N), seed + 5.));
      float len = Lf*(.35 + .65*hh);
      float prof = 1. - abs(fu - .5)*2.;
      float a = sat1(prof*2.)*(1. - smoothstep(0., len, max(sdC, 0.)))*cb.w;
      vec3 hc = (m == 2 ? C_BONE*1.05 : C_SAGE*1.15)*gIllum;
      col = mix(col, hc, a*.85);
    }

    float cov = (1. - smoothstep(-aa, aa, sdC))*cb.w;
    if (cov > .001){
      // finite-difference relief of the macro height field
      float e = 1.1;
      Sf sf = morphAt(m, s, st, seed, w, w2, true);
      float h0 = sf.h;
      // Slope of the height field by forward difference: two extra height-only evaluations (full=false skips
      // the albedo work) at one-CSS-pixel offsets. The earlier dFdx/dFdy version is shared across each 2x2
      // pixel quad and showed as a visible 2px checkerboard over every colony at full resolution.
      CP sx = prepCP(p + vec2(e, 0.), cc, seed, br, bi);
      CP sy = prepCP(p + vec2(0., e), cc, seed, br, bi);
      float hx = morphAt(m, sx, st, seed, w, w2, false).h;
      float hy = morphAt(m, sy, st, seed, w, w2, false).h;
      gPx = 1./max(s.ro, 8.);
      vec2 slope = vec2(hx - h0, -(hy - h0))/e * cb.w * (.55 + .45*cb.z);   // y flipped: screen y is down
      slope /= 1. + .9*length(slope);
      // micro-texture: fibres / grain as analytic normal perturbation
      float mf = m == 1 ? .42 : (m == 2 ? .40 : (m == 3 ? .22 : .30));
      float mamp = sf.fuzz*.22 + .03;
      vec3 mn = noised(s.q*mf + seed*13.);
      slope += (mn.yz*mf)*mamp;

      // ---- what the sky does to the colony's own body (weather.js): sun blossoms, cloud crust, night foxfire, rain water
      float dayK = smoothstep(.05, .5, gDay);
      float sunLive = max(w.x*dayK, gLamp*.85);                       // the cursor's borrowed sun blooms them too
      float rainC = smoothstep(.12, 1.2, w2.z);
      float ovK = smoothstep(.40, .85, w.y)*(1. - smoothstep(.08, .45, sunLive))*(1. - .75*rainC);
      float nightK = 1. - smoothstep(.05, .55, gDay);
      // moss: only where it is damp and the sun is not out. Clear and fair skies (sun high, humidity low) give 0.
      float mossWet = smoothstep(.62, .95, w.z)*(1. - smoothstep(.12, .55, w.x*dayK + gLamp*.5))*(1. - .55*smoothstep(.15, .6, gLamp));
      mossWet = max(mossWet, rainC*(1. - smoothstep(.2, .6, w.x*dayK)));
      float mossK = mossWear(seed)*mossWet;
      vec4 mc = vec4(0.); float mH0 = 0.;
      if (mossK > .02){
        float mHx, mHy;
        mc = mossTufts(s.q/s.ro, seed, s.rho, mossWet, mossK, uTime, true, mH0);
        mossTufts((s.q + vec2(e, 0.))/s.ro, seed, sx.rho, mossWet, mossK, uTime, false, mHx);
        mossTufts((s.q + vec2(0., e))/s.ro, seed, sy.rho, mossWet, mossK, uTime, false, mHy);
        slope += vec2(mHx - mH0, -(mHy - mH0))*s.ro/e*cb.w*1.4;
        slope /= max(1., length(slope)/1.6);
      }
      float crack = 0., crackLit = 0.;
      if (m == 4){
        // Cork: kintsugi cracks, emboss-lit by the low sun
        vec2 qn = s.q/s.ro;
        float rho = s.rho;
        float ribw = sf.thick;                       // distance-to-valley (0 at valley)
        float zone = smoothstep(.72,.08,rho) + .55*(1. - ribw)*smoothstep(.10,.30,rho)*smoothstep(.98,.62,rho);
        zone = sat1(zone);
        if (zone > .02){
          vec2 vq = qn*5.2 + seed*7. + vec2(vnoise(qn*3. + seed), vnoise(qn*3. + 5.))*.5;
          float gate = smoothstep(.30,.62, vnoise(qn*3.3 + seed*3. + 2.));
          float ce = vorEdge(vq);
          float wdt = .030 + .018*(1. - rho);
          crack = (1. - smoothstep(wdt*.35, wdt, ce))*zone*gate;
          vec2 vq2 = ((p + gLd*1.6 - cc.xy)/s.ro)*5.2 + seed*7. + vec2(vnoise((p + gLd*1.6 - cc.xy)/s.ro*3. + seed), vnoise((p + gLd*1.6 - cc.xy)/s.ro*3. + 5.))*.5;
          float ce2 = vorEdge(vq2);
          float c2 = (1. - smoothstep(wdt*.35, wdt, ce2))*zone*gate;
          crackLit = crack - c2;          // + : this pixel faces the light across the crack
        }
      }

      float cavity = sf.cav;
      vec3 nrm = normalize(vec3(-slope*1.25, 1.));
      float rel = (dot(nrm, gL) - gL.z)/(.35 + ll);
      float gain = gGain*.75;
      float shade = 1. + clamp(rel*gain, -.7, .6);
      vec3 alb = sf.alb;
      // pigment follows the day's sun
      alb = pigment(alb, w.x, w.w);
      alb = mix(alb, mc.rgb, mc.a);
      vec4 cr = vec4(0.); float crc = 0.;
      if (ovK > .02){ cr = crust(s.q/s.ro, seed, ovK*(1. - .92*sat1(mossK*1.6)), s.rho, crc); alb = mix(alb, cr.rgb, cr.a*(1. - mc.a)); cavity += crc*(1. - mc.a); }
      float fxn = 0., fxc = 0.;
      if (nightK > .02){ fxn = foxNet(s.q/s.ro, seed, uTime, fxc); alb *= 1. - .22*nightK*fxn; }

      vec3 lit = alb*gIllum*max(shade, .12)*shadeTint(rel)*(1. - .62*cavity);
      float lumL = dot(lit, vec3(.299,.587,.114));
      lit = mix(lit, vec3(lumL)*vec3(1.02,1.0,.97), sat1(shade - 1.)*.55*gDay);
      lit = lit/(1. + max(lumL - .72, 0.)*1.4);        // filmic shoulder: highlights roll off instead of clipping
      float glo = (sf.gloss*(.55 + .7*w.z) + rainC*.30)*(1. - cr.a*.75);
      vec3 Hh = normalize(gL + vec3(0.,0.,1.));
      float shin = mix(14., 150., sat1(1. - gCloud*.75));
      float spec = pow(max(dot(nrm, Hh), 0.), shin)*glo*(.30 + 1.1*w.x)*gKeyI;
      float fres = pow(1. - nrm.z, 2.2)*glo*.22;
      float sheen = sf.fuzz*pow(1. - nrm.z, 1.4)*.20*(.6 + .4*gDay);
      lit += spec*gKey + fres*gSky*.55 + sheen*mix(alb, gSky, .5)*.85;

      // cracks: dark core, gold along the lip that faces the sun
      if (m == 4){
        lit *= 1. - .62*crack;
        float lipL = sat1(crackLit*2.);
        vec3 gold = mix(vec3(.80,.62,.30), vec3(1.,.86,.52), w.x);
        lit += gold*lipL*(.18 + .75*w.x)*gKeyI*(1. - gCloud*.35);
        lit += (gKey*.35)*sat1(-crackLit*2.)*0.;
      }

      // honey: transmit the ground beneath, refracted and absorbed
      if (m == 5){
        float th = sf.thick;
        vec2 gs2;
        vec3 under = groundBase(p - slope*cc.z*.20 - gLd*th*3., gs2);
        vec3 absb = vec3(.30,.72,1.85)*(.22 + 1.05*th)*mix(.82, 1.22, sat1(w.x*.6 + .4*ringS(s.rho, st).g));
        vec3 T = exp(-absb);
        vec3 body = under*T*1.15 + C_AMBER*.16*(1. - T)*mix(vec3(.45,.5,.4), vec3(1.), gDay);
        // By night the ground beneath is near-black, so the drop would read as a hole. Translucent amber
        // keeps whatever light there is and glows from within: a warm in-scatter that fades out by day
        // (so the daylight look is unchanged) and swells with the drop's thickness, brightest at its heart.
        body += C_AMBER*vec3(.60,.46,.28)*(1. - gDay)*(.10 + .20*th*th)*(1. - .6*gCloud);
        body *= max(shade, .2)*shadeTint(rel)*(1. - .3*cavity);
        lit = body + spec*gKey*1.35 + fres*gSky*.7 + sf.fuzz*0.;
      }

      // after dark each colony carries its own light: its own pigment, lit from within. Brightest at the heart and
      // along the thick relief, falling away to the rim. 'glow' follows that station's air; 'lift' is the hover.
      {
        float glow = uLt[st].x*nightK, lift = uLt[st].y;
        float L2 = glow*.55 + lift*(.30 + .55*nightK);
        if (L2 > .004){
          float core = 1. - smoothstep(.0, 1.05, s.rho);
          float body = smoothstep(.0, .55, core)*(.55 + .45*max(shade - .4, 0.));
          vec3 lc = alb/max(max(alb.r, max(alb.g, alb.b)), .12);                       // the pigment's hue, normalised
          lc = mix(lc, vec3(1.,.93,.78), .22);                                         // a little warm, never a flat tint
          lit += lc*L2*(.26*core + .46*body)*(1. - .35*gDay);                          // cloud already dims 'glow' on the CPU
          lit *= 1. + .12*lift*(1. - gDay*.5);                                         // the hovered colony lifts a touch overall
        }
      }
      // night: foxfire along the veins and a glow in the heart
      lit += G_FOX*(fxn*.30 + fxc*.16)*nightK*(1. - gDusk*.6);
      // cloud: a pale film settles on the colony
      lit = mix(lit, vec3(.80, .82, .79)*gIllum, ovK*.14);
      // rain: water collects in the hollows, with a still reflecting surface and a dark meniscus
      if (rainC > .02){
        float lvl = cc.z*(.020 + .075*rainC)*(1. + .45*(fbm3(s.q*.05 + seed*9.) - .5));
        float wm = (1. - smoothstep(lvl - .004*cc.z, lvl + .004*cc.z, sf.h))*smoothstep(.06, .14, s.rho)*sat1(rainC*1.4);
        vec3 wc = waterShade(lit, p, .5, .22 + .50*rainC + .25*smoothstep(1.2, 3., w2.z));
        lit = mix(lit, wc, wm);
        lit *= 1. - .24*4.*wm*(1. - wm);
      }

      // translucent skirts show the ground through
      float aEdge = cov*(1. - sf.tr);
      col = mix(col, lit, aEdge);
      gN = nrm;
    }
  }

  // ---- condensation droplets: precip + dew, lensing whatever is below
  {
    float dd = .020 + .55*sat1(precipL/1.5) + .07*gCloud*sat1((wl.z - .8)*5.);
    dd *= mix(.5, 1., gDay);
    dd *= 1. - puddleG;                          // rain makes puddles, not beads
    vec4 a = drops(p, dd*.30, 13., 3.);
    vec4 b = drops(p + 40., dd*.22, 23., 9.);
    vec4 dr = a.w*0. + (a.z > b.z ? a : b);
    float inside = step(.0001, abs(dr.z));
    col *= 1. + dr.z*.16*inside;
    col *= 1. - dr.w*.20*inside*(.4 + .6*gDay);
    col *= 1. + clamp(dr.x*gGain*.45, -.5, .5)*inside;
    col += gKey*dr.y*.32*gKeyI*inside*(.4 + .6*(1. - gCloud));
  }

  // ---- mist veil
  {
    vec3 veil = mix(vec3(.16,.20,.19), vec3(.94,.93,.89), gDay);
    veil = mix(veil, vec3(.96,.80,.66), gDusk*.7);
    float k = gCloud*(.06 + .18*mist);
    col = mix(col, veil, k*mix(.35, 1., gDay));
  }

  // ---- breath: an expanding ripple + a spore burst from a colony
  if (uBr.z >= 0. && uBr.z < 3.6){
    vec2 dq = p - uBr.xy; float d = length(dq);
    float a = uBr.z, fade = sq(1. - a/3.6);
    int bst = int(uBr.w + .5);
    float rB = uCol[bst].z;
    float rr = rB*(.95 + 1.15*(1. - exp(-a*.75)));
    float x = (d - rr)/(R0*.055);
    float ring = exp(-x*x);
    float dr_ = -2.*x*ring;
    vec2 dir = dq/max(d, 1e-3);
    float relB = dot(dir, gLd)*dr_;
    col *= 1. + (relB*.20 + ring*.05)*fade*(.55 + .45*gDay);
    col += C_LICHEN*ring*.08*fade*(1. - gDay);
    float x2 = (d - rr*.72)/(R0*.035);
    col *= 1. + exp(-x2*x2)*.05*fade;
    float x3 = (d - rr*1.18)/(R0*.03);
    col *= 1. - exp(-x3*x3)*.05*fade*(.5 + .5*gDay);
    // spores: a burst of seeds flung from the colony edge, drifting downwind as they travel
    vec2 wtd = windTo(uW2[bst].y);
    vec3 spc = sporeTint(int(uCol[bst].w + .5));
    vec2 dq2 = dq - wtd*a*(6. + uW2[bst].x*.9);
    float d2 = length(dq2);
    float th2 = atan(dq2.y, dq2.x);
    float spr = 0.;
    for (int L = 0; L < 3; L++){
      float N = L == 0 ? 34. : (L == 1 ? 55. : 89.);
      float u = (th2/TAU + .5)*N, id = floor(u), fu = fract(u);
      float h1 = hash21(vec2(id, float(L)*7. + 13.)), h2 = hash21(vec2(id, 5. + float(L)));
      float prog = 1. - exp(-a*(.55 + .7*h1));
      float rs = rB*(.96 + 1.45*h1)*prog;
      float perp = (fu - (.25 + .5*h2))*TAU*max(d2, 1.)/N;     // px across the angular cell
      float dist = length(vec2(perp, d2 - rs));
      float rad = (1.2 + 1.7*hash21(vec2(id, 77. + float(L))))*(1. - a/4.2);
      spr = max(spr, smoothstep(rad, rad*.3, dist)*step(rB*.94, rs)*(.55 + .45*h1));
    }
    float sfade = smoothstep(0., .35, a)*(1. - smoothstep(1.6, 3.6, a));
    vec3 sc2 = mix(spc, spc*.62, .5 + .5*gDay);
    col = mix(col, sc2*mix(gIllum, vec3(1.), .5), spr*sfade*.92);
    col *= 1. - .12*spr*sfade*gDay;
  }

  // ---- borrowed sun: a soft warm pool under the cursor
  if (uPtr.z > .003){
    vec2 dq = p - uPtr.xy; float sg = uPtr.w;
    float f = exp(-dot(dq,dq)/(2.*sg*sg))*uPtr.z;
    vec3 ld = normalize(vec3(-dq, sg*.7));
    float rl = max(dot(gN, ld) - ld.z*.9, 0.);
    vec3 lamp = mix(vec3(1.,.80,.50), vec3(1.,.90,.72), gDay);
    col *= 1. + f*mix(.20, .07, gDay);
    col += lamp*f*(rl*1.15 + .035)*mix(.9, .5, gDay);
    // in the dark the lamp is the only warm thing in the field: a visible pool, with a brighter heart
    col += lamp*(f*.060 + f*f*.075)*(1. - gDay)*(1. - gDusk*.5);
  }

  col = softclip(col*.985);
  // dither against banding in the dark gradients
  col += (hash21(gl_FragCoord.xy + fract(uTime)*17.) - .5)/255.;
  oCol = vec4(clamp(col, 0., 1.), 1.);
}
`;
