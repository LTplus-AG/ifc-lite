// SPDX-License-Identifier: MPL-2.0
import { edit, fixture, restore, type Engine, type Side } from './pair.js';

interface Binding {
  default(): Promise<unknown>;
  evaluate: Engine;
}
async function start() {
  const [load] = Object.values(import.meta.glob<Binding>('../../product-engine/product_edit.js'));
  if (!load) throw new Error('Build the local carrier adapter first.');
  const binding = await load();
  await binding.default();
  return fixture(binding.evaluate);
}
let ready: ReturnType<typeof start> | undefined;
self.onmessage = async ({ data }: MessageEvent<{ layers: string[]; side: Side; n?: number; id: number }>) => {
  const { layers, side, n, id } = data;
  try {
    const make = await (ready ??= start().catch((error) => {
      ready = undefined;
      throw error;
    }));
    const state = restore(make, layers);
    if (n !== undefined && layers.length >= 32) throw new Error('Save and reopen before adding more layers.');
    const candidate = n === undefined ? undefined : edit(make, state, side, n);
    const shown = candidate?.next ?? state;
    self.postMessage({
      id,
      result: {
        committed: state.file,
        count: state.counts[side],
        presentation: shown.results[side].presentation,
        delta: candidate?.delta,
        file: shown.file,
      },
    });
  } catch (error) {
    self.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
