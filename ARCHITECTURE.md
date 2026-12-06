# Winter Colonies — architecture & module contract

Static site. Vanilla ES modules + WebGL2 + WebAudio. No bundler, no framework, no image/audio assets.
Serve with `python3 -m http.server`, open `index.html`.

## What it is
A generative artwork. Six colonies, one per Irish weather station, grow and change with **real, live**
data. Overcast winter = moths and quiet cultures; real sun = moths turn into butterflies.
Thesis: winter is not something to survive. Low raking light gives texture and relief; the seasons turn.
**Never fabricate data.** Everything on screen traces to Open-Meteo, Met Éireann, or the solar equations.

## Already built (do not rewrite; read them)
| File | Purpose |
|---|---|
| `src/data/solar.js` | `sunPosition(date,lat,lon)`, `sunTimes(y,m,d,lat,lon)`. Verified vs Open-Meteo to ≤1.2 min. |
| `src/data/sources.js` | `STATIONS`, `DataFeed` (`feed.om[i]`, `feed.met[id]`, `feed.status`, `feed.omAt`) |
| `src/data/model.js` | `Model`: smoothed per-station state, sun, day/dusk, ring texture, facts. See below. |
| `src/layout.js` | `computeLayout(w,h)` → `{stations:[{i,id,x,y,r}], edges, labelRect, portrait, R}`; `stationAt()` |
| `src/palette.js` | `PAL`, `SPECIES`, `rgb01(hex)` |
| `src/gl/util.js` | `createProgram`, `FULLSCREEN_VS`, `drawFullscreen`, `createTexture`, `createFBO` |
| `src/bus.js` | event bus |
| `src/main.js` | composition root + frame loop. Loads modules (below) independently |
| `src/gl/field-stub.js` | throwaway placeholder field (`?field=stub`) |

## Module contract
Each module file `export default function create(ctx)` (may be async) and returns an object with any of
`update(ctx, dt)`, `render(ctx)`, `resize(ctx)`, `dispose()`. Missing/throwing modules are skipped.
Draw order is fixed in `main.js` `MODULES`: **field → veins → swarm** (render phase), then ui modules.

`ctx` has: `gl, canvas, feed, model, bus, STATIONS, ui (div#ui), overrides, view{w,h,dpr,pw,ph}, layout,
time, reduced, pointer{x,y,down,active}, mod{key→instance}, quality`.
- `view.w/h` are CSS px. `view.pw/ph` are drawing-buffer px. `view.dpr = pw/w`.
- Layout and pointer coordinates are CSS px, origin top-left, y down. In GLSL convert with
  `vec2 p = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y) / uDpr;`
- Render modules are called with the default framebuffer bound and viewport set. **Restore** that state
  (bind FBO null, viewport to `view.pw × view.ph`, blending state) if you change it. Enable blending
  yourself where you need it and disable afterwards.
- No module may call `gl.clear` except `field`.

### `model` (read-only for everyone except main)
- `model.stations[i]` → `{sun 0..1, cloud 0..1, humidity 0..1, temp °C, wind km/h, windDir° (from), precip mm, pressure hPa}`  (eased)
- `model.day` 0 night…1 day; `model.dusk` 0..1 warm-twilight weight; `model.now` Date; `model.sunPos {azimuth, elevation}`
- `model.lightVector()` → unit `[x,y,z]` toward the light in screen space (x right, y **up**, z out of the field). Never zero, even at night.
- `model.rings` Uint8Array `RING_W(512) × 6 rows × RGBA`, `model.ringsVersion` bumps on re-bake → re-upload then.
  Row i = station i. x=0 centre (oldest day) → x=511 edge (today). R weekly ridge, G sunshine/daylight that day, B day-boundary hairline.
- `model.facts(i)` → `{dayLen s, delta s, sunToday s, sunrise, sunset, station}` or null
- `model.yearCurve(lat,lon)` → 53 daylight-hours samples (Jan→Dec); `model.doy()`; `model.solsticeInfo()`
- `feed.om[i]`/`feed.met[id]`/`feed.status ('live'|'cached'|'offline')`/`feed.omAt` (ms epoch of last good response)
- `ctx.overrides` — dev query overrides `?t= &sun= &cloud= &rain= &wind=`; `.active` true when previewing. Show "preview" in the label when active.

### Bus events
`transform {i,x,y,to}` swarm→sound · `breathe {i,x,y}` cursor→field/swarm/sound/label ·
`bud {x,y}` cursor→sound · `hover {i}` cursor→label (i=-1 none).
The cursor module also exposes `ctx.mod.cursor.buds` (array `{x,y,r0,born,seed}`, ≤12, CSS px, `born` in ctx.time seconds) and
`ctx.pointer` is kept current by cursor.js. `breathe` is also stored as `ctx.mod.cursor.breath = {i,x,y,t}` (t = ctx.time).

## Modules to build (one owner each; do not edit another's files)
| Key | File | Owner brief |
|---|---|---|
| field | `src/gl/field.js` (+ `src/gl/shaders/*.js` as string exports) | Substrate + six colonies + rings + reaction-diffusion + buds + inhibition zones |
| veins | `src/gl/veins.js` | Slime-mould network between stations with travelling pulses |
| swarm | `src/life/swarm.js` | Moths/butterflies, instanced, state machine, emits `transform` |
| cursor+label+scrub | `src/ui/cursor.js`, `label.js`, `scrub.js`, and CSS in `src/ui/ui.css` | Interaction, specimen tag, hidden time-scrub |
| sound | `src/audio/soundscape.js` | Optional generative sound |

## Design rules (non-negotiable)
- **Minimal text.** One serif (Gambetta, self-hosted at `fonts/`, regular + italic). Hairlines, ticks.
  No glass cards, no glow orbs, no emoji, no purple/teal gradients, no Inter/Space Grotesk, no generic "calm" imagery.
- **Matte & pigmented**, like ceramic glaze / risograph / lichen — not a microscope photo. Palette from `palette.js`.
- **Slow.** Breathing pace. No flashes, no strobing, nothing frantic. Respect `ctx.reduced` (slow/freeze motion, keep it beautiful).
- **Winter is the hero.** Overcast December is the default state and must be gorgeous: low raking light
  (`model.lightVector()`), long shadows, deep relief. Sun is a *transformation*, not the baseline.
- **Every parameter traces to data or the sun.** If it doesn't, cut it.
- Even at night the field is never black (`PAL.peat`/`moss`, a faint lichen light).
- Performance: target 60 fps on a laptop iGPU at DPR≤2. Keep fragment loops bounded; avoid per-pixel loops over 6 colonies × heavy FBM — branch by nearest colony.
- Must not throw on a lost context, missing data (`feed.om === null`), or `feed.status==='offline'`.

## Verification (every owner)
Screenshots via `node /tmp/wc-tools/shot.mjs "<query>" out.png [waitMs] [w] [h] [dpr]` (server on :8731 already running; Chrome headless with SwiftShader).
Query examples: `?only=field`, `?t=2026-06-21T12:00&sun=0.9&cloud=0.1` (sunny noon), `?t=2026-12-05T20:00` (night), `?t=2026-12-05T08:00` (dawn), `?t=2026-12-05T15:50` (dusk), `?cloud=1&rain=0.8&wind=40`.
Look at your screenshots with the Read tool and critique them honestly before reporting. Report what you could NOT verify.
