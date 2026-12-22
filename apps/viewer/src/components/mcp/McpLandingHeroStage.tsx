/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Animated WebGL hero stage and per-step proof-of-action overlays for
 * `McpLanding`.
 */

import { type CSSProperties, type ReactNode, useEffect, useState } from 'react';
import { useTranslation } from '@/i18n';
import { HeroScene, HERO_STEPS, HERO_STEP_MS, type HeroStep } from './HeroScene';
import { display, mono, stageWash } from './McpLandingStage';

/**
 * Hero stage — a real Three.js building (HeroScene.tsx) driven by twelve
 * distinct agent-transcript steps. Each step:
 *
 *   • mutates the WebGL scene (colour / isolation / section / new entity / camera),
 *   • prints its tool-call line under the canvas,
 *   • optionally overlays a UI badge or panel (audit score, count histogram,
 *     bSDD pset list, BCF pin, describe-selection card).
 *
 * The 12-step loop covers 7 of the MCP categories (Discovery, Query,
 * Validation, Mutation, BCF, bSDD, Viewer) so a viewer instantly sees the
 * surface is much wider than "colour the walls".
 */
export function WireframeStage(): ReactNode {
  const { t } = useTranslation(); const [step, setStep] = useState(0);
  // Pin position in container-local pixels, fed by HeroScene every rAF.
  const [pinFrame, setPinFrame] = useState<{ x: number; y: number; visible: boolean } | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setStep((s) => (s + 1) % HERO_STEPS.length), HERO_STEP_MS);
    return () => clearTimeout(t);
  }, [step]);

  const current = HERO_STEPS[step];

  return (
    <div
      className="relative aspect-4/5 w-full overflow-hidden rounded-lg border"
      style={{ borderColor: 'var(--stage-rule)', background: 'var(--stage-raised)' }}
    >
      {/* faint grid behind the canvas, masked outward so the building feels lit */}
      <div
        className="pointer-events-none absolute inset-0 z-0"
        style={{
          backgroundImage: `linear-gradient(var(--stage-rule) 1px, transparent 1px), linear-gradient(90deg, var(--stage-rule) 1px, transparent 1px)`,
          backgroundSize: '24px 24px',
          maskImage: 'radial-gradient(ellipse at 50% 45%, transparent 12%, black 70%)',
          WebkitMaskImage: 'radial-gradient(ellipse at 50% 45%, transparent 12%, black 70%)',
        }}
      />
      {/* WebGL canvas */}
      <div className="absolute inset-0 z-10">
        <HeroScene step={step} className="h-full w-full" onPinFrame={setPinFrame} />
      </div>

      {/* per-step overlays (audit score, count histogram, pset list, pin caption, info card) */}
      <HeroOverlay step={current} pinFrame={pinFrame} />

      {/* progress dots */}
      <div className="absolute right-3 top-3 z-30 flex flex-col gap-1.5">
        {HERO_STEPS.map((_, i) => (
          <span
            key={i}
            className="block h-1 rounded-full transition-all"
            style={{
              background: i === step ? 'var(--stage-accent)' : stageWash('var(--stage-paper)', 64),
              width: i === step ? 18 : 6,
            }}
          />
        ))}
      </div>

      {/* Transcript: verb as the story headline, technical line beneath.
         Both sit on a thin glass strip so the building stays the hero. */}
      <div
        className="absolute inset-x-0 bottom-0 z-30 border-t"
        style={{ borderColor: 'var(--stage-rule)', background: 'color-mix(in srgb, var(--stage-night) 82%, transparent)', backdropFilter: 'blur(10px)' }}
      >
        <div className="flex items-end gap-4 px-5 py-3">
          <div className="min-w-0 flex-1">
            <div
              className="mb-0.5 flex items-center gap-2 text-2xs uppercase tracking-stage-caps-22"
              style={{ ...mono }}
            >
              <span className="inline-flex items-center gap-1.5" style={{ color: 'var(--stage-accent)' }}>
                <span
                  className="inline-block h-1.5 w-1.5 animate-pulse rounded-full"
                  style={{ background: 'var(--stage-accent)' }}
                />
                {current.family}
              </span>
              <span style={{ color: 'var(--stage-paper-dim)' }}>{t('mcp.mcpLanding.stepIndicator', { step: String(step + 1).padStart(2, '0'), total: HERO_STEPS.length })}</span>
            </div>
            <div className="flex items-baseline gap-3">
              <span
                style={{ ...display, color: 'var(--stage-paper)', fontStyle: 'italic' }}
                className="truncate text-3xl leading-none tracking-stage-title"
              >
                {current.verb}.
              </span>
              <code className="truncate text-xs" style={{ ...mono, color: 'var(--stage-paper-dim)' }}>
                {current.line}
              </code>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * HeroOverlay — sparse, iconic UI per step. Each one shows the smallest
 * possible "proof of action" so the canvas stays the hero. No prose, no
 * tool names duplicated from the transcript bar — just the result.
 *
 * Pointer-events are off everywhere so OrbitControls never lose clicks.
 */
function HeroOverlay({
  step,
  pinFrame,
}: {
  step: HeroStep;
  pinFrame: { x: number; y: number; visible: boolean } | null;
}): ReactNode {
  const { t } = useTranslation(); if (!step.overlay) return null;
  const o = step.overlay;

  const chrome =
    'absolute z-20 rounded-md border px-3 py-2.5 backdrop-blur-md pointer-events-none';
  const chromeStyle: CSSProperties = {
    borderColor: 'var(--stage-rule)',
    background: 'color-mix(in srgb, var(--stage-raised) 82%, transparent)',
    color: 'var(--stage-paper)',
    ...mono,
  };

  // ── Audit: huge score in display serif, single sparkline-y bar.
  if (o.kind === 'audit') {
    const pct = Math.max(0, Math.min(100, o.score));
    return (
      <div className={chrome} style={{ ...chromeStyle, left: 14, top: 14, width: 132 }}>
        <div className="flex items-baseline gap-1.5">
          <span style={{ ...display, color: 'var(--stage-accent)' }} className="text-5xl leading-none">{o.score}</span>
          <span className="text-2xs uppercase tracking-stage-caps-20" style={{ color: 'var(--stage-paper-dim)' }}>
            / 100
          </span>
        </div>
        <div className="mt-2 h-px w-full" style={{ background: stageWash('var(--stage-paper)', 34) }}>
          <div className="h-px transition-all" style={{ width: `${pct}%`, background: 'var(--stage-accent)' }} />
        </div>
        <div className="mt-1.5 text-2xs uppercase tracking-stage-caps-20" style={{ color: 'var(--stage-paper-dim)' }}>
          {o.note}
        </div>
      </div>
    );
  }

  // ── Counts: a tiny histogram. Tall numerals, faint type labels, a bar
  //    proportional to the largest row. Three rows max.
  if (o.kind === 'counts') {
    const max = Math.max(...o.rows.map((r) => r.n), 1);
    return (
      <div className={chrome} style={{ ...chromeStyle, left: 14, top: 14, width: 188 }}>
        <ul className="flex flex-col gap-2">
          {o.rows.map((row) => (
            <li key={row.type} className="grid grid-cols-stage-counts items-baseline gap-2">
              <div>
                <div className="text-2xs uppercase tracking-stage-caps-22" style={{ color: 'var(--stage-paper-dim)' }}>
                  {t('mcp.mcpLanding.ifcTypeLabel', { type: row.type })}
                </div>
                <div className="mt-1 h-stage-meter w-full" style={{ background: stageWash('var(--stage-paper)', 24) }}>
                  <div
                    className="h-stage-meter transition-all"
                    style={{ width: `${(row.n / max) * 100}%`, background: 'var(--stage-accent)' }}
                  />
                </div>
              </div>
              <span style={{ ...display, color: 'var(--stage-paper)' }} className="text-2xl leading-none">
                {row.n}
              </span>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  // ── Psets (bSDD): an alphanumeric data tag — Pset header rules + a few
  //    canonical properties with their datatypes. Reads as a real spec
  //    sheet, not a vague label list.
  if (o.kind === 'psets') {
    // Hard-coded sample property rows per Pset so the page renders even
    // before the live MCP tools/call response is wired up. Order kept
    // deterministic so the text doesn’t reflow between renders.
    const SAMPLE_ROWS: Record<string, Array<{ k: string; v: string; t: string }>> = {
      Pset_WallCommon: [
        { k: 'FireRating',     v: 'EI60',  t: 'string'  },
        { k: 'IsExternal',     v: 'true',  t: 'boolean' },
        { k: 'LoadBearing',    v: 'false', t: 'boolean' },
        { k: 'AcousticRating', v: 'R45',   t: 'string'  },
      ],
      Qto_WallBaseQuantities: [
        { k: 'Length', v: '5.20', t: 'm'   },
        { k: 'Height', v: '3.00', t: 'm'   },
        { k: 'Volume', v: '3.74', t: 'm³'  },
      ],
      Pset_ConcreteElementGeneral: [
        { k: 'StrengthClass', v: 'C30/37', t: 'string' },
        { k: 'AssemblyPlace', v: 'SITE',   t: 'enum'   },
      ],
    };

    return (
      <div
        className={chrome}
        style={{ ...chromeStyle, right: 14, top: 14, width: 280, padding: 0, overflow: 'hidden' }}
      >
        <header
          className="flex items-baseline justify-between gap-2 px-3 py-2 border-b"
          style={{ borderColor: 'var(--stage-rule)', background: 'var(--stage-pset-wash)' }}
        >
          <span className="text-2xs uppercase tracking-stage-caps-24" style={{ color: 'var(--stage-visualize)' }}>
            {t('mcp.mcpLanding.bsddWallBadge')}
          </span>
          <span className="text-2xs" style={{ color: 'var(--stage-paper-dim)' }}>
            {t('mcp.mcpLanding.psetsCount', { count: o.psets.length })}
          </span>
        </header>
        <div className="max-h-stage-psets overflow-hidden">
          {o.psets.map((psetName) => {
            const rows = SAMPLE_ROWS[psetName] ?? [];
            return (
              <div key={psetName} className="border-b last:border-b-0" style={{ borderColor: 'var(--stage-rule)' }}>
                <div
                  className="px-3 py-1.5 text-2xs uppercase tracking-stage-caps-18"
                  style={{ color: 'var(--stage-accent)', background: 'color-mix(in srgb, var(--stage-light) 2%, transparent)' }}
                >
                  {psetName}
                </div>
                {rows.length > 0 ? (
                  <table className="w-full">
                    <tbody>
                      {rows.map((r) => (
                        <tr key={r.k}>
                          <td className="px-3 py-0.5 text-2xs" style={{ color: 'var(--stage-paper)' }}>{r.k}</td>
                          <td className="px-2 py-0.5 text-right text-2xs" style={{ color: 'var(--stage-paper)' }}>
                            {r.v}
                          </td>
                          <td className="px-3 py-0.5 text-right text-2xs uppercase tracking-stage-caps-18" style={{ color: 'var(--stage-paper-dim)' }}>
                            {r.t}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <div className="px-3 py-1.5 text-2xs" style={{ color: 'var(--stage-paper-dim)' }}>
                    {t('mcp.mcpLanding.schemaOnly')}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // ── BCF pin caption — the pin itself lives in WebGL (a Sprite anchored
  //    to the wall), so this overlay is just the small alphanumeric label
  //    that follows the pin's projected screen position. Hidden if we
  //    don't have a fresh projection yet.
  if (o.kind === 'pin') {
    if (!pinFrame || !pinFrame.visible) return null;
    return (
      <div
        className={chrome}
        style={{
          ...chromeStyle,
          left: pinFrame.x + 22,
          top: pinFrame.y - 14,
          borderColor: 'var(--stage-pin-outline)',
          padding: '4px 8px',
          background: 'var(--stage-pin-wash)',
        }}
      >
        <span className="text-2xs tracking-stage-note" style={{ color: 'var(--stage-pin-ink)' }}>
          {o.ref}
        </span>
      </div>
    );
  }

  // ── Inspect card: a hairline frame, ref + at most two evidence lines.
  if (o.kind === 'card') {
    return (
      <div className={chrome} style={{ ...chromeStyle, right: 14, bottom: 78, width: 268 }}>
        <div style={{ ...display, color: 'var(--stage-paper)' }} className="text-lg leading-none">
          {o.ref}
        </div>
        <div className="mt-2 h-px w-full" style={{ background: stageWash('var(--stage-paper)', 34) }} />
        <ul className="mt-2 flex flex-col gap-1">
          {o.lines.map((line, i) => (
            <li key={i} className="flex items-baseline gap-2">
              <span style={{ ...mono, color: 'var(--stage-accent)' }} className="text-2xs">
                ↳
              </span>
              <span className="text-2xs leading-snug" style={{ color: 'var(--stage-paper)' }}>
                {line}
              </span>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  return null;
}
