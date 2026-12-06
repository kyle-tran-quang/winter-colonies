// Tiny event bus shared by modules. Events (detail shapes in ARCHITECTURE.md):
//   'transform' {i, x, y, to}   swarm → sound     a moth became a butterfly (or back)
//   'breathe'   {i, x, y}       cursor → field/swarm/sound/label
//   'bud'       {x, y}          cursor → sound
//   'hover'     {i}             cursor → label     (i = -1 for none)
export class Bus {
  constructor() { this.h = new Map(); }
  on(name, fn) {
    if (!this.h.has(name)) this.h.set(name, new Set());
    this.h.get(name).add(fn);
    return () => this.h.get(name).delete(fn);
  }
  emit(name, detail) {
    const s = this.h.get(name);
    if (s) for (const fn of s) { try { fn(detail); } catch (e) { console.error(`[bus:${name}]`, e); } }
  }
}
