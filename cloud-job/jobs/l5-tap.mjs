// Short text of every failed test in a TAP file: name, place, error, expected, actual, first own stack lines.
import { readFileSync } from 'node:fs';
const lines = readFileSync(process.argv[2], 'utf8').split('\n');
const say = (s) => console.log(`RC ${s}`.slice(0, 195));
for (let i = 0; i < lines.length; i++) {
  const m = /^( *)not ok \d+ - (.*)$/.exec(lines[i]);
  if (!m) continue;
  const body = [];
  for (let j = i + 1; j < lines.length && !/^ *\.\.\.$/.test(lines[j]); j++) body.push(lines[j].slice(m[1].length + 2));
  if (body.some((l) => /failureType: 'subtestsFailed'/.test(l))) continue;
  say(`RED ${m[2]}`);
  let field = '', n = 0;
  for (const l of body) {
    const f = /^([a-zA-Z_]+):/.exec(l);
    if (f) { field = f[1]; n = 0; }
    n++;
    if (field === 'location') say(`  at ${l.replace(/^.*apps\/viewer\//, '')}`);
    if (field === 'error' && n <= 9 && l.trim()) say(`  ${l.trim()}`);
    if ((field === 'expected' || field === 'actual') && n <= 4) say(`  ${l.trim()}`);
    if (field === 'stack' && /src\//.test(l) && !/node_modules/.test(l) && n <= 14) say(`  ${l.trim().replace(/file:.*apps\/viewer\//, '')}`);
  }
}
