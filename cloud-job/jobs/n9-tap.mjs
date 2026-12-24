import { readFileSync } from 'node:fs';
const [tag, file] = process.argv.slice(2);
const lines = readFileSync(file, 'utf8').split('\n');
const summary = [];
const skips = [];
for (const l of lines) {
  if (/^# (tests|pass|fail|cancelled|skipped) /.test(l)) summary.push(l.slice(2).trim());
  const sm = /^ *ok \d+ - (.*# SKIP.*)$/.exec(l);
  if (sm) skips.push(sm[1].trim());
}
console.log(`[#${tag}] summary: ${summary.join(', ')}`);
for (const s of skips.slice(0, 10)) console.log(`[#${tag}] SKIP ${s}`.slice(0, 140));
let shown = 0;
for (let i = 0; i < lines.length; i++) {
  const m = /^( *)not ok \d+ - (.*)$/.exec(lines[i]);
  if (!m) continue;
  const body = [];
  for (let j = i + 1; j < lines.length && !/^ *\.\.\.$/.test(lines[j]); j++) body.push(lines[j].slice(m[1].length + 2));
  if (body.some((l) => /failureType: 'subtestsFailed'/.test(l))) continue;
  let err = '', code = '', exp = '', act = '', loc = '', field = '';
  for (const l of body) {
    const f = /^([a-zA-Z_]+):\s*(.*)$/.exec(l);
    if (f) {
      field = f[1];
      const v = f[2].trim();
      if (field === 'location') loc = v.replace(/^.*apps\/viewer\/src\//, '');
      else if (field === 'code') code = v;
      else if (field === 'error' && v && v !== '|-') err = v;
      else if (field === 'expected' && v) exp = v;
      else if (field === 'actual' && v) act = v;
    } else if (field === 'error' && !err && l.trim()) {
      err = l.trim();
    }
  }
  const bits = [code, err, exp ? `exp=${exp}` : '', act ? `act=${act}` : '', loc ? `@${loc}` : ''].filter(Boolean).join(' | ');
  console.log(`[#${tag}] FAIL ${m[2]} :: ${bits}`.slice(0, 145));
  shown++;
}
if (shown === 0) console.log(`[#${tag}] NO LEAF FAILURES`);
