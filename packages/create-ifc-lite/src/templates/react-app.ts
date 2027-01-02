/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { writeFileSync } from 'fs';
import { join } from 'path';

/** Write the standalone React + Vite `src/App.tsx` viewer component. */
export function writeReactAppSource(targetDir: string, projectName: string): void {
  writeFileSync(join(targetDir, 'src/App.tsx'), `import { useCallback, useEffect, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import type { GeometryProcessor } from '@ifc-lite/geometry';
import { Renderer } from '@ifc-lite/renderer';
import { createGeometryProcessor, describeMissing, streamModelMeshes, uploadMeshes } from './model-meshes.js';

type ViewerSession = {
  renderer: Renderer;
  destroy: () => void;
};

function setupCameraControls(canvas: HTMLCanvasElement, renderer: Renderer): () => void {
  const camera = renderer.getCamera();
  let isDragging = false;
  let isPanning = false;
  let lastX = 0;
  let lastY = 0;

  const onMouseDown = (event: MouseEvent) => {
    isDragging = true;
    isPanning = event.button === 1 || event.button === 2 || event.shiftKey;
    lastX = event.clientX;
    lastY = event.clientY;
    canvas.style.cursor = isPanning ? 'move' : 'grabbing';
  };

  const onMouseMove = (event: MouseEvent) => {
    if (!isDragging) return;
    const deltaX = event.clientX - lastX;
    const deltaY = event.clientY - lastY;
    lastX = event.clientX;
    lastY = event.clientY;

    if (isPanning) {
      camera.pan(deltaX, deltaY);
    } else {
      camera.orbit(deltaX, deltaY);
    }
  };

  const stopDrag = () => {
    isDragging = false;
    isPanning = false;
    canvas.style.cursor = 'grab';
  };

  const onWheel = (event: WheelEvent) => {
    event.preventDefault();
    camera.zoom(event.deltaY);
  };

  const onContextMenu = (event: MouseEvent) => {
    event.preventDefault();
  };

  canvas.addEventListener('mousedown', onMouseDown);
  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('mouseup', stopDrag);
  canvas.addEventListener('mouseleave', stopDrag);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('contextmenu', onContextMenu);
  canvas.style.cursor = 'grab';

  return () => {
    canvas.removeEventListener('mousedown', onMouseDown);
    window.removeEventListener('mousemove', onMouseMove);
    window.removeEventListener('mouseup', stopDrag);
    canvas.removeEventListener('mouseleave', stopDrag);
    canvas.removeEventListener('wheel', onWheel);
    canvas.removeEventListener('contextmenu', onContextMenu);
  };
}

async function createViewer(canvas: HTMLCanvasElement): Promise<ViewerSession> {
  const renderer = new Renderer(canvas);
  await renderer.init();

  const resize = () => {
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(1, Math.floor(rect.width));
    const height = Math.max(1, Math.floor(rect.height));
    renderer.resize(width, height);
  };

  resize();
  window.addEventListener('resize', resize);
  const cleanupControls = setupCameraControls(canvas, renderer);

  let destroyed = false;
  let frameId = 0;
  const loop = () => {
    if (destroyed) return;
    renderer.render();
    frameId = requestAnimationFrame(loop);
  };
  loop();

  return {
    renderer,
    destroy: () => {
      destroyed = true;
      cancelAnimationFrame(frameId);
      cleanupControls();
      window.removeEventListener('resize', resize);
      renderer.destroy();
    },
  };
}

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const processorRef = useRef<GeometryProcessor | null>(null);
  const viewerRef = useRef<ViewerSession | null>(null);
  const loadIdRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const busyRef = useRef(true);
  const [status, setStatus] = useState('Initializing WebGPU viewer...');
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(true);

  useEffect(() => {
    let cancelled = false;
    const initId = ++loadIdRef.current;

    const init = async () => {
      if (!canvasRef.current) return;
      if (!('gpu' in navigator)) {
        setStatus('WebGPU is not available in this browser. Try a recent Chromium-based browser.');
        busyRef.current = false;
        setBusy(false);
        return;
      }

      try {
        const processor = createGeometryProcessor();
        await processor.init();
        if (cancelled || initId !== loadIdRef.current) {
          processor.dispose();
          return;
        }

        processorRef.current = processor;
        const viewer = await createViewer(canvasRef.current);
        if (cancelled || initId !== loadIdRef.current) {
          viewer.destroy();
          return;
        }

        viewerRef.current = viewer;
        setReady(true);
        busyRef.current = false;
        setBusy(false);
        setStatus('Drop an IFC file or choose one to start rendering.');
      } catch (error) {
        console.error(error);
        busyRef.current = false;
        setBusy(false);
        setStatus(error instanceof Error ? error.message : 'Failed to initialize viewer.');
      }
    };

    void init();

    return () => {
      cancelled = true;
      loadIdRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
      viewerRef.current?.destroy();
      viewerRef.current = null;
      processorRef.current?.dispose();
      processorRef.current = null;
    };
  }, []);

  const loadFile = useCallback(async (file: File) => {
    if (!canvasRef.current || !processorRef.current || !ready || busyRef.current) return;
    const loadId = ++loadIdRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    busyRef.current = true;
    setBusy(true);
    setStatus('Preparing renderer...');

    try {
      const previousViewer = viewerRef.current;
      const viewer = await createViewer(canvasRef.current);
      if (loadId !== loadIdRef.current) {
        viewer.destroy();
        return;
      }

      previousViewer?.destroy();
      viewerRef.current = viewer;
      const renderer = viewer.renderer;
      const processor = processorRef.current;
      if (!processor) {
        throw new Error('Geometry processor is no longer available.');
      }

      const bytes = new Uint8Array(await file.arrayBuffer());
      if (controller.signal.aborted) return;

      let loadedMeshes = 0;
      let skipped = 0;
      let partialUnitRefused = false;
      setStatus('Streaming geometry...');

      for await (const meshes of streamModelMeshes(processor, bytes, {
        signal: controller.signal,
        onSkipped: (n) => { skipped = n; },
        onPartialUnitRefused: () => { partialUnitRefused = true; },
      })) {
        if (loadId !== loadIdRef.current) return;

        uploadMeshes(renderer, meshes);
        loadedMeshes += meshes.length;
        setStatus('Loaded ' + loadedMeshes + ' meshes...');
      }
      if (loadId !== loadIdRef.current || controller.signal.aborted) return;
      const missing = describeMissing(skipped, partialUnitRefused);
      if (loadedMeshes === 0) {
        setStatus(missing
          ? file.name + ': ' + missing + '; nothing left to show.'
          : file.name + ' has no drawable parts. An unsupported length unit can also leave nothing to show.');
        return;
      }

      renderer.fitToView();
      setStatus(missing
        ? file.name + ' loaded with ' + loadedMeshes + ' meshes (' + missing + ').'
        : file.name + ' loaded with ' + loadedMeshes + ' meshes.');
    } catch (error) {
      if (controller.signal.aborted) return;
      console.error(error);
      if (loadId === loadIdRef.current) {
        setStatus(error instanceof Error ? error.message : 'Failed to load IFC file.');
      }
    } finally {
      if (loadId === loadIdRef.current) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  }, [ready]);

  const onFileChange = useCallback(async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    await loadFile(file);
    event.target.value = '';
  }, [loadFile]);

  const onDrop = useCallback(async (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    if (!ready || busy) return;
    const file = event.dataTransfer.files?.[0];
    if (file) {
      await loadFile(file);
    }
  }, [busy, loadFile, ready]);

  const openFilePicker = useCallback(() => {
    if (!ready || busy) return;
    fileInputRef.current?.click();
  }, [busy, ready]);

  return (
    <div className="app">
      <aside className="sidebar">
        <div>
          <p className="eyebrow">IFC-Lite</p>
          <h1>${projectName}</h1>
          <p className="muted">
            Standalone React + Vite viewer powered by IFC-Lite geometry streaming and WebGPU rendering.
          </p>
        </div>

        <input
          ref={fileInputRef}
          className="visuallyHiddenInput"
          type="file"
          accept=".ifc"
          disabled={!ready || busy}
          aria-label="Choose IFC file"
          onChange={(event) => void onFileChange(event)}
        />
        <button
          type="button"
          className="uploadButton"
          disabled={!ready || busy}
          aria-disabled={!ready || busy}
          onClick={openFilePicker}
        >
          {busy ? 'Working…' : 'Choose IFC File'}
        </button>

        <div className="panel">
          <p className="label">Status</p>
          <p>{status}</p>
        </div>

        <div className="panel">
          <p className="label">Controls</p>
          <ul>
            <li>Left drag: orbit</li>
            <li>Shift / middle / right drag: pan</li>
            <li>Wheel: zoom</li>
            <li>Drop an IFC anywhere on the viewport</li>
          </ul>
        </div>
      </aside>

      <main className="viewportShell" onDragOver={(event) => event.preventDefault()} onDrop={(event) => void onDrop(event)}>
        <canvas ref={canvasRef} className="viewport" />
      </main>
    </div>
  );
}
`);
}
