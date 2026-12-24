#!/bin/bash
# The whole create suite with IfcOpenShell. Fails when a test fails or when the number of skipped tests is not $1.
set -u
J=$(mktemp); cd packages/create || exit 1
IFCOPENSHELL_PYTHON=$HOME/ifcos/bin/python pnpm exec vitest run --reporter=default --reporter=json --outputFile.json="$J"; rc=$?
WANT=$1 RC=$rc node -e '
const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")), all = r.testResults.flatMap(f => f.assertionResults.map(a => ({ ...a, f: f.name.split("/").pop() })));
const n = s => all.filter(a => a.status === s).length, skipped = all.filter(a => !["passed", "failed"].includes(a.status));
console.log(`[# create: ${n("passed")} passed, ${n("failed")} failed, ${skipped.length} skipped (expected ${process.env.WANT})`);
const files = {}; for (const a of skipped) files[a.f] = (files[a.f] ?? 0) + 1;
for (const [f, c] of Object.entries(files)) console.log(`[# skipped ${c} in ${f}`);
process.exit(Number(process.env.RC) || (skipped.length === Number(process.env.WANT) ? 0 : 3));' "$J"
