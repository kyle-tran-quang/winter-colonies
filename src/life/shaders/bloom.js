// The sunny-day bouquets as their own layer, drawn above the colonies and the connectors (not printed into the
// colony shader). One instanced quad per station, larger than the colony, so the flowers reach past its rim, lift
// off it with relief and a soft cast shadow, and sway. The bouquet itself (species, colourways, "printed -> alive"
// stages) is gl/shaders/blossoms.js, unchanged; this file only places it, lights it and shadows it.
//
// Per instance (uniform arrays, six stations):
//   uBq  x, y (css px, colony centre), U (css px: one bouquet unit = 1.25 colony radii), life 0..1 (eased on the CPU)
//   uBs  seed, cloud, alpha, 0

import { GLSL_COMMON } from '../../gl/shaders/common.js';
import { GLSL_PALETTE } from '../../gl/shaders/palette-glsl.js';
import { GLSL_BLOSSOMS } from '../../gl/shaders/blossoms.js';

export const EXT = 1.65;            // half-size of the quad in bouquet units: the bouquet itself stays within ~.9, the rest is shadow

export const VS = `#version 300 es
precision highp float;
uniform vec4 uBq[6];
uniform vec2 uView;
out vec2 vQ;
flat out int vI;
void main(){
  int i = gl_InstanceID;
  vec2 corner = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1))*2. - 1.;
  vec4 b = uBq[i];
  vI = i; vQ = vec2(0.);
  if (b.w < .015 || b.z < 1.){ gl_Position = vec4(2., 2., 2., 1.); return; }
  vQ = corner*${EXT.toFixed(2)};
  vec2 sp = b.xy + vQ*b.z;
  gl_Position = vec4(sp.x/uView.x*2. - 1., 1. - sp.y/uView.y*2., 0., 1.);
}`;

export const FS = `#version 300 es
precision highp float;
precision highp int;
in vec2 vQ;
flat in int vI;
out vec4 oCol;
${GLSL_COMMON}
${GLSL_PALETTE}
${GLSL_BLOSSOMS}
uniform vec4 uBq[6];
uniform vec4 uBs[6];

void main(){
  vec4 b = uBq[vI], bs = uBs[vI];
  float U = b.z, life = b.w, seed = bs.x, cloud = bs.y;
  float day = uSky.x, dusk = uSky.y;
  vec3 gL = normalize(uL);
  float ll = length(gL.xy); vec2 gLd = ll > 1e-3 ? gL.xy/ll : vec2(0., 1.);   // toward the light, screen space, y down

  // the whole bouquet opens out of the colony's heart as the sun builds, and turns a little in the air
  float grow = mix(.72, 1., smoothstep(0., .55, life));
  vec2 q = vQ;
  float turn = .045*sin(uTime*.31 + seed*20.) + .02*sin(uTime*.83 + seed*7.);
  vec2 qs = bRot(q, turn)/grow;
  float Ug = U*grow;
  float aaq = 1.35/Ug;
  float eq = 1.1/Ug;                                     // one forward-difference step: 1.1 css px, as the colonies use

  // jitter for the shadow taps (interleaved gradient noise: banding becomes penumbra)
  float jit = fract(52.9829189*fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715)))) - .5;
  float tanE = clamp(gL.z/max(ll, .08), .30, 2.6);

  // one call site: tap 0 is the colour and height here, 1-2 the relief, 3-5 the height toward the light (shadow)
  float Ht[6]; vec4 c0 = vec4(0.);
  for (int j = 0; j < 6; j++){
    vec2 off = j == 0 ? vec2(0.) : (j == 1 ? vec2(eq, 0.) : (j == 2 ? vec2(0., eq) : gLd*(.05 + .075*float(j - 3) + .02*float(j - 3)*float(j - 3))*(1. + .35*jit)));
    vec4 cj = bouquet(qs + off, int(mod(floor(seed*6. + 1e-3), 6.)), seed, life, uTime, aaq, j == 0, Ht[j]);
    if (j == 0) c0 = cj;
  }

  // light: the same raking model as the colonies (a little brighter by night so small things read)
  float gGain = (1.45 - .55*cloud)*(.6 + .8*(1. - gL.z));
  vec3 gIllum = mix(vec3(.46,.54,.50), vec3(1.), day);
  gIllum = mix(gIllum, vec3(1.,.80,.62)*.97, dusk*.8);
  vec3 gKey = mix(vec3(.55,.66,.62), vec3(1.,.97,.91), day);
  gKey = mix(gKey, vec3(1.,.74,.48), dusk*.85);
  vec3 gSky = mix(vec3(.30,.36,.34), vec3(.90,.91,.90), day);
  gSky = mix(gSky, vec3(.95,.74,.55), dusk*.7);
  float gKeyI = mix(.30, 1., day);

  vec2 slope = vec2(Ht[1] - Ht[0], -(Ht[2] - Ht[0]))/eq*1.35;
  slope /= max(1., length(slope)/1.5);
  vec3 nrm = normalize(vec3(-slope*1.25, 1.));
  float rel = (dot(nrm, gL) - gL.z)/(.35 + ll);
  float shade = 1. + clamp(rel*gGain*.75, -.7, .6);
  vec3 cool = vec3(.95,.975,1.02), warm = vec3(1.02,1.0,.975);
  vec3 tint = mix(vec3(1.), mix(cool, warm, smoothstep(-.35, .35, rel)), (.35 + .65*day)*(1. - cloud*.45));
  vec3 lit = c0.rgb*gIllum*max(shade, .12)*tint;
  float lum = dot(lit, vec3(.299,.587,.114));
  lit /= 1. + max(lum - .72, 0.)*1.4;
  vec3 Hh = normalize(gL + vec3(0., 0., 1.));
  float shin = mix(14., 150., sat1(1. - cloud*.75));
  float spec = pow(max(dot(nrm, Hh), 0.), shin)*.45*(.30 + 1.1*life)*gKeyI;
  lit += spec*gKey + pow(1. - nrm.z, 2.2)*.10*gSky;

  // cast shadow on whatever is below: something toward the light stands taller than the ray to the sun
  float sh = 0.;
  if (c0.a < .98){
    for (int k = 0; k < 3; k++){
      float st = .05 + .075*float(k) + .02*float(k*k);
      st *= 1. + .35*jit;
      sh = max(sh, smoothstep(st*tanE - .008, st*tanE + .035, Ht[3 + k])*(1. - st*2.2));
    }
  }
  float shK = sh*(.55 - .17*cloud)*(.35 + .65*day + .5*dusk)*smoothstep(.02, .25, life);

  float a = c0.a*bs.z;
  float sa = shK*.66*(1. - c0.a)*bs.z;
  vec3 shC = vec3(.045,.060,.095);
  oCol = vec4(lit*a + shC*sa, clamp(a + sa, 0., 1.));
}`;
