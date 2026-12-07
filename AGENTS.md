# AGENTS.md

Guidance for AI coding agents working on Winter Colonies. Read `ARCHITECTURE.md` for the module contract and `README.md` for what the piece is.

## What this is
A generative artwork, not a dashboard. Six colonies (one per Irish weather station) respond to real, live daylight and weather. Calm, matte, minimal text. Winter is the hero state; sun is a transformation.

## Run
```sh
python3 -m http.server 8731      # then open http://127.0.0.1:8731
```
No build step, no dependencies. Vanilla ES modules, WebGL2, WebAudio. Do not add a bundler or framework.

## Rules that matter
1. **Never fabricate data.** Every number on screen comes from Open-Meteo, Met Éireann, or `src/data/solar.js`. Missing data shows an en dash, never a plausible number. If a fetch fails, keep the last real data and say how old it is.
2. **Do not hammer Open-Meteo.** It is rate limited (5000 calls/hour per IP, shared with everything you test). Live fields refresh every 5 min, the 60-day history once an hour, and a 429 backs off for `Retry-After` (persisted across reloads). Never call it in a loop while testing; replay fixtures instead (below).
3. **Keep the look.** Matte, pigmented, ceramic/risograph/lichen. No purple/teal gradients, glow orbs, glass cards, emoji, or Inter/Space Grotesk. One serif (Gambetta, self-hosted in `fonts/`). Palette lives in `src/palette.js`.
4. **Slow.** Breathing pace, no flashes. Respect `ctx.reduced`.
5. **Winter first.** Overcast December must look beautiful on its own. The fauna is an accent: keep it sparse.
6. **Every visual parameter traces to a data field or the sun.** If it doesn't, cut it.

## Layout
```
src/main.js        composition root + frame loop + resolution governor
src/data/          sources.js (feeds, cache, back-off), model.js (smoothed state), solar.js
src/gl/            field.js + shaders/ (substrate and colonies, ~85% of frame cost), veins.js,
                   rd-core.js + rd-worker.js (reaction-diffusion bake, runs once in a Worker)
src/life/          swarm.js (moths and butterflies), flora.js (plants and fungi that answer to the weather; shaders in life/shaders/flora.js)
src/ui/            cursor.js, label.js, scrub.js (real archive weather), sim.js ("simulate": sliders and sky words, clearly labelled as a simulation), ui.css
src/audio/         soundscape.js
```
Modules are `export default function create(ctx)` returning `{update, render, resize, dispose}`; one failing module is skipped, not fatal. Do not edit another module's files without reason; shared files are `main.js`, `layout.js`, `bus.js`, `palette.js`, `data/*`.

## Testing without the live API
Screenshots use headless Chrome with SwiftShader. Dev query flags (always labelled "preview" in the tag):
`?t=2026-06-21T12:00&sun=0.9&cloud=0.1&wind=20&rain=0` · `?quality=1` (pin resolution, disable the governor) · `?only=field,label` (load a subset).

Without `quality=1`, software rendering drops to half resolution and screenshots mislead. Software frame times (100+ ms) are not GPU numbers; only compare ratios.

## Micro-pattern
Colony surface pattern (coral, labyrinth, spots, Cork's felt, Dublin's frill) comes from a Gray-Scott simulation baked once in a Worker into an RGBA8 atlas, then blended per colony from temperature, humidity and sun. No per-frame simulation and no float render targets are needed. The pattern fades out by its wavelength in device pixels so the 1x frame stays calm; Cork's felt strength scales with dpr. If the bake is late the old look shows, with no pop.

## Known gotchas (each one cost time)
- **No `dFdx`/`dFdy` for relief.** Screen-space derivatives are per 2×2 quad and produced a visible checkerboard. Relief uses a forward difference in `field-frag.js`, and `ringS()` in `morphs.js` is a 5-tap low-pass for the same reason.
- **Met Éireann observations are newest-first today** but the endpoint is undocumented; the code sorts by time, don't rely on order. Galway's endpoint silently returns Dublin Airport, so it isn't used.
- **The year curve is a rolling year from 21 June**, not January–December, so December sits mid-trough and the climb is visible.
- **The day-length sentence must never be truncated.** The curve wraps below it instead.
- **Night is never black.** Translucent forms (Belmullet's amber) need an in-scatter term or they read as holes.
- **Python `urllib` fails TLS here**; use `curl` for downloads. Do not disable verification.
- **`//` comments swallow the rest of a one-line statement list.** Check the statements after an inline comment still run.

## Colony weather (`gl/shaders/weather.js`)
Costs about 25% on top of the field alone (243 ms to ~305 ms under SwiftShader; ratios only). A bisect found the cost is mostly the *code*, not the running effect: the blossom function, inlined three times for relief, added ~80 ms even in skies where it never runs. Fixing that (one call site, folded leaves) took it from ~357 to ~305. Disabling an effect with `if (false)` is a fair way to measure it. **Never bisect by patching the real source**: a killed run left `field-frag.js` with puddles switched off. Copy the site, serve the copy on another port, patch that.

## Colony light after dark
`uLt[6]` (field.js, declared in common.js): per colony, x = own glow, y = hover lift, both eased on the CPU. The shader adds the colony's own normalised pigment after the filmic shoulder. **Cloud must dim the glow once, on the CPU.** An earlier version dimmed it again in the shader and the heart gained only ~0.07, which read as no light at all. The hover lift reads `ctx.mod.cursor.hover`. The lamp also counts as borrowed sun for the blossoms (`life/bloom.js` reads the pointer itself), so hovering a colony at night wakes its bouquet.

## Moss (`gl/shaders/moss.js`)
Zero in clear weather by construction: `mossWet` in `field-frag.js` and `mossWetOf` in `veins.js` are the same formula and both go to 0 when the sun is out and humidity is low. Keep them in step. Colony moss is a layer in the field shader (about 55 ms of ~615 under SwiftShader, ~10%); connector moss is a third pass in `veins.js` (uPass 2) and costs next to nothing. The free-standing moss cushions (flora kind 0) are no longer in `CAST`.
## Blossoms are a layer, not part of the field (`life/bloom.js`)
**The cast is British and Irish, on purpose (the piece is set there): no tropical species.** Shapes in `blossoms.js`: 0 dog rose, 1 primrose / forget-me-not, 2 corn poppy, 3 daisy, 4 Tudor or cabbage rose, 5 daffodil, 6 a hanging spike (foxglove, bluebell, fuchsia). Choice backed by Wikipedia: Tudor rose (England), daffodil (Wales), shamrock (Ireland), dog rose (Leitrim), fuchsia (naturalised in West Cork, its emblem), foxglove and bluebell (native to Britain and Ireland). Colour and shape detail beyond that is stylised, not copied from a particular plate. The bouquets used to be printed inside the colony shader, clipped to each colony's disc: they looked baked into the culture, and the bouquet *code* cost ~280 ms of the field's ~615 even in skies where nothing was drawn. They now live in `life/bloom.js` + `life/shaders/bloom.js`: one instanced quad per station, drawn after the veins, 1.62x the colony radius, so they spill past the rim, have their own relief and cast a shadow. `gl/shaders/blossoms.js` is unchanged and is only included by the bloom shader. The field is now ~320 ms in every sky (SwiftShader, ratios only). The bloom layer draws nothing (and costs nothing) when no station has sun. Per station `life` eases toward `max(sun*dayK, lamp)` (about 7 s up, 12 s down); the stage thresholds in blossoms.js read it. The station seeds are duplicated from `gl/field.js` (`SEEDS`): keep them in step, or the bouquet chosen by seed will not match the colony under it. The bouquet is a single `bouquet()` call site looped six times (colour, two relief taps, three shadow taps): keep it one call site or the compiler inlines it six times.

## Fauna density
Sparse on purpose. Moths are never drawn (their alpha is zero unless a butterfly is emerging or settled). Total count is `clamp(w*h/5200, 200, 560)`, and only about a third of organisms (`BUTTERFLY_SHARE`) can ever become butterflies, even in full sun. Do not raise these without looking at a sunny frame.

- **Flora cost.** Measured with a pixel read-back (`gl.finish` returns instantly under SwiftShader and reports 0 ms): about 32 ms against the field's 243 ms, so ~13% of the field. The shadow march was the cost: 33 shape evaluations per pixel was 119 ms. It now skips pixels under the plant and uses 6 jittered taps. Do not raise the step count without re-measuring.
- **Flora scale.** Judge any flora change in the full frame, not only `?flora=sheet`. The sheet draws each plant ~10x larger than the piece does; Mycena glow looked fine on the sheet and was invisible in the real scene.

## Resolution governor (`main.js`)
Low-end devices: the field is one full-screen shader, so cost tracks pixels. `ctx.quality` (0.4 to 1) scales the drawing buffer. It **starts** from a pixel budget (software GL, <=4 cores or <=4 GB get a smaller one) or from the scale saved in `localStorage['wc.q']`, then the governor averages ~0.6 s windows, steps down in proportion to how far over budget it is, and below the floor enters "lite" (30 fps cap, field cache refreshes every 150 ms). Going up is a probe with exponential back-off and a remembered ceiling, so a borderline device settles instead of flapping. Notes:
- The governor reads the **unclamped** frame time; `dt` is clamped to 0.1 s for the simulation, which hid every slow frame from the old governor (and it could never step back up).
- A quality step calls `setBuffer()` only. Do not call `resize()` from it: that rebuilds the layout and re-runs flora placement.
- `?quality=N` pins the scale and disables the governor (screenshots). `window.__gov` holds the average and the change log.
- Not verified: behaviour on a real weak GPU or phone; only SwiftShader.

## Not verified (as of the last session)
Real-GPU frame rate, sound by ear, motion feel, Safari/iOS, real touch hardware. Flora on a real GPU; the flowers' real-time open/close speed (only checked with the fast simulator easing); touch with the flora layer.
