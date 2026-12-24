// node shots2.mjs <port> <tag>: the seven #15044 panels plus Placement, narrowest and default width, English and German
import { createRequire } from 'node:module';
const { chromium } = createRequire(process.cwd() + '/package.json')('@playwright/test');
const [port, tag] = process.argv.slice(2), out = 'ff-out/shots';
const ids = ['properties','compare','validation','bcf','lens','clash','extensions','layers','zones','changes','changeSets','appearance','assistant','semantic','render','site'];
const b = await chromium.launch({ channel: process.env.IFCLITE_BROWSER_CHANNEL || 'chrome', headless: true, args: ['--enable-unsafe-webgpu','--enable-features=Vulkan','--use-vulkan=swiftshader','--use-angle=swiftshader','--disable-vulkan-surface','--ignore-gpu-blocklist','--enable-gpu'] });
let bad = 0;
await Promise.all([['de','narrow'],['ru','narrow']].map(async ([loc, size]) => { try {
  const p = await (await b.newContext({ viewport: size === 'wide' ? { width: 1440, height: 900 } : { width: 900, height: 800 }, deviceScaleFactor: 2 })).newPage(); p.setDefaultTimeout(8000);
  await p.addInitScript((l) => { localStorage.setItem('ifclite.extensions.privacy-disclosure.v2', 'x'); localStorage.setItem('ifc-lite:locale', l); }, loc);
  await p.goto(`http://localhost:${port}/?model=/samples/building-architecture.ifc`, { timeout: 60000 });
  await p.waitForFunction(() => { const s = globalThis.__ifc_lite_viewer_store__?.getState(); return s && s.models.size > 0 && !s.loading; }, null, { timeout: 90000 });
  if (size === 'narrow') await p.evaluate(() => __ifc_lite_viewer_store__.getState().setSidebarWidthPct(0));
  for (const id of ids) { await p.evaluate((i) => __ifc_lite_viewer_store__.getState().showWorkspacePanel(i), id); await p.waitForTimeout(1500);
    if (['clash','validation','compare'].includes(id)) await p.evaluate(() => { for (const e of [...document.querySelectorAll('[data-detach-root]')].at(-1).querySelectorAll('details')) e.open = true; });
    if (id === 'properties') await p.evaluate(() => { const r = [...document.querySelectorAll('[data-detach-root]')].at(-1); [...r.querySelectorAll('button')].find((e) => /EPSG$/.test(e.innerText.trim()))?.scrollIntoView({ block: 'center' }); });
    await p.waitForTimeout(200);
    const r = await p.evaluate(() => { const x = [...document.querySelectorAll('[data-detach-root]')].filter((e) => e.getBoundingClientRect().width > 0).at(-1).getBoundingClientRect(); return { x: x.x, y: x.y, width: x.width, height: Math.min(x.height, 480) }; });
    await p.screenshot({ path: `${out}/${tag}-${loc}-${size}-${id}.png`, clip: r }); }
  console.log(tag, loc, size, 'ok');
} catch (e) { bad = 1; console.log(tag, loc, size, 'FAILED', e.message.split('\n')[0]); } }));
await b.close(); process.exit(bad);
