/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared Stage typography styles, color-mix helper, and section header shell
 * for `McpLanding` and its extracted sections.
 */

import type { CSSProperties, ReactNode } from 'react';

export function stageWash(color: string, alpha: number): string {
  // Mix with transparent in sRGB to preserve the original channels on Chrome 111–118.
  return `color-mix(in srgb, ${color} ${(alpha / 255) * 100}%, transparent)`;
}

export const stage: CSSProperties = {
  background: 'var(--stage-night)',
  color: 'var(--stage-paper)',
  fontFamily: '"Bricolage Grotesque", "Inter Tight", system-ui, sans-serif',
  fontFeatureSettings: '"ss01" 1, "ss02" 1, "cv11" 1',
};

export const display: CSSProperties = {
  fontFamily: '"Instrument Serif", "Newsreader", Georgia, serif',
  fontWeight: 400,
  fontStyle: 'normal',
};

export const mono: CSSProperties = {
  fontFamily: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
};

export function SectionHeader({
  number,
  eyebrow,
  title,
  right,
}: {
  number: string;
  eyebrow: string;
  title: ReactNode;
  right?: ReactNode;
}): ReactNode {
  return (
    <div className="flex flex-col items-start gap-6 sm:flex-row sm:items-end sm:justify-between">
      <div>
        <div className="mb-3 flex items-baseline gap-3">
          <span style={{ ...mono, color: 'var(--stage-accent)' }} className="text-2xs uppercase tracking-stage-caps-22">
            §{number}
          </span>
          <span style={{ ...mono, color: 'var(--stage-paper-dim)' }} className="text-2xs uppercase tracking-stage-caps-20">
            {eyebrow}
          </span>
        </div>
        <h2
          style={{ ...display, color: 'var(--stage-paper)' }}
          className="max-w-stage-heading text-5xl leading-stage-section tracking-stage-section md:text-6xl"
        >
          {title}
        </h2>
      </div>
      {right}
    </div>
  );
}
