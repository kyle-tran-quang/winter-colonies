// One palette for the whole piece. Day colours are sampled from the reference culture photo
// (agar, pearl, velvet, zonate, ruffle, sage, amber). Night colours are our own: peat, moss, a
// faint lichen glow. Hex strings; use `rgb01()` to feed shaders.
// Guardrail: no purple/teal gradients, no neon. Everything is matte, mineral, pigmented.

export const PAL = {
  // daylight field
  agar:       '#dbdad0',   // the pale substrate
  bone:       '#decdb1',
  oat:        '#c5b598',
  pearl:      '#d2c0a5',
  tan:        '#a79173',   // zonate
  ruffle:     '#c5ad87',
  sage:       '#abac98',
  sageDeep:   '#858874',
  velvet:     '#555c5a',   // blue-grey velvet, dark
  velvetMist: '#859396',   // blue-grey velvet, frosted edge
  amber:      '#b88333',
  amberDeep:  '#9a6a22',
  // night field
  peat:       '#10150f',   // deepest night ground (never pure black)
  moss:       '#1b231b',
  lichen:     '#8aa079',   // the faint glow that keeps night alive
  dusk:       '#b9906a',   // warm twilight on the field
  ink:        '#1d221c',   // text on light
  paper:      '#e9e5d8',   // text on dark
};

// The flora (src/life/flora.js). Same rule as everything else: matte, mineral, pigmented.
// foxfire is the one cool colour: real foxfire is described as a dim bluish-green, so it is kept pale and
// desaturated and is only ever used in tiny amounts on the fungus itself.
export const FLORA = {
  moss:           '#7d8b4f',   // live moss
  mossDeep:       '#5c6a3b',
  mossLit:        '#a4b06a',   // sunlit leaf tips
  mossDry:        '#8c8764',   // desiccated moss: ochre-grey
  lichenGrey:     '#a3a794',   // lichen when dry
  lichenWet:      '#8d9c63',   // lichen when wet: the green layer shows through the cortex
  usnic:          '#b8b24e',   // usnic-acid yellow, in sun-exposed lichen
  lichenOrange:   '#bf7a33',
  leaf:           '#4a5a3a',
  leafSilver:     '#8e9a86',
  celandine:      '#d7b02a',   // glossy yellow
  celandineDeep:  '#a8841f',
  celandineBack:  '#9a8d74',   // the grey-tinged back of a closed flower
  daisy:          '#ebe6d6',
  daisyTip:       '#b9787a',   // the rose tips that show when the head is shut
  daisyEye:       '#cf9f2a',
  snowdrop:       '#e9e7dc',
  snowGreen:      '#8d9d78',
  snowLeaf:       '#7d8c78',   // greyish-green
  mycena:         '#a99d86',
  mycenaDeep:     '#7d7260',
  foxfire:        '#86a68f',
  seta:           '#9a8256',   // moss sporophyte stalk
  capsule:        '#7f6742',   // moss spore capsule
  star:           '#8f7a5c',   // earthstar, outer skin
  starIn:         '#b69a7a',   // earthstar, inner face of the rays
  sac:            '#b3a98f',
  nest:           '#a98f69',
  egg:            '#3c3329',
  tunica:         '#cfc6ad',
};

// Sunny-day bouquets of British and Irish flowers (life/bloom.js, drawn with gl/shaders/blossoms.js). Matte pigment, like
// riso inks or a hand-coloured plate: no neon. (The name TROPIC is historical: the bouquet used to be tropical.)
// The GLSL names are T_ + the key in capitals (palette-glsl.js), so adding a pigment here is all it takes.
export const TROPIC = {
  coral:    '#d9583b',   // hibiscus petal
  throat:   '#8f2b24',   // hibiscus throat and outline ink
  salmon:   '#e88b6a',   // petal edge
  saffron:  '#e0a22f',   // plumeria throat, stamen
  cream:    '#efe3c4',   // plumeria petal
  pollen:   '#e9c542',
  leaf:     '#4e7040',
  leafDeep: '#2f4a2e',
  // the wider cast: pink and orange hibiscus, poppies, asters, bird of paradise, heliconia, fronds, berries
  rose:     '#d4688a',
  rosePale: '#eeb4c0',
  magenta:  '#a02a55',   // the throat of a pink bloom
  tangerine:'#e4793a',
  marigold: '#eaae2e',
  butter:   '#f0d58a',
  red:      '#c9382c',   // heliconia bract
  lime:     '#c9c354',   // heliconia edge
  delft:    '#6f93b3',   // dusty blue petal
  delftDeep:'#3a5679',
  navy:     '#2a3350',   // poppy heart, berries
  mauve:    '#a48cb8',   // lilac petal
  plum:     '#62476e',
  celadon:  '#93b3a4',   // pale frond, a glaze colour
  celadonDeep:'#5f8678',
  olive:    '#8d9b4e',
};

// Irish butterflies and the winter moth, as 3 colours each: [wing, edge/pattern, spot]
export const SPECIES = {
  peacock:        ['#8a3a22', '#2b2420', '#3d5a8c'],
  tortoiseshell:  ['#c8601f', '#2a2118', '#e8d9a8'],
  brimstone:      ['#d9cf5c', '#8f9a3c', '#c4743a'],
  commonBlue:     ['#6f93c9', '#3b4358', '#e9e6dc'],
  orangeTip:      ['#e8a83c', '#f1ede0', '#4a4f36'],
  wintermoth:     ['#b9ab94', '#8b7f6c', '#d6cdbd'],   // dusty, the December flyer
  mottledBeauty:  ['#a3977f', '#5f584a', '#cfc6b0'],
};

export function rgb01(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255];
}
