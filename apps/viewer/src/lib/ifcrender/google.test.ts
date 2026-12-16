/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { resetFeaturesForTest } from '../features/index.js';
import { generateImage } from './google.js';
import { prepareImage } from './images.js';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const fixture = () => new Blob([Uint8Array.from(Buffer.from(png, 'base64'))], { type: 'image/png' });
const key = 'private-user-key';
const input = {
  model: 'flash', resolution: '1K', prompt: 'Image 1 provides the camera. Images 2 and 3 provide references.',
  images: [fixture(), new Blob(['sky'], { type: 'image/jpeg' }), new Blob(['oak'], { type: 'image/jpeg' })]
    .map(blob => ({ blob, width: 1, height: 1, aspectRatio: '1:1', privateId: 'hidden-project-id' })),
} satisfies Parameters<typeof generateImage>[1];
const signal = new AbortController().signal;
const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  resetFeaturesForTest();
  Reflect.deleteProperty(globalThis, 'OffscreenCanvas');
  Reflect.deleteProperty(globalThis, 'createImageBitmap');
});

// Record the browser drawing contract. The viewer's real header validator runs before this decoder.
function installCanvas(width: number, height: number, fail = false) {
  const calls: unknown[] = [];
  Object.assign(globalThis, {
    createImageBitmap: async () => ({ width, height, close: () => calls.push('close') }),
    OffscreenCanvas: class {
      getContext() {
        return {
          fillStyle: '',
          fillRect(...rect: number[]) { calls.push([this.fillStyle, ...rect]); },
          drawImage(_bitmap: unknown, ...rect: number[]) { calls.push(rect); },
        };
      }
      async convertToBlob({ type }: ImageEncodeOptions) {
        calls.push(type);
        if (fail) throw new Error('encoder failed');
        return fixture();
      }
    },
  });
  return calls;
}

it('pads the whole source and guide identically, composites white first, and never crops a reference', async () => {
  const calls = installCanvas(1600, 880);
  const source = await prepareImage(fixture(), 'source');
  const guide = await prepareImage(fixture(), 'guide');
  assert.equal(source.aspectRatio, '16:9');
  assert.deepEqual([source.width, source.height, guide.width, guide.height], [1600, 900, 1600, 900]);
  const reference = await prepareImage(fixture(), 'reference');
  assert.equal(reference.height, 880);
  assert.deepEqual(calls, [
    ['#ffffff', 0, 0, 1600, 900], [0, 10, 1600, 880], 'image/jpeg', 'close',
    ['#ffffff', 0, 0, 1600, 900], [0, 10, 1600, 880], 'image/png', 'close',
    ['#ffffff', 0, 0, 1600, 880], [0, 0, 1600, 880], 'image/jpeg', 'close',
  ]);
});

it('bounds uploads while retaining the full portrait result for download', async () => {
  installCanvas(2304, 4096);
  const source = await prepareImage(fixture(), 'source');
  const result = await prepareImage(fixture(), 'result');
  assert.deepEqual([source.aspectRatio, source.width, source.height], ['9:16', 1152, 2048]);
  assert.deepEqual([result.width, result.height], [2304, 4096]);
});

it('checks dimensions before decode, and releases bitmaps on encoder failure', async () => {
  const calls = installCanvas(1, 1, true);
  const bytes = await fixture().arrayBuffer();
  new DataView(bytes).setUint32(16, 100_000);
  await assert.rejects(prepareImage(new Blob([bytes]), 'reference'), /8192/);
  assert.deepEqual(calls, []);
  await assert.rejects(prepareImage(fixture(), 'guide'), /prepare/);
  assert.equal(calls.at(-1), 'close');
});

it('sends exactly the reviewed parts once, with credentials confined to the Google header', async () => {
  installCanvas(1, 1);
  const sent: Request[] = [];
  globalThis.fetch = async (url, init) => {
    sent.push(new Request(url, init));
    const parts = [
      { thought: true, inlineData: { mimeType: 'image/png', data: 'bad' } },
      { inlineData: { mimeType: 'image/png', data: png } },
    ];
    return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts } }] });
  };
  await generateImage(key, input, signal);
  assert.equal(sent.length, 1);
  const request = sent[0];
  assert.equal(request.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-image:generateContent');
  assert.equal(request.method, 'POST');
  assert.equal(request.headers.get('x-goog-api-key'), key);
  assert.deepEqual([request.credentials, request.referrerPolicy, request.redirect, request.cache],
    ['omit', 'no-referrer', 'error', 'no-store']);
  assert.deepEqual(await request.json(), {
    contents: [{ role: 'user', parts: [
      { inlineData: { mimeType: 'image/png', data: png } },
      { inlineData: { mimeType: 'image/jpeg', data: btoa('sky') } },
      { inlineData: { mimeType: 'image/jpeg', data: btoa('oak') } },
      { text: input.prompt },
    ] }],
    generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: '1:1', imageSize: '1K' } },
  });
  await generateImage(key, { ...input, model: 'pro', resolution: '4K' }, signal);
  assert.match(sent[1].url, /\/gemini-3-pro-image:generateContent$/);
  assert.equal((await sent[1].json()).generationConfig.imageConfig.imageSize, '4K');
});

it('does not dispatch when disabled, cancelled, missing a key or exposing it in the brief', async () => {
  let count = 0;
  globalThis.fetch = async () => { count++; return new Response(); };
  await assert.rejects(generateImage('', input, signal), /key/);
  await assert.rejects(generateImage(key, { ...input, prompt: key }, signal), /brief/);
  await assert.rejects(generateImage(key, input, AbortSignal.abort()), { name: 'AbortError' });
  for (const feature of ['view.render', 'ai.ifcrender', 'ai.assistant', 'privacy.third-party', 'export.files'] as const) {
    resetFeaturesForTest({ default: 'all', disable: [feature] });
    await assert.rejects(generateImage(key, input, signal), /unavailable/);
  }
  assert.equal(count, 0);
});

it('does not retry or leak the provider response, even after an ambiguous outcome', async () => {
  const parts = [{ inlineData: { mimeType: 'image/png', data: btoa(key) } }];
  const cases: [() => Response, RegExp][] = [
    [() => new Response(key, { status: 403 }), /access/],
    [() => new Response(key, { status: 429 }), /quota/],
    [() => Response.json({ promptFeedback: { blockReason: key } }), /blocked/],
    [() => Response.json({ candidates: [{ content: { parts: [{ text: key }] } }] }), /no usable image/],
    [() => Response.json({ candidates: [{ content: { parts } }] }), /invalid/],
    [() => new Response(key), /billed/],
    [() => { throw new Error(key); }, /billed/],
  ];
  let count = 0;
  for (const [result, pattern] of cases) {
    globalThis.fetch = async () => { count++; return result(); };
    await assert.rejects(generateImage(key, input, signal), (error: Error) => {
      assert.match(error.message, pattern);
      assert.doesNotMatch(String(error), /private-user-key/);
      return true;
    });
  }
  assert.equal(count, cases.length);
});

it('propagates mid-request cancellation and drops a late response without repeating the request', async () => {
  const controller = new AbortController();
  const sent: AbortSignal[] = [];
  globalThis.fetch = async (_url, init) => {
    if (init?.signal) sent.push(init.signal);
    controller.abort(new Error(key));
    return Response.json({ candidates: [] });
  };
  await assert.rejects(generateImage(key, input, controller.signal), {
    name: 'AbortError', message: 'Generation cancelled.',
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].aborted, true);
});

it('classifies bounded Google diagnostics without reflecting provider data or retrying (#13352)', async () => {
  const quota = (...violations: object[]) => ({ '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations });
  const retry = { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '8.02s' };
  const info = (reason: string) => ({ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason });
  const cases: [number, unknown[], RegExp, number?][] = [
    [429, [quota({ quotaId: 'GenerateRequestsPerMinutePerProjectPerModel' }), retry], /rate limit/, 9],
    [429, [quota({ quotaId: 'RequestsPerMinute' }, { quotaId: 'RequestsPerDay' }), retry], /Daily/, 9],
    [429, [quota({ quotaId: 'RequestsPerMinute', quotaValue: '0' }), retry], /zero quota/, 9],
    [429, [quota({ quotaId: key, quotaMetric: key, description: 'RequestsPerDay' })], /quota limit/, 4],
    [429, [null, retry], /unknown/, 9],
    [429, [{ ...retry, retryDelay: key }, { violations: [{ quotaValue: 0 }] }], /unknown/, 4],
    [429, [quota({ quotaId: 'RequestsPerDay', description: key.repeat(5000) })], /unknown/, 4],
    [400, [info('API_KEY_INVALID')], /key/],
    [400, [], /brief/],
    [403, [info('BILLING_DISABLED')], /billing/],
    [403, [info('SERVICE_DISABLED')], /access/],
    [402, [], /credit/],
    [404, [], /Model unavailable/],
    [503, [], /temporarily unavailable/],
    [500, [], /billed/],
  ];
  let calls = 0;
  for (const [status, details, message, seconds] of cases) {
    globalThis.fetch = async () => {
      calls++;
      return Response.json({ error: { message: key + ' RequestsPerDay', details } }, {
        status, headers: { 'Retry-After': '4' },
      });
    };
    await assert.rejects(generateImage(key, input, signal), (error: Error) => {
      assert.match(error.message, message);
      assert.equal(Reflect.get(error, 'seconds'), seconds);
      assert.ok(!(String(error) + JSON.stringify(error)).includes(key));
      return true;
    });
  }
  assert.equal(calls, cases.length);
});

it('honours HTTP-date retry hints without retrying or accepting arbitrary dates (#13861)', async t => {
  t.mock.method(Date, 'now', () => Date.parse('2037-12-31T23:59:51.500Z'));
  const cases: [string, number | undefined][] = [
    ['Fri, 01 Jan 2038 00:00:00 GMT', 9],
    ['Thu, 31 Dec 2037 23:59:50 GMT', undefined],
    ['2038-01-01', undefined],
    ['-1', undefined],
    ['7', 7],
  ];
  let attempts = 0;
  for (const [header, seconds] of cases) {
    globalThis.fetch = async () => {
      attempts++;
      return new Response(null, { status: 429, headers: { 'Retry-After': header } });
    };
    await assert.rejects(generateImage(key, input, signal), (error: Error) => {
      assert.match(error.message, /quota/);
      assert.equal(Reflect.get(error, 'seconds'), seconds);
      return true;
    });
  }
  assert.equal(attempts, cases.length);
});

it('shows the same multi-day wait for all Google retry hint formats (#13861)', async t => {
  const now = Date.UTC(2037, 0, 1);
  t.mock.method(Date, 'now', () => now);
  const cases: [string, string | undefined, number | undefined][] = [
    ['86400', undefined, 86400],
    ['86401', undefined, 86401],
    ['', '86401s', 86401],
    [new Date(now + 86401_000).toUTCString(), undefined, 86401],
    ['172800', '86401s', 172800],
    ['86401', '172800.000000001s', 172801],
    ['', '172800.000s', 172800],
    ['9007199254740992', '9007199254740991.1s', undefined],
  ];
  let calls = 0;
  for (const [header, retryDelay, seconds] of cases) {
    globalThis.fetch = async () => {
      calls++;
      const details = retryDelay ? [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay }] : [];
      return Response.json({ error: { details } }, { status: 429, headers: { 'Retry-After': header } });
    };
    await assert.rejects(generateImage(key, input, signal), (error: Error) => {
      assert.match(error.message, /quota/);
      assert.equal(Reflect.get(error, 'seconds'), seconds);
      return true;
    });
  }
  assert.equal(calls, cases.length);
});
