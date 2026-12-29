/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { WebGPUStatus } from '@/hooks/useWebGPU';
import { startupRefusal } from '@/lib/startup-refusals';
import { WebGPUNotice } from './WebGPUNotice.js';

const shown = (reason: WebGPUStatus['reason']) => renderToStaticMarkup(createElement(WebGPUNotice, { reason, dark: false }));

describe('the notice of an embedded viewer without WebGPU (#14910)', () => {
  it('says why, for every reason the WebGPU check gives', () => {
    expect(shown(startupRefusal('start.noAdapter'))).toContain('No compatible GPU adapter found');
    expect(shown(startupRefusal('start.noApi'))).toContain('WebGPU API not available in this browser');
    expect(shown(startupRefusal('start.insecure'))).toContain('This page is not a secure context');
    expect(shown(startupRefusal('start.webgpu'))).toContain('Failed to initialize WebGPU');
  });

  it('shows the words of an error the browser gave', () => {
    expect(shown({ reason: 'adapter lost' })).toContain('adapter lost');
  });

  it('says what is needed when there is no reason', () => {
    expect(shown(null)).toContain('This viewer requires WebGPU support.');
  });
});
