B=4ac5bb01bda6775d398ff47dfcc04359cc479e68
O="$TMPDIR/o"; mkdir -p "$O"
rt(){ n=$1; shift; (cd packages/renderer && pnpm exec tsx --test --test-reporter=tap "$@") > "$O/$n" 2>&1; echo "RESULT $n exit=$?"; grep -aE "^# (tests|pass|fail|cancelled|skipped) " "$O/$n"; grep -aE "^ *not ok " "$O/$n" | cut -c1-170 | head -25; grep -aE "# SKIP" "$O/$n" | cut -c1-150 | head; }
vt(){ n=$1; shift; (cd apps/viewer && node --import tsx --import ./src/test/vite-module-hooks.mjs --test --test-reporter=tap --test-concurrency=2 "$@") > "$O/$n" 2>&1; echo "RESULT $n exit=$?"; grep -aE "^# (tests|pass|fail|cancelled|skipped) " "$O/$n"; grep -aE "^ *not ok " "$O/$n" | cut -c1-170 | head -25; }
git cat-file -e "$B^{commit}" 2>/dev/null || git fetch -q origin "$B"
R=$(git diff --name-only --diff-filter=AM "$B" HEAD -- packages/renderer/src | grep "\.test\.ts$" | sed "s#^packages/renderer/##")
V=""
rt renderer-suite src/*.test.ts
[ -z "$V" ] || vt viewer-touched $V
git diff --name-only --diff-filter=MD "$B" HEAD -- packages/renderer/src apps/viewer/src | grep -v "\.test\." | while read -r f; do git checkout -q "$B" -- "$f"; done
echo "NOW WITH THE OLD CODE (failures expected)"
rt renderer-without-fix $R
[ -z "$V" ] || vt viewer-without-fix $V
git checkout -q HEAD -- packages/renderer/src
git worktree add -q --detach "$TMPDIR/old" "$B"
ln -s "$PWD/node_modules" "$TMPDIR/old/node_modules"; ln -s "$PWD/packages/renderer/node_modules" "$TMPDIR/old/packages/renderer/node_modules"
cat > packages/renderer/order-bench.ts <<'BENCHEND'
import { readFileSync } from 'node:fs';
import { GeometryProcessor, type MeshData } from '@ifc-lite/geometry';
const [model, oldSrc, newSrc] = process.argv.slice(2) as [string, string, string];
Object.assign(globalThis, { GPUBufferUsage: { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128 },
  GPUTextureUsage: { COPY_DST: 2, TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16 } });
const device = { limits: { maxBufferSize: 1 << 28, maxStorageBufferBindingSize: 1 << 28 },
  createBuffer: ({ size }: { size: number }) => { let data: ArrayBuffer | null = new ArrayBuffer(size); return { size, getMappedRange: () => data!, unmap() { data = null; }, destroy() { data = null; } }; },
  createBindGroup: () => ({}), createSampler: () => ({}), createTexture: () => ({ createView: () => ({}), destroy() {} }),
  createCommandEncoder: () => ({ copyBufferToBuffer() {}, finish: () => ({}) }), queue: { submit() {}, writeBuffer() {}, writeTexture() {} } } as unknown as GPUDevice;
const pipeline = { getUniformBufferSize: () => 256, getBindGroupLayout: () => ({}), createTexturedBindGroup: () => ({}) };
const processor = new GeometryProcessor();
await processor.init();
const t0 = performance.now();
const { meshes } = await processor.process(new Uint8Array(readFileSync(model)));
const engine = performance.now() - t0;
// Eight workers each deliver their own share, so the shares arrive interleaved.
const parts: MeshData[][] = Array.from({ length: 8 }, () => []);
const share = Math.ceil(meshes.length / 8);
meshes.forEach((mesh, i) => parts[Math.floor(i / share)]!.push(mesh));
const arrivals: MeshData[][] = [];
for (let at = 0; parts.some((part) => at < part.length); at += 64) for (const p of [5, 2, 7, 0, 3, 6, 1, 4]) if (at < parts[p]!.length) arrivals.push(parts[p]!.slice(at, at + 64));
console.log(`model ${meshes.length} meshes, ${meshes.reduce((sum, mesh) => sum + mesh.indices.length / 3, 0)} triangles, engine ${engine.toFixed(0)} ms`);
const load = async (src: string) => (await import(`${src}/scene.ts`)) as unknown as { Scene: new () => any };
const versions = { without: await load(oldSrc), with: await load(newSrc) };
const { DrawOrder } = await import(`${newSrc}/draw-order.ts`);
const times: Record<string, number[]> = { without: [], with: [] };
let last: any;
for (let round = 0; round < 12; round++) for (const name of round % 2 ? ['with', 'without'] : ['without', 'with']) {
  const scene = new versions[name as 'with'].Scene();
  (globalThis as { gc?: () => void }).gc?.();
  const start = performance.now();
  for (const batch of arrivals) scene.appendToBatches(batch, device, pipeline, true);
  scene.finalizeStreaming(device, pipeline);
  if (round >= 2) times[name]!.push(performance.now() - start);
  if (name === 'with') last = scene; else scene.clear();
}
const median = (list: number[]) => [...list].sort((a, b) => a - b)[list.length >> 1]!;
const a = median(times.without!), b = median(times.with!);
console.log(`BENCH scene build, median of 10: without ${a.toFixed(1)} ms, with ${b.toFixed(1)} ms, difference ${(b - a).toFixed(1)} ms (${((b - a) / (engine + a) * 100).toFixed(2)} % of the load, engine included)`);
console.log(`spread without ${Math.min(...times.without!).toFixed(1)}..${Math.max(...times.without!).toFixed(1)}, with ${Math.min(...times.with!).toFixed(1)}..${Math.max(...times.with!).toFixed(1)}`);
const batches = last.getBatchedMeshes(), order = new DrawOrder(), first = performance.now();
order.batches(batches);
const sorted = performance.now() - first, frames = 20000, start = performance.now();
for (let i = 0; i < frames; i++) order.batches(batches);
console.log(`BENCH frame, ${batches.length} batches: once ${sorted.toFixed(3)} ms, then ${((performance.now() - start) / frames).toFixed(5)} ms per frame`);
process.exit(0);
BENCHEND
for m in ara3d/ISSUE_068_ARK_NUS_skolebygg.ifc ara3d/ISSUE_053_20181220Holter_Tower_10.ifc; do echo "MODEL $m"; (cd packages/renderer && timeout 1200 env NODE_OPTIONS="--max-old-space-size=9000" pnpm exec tsx --expose-gc order-bench.ts "$PWD/../../tests/models/$m" "$TMPDIR/old/packages/renderer/src" "$PWD/src") 2>&1 | grep -v "^\[Scene" | tail -12 | cut -c1-300; done