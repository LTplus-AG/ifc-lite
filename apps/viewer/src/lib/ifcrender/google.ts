/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isIfcRenderApiEnabled } from './availability.js';
import { prepareImage, type PreparedImage } from './images.js';

// Stable model IDs as published at https://ai.google.dev/gemini-api/docs/image-generation
const MODELS = { flash: 'gemini-3.1-flash-image', pro: 'gemini-3-pro-image' };
const MAX_REPLY = 34 * 1024 * 1024; // 24 MiB of image after base64 decoding, plus JSON.
const UNKNOWN = 'Google did not return a confirmed result. The request may have been billed.';

interface RequestInput {
  images: PreparedImage[];
  prompt: string;
  model: keyof typeof MODELS;
  resolution: '1K' | '2K' | '4K';
}

// Only errors created here may cross the transport boundary.
class GenerationError extends Error {}

function checkAccess(signal: AbortSignal) {
  if (signal.aborted) throw new DOMException('Generation cancelled.', 'AbortError');
  if (!isIfcRenderApiEnabled()) throw new GenerationError('IFCRender is unavailable.');
}

async function encode(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let data = '';
  // Whole base64 groups so only the final chunk may contain padding.
  const stride = 3 * 8192;
  for (let i = 0; i < bytes.length; i += stride) {
    data += btoa(String.fromCharCode(...bytes.subarray(i, i + stride)));
  }
  return { inlineData: { mimeType: blob.type, data } };
}

async function makeBody({ images, prompt, resolution }: RequestInput) {
  if (!prompt.trim() || prompt.length > 32_000 || images.length < 1 || images.length > 6 ||
      !['1K', '2K', '4K'].includes(resolution)) {
    throw new GenerationError('Check the brief, image count and resolution.');
  }
  if (images.some(({ blob }) => !blob.size || !['image/jpeg', 'image/png'].includes(blob.type)) ||
      images.reduce((sum, image) => sum + image.blob.size, 0) > 14_000_000) {
    throw new GenerationError('Use PNG or JPEG inputs totalling up to 14 MB.');
  }
  const aspectRatio = images[0].aspectRatio;
  const parts = await Promise.all(images.map(({ blob }) => encode(blob)));
  return JSON.stringify({
    contents: [{ role: 'user', parts: [...parts, { text: prompt }] }],
    generationConfig: {
      responseModalities: ['IMAGE'],
      imageConfig: { aspectRatio, imageSize: resolution },
    },
  });
}

interface Reply {
  promptFeedback?: { blockReason?: string };
  candidates?: {
    finishReason?: string;
    content?: { parts?: { thought?: boolean; inlineData?: { mimeType?: string; data?: string } }[] };
  }[];
}

async function readReply(response: Response): Promise<Reply> {
  if (!response.ok) {
    switch (response.status) {
      case 400: throw new GenerationError('Google rejected the request. Check the key, inputs and settings.');
      case 401:
      case 403: throw new GenerationError('Check the Google key and project access.');
      case 429: throw new GenerationError('Google rate limit or quota reached. Check the project quota.');
      default: throw new GenerationError(UNKNOWN);
    }
  }
  const reader = response.body?.getReader();
  if (!reader) throw new GenerationError(UNKNOWN);
  const decoder = new TextDecoder();
  let bytes = 0;
  let json = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > MAX_REPLY) {
      await reader.cancel();
      throw new GenerationError('Google returned an oversized response.');
    }
    json += decoder.decode(value, { stream: true });
  }
  return JSON.parse(json + decoder.decode());
}

async function resultImage(reply: Reply): Promise<Blob> {
  const candidate = reply.candidates?.[0];
  if (reply.promptFeedback?.blockReason || ['SAFETY', 'IMAGE_SAFETY', 'PROHIBITED_CONTENT', 'IMAGE_PROHIBITED_CONTENT']
    .includes(candidate?.finishReason ?? '')) {
    throw new GenerationError('Google blocked this generation. Review the brief and images.');
  }
  const image = candidate?.content?.parts?.find(part => !part.thought && part.inlineData)?.inlineData;
  if ((candidate?.finishReason && candidate.finishReason !== 'STOP') ||
      !image || typeof image.data !== 'string' || !image.data ||
      (image.mimeType !== 'image/png' && image.mimeType !== 'image/jpeg')) {
    throw new GenerationError('Google returned no usable image.');
  }
  try {
    const binary = atob(image.data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return (await prepareImage(new Blob([bytes], { type: image.mimeType }), 'result')).blob;
  } catch {
    throw new GenerationError('Google returned an invalid or oversized image.');
  }
}

/** One approved submission, one attempt. Never resend after an ambiguous outcome. */
export async function generateImage(key: string, input: RequestInput, signal: AbortSignal): Promise<Blob> {
  checkAccess(signal);
  const credential = key.trim();
  if (!/^[!-~]+$/.test(credential)) throw new GenerationError('Enter a valid Google key.');
  if (input.prompt.includes(credential)) throw new GenerationError('Remove your Google key from the brief.');
  if (!Object.hasOwn(MODELS, input.model)) throw new GenerationError('Choose a supported image model.');
  const model = MODELS[input.model];
  let dispatched = false;
  try {
    const body = await makeBody(input);
    checkAccess(signal);
    const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(180_000)]);
    dispatched = true;
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': credential },
      body, signal: requestSignal, credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
    });
    const reply = await readReply(response);
    checkAccess(signal);
    const blob = await resultImage(reply);
    checkAccess(signal);
    return blob;
  } catch (error) {
    checkAccess(signal);
    if (error instanceof GenerationError) throw error;
    throw new GenerationError(dispatched ? UNKNOWN : 'Could not prepare the Google request.');
  }
}
