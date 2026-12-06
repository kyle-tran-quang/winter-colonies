// The palette as GLSL constants, so the shader and palette.js can never drift apart.
import { PAL, FLORA, TROPIC, rgb01 } from '../../palette.js';

const c = (name, hex) => `const vec3 ${name} = vec3(${rgb01(hex).map(x => x.toFixed(4)).join(',')});`;

export const GLSL_PALETTE = [
  c('C_AGAR', PAL.agar), c('C_BONE', PAL.bone), c('C_OAT', PAL.oat), c('C_PEARL', PAL.pearl),
  c('C_TAN', PAL.tan), c('C_RUFFLE', PAL.ruffle), c('C_SAGE', PAL.sage), c('C_SAGED', PAL.sageDeep),
  c('C_VELVET', PAL.velvet), c('C_VELMIST', PAL.velvetMist), c('C_AMBER', PAL.amber), c('C_AMBERD', PAL.amberDeep),
  c('C_PEAT', PAL.peat), c('C_MOSS', PAL.moss), c('C_LICHEN', PAL.lichen), c('C_DUSK', PAL.dusk),
  ...Object.entries(TROPIC).map(([k, v]) => c('T_' + k.toUpperCase(), v)),   // T_CORAL, T_LEAFDEEP, T_ROSEPALE ...
  c('G_MOSS', FLORA.moss), c('G_MOSSD', FLORA.mossDeep), c('G_MOSSL', FLORA.mossLit), c('G_MOSSDRY', FLORA.mossDry), c('G_FOX', FLORA.foxfire),
].join('\n');
