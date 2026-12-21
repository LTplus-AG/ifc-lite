/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Loading and unloading MapLibre for the Location panel's minimap.
 *
 * Split out of LocationMap.tsx, which was past the ~400-line rule. This is
 * where the panel's hard-won failure handling lives: a module namespace that
 * resolves to `undefined` after a chunk-load failure, a v6 worker URL that
 * neither the dev server nor the production build resolves on its own, and a
 * teardown that must not throw on a half-initialised map. Keeping those three
 * together, and out of the component, is what makes any of it readable.
 */

// See `loadMaplibre` below for why the worker URL is threaded in by hand.
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { runOrDeferWebglRelease } from '@/lib/deferred-webgl-release';
import { classifyLoadError } from '@/lib/load-errors';

// Lazy-load maplibre-gl to avoid bloating the initial bundle
let maplibrePromise: Promise<typeof import('maplibre-gl')> | null = null;
export function loadMaplibre() {
  if (!maplibrePromise) {
    const pending = import('maplibre-gl').then(ml => {
      // Defence in depth against a namespace that resolves without throwing.
      // Vite's preload helper returns `undefined` from a failed import whenever
      // a `vite:preloadError` listener calls `preventDefault()` (ours no longer
      // does - see lib/chunk-version-skew.ts), and every consumer below reads
      // `.Map` / `.Marker` off this value. Failing here routes the problem into
      // the `.catch` backstop, which degrades the panel with the right reason,
      // instead of throwing a bare "Cannot read properties of undefined
      // (reading 'Map')" that the WebGL try/catch misreads as a dead GPU.
      if (!ml) throw new Error('Failed to load the maplibre-gl module');
      // v6 ships its tile-parsing worker as a SIBLING FILE and resolves it as
      // `new URL('./maplibre-gl-worker.mjs', import.meta.url)`. Neither end of
      // our pipeline satisfies that on its own: the dev server rewrites the
      // module into node_modules/.vite/deps (handled by `optimizeDeps.exclude`
      // in vite.config.ts), and the production build emits the chunk under
      // /assets without ever emitting that sibling, because the filename is
      // computed at runtime and so is invisible to static analysis.
      //
      // The failure is silent and looks like data rather than breakage: the
      // style, sprite and TileJSON are all fetched on the main thread, so the
      // canvas, the marker and the attribution all appear, and only the vector
      // tiles never arrive. In the production build the request would have
      // resolved to the SPA's index.html with a 200, so even a network panel
      // reads as healthy. v5 inlined the worker as a blob and had no such seam.
      //
      // `?worker&url` makes Vite bundle the worker (following its own import of
      // `maplibre-gl-shared.mjs`) and hand back a real, hashed URL, in dev and
      // in the build alike. `setWorkerUrl` then keeps MapLibre from ever
      // computing the sibling path. It must run after the guard above: on the
      // undefined namespace this call is what would throw first, and it would
      // throw the wrong thing.
      ml.setWorkerUrl(maplibreWorkerUrl);
      return ml;
    });
    // A rejected promise stays rejected, so memoising one would make a single
    // transient chunk failure permanent for the rest of the session - every
    // later remount would degrade instantly without retrying. Drop the memo on
    // failure so the next mount gets a real attempt.
    maplibrePromise = pending;
    void pending.catch((err) => {
      if (maplibrePromise === pending) maplibrePromise = null;
      // Logged per the no-silent-catch rule. This handler exists only to clear
      // the memo; `pending` itself stays rejected for its real callers.
      console.warn('[location-map] maplibre module load failed; a retry will be allowed:', err);
    });
  }
  return maplibrePromise;
}

/**
 * Dispose a MapLibre map, containing any throw from its teardown.
 *
 * After a context loss MapLibre has already run `painter.destroy()`, and
 * `remove()` runs it again and then reaches through `painter.context.gl` — so
 * teardown is exactly the moment a second throw is most likely. This runs from
 * React cleanup, where an uncaught throw unmounts the surrounding tree, so the
 * failure has to stop here.
 */
export function disposeMap(map: InstanceType<typeof import('maplibre-gl').Map>) {
  try {
    containPainterTeardown(map.painter);
    map.remove();
  } catch (err) {
    console.warn('[location-map] map teardown failed; continuing:', err);
  }
}

type MapLibre = typeof import('maplibre-gl');
type MapInstance = InstanceType<MapLibre['Map']>;

/**
 * `new Map(options)` that keeps hold of the instance when its constructor
 * throws. MapLibre registers its worker-pool, window, document and resize
 * listeners as it goes and only `remove()` takes them back, so a throw that
 * drops the half-built map leaks all of them, once per retrying mount.
 * `_setupContainer` is the constructor's first step on our container (and
 * public in MapLibre's typings), so overriding it is how the half-built
 * instance stays reachable.
 */
export function constructMap(
  library: MapLibre,
  options: ConstructorParameters<MapLibre['Map']>[0],
): { map: MapInstance } | { error: unknown; partial: MapInstance | undefined } {
  let partial: MapInstance | undefined;
  class RecoverableMap extends library.Map {
    override _setupContainer() {
      // Keep the instance even when the constructor cannot return it.
      // eslint-disable-next-line typescript/no-this-alias
      partial = this;
      super._setupContainer();
    }
  }
  try {
    return { map: new RecoverableMap(options) };
  } catch (error) {
    return { error, partial };
  }
}

type ReleasableContext = Pick<WebGL2RenderingContext, 'getExtension' | 'isContextLost'>;

/**
 * Lose `gl` unless it is already lost. `isContextLost()` is the per-context
 * released flag, and the browser sets it for every `loseContext()`, including
 * the one inside MapLibre's own `remove()`, which a flag of ours never sees.
 */
function loseContext(gl: ReleasableContext | null | undefined) {
  if (!gl || gl.isContextLost()) return;
  gl.getExtension('WEBGL_lose_context')?.loseContext();
}

/**
 * Release behind any in-flight model load, and never throw: the release runs
 * from a settle timer, where a throw reaches nothing of ours.
 */
function deferRelease(release: () => void) {
  runOrDeferWebglRelease(() => {
    try {
      release();
    } catch (err) {
      console.warn('[location-map] could not release the failed map:', err);
    }
  });
}

const guardedPainters = new WeakSet<MapInstance['painter']>();

/**
 * Make `painter.destroy()` log instead of throw. `remove()`
 * destroys the painter before it detaches the map's input handlers, worker-pool
 * `restart` listener, style and window `online` listener, so a throw there
 * would keep all of them and the map with them (#13713).
 */
function containPainterTeardown(painter: MapInstance['painter'] | undefined) {
  if (!painter || guardedPainters.has(painter)) return;
  try {
    const destroy = painter.destroy.bind(painter);
    painter.destroy = () => {
      try {
        destroy();
      } catch (err) {
        console.warn('[location-map] painter teardown threw; continuing map cleanup:', err);
      }
    };
    guardedPainters.add(painter);
  } catch (err) {
    // Release can run while handling a setup error. Preserve that error if
    // the half-built painter cannot be wrapped.
    console.warn('[location-map] could not guard painter teardown:', err);
  }
}

/**
 * Release what a map whose constructor threw still holds, or a built map our
 * setup failed on before it reached `mapRef` (#13713). Only needed where
 * the failure does NOT latch the session gate (#13645): the next mount
 * retries, and each try would otherwise keep its context and listeners. The
 * release waits out an in-flight model load, like every other
 * `loseContext()` in the viewer. Call it before purging `container`.
 *
 * - With a painter, `remove()` releases everything, its context included.
 *   Its ResizeObserver is cut at once, so a deferred release cannot see the
 *   purged container resize and re-run the step that threw. Guard the painter
 *   before deferring release because MapLibre can destroy it on context loss
 *   while the model loads. Guard it again before `remove()` in case context
 *   restoration installed a new painter. If `remove()` stops partway anyway
 *   because the constructor threw before building its input handlers,
 *   MapLibre's context-lost listener is detached first and
 *   the context lost only then: losing it under that listener re-enters the
 *   teardown that just threw. If the listener cannot be detached, the context
 *   is left for the browser to collect. What `remove()` releases after the
 *   step that threw stays: the image throttle and the worker-pool `restart`
 *   listener (the window `online` listener comes after the input handlers, so
 *   it was never added). The session cap (`MAP_CONSTRUCTION_ATTEMPTS`) bounds
 *   how many such maps there can be.
 * - Without one, `remove()` throws at once, so the context is all there is to
 *   release, and only a canvas MapLibre took back out itself has one: its
 *   `_setupPainter` asked for the context and then threw, and MapLibre's own
 *   cleanup removed the context-lost listener. A canvas still in `container`
 *   failed before any context was asked for, and asking now would create one.
 *   MapLibre's worker-pool `restart` listener stays registered in both cases.
 *   Nothing public reaches it, and it does nothing on a map with no style.
 */
export function releaseFailedMap(map: MapInstance | undefined, container: HTMLElement) {
  if (!map) return;
  if (map.painter) {
    containPainterTeardown(map.painter);
    map._resizeObserver?.disconnect();
    deferRelease(() => {
      containPainterTeardown(map.painter);
      try {
        map.remove();
        return;
      } catch (err) {
        console.warn('[location-map] failed map teardown stopped partway; releasing its context:', err);
      }
      const gl = map.painter.context.gl;
      if (gl.isContextLost()) return;
      map._cleanupContainer();
      loseContext(gl);
    });
    return;
  }
  // Undefined when `_setupContainer` threw before building the canvas.
  const canvas: HTMLCanvasElement | undefined = map.getCanvas();
  if (canvas && !container.contains(canvas)) {
    deferRelease(() => loseContext(canvas.getContext('webgl2')));
  }
}

/**
 * How a non-device map failure is filed in analytics: as classified, but never
 * as `webgl_unavailable`. The scrub files anything that READS like a context
 * refusal under that benign family (shared fingerprint, warning); only the
 * gate's own verdict may be (#13699). Set explicitly, so the scrub does not
 * re-tag it from the message.
 */
export function nonDeviceErrorKind(err: unknown): string {
  const kind = classifyLoadError(err);
  return kind === 'webgl_unavailable' ? 'unknown' : kind;
}

/**
 * Undo what MapLibre's `_setupContainer` did to our div.
 *
 * It adds its class and builds the canvas plus control containers BEFORE the
 * context is requested, so a constructor that throws, or a built map our setup
 * then fails on, leaves that debris behind with `mapRef` never assigned, which
 * puts it out of reach of the unmount cleanup. Purging before the fallback
 * renders keeps any frame from showing a dead canvas.
 */
export function purgeMapContainer(container: HTMLElement) {
  container.replaceChildren();
  container.classList.remove('maplibregl-map');
}

/** Show a declared-origin marker only when that origin was resolved. A map
 * centred on physical geometry (#6698) must not relabel it as the origin. */
export function updateOriginMarker(
  library: typeof import('maplibre-gl'),
  map: InstanceType<typeof import('maplibre-gl').Map>,
  marker: InstanceType<typeof import('maplibre-gl').Marker> | null,
  position: { lon: number; lat: number } | null,
  showOrigin: boolean,
): InstanceType<typeof import('maplibre-gl').Marker> | null {
  if (!showOrigin || !position) {
    marker?.remove();
    return null;
  }
  if (marker) return marker.setLngLat([position.lon, position.lat]);
  // `currentColor`: the pin paints the map container's basemap ink (location-map-ink.ts).
  return new library.Marker({ color: 'currentColor' })
    .setLngLat([position.lon, position.lat]).addTo(map);
}
