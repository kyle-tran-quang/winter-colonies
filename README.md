# Winter Colonies

Six living colonies, one for each of Ireland's weather stations, grow and change with the real daylight and weather of today. In grey winter they are mostly moth-and-culture forms under low raking light. When the sun is actually out at a station, that station's moths turn into butterflies.

Winter is not only something to get through. The low light is what gives the colonies their relief, and the days have already started to turn.

## Run

No build step.

```sh
python3 -m http.server 8731
# open http://127.0.0.1:8731
```

WebGL2 is required. Sound is off until you click **sound** (or press `M`).

## What's real

Nothing on screen is invented. If a source fails, the piece keeps the last real data it has and the label says how long ago it was heard.

| Source | Used for |
|---|---|
| [Open-Meteo](https://open-meteo.com) | current cloud, sunshine, radiation, wind, humidity, pressure, rain; 15-minute sunshine ("is the sun out right now"); 60 days of daily daylight and sunshine, which become the growth rings |
| [Met Éireann](https://www.met.ie) observations | latest hourly observed temperature, humidity, pressure |
| Solar equations (`src/data/solar.js`) | light direction, sunrise and sunset, the year curve. Checked against Open-Meteo to within about 1.2 minutes |

Stations: Dublin, Malin Head, Shannon, Valentia, Cork, Belmullet.

Open-Meteo's free tier is for non-commercial use and requires attribution, which the label carries. Live conditions refresh every 5 minutes, the 60-day history every hour, and a `429` is honoured by backing off for the time the server asks.

## How data becomes form

| Data | Form |
|---|---|
| Sun at a station | moth → butterfly, pigment saturation, glossy highlights |
| Sun position | direction and length of every shadow; relief |
| Sunrise / sunset | the field's palette, from pale parchment through dusk to a mossy night that is never black |
| Last 60 days | each colony's growth rings: one ring per day, width is that day's daylight, tone is its sunshine |
| Cloud | mist veil, soft light, how dusty the moths are |
| Rain | condensation drops, marbling in the substrate |
| Wind | spore drift, bent fringes, the direction pulses travel along the veins |
| Humidity | gloss and fold depth |
| Pressure | the pitch of the drone |

## The colonies change with the sky

Each colony's own body transforms with its station's weather (`src/gl/shaders/weather.js`), not only the ground around it:

| Sky | On the colony |
|---|---|
| Sunny | A bouquet of British and Irish garden and hedgerow flowers (dog rose, Tudor rose, corn poppy, primrose, daisy, daffodil, forget-me-not, with foxglove, bluebell and fuchsia spikes, and fern, shamrock, thistle, heather and berries) blooms out of each colony as a layer of its own, reaching well past the colony's rim and casting a soft shadow on the dish. It opens over several seconds as that station's sun builds: first a flat printed graphic with a dark outline, then alive, with petals lifting into relief, stamens rising and the heads swaying. Each part wakes at its own sun threshold. It folds away again under cloud. The cursor's borrowed sun opens the bouquet of the colony it is over. |
| Overcast | A grey-green lichen crust creeps in from the rim in a few broad plates, and a pale film settles. |
| Night | Dim foxfire runs along the colony's veins and pulses slowly outward. |
| Rain, storm | Real water: it pools in the colony's hollows and in puddles on the agar, with a still reflecting surface, a darker wet shore and ripples where drops land. Rain makes separate pools; a storm floods most of the field. This replaces the old droplets. |

After dark each colony carries its own light: its own pigment, lit from within, brightest at the heart. How much follows that station's real air: clear, dry nights let a colony glow most, cloud and mist smother it (never to black). Pointing at a colony lifts it into fuller light, slowly, and the cursor's lamp throws a visible warm pool onto the ground at night. The connector moss is dimmed after dark like everything else.

Moss is a weather effect too. It is absent in clear and fair skies, and grows in damp, sunless weather: lime tufts on the rims of some colonies (which ones is fixed by each colony's seed, so it is the same on every load) and clumps along the connectors, in the style of a mossy-rock watercolour. A connector's moss follows the wetness of its two end stations, so two links in the same sky can differ. It is lushest in rain and mist.

The grey moths are no longer drawn. Butterflies still emerge from the sun and fold away to nothing.

## Flora: a different cast for each sky

Between the colonies live eight small plants and fungi (`src/life/flora.js`). The moths answer to the sun; these answer to the *kind of weather*, so each sky has its own cast. Every organism reads its own station's real weather and eases toward its own target, so a half-sunny sky gives a half-open flower. There are no four hard modes.

| Sky | What you see |
|---|---|
| Overcast | Moss swells and greens, lichen turns green and glossy, snowdrop and celandine leaves stand up, flower heads stay shut, Mycena bell caps push up in the damp |
| Sunny | Celandine and daisy heads open and lean to the sun, the snowdrop bell lifts, moss dries: it contracts, curls and goes ochre. Lichen shows usnic yellow (from the real sunshine of the last 63 days) |
| Night | Flowers close, dew beads on the leaves, Mycena glows a dim bluish-green foxfire |
| Rain | Earthstar rays open flat and puff spores; bird's-nest cups throw their lens-shaped "eggs" when a drop lands; moss and lichen are at their plumpest |

Seasons are real: celandine blooms late Feb to May, snowdrop Jan to Apr, and nothing is drawn out of season. In June there are no celandines.

**What is sourced and what is chosen.** Sourced from Wikipedia: mosses and lichens revive within hours of rewetting; lichen is green when wet and grey or brown when dry, with usnic yellows and oranges in exposed lichen; earthstar rays are hygroscopic (open wet, close dry); daisy heads close at night and follow the sun; bird's-nest cups are splash-cups that throw their spore packets; Mycena glows (foxfire, "very dim"); celandine and snowdrop flowering windows. **Not confirmed by anything I could fetch** (general knowledge, treat as unverified): moss leaves curling when dry, capsule teeth opening in dry air, snowdrops opening above about 10 °C, celandine closing in cold dull weather (only a poem says so). **Design choices:** every response speed (real rewetting takes hours; here it is minutes), the per-plant sizes, and where each one sits.

Dev: `?flora=sheet&rows=a|b` lays out every species in each sky (using the same weather-to-state function as the live piece); `?flora=snap` jumps every state to its target for screenshots.

## Interaction

- **Borrowed sun.** Your cursor is a small lamp; moths in its pool turn into butterflies while it's there.
- **Breathe.** Press and hold a colony for a moment.
- **Inoculate.** Click empty field to seed a bud (up to 12; they fade over several minutes).
- `S` reveals a hairline year thread to scrub through real archive weather. `Esc` returns to live.
- **simulate** (top right) opens the last seven days as a hairline; slide to any hour and pick a sky (clear, fair, overcast, gloom, rain, storm, mist). It is a simulation and the tag says so. `Esc` closes it.
- `M` toggles sound.

## Preview flags (development)

Today is usually overcast in winter, so the sunny states can be forced:

`?t=2026-06-21T12:00&sun=0.9&cloud=0.1&wind=20&rain=0` · `?quality=1` pins resolution · `?only=field,label` loads a subset of modules.

A preview is always labelled "preview" in the tag.

## Layout

```
index.html  style.css
src/main.js            composition root and frame loop
src/data/              sources.js (feeds), model.js (smoothed state), solar.js
src/gl/                field.js + shaders/, veins.js
src/life/swarm.js      moths and butterflies
src/life/flora.js      plants and fungi that answer to the weather
src/ui/                cursor.js, label.js, scrub.js
src/audio/             soundscape.js
ARCHITECTURE.md        module contract
```

The type is Gambetta (Fontshare), self-hosted in `fonts/`. Check the Fontshare licence before any commercial use.
