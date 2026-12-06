// Smoke test for the static page. Runs in CI (see .github/workflows/page.yml).
//
// - Serves nothing itself: the workflow starts `python3 -m http.server` first.
// - Blocks Open-Meteo and Met Éireann. AGENTS.md forbids hitting Open-Meteo from tests
//   (it is rate limited and shared), so the app runs with no live data, which is a
//   supported state: it shows en dashes and says how old the data is.
// - Fails on uncaught page errors, console errors, a missing WebGL2 context, or a module
//   that was skipped. Saves a screenshot for the workflow artifact.
//
// Usage: node smoke.mjs <baseUrl> <screenshotPath>
import { chromium } from 'playwright';

const [, , baseUrl = 'http://127.0.0.1:8731', shotPath = 'smoke.png'] = process.argv;

const BLOCKED = [/open-meteo\.com/, /metweb\.ie/];
const failures = [];

const browser = await chromium.launch({
  args: [
    '--use-angle=swiftshader',          // software WebGL2 on a GPU-less runner
    '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist',
  ],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

page.on('pageerror', e => failures.push(`pageerror: ${e.message}`));
page.on('console', m => {
  const t = m.text();
  // Requests we block on purpose show up as console errors; they are not failures.
  const src = m.location()?.url ?? '';
  if (m.type() === 'error' && BLOCKED.some(re => re.test(src))) return;
  if (m.type() === 'error') failures.push(`console.error: ${t} ${src}`);
  if (m.type() === 'warning' && /skipped/.test(t)) failures.push(`console.warn: ${t}`);
});

await page.route('**/*', route => {
  const url = route.request().url();
  if (BLOCKED.some(re => re.test(url))) return route.abort();
  return route.continue();
});

// ?quality=1 pins resolution so the screenshot is not the half-resolution governor fallback.
await page.goto(`${baseUrl}/?quality=1`, { waitUntil: 'load', timeout: 30000 });

const hasWebGL2 = await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'));
if (!hasWebGL2) failures.push('WebGL2 is not available');

// main.js publishes window.__wc before it imports the modules, so wait until the
// modules register themselves in ctx.mod (the field and label are the core pieces).
const REQUIRED = ['field', 'veins', 'label'];
await page.waitForFunction(
  req => typeof window.__wc === 'function' && req.every(k => window.__wc().mods.includes(k)),
  REQUIRED,
  { timeout: 60000 },
);
const state = await page.evaluate(() => window.__wc());

// Let several frames draw. Software rendering is slow, so wait on time, not frame count.
await page.waitForTimeout(6000);

const pixels = await page.evaluate(() => {
  const c = document.getElementById('c');
  return c.width > 0 && c.height > 0;
});
if (!pixels) failures.push('canvas has no size');

await page.screenshot({ path: shotPath });
await browser.close();

console.log(`status: ${JSON.stringify(state.status ?? null)}, modules: ${state.mods.join(', ')}`);
if (failures.length) {
  console.error('Smoke test FAILED:');
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log('Smoke test passed. Screenshot:', shotPath);
