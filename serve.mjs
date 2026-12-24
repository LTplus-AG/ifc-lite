// Serves a built viewer on localhost at a free port, with the headers of the repo's own `vite preview`.
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
export async function serve(root) {
  const server = createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    let file = join(root, normalize(path));
    const found = file.startsWith(root) && existsSync(file) && statSync(file).isFile();
    // As a single-page app: an address without a file is the page. A missing file with an ending is missing.
    if (!found && extname(path)) { response.writeHead(404).end(); return; }
    if (!found) file = join(root, 'index.html');
    response.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'content-length': statSync(file).size,
      'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'credentialless', 'cache-control': 'no-cache' });
    createReadStream(file).pipe(response);
  });
  await new Promise((done, fail) => { server.once('error', fail); server.listen(0, 'localhost', done); });
  return { origin: `http://localhost:${server.address().port}`, close: () => { server.closeAllConnections(); server.close(); } };
}
