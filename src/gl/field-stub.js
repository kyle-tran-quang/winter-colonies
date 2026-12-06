// Placeholder field: flat daylight-following colour + a dot per colony.
// Lets other modules (swarm, rd, ui, audio) be developed and screenshotted before gl/field.js exists.
// Use with ?field=stub. Not shipped.
import { createProgram, FULLSCREEN_VS, drawFullscreen } from './util.js';
import { PAL, rgb01 } from '../palette.js';

const FS = `#version 300 es
precision highp float;
uniform vec2 uRes; uniform float uDpr; uniform float uDay; uniform float uDusk;
uniform vec3 uDayC; uniform vec3 uNightC; uniform vec3 uDuskC;
uniform vec4 uCol[6];
out vec4 o;
void main(){
  vec2 p = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y) / uDpr;
  vec3 c = mix(uNightC, uDayC, uDay); c = mix(c, uDuskC, uDusk * 0.35);
  for (int i = 0; i < 6; i++) {
    float d = length(p - uCol[i].xy) / uCol[i].z;
    c = mix(c, c * 0.8 + 0.1, smoothstep(1.0, 0.95, d) * 0.6);
  }
  o = vec4(c, 1.0);
}`;

export default function create(ctx) {
  const { gl } = ctx;
  const prog = createProgram(gl, FULLSCREEN_VS, FS, 'field-stub');
  const vao = gl.createVertexArray();
  const day = rgb01(PAL.agar), night = rgb01(PAL.peat), dusk = rgb01(PAL.dusk);
  return {
    render(ctx) {
      const { view, model, layout } = ctx;
      gl.useProgram(prog); gl.bindVertexArray(vao);
      gl.uniform2f(prog.u('uRes'), view.pw, view.ph); gl.uniform1f(prog.u('uDpr'), view.dpr);
      gl.uniform1f(prog.u('uDay'), model.day); gl.uniform1f(prog.u('uDusk'), model.dusk);
      gl.uniform3fv(prog.u('uDayC'), day); gl.uniform3fv(prog.u('uNightC'), night); gl.uniform3fv(prog.u('uDuskC'), dusk);
      const a = new Float32Array(24);
      layout.stations.forEach((s, i) => { a[i * 4] = s.x; a[i * 4 + 1] = s.y; a[i * 4 + 2] = s.r; });
      gl.uniform4fv(prog.u('uCol'), a);
      drawFullscreen(gl);
    },
  };
}
