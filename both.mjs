// Before and after: models opened again from the browser's stored copy, in a viewer without the fix and in one with it.
//
//   node both.mjs --before <viewer folder without the fix> --after <viewer folder with it> --repo <folder with node_modules> --out <new or empty folder> [options]
//
// Runs check-light.mjs for every model with both viewers, one after the other, with the same camera, size and light. Without the fix, reopened must be
// judged different from the first opening; with it, the same. --models house,office is the default; all other options go to check-light.mjs.
// Exit code: 0 all passed, 1 something failed or was not measured, 2 wrong use.
// Look at <out>/index.html: first opening, reopened before, reopened after. The whole runs are in <out>/<model>/before and <out>/<model>/after.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2), own = { models: 'house,office' };
const usage = text => { console.error(`${text}\nusage: node both.mjs --before <viewer> --after <viewer> --repo <folder with node_modules> --out <empty folder> [--models house,office] [options of check-light.mjs]`); process.exit(2); };
for (const name of ['before', 'after', 'out', 'models']) {
  const at = args.indexOf(`--${name}`);
  if (at < 0 && own[name]) continue;
  if (at < 0 || !args[at + 1] || args[at + 1].startsWith('--')) usage(`--${name} is missing`);
  [own[name]] = args.splice(at, 2).slice(1);
}
const models = [...new Set(own.models.split(','))];
if (!models.every(name => /^\w+$/.test(name))) usage('--models has a wrong value');
const out = resolve(own.out), started = Date.now();
mkdirSync(out, { recursive: true });
if (readdirSync(out).length) usage('--out is not empty');

const lines = [], sections = [], logs = [];
let failed = 0;
const say = (ok, text) => { if (!ok) failed++; lines.push(`${ok ? 'PASS' : 'FAIL'}  ${text}`); console.log(lines.at(-1)); };
const pct = share => `${(share * 100).toFixed(share < 0.001 ? 3 : 2)} %`;
const size = name => { const file = join(out, name); if (!existsSync(file)) return null; const png = readFileSync(file); return `${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`; };
for (const model of models) {
  const results = {}, exits = {}, minutes = {};
  for (const [label, expect] of [['before', 'different'], ['after', 'same']]) {
    console.log(`\n=== ${model}, ${label}`);
    const from = Date.now(), folder = join(out, model, label);
    const { status, signal } = spawnSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'check-light.mjs'), ...args, '--model', model, '--dist', own[label], '--out', folder, '--label', label, '--expect', expect], { stdio: 'inherit' });
    if (status === 2) process.exit(2);
    const file = join(folder, 'result.json');
    results[label] = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
    exits[label] = status ?? signal;
    minutes[label] = ((Date.now() - from) / 60_000).toFixed(1);
    logs.push(...(results[label]?.lines ?? ['nothing was measured']).map(line => `${model} ${label}  ${line}`));
  }
  console.log(`\n=== ${model}, together`);
  const { before, after } = results;
  say(exits.before === 0, `${model}, without the fix: every step passed, reopened was judged different (exit ${exits.before}, ${minutes.before} minutes)`);
  say(exits.after === 0, `${model}, with the fix: every step passed, reopened was judged the same (exit ${exits.after}, ${minutes.after} minutes)`);
  const matching = key => Boolean(before?.[key] && after?.[key]) && JSON.stringify(before[key]) === JSON.stringify(after[key]);
  say(matching('camera') && Object.keys(before.camera).length > 0, `${model}: the same camera in both`);
  say(matching('settings'), `${model}: the same light settings in both`);
  say(matching('shapes'), `${model}: the same shapes in both: ${[before, after].map(result => (result?.shapes ? `${result.shapes.ordinary} ordinary and ${result.shapes.repeated} repeated` : 'not measured')).join(', ')}`);
  const looks = (after ?? before)?.looks ?? {}, pictures = [['light', 'daylight', 'Daylight'], ['trace', 'trace', 'Trace']].flatMap(([key, kind, title]) => (looks[key] ?? []).map(view => [`${kind}-${view}`, `${title}, ${view}`]));
  say(pictures.length > 0, `${model}: ${pictures.length} views`);
  const rows = pictures.map(([name, title]) => {
    const shown = [[`${model}/after/after-fresh-${name}.png`, 'First opening'], [`${model}/before/before-reopened-${name}.png`, 'Reopened, before'], [`${model}/after/after-reopened-${name}.png`, 'Reopened, after']];
    const sizes = shown.map(([file]) => size(file));
    say(sizes[0] && sizes.every(one => one === sizes[0]), `${model}, ${title}: three pictures of one size (${sizes.map(one => one ?? 'missing').join(', ')})`);
    const note = [null, before, after].map(result => {
      const verdict = result?.verdicts.find(one => one.name === name);
      return verdict ? `${pct(verdict.share)} of the pixels differ clearly from the first opening of the same build (two first openings: ${pct(verdict.noise)}). ${verdict.triangles[1]} triangles in the light, ${verdict.triangles[0]} on the first opening.${verdict.refused ? ` Trace did not start here, Live stays: ${verdict.refused}` : ''}` : '';
    });
    return `<h3>${title}</h3><div class="row">${shown.map(([file, text], i) => `<figure>${sizes[i] ? `<a href="${file}"><img src="${file}" alt=""></a>` : '<p class="none">not measured</p>'}<figcaption><b>${text}</b><br>${note[i] || (i ? 'not measured' : '')}</figcaption></figure>`).join('')}</div>`;
  });
  const counts = after?.shapes ?? before?.shapes;
  sections.push(`<h2>${(after ?? before)?.title ?? model}</h2><p>${counts ? `${counts.ordinary} ordinary and ${counts.repeated} repeated shapes. ` : ''}All details: <a href="${model}/before/index.html">before</a>, <a href="${model}/after/index.html">after</a>.</p>\n${rows.join('\n')}`);
}
const ending = `${failed ? 'FAIL' : 'PASS'}  before and after, ${((Date.now() - started) / 60_000).toFixed(1)} minutes`;
console.log(`\n${ending}\n${join(out, 'index.html')}`);
const text = [...logs, ...lines, ending].join('\n').replace(/[&<]/g, sign => (sign === '&' ? '&amp;' : '&lt;'));
writeFileSync(join(out, 'index.html'), `<!doctype html><html lang="en"><meta charset="utf-8"><title>Reopened models, before and after</title><style>body{font:14px system-ui;margin:24px;background:#fff;color:#222}.row{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}figure{margin:0}img{width:100%;border:1px solid #ccc}figcaption{margin-top:4px}.none{border:1px solid #c00;color:#c00;padding:40px 8px;margin:0}pre{white-space:pre-wrap;background:#f4f4f4;padding:12px}</style>`
  + `<h1>Reopened from the stored copy, before and after</h1>\n${sections.join('\n')}\n<h2>Steps</h2><pre>${text}</pre></html>\n`);
process.exitCode = failed ? 1 : 0;
