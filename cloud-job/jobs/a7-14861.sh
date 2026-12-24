cd packages/geometry
V() { l=$1; shift; pnpm exec vitest run "$@" > /tmp/$l.log 2>&1; r=$?; echo "MUT $l: rc=$r $(grep -E '^ *(Test Files|Tests) ' /tmp/$l.log | tr -s ' ' | tr '\n' ' ')"; grep -E 'FAIL|AssertionError|Error:' /tmp/$l.log | sort -u | cut -c1-170 | head -8 | sed "s/^/MUT $l: /"; }
S="src/instanced-shard-bounds.test.ts src/geometry-wasm-streaming.test.ts"
V base $S
sed -i "s/if (this.isShifted()) shiftInstancedShard(shard, this.originShift);//; s/if (this.isShifted()) for (const blob of blobs) shiftGpuParametricBlob(blob, this.originShift);//" src/coordinate-handler.ts; git diff --stat | tail -1; V noshift $S; git checkout -q -- .
sed -i "s/, known)))) this.shiftCalculated = true;/, known)))) void 0;/; s/^        this.shiftCalculated = true;\$//" src/coordinate-handler.ts; git diff --stat | tail -1; V nofreeze $S; git checkout -q -- .
sed -i "/processGpuParametricBlobs(gp.gpuParametricBlobs)/d" src/geometry-wasm-streaming.ts; git diff --stat | tail -1; V noworkerless $S; git checkout -q -- .
sed -i "/if (blobs.length === 0) return;/d" src/coordinate-handler.ts; git diff --stat | tail -1; V noempty $S; git checkout -q -- .
sed -i "s/ || view.getUint32(4, true) !== IFGP_VERSION//" src/encoded-geometry-shift.ts; git diff --stat | tail -1; V noversion $S; git checkout -q -- .
cat > src/a7-timing.test.ts <<'T'
import { expect, it } from 'vitest';
import { encodeInstancedShard } from './packed-instanced-encoder.js';
import { shiftInstancedShard } from './encoded-geometry-shift.js';
import { scanInstancedShard } from './instanced-shard-bounds.js';
it('timing', () => {
  const n = 200_000;
  const shard = encodeInstancedShard([{ positions: new Float32Array([0, 0, 0, 2, 0, 0, 0, 1, 0]), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]), origin: [0, 0, 0] }],
    Array.from({ length: n }, (_, i) => ({ templateIndex: 0, entityId: i + 1, color: [1, 1, 1, 1] as const, transform: [1, 0, 0, i, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] })));
  const median = (run: () => void) => { const t = Array.from({ length: 15 }, () => { const s = performance.now(); run(); return performance.now() - s; }).sort((a, b) => a - b); return t[7].toFixed(2); };
  console.log(`TIMING ${n} occurrences: bounds ${median(() => scanInstancedShard(shard, 100_000))} ms, shift ${median(() => shiftInstancedShard(shard, { x: 1, y: 1, z: 1 }))} ms`);
  expect(n).toBe(200_000);
});
T
pnpm exec vitest run src/a7-timing.test.ts > /tmp/timing.log 2>&1; echo "MUT timing: rc=$? $(grep -oE 'TIMING .*' /tmp/timing.log | head -1)"; rm src/a7-timing.test.ts
