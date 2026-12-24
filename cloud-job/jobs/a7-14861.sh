cd packages/geometry
V() { l=$1; shift; pnpm exec vitest run "$@" > /tmp/$l.log 2>&1; r=$?; echo "MUT $l: rc=$r $(grep -E '^ *(Test Files|Tests) ' /tmp/$l.log | tr -s ' ' | tr '\n' ' ')"; grep -E 'FAIL|AssertionError|Error:' /tmp/$l.log | sort -u | cut -c1-170 | head -8 | sed "s/^/MUT $l: /"; }
S="src/instanced-shard-bounds.test.ts src/geometry-wasm-streaming.test.ts"
V base $S
sed -i "s/if (this.isShifted()) shiftInstancedShard(shard, this.originShift);//; s/if (this.isShifted()) for (const blob of blobs) shiftGpuParametricBlob(blob, this.originShift);//" src/coordinate-handler.ts; git diff --stat | tail -1; V noshift $S; git checkout -q -- .
sed -i "s/, known)))) this.shiftCalculated = true;/, known)))) void 0;/; s/^        this.shiftCalculated = true;\$//" src/coordinate-handler.ts; git diff --stat | tail -1; V nofreeze $S; git checkout -q -- .
sed -i "/processGpuParametricBlobs(gp.gpuParametricBlobs)/d" src/geometry-wasm-streaming.ts; git diff --stat | tail -1; V noworkerless $S; git checkout -q -- .
sed -i "/if (blobs.length === 0) return;/d" src/coordinate-handler.ts; git diff --stat | tail -1; V noempty $S; git checkout -q -- .
sed -i "s/ || view.getUint32(4, true) !== IFGP_VERSION//" src/encoded-geometry-shift.ts; git diff --stat | tail -1; V noversion $S; git checkout -q -- .
