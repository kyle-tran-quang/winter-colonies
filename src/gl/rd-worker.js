// Off-main-thread bake of the Gray-Scott regimes. Posts each finished field as it completes.
import { grayScott, REGIMES, RD_N } from './rd-core.js';

for (let c = 0; c < REGIMES.length; c++) {
  const g = grayScott(REGIMES[c], RD_N, 200);
  let r;
  while (!(r = g.next()).done);
  self.postMessage({ c, data: r.value }, [r.value.buffer]);
}
self.postMessage({ done: true });
