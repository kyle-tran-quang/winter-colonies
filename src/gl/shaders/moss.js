// Moss on the colonies, after the watercolour reference: lime-green tufts crowding the edges and ridges of a
// body, dark green pooled in the hollows between them, a few thin reddish stalks and pale feathery fronds
// standing up. It is a layer on the colony itself (included before weather.js; needs only common.js + palette).
//
// Weather: `wet` 0..1 is how mossy the sky is (0 in clear and fair weather: nothing is drawn at all). It comes from
// the field shader and is the same signal the connector moss uses (see gl/veins.js), so the whole piece agrees.
//
// Which colonies wear moss is a fixed property of the colony's seed (mossWear), so it is the same on every load
// and a colony is either mossy or bare. Roughly half the colonies are mossy, and they differ in how much.

export const GLSL_MOSS = /* glsl */`
// how much of the colony is mossy, 0..1, decided by its seed alone (about half the colonies wear none)
float mossWear(float seed){ return smoothstep(.50, .80, fract(seed*7.31 + .17)); }

// A mossy rim, as one continuous ragged mass (not discrete blobs): lumpy noise decides where it is thick, a rough
// edge decides where it stops, dark speckle sits in it like the dabs in the watercolour, and a few thin reddish
// stalks stand up. Returns rgb + coverage; H = height in colony radii.
// q is in colony radii (|q|<1), rho the normalised radius; wet 0..1; k = wear * wet (how much of the colony it takes)
vec4 mossTufts(vec2 q, float seed, float rho, float wet, float k, float t, bool full, out float H){
  H = 0.;
  if (k < .02 || rho < .40) return vec4(0.);
  vec2 sq_ = q + seed*31.;
  float lump = vnoise(sq_*8.5)*.55 + vnoise(sq_*17.)*.30 + vnoise(sq_*36.)*.15;      // 0..1, small lumps
  float broad = vnoise(sq_*2.6 + 7.);                                                // large-scale: which stretches are mossy
  float rough = (vnoise(sq_*21. + 2.) - .5)*.07 + (vnoise(sq_*6. + 9.) - .5)*.16;
  float reach = mix(.94, .50, k) + (broad - .5)*.34 + rough;                         // inner edge of the moss
  float inB = smoothstep(reach - .02, reach + .05, rho)*(1. - smoothstep(1.00, 1.08, rho));
  float clump = smoothstep(.55, .72, broad)*smoothstep(.48, .90, rho)*k;            // isolated clumps further in
  float m = max(inB, clump);
  float cover = m*smoothstep(.34, .50, lump + .12*m)*(.80 + .20*smoothstep(.1, .6, wet));
  if (cover < .004) return vec4(0.);
  float crown = smoothstep(.55, .85, lump);
  // thin reddish stalks standing out of the moss, sparse and tall
  float stalk = 0.;
  vec2 gs = q*7. + seed*13.; vec2 gi = floor(gs), gf = fract(gs) - .5;
  float hs = hash21(gi + seed*3.7);
  if (hs > .90 && wet > .15 && cover > .3){
    float an = (hash21(gi + 5.3) - .5)*1.4 + 1.2;
    vec2 dv = vec2(cos(an), sin(an));
    float L = .30 + .24*hash21(gi + 8.1);
    float tt = clamp(dot(gf, dv)/L, 0., 1.);
    float sd = length(gf - dv*tt*L) - mix(.040, .012, tt);
    stalk = (1. - smoothstep(-.01, .03, sd))*step(0., dot(gf, dv))*(1. - smoothstep(.9, 1., tt));
  }
  H = cover*(.028 + .075*lump) + stalk*.05;
  if (!full) return vec4(0.);

  float spk = step(.80, hash21(floor(q*58. + seed*17.)))*smoothstep(.15, .6, cover);   // dark dabs, like the reference
  vec3 lime = mix(vec3(.62,.73,.26), vec3(.76,.84,.34), crown);
  vec3 deep = vec3(.28,.40,.16);
  vec3 col = mix(deep, lime, smoothstep(.30, .80, lump));
  col = mix(col, vec3(.86,.90,.50), crown*crown*.32*smoothstep(.2, .7, wet));          // wet crowns catch light
  col = mix(col, G_MOSSDRY*1.05, (1. - smoothstep(.15, .55, wet))*.55);               // barely-damp moss is duller
  col = mix(col, deep*.62, spk*.55);
  col = mix(col, vec3(.64,.34,.20), stalk*.9);
  col *= .78 + .22*smoothstep(.2, .7, lump);
  return vec4(col, max(cover, stalk)*.97);
}
`;

// ---------------------------------------------------------------- connector moss (used by veins.js)
// Moss that grows along the connectors, hugging the tube's edges and leaving the tube itself showing. Drawn in the
// veins fragment shader. It is made of irregular clumps (noise along the tube, not evenly spaced cells), thick in
// some stretches and absent in others, with a rough outer edge. `wet` is the mean wetness of the two end stations
// (0 = nothing at all, clear weather). `along` is position along the tube (px); `a` the cross offset in tube
// half-widths (0 centre, 1 the wall, >1 beyond it).
export const GLSL_VEIN_MOSS = /* glsl */`
float vh1(float n){ return fract(sin(n)*43758.5453); }
float vmn(float x){ float i = floor(x), f = fract(x); f = f*f*(3. - 2.*f); return mix(vh1(i*12.9898), vh1((i + 1.)*12.9898), f); }
// returns xyz = colour, w = coverage (0 when dry)
vec4 veinMoss(float along, float a, float cls, float seed, float wet, float hw){
  if (wet < .05) return vec4(0.);
  float u = along + seed*91.;
  // where along the tube it grows: broad stretches, then lumps within them
  float broad = vmn(u/46.) * .65 + vmn(u/17. + 3.) * .35;
  float lump  = vmn(u/6.5 + 7.) * .6 + vmn(u/2.6 + 1.) * .4;
  float grow = smoothstep(.40 - .20*wet, .70 - .20*wet, broad)*(.62 + .38*lump);
  // how far it reaches beyond the wall (in tube half-widths); rough edge from fine noise
  float thin = 1. - smoothstep(.9, 2.6, hw);                 // 1 on fine branches, 0 on the trunk
  float reach = (.35 + 1.15*grow)*(.55 + .65*wet)*(1. + 1.6*thin) + (lump - .5)*.35 + .9*grow*lump*lump;
  float beyond = a - 1.;                                  // 0 at the wall
  float inner = mix(smoothstep(.55, 1.0, a), 1., thin*.85);   // thick trunk keeps its core; fine branches are moss throughout
  float body = (1. - smoothstep(reach*.55, reach, beyond))*inner*step(.05, grow);
  if (body < .01) return vec4(0.);
  float crown = smoothstep(.45, .9, lump*grow + .15);
  float spk = step(.82, vh1(floor(along*.9)*3.7 + floor(a*5.)*11.1 + seed*5.));
  vec3 lime = mix(vec3(.60,.72,.25), vec3(.76,.84,.34), crown);
  vec3 col = mix(vec3(.28,.40,.16), lime, smoothstep(.15, .9, body*.7 + lump*.5));
  col = mix(col, vec3(.63,.68,.50), (1. - smoothstep(.10, .5, wet))*.6);      // damp-only moss is pale and dull
  col = mix(col, vec3(.20,.30,.12), spk*.45*body);
  return vec4(col, smoothstep(.05, .45, body)*.93*smoothstep(.05, .30, wet));
}
`;
