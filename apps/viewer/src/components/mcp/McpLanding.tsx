/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Variant B — "Stage"
 *
 * Cinematic, dark-by-default, demo-driven. The point of this variant is to
 * make people feel the agent driving the model. So the hero is an animated
 * IFC wireframe that progressively colorises itself as a fake transcript
 * scrolls underneath ("agent: viewer_isolate IfcWall …"). Big confident
 * type, generous breathing room, and recipes shown as a horizontally
 * scrolling carousel of stylised agent conversations.
 *
 * Typography: Instrument Serif (italic, for the flex character) carries
 * display + numerals. Bricolage Grotesque (variable) does the body work.
 * JetBrains Mono for code. The chartreuse accent (#d6ff3f) is a nod to
 * construction-safety hi-vis — distinctive on a black field, never seen on
 * a generic SaaS landing.
 *
 * The variant explicitly forces dark on its own subtree without flipping
 * the global .dark class, so the rest of the SPA isn’t affected when the
 * user navigates away.
 */

import { type CSSProperties, type ReactNode, useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUpRight,
  Check,
  Copy,
  Play,
  Sun,
  Terminal,
} from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { useTranslation } from '@/i18n';
import { styleInterpolatedValues } from '@/i18n/richInterpolate';
import { formatLocaleCount } from '@/components/viewer/lists/formatLocaleCount';
import { HeroScene, HERO_STEPS, HERO_STEP_MS, type HeroStep } from './HeroScene';
import {
  CLIENTS,
  MCP_VERSION,
  catalogStats,
  makeConfigSnippet,
  makeDeepLink,
} from './data';
import type { McpClient, McpClientId } from './types';
import { scrollToAnchor, STAGE_NIGHT_HEX, useCopyToClipboard, useDocumentMeta, useFonts } from './use-mcp-page';
import { display, mono, SectionHeader, stage, stageWash } from './McpLandingStage';
import { RecipesSection } from './McpLandingRecipes';
import { CatalogSection } from './McpLandingCatalog';

export function McpLanding(): ReactNode {
  const { t } = useTranslation(); useFonts(
    'https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1&family=Bricolage+Grotesque:opsz,wght@12..96,300;12..96,400;12..96,500;12..96,600;12..96,700&family=JetBrains+Mono:wght@400;500;600&display=swap',
  );
  useDocumentMeta(t('mcp.mcpLanding.documentTitle'), STAGE_NIGHT_HEX);

  return (
    <main style={stage} className="mcp-stage relative min-h-screen overflow-hidden antialiased">
      <BackdropGrain />
      <TopBar />
      <Hero />
      <FloatingScrollHint />
      <InstallSection />
      <RecipesSection />
      <CatalogSection />
      <Footer />
    </main>
  );
}

// ── backdrop ────────────────────────────────────────────────────────────────

function BackdropGrain(): ReactNode {
  // SVG fractal noise gives the dark field a subtle grain — keeps the page
  // from looking like flat black, especially on OLEDs.
  return (
    <svg
      aria-hidden
      className="pointer-events-none fixed inset-0 z-0 h-full w-full opacity-8 mix-blend-overlay"
    >
      <filter id="g">
        <feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="2" stitchTiles="stitch" />
      </filter>
      <rect width="100%" height="100%" filter="url(#g)" />
    </svg>
  );
}

// ── top bar ─────────────────────────────────────────────────────────────────

function TopBar(): ReactNode {
  const { t } = useTranslation(); return (
    <div className="relative z-10 border-b" style={{ borderColor: 'var(--stage-rule)' }}>
      <div className="mx-auto flex max-w-stage-content items-center justify-between px-6 py-5">
        <div className="flex items-baseline gap-3">
          {/* Brand also acts as the back-to-viewer affordance, but the
              Viewer link in the nav makes that explicit so it doesn't
              rely on users guessing. */}
          <a href="/" className="text-base tracking-tight" style={{ color: 'var(--stage-paper)', fontWeight: 600 }}>
            {t('mcp.mcpLanding.brand')}
          </a>
          <span style={{ ...mono, color: 'var(--stage-paper-dim)' }} className="text-2xs uppercase tracking-stage-caps-22">
            {t('mcp.mcpLanding.navBadge', { version: MCP_VERSION })}
          </span>
        </div>
        <nav className="hidden items-center gap-7 text-sm sm:flex" style={{ color: 'var(--stage-paper-dim)', fontWeight: 500 }}>
          <a
            href="/"
            className="group inline-flex items-center gap-1 transition-colors hover:text-stage-paper"
          >
            <ArrowLeft size={12} className="transition-transform group-hover:-translate-x-0.5" />
            {t('mcp.mcpLanding.navViewer')}
          </a>
          <a href="#install" className="transition-colors hover:text-stage-paper">{t('mcp.mcpLanding.navInstall')}</a>
          <a href="#recipes" className="transition-colors hover:text-stage-paper">{t('mcp.mcpLanding.navRecipes')}</a>
          <a href="#tools" className="transition-colors hover:text-stage-paper">{t('mcp.mcpLanding.navTools')}</a>
        </nav>
        <a
          href="/mcp/playground"
          className="group relative inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium tracking-tight transition-colors"
          style={{ background: 'var(--stage-accent)', color: 'var(--stage-night)', borderRadius: 999 }}
        >
          <Play size={12} fill={'var(--stage-night)'} />
          {t('mcp.mcpLanding.navPlayground')}
          <ArrowUpRight size={13} className="transition-transform group-hover:translate-x-0.5" />
        </a>
      </div>
    </div>
  );
}

// ── hero ────────────────────────────────────────────────────────────────────

function Hero(): ReactNode {
  const { t, locale } = useTranslation(); const stats = useMemo(() => catalogStats(), []);
  return (
    <section className="relative z-10 overflow-hidden">
      <div className="mx-auto max-w-stage-content px-6 pt-20 pb-32 md:pt-32 md:pb-44">
        <div className="grid grid-cols-12 gap-8">
          <div className="col-span-12 md:col-span-7">
            <div className="mb-6 inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-2xs uppercase tracking-stage-caps-20" style={{ borderColor: 'var(--stage-rule)', color: 'var(--stage-accent)', ...mono }}>
              {t('mcp.mcpLanding.heroBadge', { version: MCP_VERSION })}
            </div>
            <h1
              className="text-6xl leading-stage-hero tracking-stage-hero md:text-8xl"
              style={{ ...display, color: 'var(--stage-paper)' }}
            >
              {t('mcp.mcpLanding.heroTitleLine1')}
              <br />
              <span style={{ fontStyle: 'italic', color: 'var(--stage-accent)' }}>{t('mcp.mcpLanding.heroTitleLine2')}</span>
            </h1>
            <p
              className="mt-8 max-w-stage-intro text-lg leading-stage-reading md:text-xl"
              style={{ color: 'var(--stage-paper-dim)', fontWeight: 400 }}
            >
              {t('mcp.mcpLanding.heroSubtitle', { count: stats.total })}
            </p>
            <div className="mt-10 flex flex-wrap items-center gap-3">
              <a
                href="/mcp/playground"
                className="group relative inline-flex items-center gap-2 px-7 py-4 text-sm font-semibold tracking-tight sm:text-base"
                style={{ background: 'var(--stage-accent)', color: 'var(--stage-night)', borderRadius: 6 }}
              >
                <Play size={14} fill={'var(--stage-night)'} />
                {t('mcp.mcpLanding.tryInPlayground')}
                <ArrowUpRight size={14} className="transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                <span
                  className="absolute -bottom-1 -right-1 -z-10 h-full w-full"
                  style={{ background: 'var(--stage-magenta)', borderRadius: 6 }}
                  aria-hidden
                />
              </a>
              <button
                onClick={() => scrollToAnchor('install')}
                className="inline-flex items-center gap-2 px-6 py-4 text-sm font-medium tracking-tight transition-colors hover:bg-stage-light/5 sm:text-base"
                style={{ border: `1px solid ${stageWash('var(--stage-paper)', 64)}`, color: 'var(--stage-paper)', borderRadius: 6 }}
              >
                <Terminal size={14} />
                {t('mcp.mcpLanding.installCta')}
              </button>
            </div>
            <div className="mt-12 flex flex-wrap items-center gap-x-10 gap-y-4">
              <Stat>{statMessage(t, locale, 'mcp.mcpLanding.statTypedTools', stats.total)}</Stat>
              <Stat>{statMessage(t, locale, 'mcp.mcpLanding.statCategories', stats.categories)}</Stat>
              <Stat>{statMessage(t, locale, 'mcp.mcpLanding.statMcpClients', 5)}</Stat>
              <Stat sublabel={t('mcp.mcpLanding.statTransportsSublabel')}>{statMessage(t, locale, 'mcp.mcpLanding.statTransports', 2)}</Stat>
            </div>
          </div>

          <div className="col-span-12 md:col-span-5">
            <WireframeStage />
          </div>
        </div>
      </div>
    </section>
  );
}

function statMessage(t: ReturnType<typeof useTranslation>['t'], locale: string, key: Parameters<typeof t>[0], count: number): ReactNode {
  const number = <span key="countDisplay" style={{ ...display, color: 'var(--stage-paper)', fontStyle: 'italic' }} className="text-5xl leading-none">{formatLocaleCount(count, locale)}</span>;
  return styleInterpolatedValues(t, key, [['countDisplay', number]], { count });
}

function Stat({ children, sublabel }: { children: ReactNode; sublabel?: string }): ReactNode {
  return (
    <div className="flex items-baseline gap-2"><div className="flex flex-col leading-tight">
        <span className="text-xs uppercase tracking-stage-caps-18" style={{ color: 'var(--stage-paper-dim)', fontWeight: 600 }}>
          {children}
        </span>
        {sublabel && (
          <span style={{ ...mono, color: 'var(--stage-paper-dim)' }} className="text-2xs">
            {sublabel}
          </span>
        )}
      </div></div>
  );
}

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
function WireframeStage(): ReactNode {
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

function FloatingScrollHint(): ReactNode {
  const { t } = useTranslation(); return (
    <button
      onClick={() => scrollToAnchor('install')}
      className="absolute bottom-6 left-1/2 z-10 hidden -translate-x-1/2 flex-col items-center gap-2 md:flex"
      style={{ color: 'var(--stage-paper-dim)' }}
    >
      <ArrowDown size={14} className="animate-bounce" />
      <span style={{ ...mono }} className="text-2xs uppercase tracking-stage-caps-20">{t('mcp.mcpLanding.scrollHint')}</span>
    </button>
  );
}

// ── install ─────────────────────────────────────────────────────────────────

function InstallSection(): ReactNode {
  const { t } = useTranslation(); const [openClient, setOpenClient] = useState<McpClientId | null>(null);
  const primary = CLIENTS.filter((c) => c.id !== 'goose');
  const goose = CLIENTS.find((c) => c.id === 'goose');

  return (
    <section id="install" className="relative z-10 border-t border-b py-24" style={{ borderColor: 'var(--stage-rule)' }}>
      <div className="mx-auto max-w-stage-content px-6">
        <SectionHeader number="01" eyebrow={t('mcp.mcpLanding.navInstall')} title={t('mcp.mcpLanding.installSectionTitle')} />

        <div className="mt-12 grid grid-cols-1 gap-6 sm:grid-cols-2">
          {primary.map((c, i) => (
            <BigClientCard
              key={c.id}
              client={c}
              index={i}
              onOpen={() => setOpenClient(c.id)}
            />
          ))}
        </div>

        {goose && (
          <button
            onClick={() => setOpenClient('goose')}
            className="group mt-6 flex w-full items-center justify-between gap-4 rounded-md border px-6 py-5 text-left transition-colors hover:bg-stage-light/5"
            style={{ borderColor: 'var(--stage-rule)' }}
          >
            <div className="flex items-baseline gap-4">
              <span style={{ ...mono, color: 'var(--stage-paper-dim)' }} className="text-2xs uppercase tracking-stage-caps-20">{t('mcp.mcpLanding.alsoLabel')}</span>
              <span className="text-base font-medium" style={{ color: 'var(--stage-paper)' }}>{goose.name}</span>
              <span className="text-sm" style={{ color: 'var(--stage-paper-dim)' }}>{goose.blurb}</span>
            </div>
            <ArrowUpRight size={16} style={{ color: 'var(--stage-paper-dim)' }} className="transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
          </button>
        )}
      </div>

      <Dialog open={openClient !== null} onOpenChange={(o) => !o && setOpenClient(null)}>
        <DialogContent
          className="mcp-stage max-w-2xl border-0 p-0 shadow-2xl"
          style={{ background: 'var(--stage-raised)', color: 'var(--stage-paper)', borderRadius: 12 }}
        >
          <DialogTitle className="sr-only">{t('mcp.mcpLanding.installInstructionsSr')}</DialogTitle>
          {openClient && <BigInstallDetail client={CLIENTS.find((c) => c.id === openClient)!} />}
        </DialogContent>
      </Dialog>
    </section>
  );
}

function BigClientCard({
  client,
  index,
  onOpen,
}: {
  client: McpClient;
  index: number;
  onOpen: () => void;
}): ReactNode {
  const { t } = useTranslation(); return (
    <button
      onClick={onOpen}
      className="group relative flex flex-col gap-6 overflow-hidden rounded-xl border p-7 text-left transition-all hover:-translate-y-0.5"
      style={{ borderColor: 'var(--stage-rule)', background: 'var(--stage-raised)' }}
    >
      <div
        className="absolute -right-12 -top-12 h-40 w-40 rounded-full opacity-0 blur-3xl transition-opacity group-hover:opacity-30"
        style={{ background: 'var(--stage-accent)' }}
        aria-hidden
      />
      <div className="flex items-baseline justify-between">
        <span style={{ ...mono, color: 'var(--stage-accent)' }} className="text-2xs uppercase tracking-stage-caps-22">
          {t(client.deepLinkPrefix ? 'mcp.mcpLanding.oneClickBadge' : 'mcp.mcpLanding.pasteConfigBadge', {
            index: String(index + 1).padStart(2, '0'),
          })}
        </span>
        <span style={{ ...mono, color: 'var(--stage-paper-dim)' }} className="text-2xs">
          {client.deepLinkPrefix ?? t('mcp.mcpLanding.manual')}
        </span>
      </div>
      <div>
        <h3
          className="text-4xl leading-stage-display tracking-stage-title transition-colors group-hover:text-stage-accent"
          style={{ ...display, color: 'var(--stage-paper)' }}
        >
          {client.name}
        </h3>
        <p className="mt-3 text-sm leading-normal" style={{ color: 'var(--stage-paper-dim)' }}>
          {client.blurb}
        </p>
      </div>
      <div className="flex items-center justify-between">
        <code style={{ ...mono, color: 'var(--stage-paper-dim)' }} className="text-2xs truncate" title={client.configHint}>
          {client.configHint.replace(/^~/, '~')}
        </code>
        <ArrowUpRight size={16} className="transition-transform group-hover:translate-x-1 group-hover:-translate-y-1" style={{ color: 'var(--stage-paper)' }} />
      </div>
    </button>
  );
}

function BigInstallDetail({ client }: { client: McpClient }): ReactNode {
  const { t } = useTranslation(); const { copy, copiedKey } = useCopyToClipboard();
  const snippet = makeConfigSnippet(client.id);
  const deepLink = makeDeepLink(client.id);
  return (
    <div className="flex flex-col gap-5 p-6">
      <header>
        <span style={{ ...mono, color: 'var(--stage-accent)' }} className="text-2xs uppercase tracking-stage-caps-22">
          {t('mcp.mcpLanding.installSlash', { name: client.name })}
        </span>
        <h2 style={{ ...display, color: 'var(--stage-paper)' }} className="mt-1 text-4xl leading-none tracking-stage-title">
          {client.deepLinkPrefix ? t('mcp.mcpLanding.oneClickOrCopy') : t('mcp.mcpLanding.dropInRestart')}
        </h2>
      </header>
      {deepLink && (
        <a
          href={deepLink}
          className="inline-flex w-fit items-center gap-2 rounded px-4 py-2 text-sm"
          style={{ background: 'var(--stage-accent)', color: 'var(--stage-night)', ...mono, fontWeight: 600 }}
        >
          {t('mcp.mcpLanding.openInClient', { name: client.name })} <ArrowUpRight size={13} />
        </a>
      )}
      <div className="rounded-lg border" style={{ borderColor: 'var(--stage-rule)', background: 'var(--stage-night)' }}>
        <div className="flex items-center justify-between border-b px-4 py-2.5" style={{ borderColor: 'var(--stage-rule)' }}>
          <code style={{ ...mono, color: 'var(--stage-paper-dim)' }} className="text-2xs">
            {client.configHint}
          </code>
          <button
            onClick={() => copy(snippet, `b-${client.id}`)}
            className="inline-flex items-center gap-1.5 rounded px-2 py-1 text-2xs hover:bg-stage-light/5"
            style={{ ...mono, color: copiedKey === `b-${client.id}` ? 'var(--stage-accent)' : 'var(--stage-paper)' }}
          >
            {copiedKey === `b-${client.id}` ? <Check size={12} /> : <Copy size={12} />}
            {copiedKey === `b-${client.id}` ? t('mcp.mcpLanding.copied') : t('common.copy')}
          </button>
        </div>
        <pre className="overflow-x-auto px-4 py-4 text-xs leading-stage-reading" style={{ ...mono, color: 'var(--stage-paper)' }}>
          {snippet}
        </pre>
      </div>
    </div>
  );
}

// ── footer ──────────────────────────────────────────────────────────────────

function Footer(): ReactNode {
  const { t } = useTranslation(); return (
    <footer className="relative z-10 border-t" style={{ borderColor: 'var(--stage-rule)' }}>
      <div className="mx-auto max-w-stage-content px-6 py-14">
        <div className="grid grid-cols-12 gap-8">
          <div className="col-span-12 md:col-span-6">
            <h3 style={{ ...display, color: 'var(--stage-paper)' }} className="text-5xl leading-stage-display tracking-stage-title">
              {t('mcp.mcpLanding.bringYourModel')}<br />
              <span style={{ fontStyle: 'italic', color: 'var(--stage-accent)' }}>{t('mcp.mcpLanding.weBroughtTools')}</span>
            </h3>
            <a
              href="/mcp/playground"
              className="mt-6 inline-flex items-center gap-2 px-6 py-3 text-sm font-semibold"
              style={{ background: 'var(--stage-accent)', color: 'var(--stage-night)', borderRadius: 6 }}
            >
              {t('mcp.mcpLanding.openPlayground')} <ArrowUpRight size={14} />
            </a>
          </div>
          <nav className="col-span-12 grid grid-cols-3 gap-6 md:col-span-6 text-sm">
            <FooterCol heading={t('mcp.mcpLanding.footerColSource')} links={[
              { href: 'https://github.com/LTplus-AG/ifc-lite', label: 'GitHub' },
              { href: 'https://www.npmjs.com/package/@ifc-lite/mcp', label: 'npm' },
            ]} />
            <FooterCol heading={t('mcp.mcpLanding.footerColDocs')} links={[
              { href: '/mcp/playground', label: t('mcp.mcpLanding.navPlayground') },
              { href: '/', label: t('mcp.mcpLanding.navViewer') },
            ]} />
            <FooterCol heading={t('mcp.mcpLanding.footerColSpec')} links={[
              { href: 'https://modelcontextprotocol.io', label: 'MCP' },
              { href: 'https://technical.buildingsmart.org', label: 'IFC' },
            ]} />
          </nav>
        </div>
        <div className="mt-12 flex flex-wrap items-center justify-between gap-2 border-t pt-6" style={{ borderColor: 'var(--stage-rule)' }}>
          <span style={{ ...mono, color: 'var(--stage-paper-dim)' }} className="text-2xs">
            {t('mcp.mcpLanding.footerBrand', { version: MCP_VERSION })}
          </span>
          <span style={{ ...mono, color: 'var(--stage-paper-dim)' }} className="text-2xs flex items-center gap-1.5">
            <Sun size={11} />
            {t('mcp.mcpLanding.darkByIntent')}
          </span>
        </div>
      </div>
    </footer>
  );
}

function FooterCol({ heading, links }: { heading: string; links: { href: string; label: string }[] }): ReactNode {
  return (
    <div className="flex flex-col gap-2">
      <span style={{ ...mono, color: 'var(--stage-accent)' }} className="text-2xs uppercase tracking-stage-caps-22">
        {heading}
      </span>
      {links.map((l) => (
        <a key={l.href} href={l.href} className="text-sm transition-colors hover:text-stage-paper" style={{ color: 'var(--stage-paper-dim)' }}>
          {l.label}
        </a>
      ))}
    </div>
  );
}
