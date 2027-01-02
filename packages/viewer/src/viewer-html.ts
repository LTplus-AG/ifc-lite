/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Self-contained WebGL 2 viewer HTML template for the CLI `view` command.
 *
 * Composes the HTML/CSS shell with cohesive client-script modules:
 * - `viewer-html-shaders` — matrix math, WebGL2 context, GLSL shaders
 * - `viewer-html-scene` — entity tracking, pick indices, GPU buffer uploads
 * - `viewer-html-controls` — orbit/pan/zoom camera, mouse/touch, FBO picking
 * - `viewer-html-commands` — color overrides and SSE/REST command dispatcher
 * - `viewer-html-runtime` — render loop, SSE client, WASM pre-pass streaming
 */

import { VIEWER_HTML_SHADERS_SCRIPT } from './viewer-html-shaders.js';
import { VIEWER_HTML_SCENE_SCRIPT } from './viewer-html-scene.js';
import { VIEWER_HTML_CONTROLS_SCRIPT } from './viewer-html-controls.js';
import { VIEWER_HTML_COMMANDS_SCRIPT } from './viewer-html-commands.js';
import { VIEWER_HTML_RUNTIME_SCRIPT } from './viewer-html-runtime.js';

export function getViewerHtml(modelName: string): string {
  // Escape HTML special characters to prevent injection via crafted filenames
  const safe = modelName
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
  const scriptBody = [
    VIEWER_HTML_SHADERS_SCRIPT,
    VIEWER_HTML_SCENE_SCRIPT,
    VIEWER_HTML_CONTROLS_SCRIPT,
    VIEWER_HTML_COMMANDS_SCRIPT,
    VIEWER_HTML_RUNTIME_SCRIPT,
  ].join('\n\n');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${safe} — ifc-lite 3D</title>
<style>
*{margin:0;padding:0;box-sizing:border-box}
html,body{width:100%;height:100%;overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#1a1a2e}
canvas{display:block;width:100%;height:100%;cursor:grab}
canvas:active{cursor:grabbing}
#overlay{position:absolute;top:0;left:0;right:0;pointer-events:none;padding:12px 16px;display:flex;justify-content:space-between;align-items:flex-start}
#hud-left{display:flex;flex-direction:column;gap:8px;max-width:440px}
#info{color:#e0e0e0;font-size:13px;background:rgba(20,20,40,0.85);padding:8px 14px;border-radius:8px;backdrop-filter:blur(8px);pointer-events:auto}
#info h2{font-size:14px;font-weight:600;margin-bottom:2px;color:#fff}
#info span{opacity:0.7;font-size:12px}
#texture-notice{display:none;color:#fde68a;font-size:12px;line-height:1.4;background:rgba(66,32,6,0.92);border:1px solid rgba(251,191,36,0.55);padding:8px 12px;border-radius:8px;backdrop-filter:blur(8px);pointer-events:auto}
#status{color:#e0e0e0;font-size:12px;background:rgba(20,20,40,0.85);padding:8px 14px;border-radius:8px;backdrop-filter:blur(8px);text-align:right;pointer-events:auto}
#progress-wrap{position:absolute;bottom:0;left:0;right:0;height:3px;background:rgba(255,255,255,0.1)}
#progress-bar{height:100%;width:0%;background:linear-gradient(90deg,#4f8cff,#a855f7);transition:width 0.2s}
#pick-info{position:absolute;bottom:16px;left:16px;color:#fff;font-size:12px;background:rgba(20,20,40,0.9);padding:10px 14px;border-radius:8px;backdrop-filter:blur(8px);display:none;max-width:350px;pointer-events:auto}
#pick-info .label{opacity:0.6;font-size:11px;text-transform:uppercase;letter-spacing:0.5px}
#pick-info .value{font-weight:500;margin-bottom:4px}
#cmd-log{position:absolute;bottom:16px;right:16px;color:#a0f0a0;font-size:11px;background:rgba(20,20,40,0.9);padding:8px 12px;border-radius:8px;display:none;pointer-events:auto;max-width:320px;font-family:monospace}
.loading-screen{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;background:#1a1a2e;color:#fff;z-index:10}
.loading-screen h1{font-size:24px;font-weight:300;margin-bottom:8px}
.loading-screen p{font-size:14px;opacity:0.6}
.spinner{width:40px;height:40px;border:3px solid rgba(255,255,255,0.1);border-top-color:#4f8cff;border-radius:50%;animation:spin 0.8s linear infinite;margin-bottom:20px}
@keyframes spin{to{transform:rotate(360deg)}}
</style>
</head>
<body>
<div id="loading" class="loading-screen">
  <div class="spinner"></div>
  <h1>Loading ${safe}</h1>
  <p id="loading-text">Initializing WASM engine...</p>
</div>
<canvas id="c" tabindex="0"></canvas>
<div id="overlay">
  <div id="hud-left">
    <div id="info"><h2>${safe}</h2><span id="model-stats">Loading...</span></div>
    <div id="texture-notice" role="status" aria-live="polite"></div>
  </div>
  <div id="status"><span id="fps"></span></div>
</div>
<div id="progress-wrap"><div id="progress-bar"></div></div>
<div id="pick-info"></div>
<div id="cmd-log"></div>

<script type="module">
${scriptBody}
</script>
</body>
</html>`;
}
