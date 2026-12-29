/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { WebGPUStatus } from '@/hooks/useWebGPU';
import { shownRefusal } from '@/lib/refusal';

/** Shown instead of the model when the browser offers no usable GPU. */
export function WebGPUNotice({ reason, dark }: { reason: WebGPUStatus['reason']; dark: boolean }) {
  return (
    <div style={{
      position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
      fontFamily: 'system-ui', color: dark ? '#a9b1d6' : '#333',
    }}>
      <div style={{ textAlign: 'center', padding: '2rem' }}>
        <p style={{ fontSize: '1.2rem', fontWeight: 700 }}>WebGPU Not Available</p>
        <p style={{ fontSize: '0.85rem', opacity: 0.7, marginTop: '0.5rem' }}>
          {/* The reason is an object (#14777); React cannot render one. */}
          {reason ? shownRefusal(reason) : 'This viewer requires WebGPU support.'}
        </p>
      </div>
    </div>
  );
}
