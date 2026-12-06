// What the sky does to the colonies themselves (not only to the ground around them). Included after morphs.js,
// so fbm3 / vorEdge / the g* lighting globals are in scope. Four transformations, each driven by that station's
// real weather (see the colony block in field-frag.js for the weights):
//
//   sun    a composed bouquet of British and Irish flowers and foliage (blossoms.js, drawn as a layer by life/bloom.js) appears as a flat printed graphic,
//          then comes alive: petals lift into relief, stamens rise, the heads sway. Each part wakes at its own
//          threshold, so the colony fills in as the sun strengthens rather than switching.
//   cloud  a grey lichen crust spreads in from the rim, in flaky plates with dark seams, and a pale film settles.
//   night  foxfire runs along the colony's veins, pulsing outward very slowly.
//   rain   real water: it pools in the colony's hollows and in irregular puddles on the agar, with a still
//          sky-reflecting surface, a darker wet shore and ripples where drops land. Replaces the droplets.

export const GLSL_WEATHER = /* glsl */`
float gLamp = 0.;                       // the borrowed-sun pool at this pixel (0..~.9), set in main()


// ---------------------------------------------------------------- CLOUD: lichen crust creeping in from the rim
vec4 crust(vec2 q, float seed, float k, float rho, out float cav){
  cav = 0.;
  if (rho < mix(1.10, .52, k) - .32) return vec4(0.);        // ragged edge is at most +-.23: nothing to do this far in
  float n = fbm3(q*3.4 + seed*19.);
  float edge = mix(1.10, .52, k) + (n - .5)*.46;               // where the crust begins; ragged
  float m = smoothstep(edge - .05, edge + .07, rho);
  if (m < .003) return vec4(0.);
  vec2 wq = q*3.1 + .55*vec2(fbm3(q*2.4 + seed*5.), fbm3(q*2.4 + seed*5. + 7.));
  float ed = vorEdge(wq + seed*13.);                            // a few broad plates, warped so no two are alike
  float seam = 1. - smoothstep(.015, .075, ed);
  float n2 = fbm3(q*6. + seed*7. + 4.);
  vec3 grey = mix(C_SAGE*.95, C_AGAR*1.00, smoothstep(.40, .80, n));
  grey = mix(grey, G_MOSSL*.92, .45*smoothstep(.50, .80, n2));   // greener where the crust is thick
  grey *= .93 + .14*n2;
  grey *= 1. - .16*seam;
  cav = m*seam*.22;
  return vec4(grey, m*.90);
}

// ---------------------------------------------------------------- NIGHT: foxfire in the veins
float foxNet(vec2 q, float seed, float t, out float core){
  vec2 wq = q*2.6 + .60*vec2(fbm3(q*2.0 + seed*3.), fbm3(q*2.0 + seed*3. + 9.));
  float ed = vorEdge(wq + seed*23.);
  float vein = 1. - smoothstep(0., .034, ed);
  float rho = length(q);
  float pulse = .5 + .5*sin(rho*7. - t*.55 + seed*6.28 + 2.*vnoise(q*3. + seed));
  core = exp(-rho*rho*6.)*(.62 + .38*sin(t*.4 + seed*9.));
  return vein*(.28 + .72*pulse*pulse)*(1. - smoothstep(.92, 1.05, rho));
}

// ---------------------------------------------------------------- RAIN: water
// concentric ripples where drops land; h = height, grad = its slope. Two layers of cells, one drop per cell per cycle.
float ripples(vec2 p, float t, float rate, out vec2 grad){
  float h = 0.; grad = vec2(0.);
  for (int L = 0; L < 2; L++){
    float cs = L == 0 ? 36. : 54.;
    vec2 g = p/cs + float(L)*7.31; vec2 id = floor(g), f = fract(g);
    vec2 hs = hash22(id + float(L)*13.7);
    float on = step(.30, hs.x);
    float ph = fract(t*rate*(.55 + .6*hs.y) + hash21(id + 4.1));
    vec2 c = .36 + .28*hash22(id + 9.3);
    vec2 dv = (f - c)*cs; float r = length(dv);
    float rad = ph*cs*.34, w = 1.7 + 1.6*ph;
    float x = (r - rad)/w;
    float env = exp(-x*x)*sq(1. - ph)*on;
    h += env*cos(x*2.4);
    float dr = env*((-2.*x)*cos(x*2.4) - 2.4*sin(x*2.4))/w;
    grad += dr*dv/max(r, 1e-3);
  }
  return h;
}

// the surface of the water over whatever lies beneath: dark and cool through the depth, the sky on top,
// the key light as a highlight on the ripples
vec3 waterShade(vec3 under, vec2 p, float depth, float rate){
  vec2 gr; float rh = ripples(p, uTime, rate, gr);
  vec3 n = normalize(vec3(-gr*.60, 1.));
  float cl = fbm3(p*.004 + n.xy*.9 + vec2(uTime*.010, 0.));
  vec3 sky = mix(gSky*.78, gSky*1.10, cl);
  vec3 w = under*vec3(.58, .66, .71)*(1. - .22*depth);
  w = mix(w, sky, .36 + .12*depth + 1.4*(1. - n.z));
  vec3 Hh = normalize(gL + vec3(0., 0., 1.));
  float spec = pow(max(dot(n, Hh), 0.), 80.)*gKeyI*(.30 + .70*(1. - gCloud*.6));
  w += gKey*spec*.55 + rh*.05*gIllum;
  return w;
}

// puddles on the agar: irregular pools that grow with the rain
vec3 puddleGround(vec3 col, vec2 p, float K, float ex){
  if (K < .01) return col;
  vec2 w0 = p*.0048; w0 += .35*vec2(fbm3(w0*2.3 + 5.), fbm3(w0*2.3 + 12.));
  float pm = fbm3(w0*1.8 + 31.);
  float thr = mix(.76, .56, K) - .07*ex;
  float inside = smoothstep(thr, thr + .012, pm);
  float rim = smoothstep(thr - .05, thr - .004, pm)*(1. - inside);       // the wet, darkened shore
  float depth = smoothstep(thr, thr + .10, pm);
  col *= 1. - .22*rim;
  vec3 wc = waterShade(col, p, depth, .22 + .50*K + .25*ex);
  col = mix(col, wc, inside);
  float edge = 4.*inside*(1. - inside);
  col *= 1. - .10*edge;
  return col;
}
`;
