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

import { type CSSProperties, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronRight,
  Copy,
  Play,
  Sun,
  Terminal,
} from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/i18n';
import { styleInterpolatedValues } from '@/i18n/richInterpolate';
import { formatLocaleCount } from '@/components/viewer/lists/formatLocaleCount';
import { HeroScene, HERO_STEPS, HERO_STEP_MS, type HeroStep } from './HeroScene';
import {
  CATALOG,
  CATEGORY_BLURBS,
  CATEGORY_ORDER,
  CLIENTS,
  EXAMPLES,
  FAMILY_ACCENT_CHANNELS,
  MCP_VERSION,
  RECIPES,
  catalogStats,
  exampleCall,
  makeConfigSnippet,
  makeDeepLink,
  paramsFor,
  toolsByCategory,
  type ParamRow,
} from './data';
import type { CatalogTool, McpClient, McpClientId, ToolCategory } from './types';
import { scrollToAnchor, STAGE_NIGHT_HEX, useCopyToClipboard, useDocumentMeta, useFonts } from './use-mcp-page';

function stageWash(color: string, alpha: number): string {
  // Mix with transparent in sRGB to preserve the original channels on Chrome 111–118.
  return `color-mix(in srgb, ${color} ${(alpha / 255) * 100}%, transparent)`;
}

const stage: CSSProperties = {
  background: 'var(--stage-night)',
  color: 'var(--stage-paper)',
  fontFamily: '"Bricolage Grotesque", "Inter Tight", system-ui, sans-serif',
  fontFeatureSettings: '"ss01" 1, "ss02" 1, "cv11" 1',
};

const display: CSSProperties = {
  fontFamily: '"Instrument Serif", "Newsreader", Georgia, serif',
  fontWeight: 400,
  fontStyle: 'normal',
};

const mono: CSSProperties = {
  fontFamily: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
};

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

// ── recipes (horizontal carousel) ───────────────────────────────────────────

function RecipesSection(): ReactNode {
  const { t } = useTranslation(); const { copy, copiedKey } = useCopyToClipboard();
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [scrollState, setScrollState] = useState({ atStart: true, atEnd: false, page: 0, pages: 1 });

  // Recompute scroll state on scroll + resize. Drives the fade gradients
  // and the pagination dots underneath. Pages are computed from how many
  // cards actually fit in the viewport so dots and page indices stay in
  // sync — when the last few cards are all visible, the last dot becomes
  // (and stays) active instead of being unreachable.
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const computeState = () => {
      const max = el.scrollWidth - el.clientWidth;
      const atStart = el.scrollLeft <= 4;
      const atEnd = max - el.scrollLeft <= 4;
      const cardWidth = 360 + 24;
      const cardsPerPage = Math.max(1, Math.floor(el.clientWidth / cardWidth));
      const pages = Math.max(1, Math.ceil(RECIPES.length / cardsPerPage));
      const rawPage = Math.round(el.scrollLeft / (cardsPerPage * cardWidth));
      const page = Math.max(0, Math.min(pages - 1, rawPage));
      setScrollState({ atStart, atEnd, page, pages });
    };
    computeState();
    el.addEventListener('scroll', computeState, { passive: true });
    const ro = new ResizeObserver(computeState);
    ro.observe(el);
    return () => {
      el.removeEventListener('scroll', computeState);
      ro.disconnect();
    };
  }, []);

  function scrollByCard(dir: -1 | 1) {
    const el = scrollerRef.current;
    if (!el) return;
    el.scrollBy({ left: dir * (360 + 24), behavior: 'smooth' });
  }

  return (
    <section id="recipes" className="relative z-10 border-b py-24" style={{ borderColor: 'var(--stage-rule)' }}>
      <div className="mx-auto max-w-stage-content px-6">
        <SectionHeader
          number="02"
          eyebrow={t('mcp.mcpLanding.navRecipes')}
          title={t('mcp.mcpLanding.recipesTitle')}
          right={
            <div className="flex gap-2">
              <CarouselButton onClick={() => scrollByCard(-1)} dir="left" disabled={scrollState.atStart} />
              <CarouselButton onClick={() => scrollByCard(1)} dir="right" disabled={scrollState.atEnd} />
            </div>
          }
        />
      </div>

      {/* Full-bleed scroller wrapper so fades + spacers can sit outside the
          1280-max content column. The cards align to the same gutter as the
          section header by padding the scroller with a calc() that mirrors
          the centred content width. */}
      <div className="relative mt-12">
        <div
          ref={scrollerRef}
          className="flex snap-x snap-mandatory gap-6 overflow-x-auto pb-6 pt-1 stage-hide-scrollbar"
          style={{
            paddingLeft: 'max(1.5rem, calc((100vw - 1280px) / 2 + 1.5rem))',
            paddingRight: 'max(1.5rem, calc((100vw - 1280px) / 2 + 1.5rem))',
            scrollPaddingLeft: 'max(1.5rem, calc((100vw - 1280px) / 2 + 1.5rem))',
          }}
        >
          {RECIPES.map((recipe) => (
            <article
              key={recipe.id}
              className="relative flex w-stage-recipe shrink-0 snap-start flex-col overflow-hidden rounded-xl border"
              style={{ borderColor: 'var(--stage-rule)', background: 'var(--stage-raised)' }}
            >
              <div
                className="border-b px-5 py-3"
                style={{
                  borderColor: 'var(--stage-rule)',
                  background: `linear-gradient(180deg, rgb(${FAMILY_ACCENT_CHANNELS[recipe.family]} / calc(24 / 255)) 0%, transparent 100%)`,
                }}
              >
                <span
                  style={{ ...mono, color: `rgb(${FAMILY_ACCENT_CHANNELS[recipe.family]})` }}
                  className="text-2xs uppercase tracking-stage-caps-22"
                >
                  / {recipe.family}
                </span>
              </div>

              <div className="flex flex-1 flex-col gap-4 p-5">
                <h3
                  style={{ ...display, color: 'var(--stage-paper)' }}
                  className="text-2xl leading-stage-card tracking-stage-title"
                >
                  {recipe.title}
                </h3>

                <div
                  className="rounded-md border bg-stage-shade/40 p-4 text-xs leading-stage-reading"
                  style={{ ...mono, borderColor: 'var(--stage-rule)', color: 'var(--stage-paper)' }}
                >
                  <div
                    className="mb-2 flex items-center gap-2 text-2xs uppercase tracking-stage-caps-20"
                    style={{ color: 'var(--stage-paper-dim)' }}
                  >
                    <span
                      className="inline-block h-1.5 w-1.5 rounded-full"
                      style={{ background: `rgb(${FAMILY_ACCENT_CHANNELS[recipe.family]})` }}
                    />
                    {t('mcp.mcpLanding.userLabel')}
                  </div>
                  <p style={{ color: 'var(--stage-paper)' }}>{recipe.prompt}</p>
                </div>

                <div className="flex items-center justify-between gap-3">
                  <div className="flex flex-wrap gap-1.5">
                    {recipe.uses.slice(0, 3).map((tool) => (
                      <a
                        key={tool}
                        href={`#${tool}`}
                        onClick={(e) => {
                          e.preventDefault();
                          scrollToAnchor(tool);
                        }}
                        style={{ ...mono, color: 'var(--stage-paper-dim)', borderColor: 'var(--stage-rule)' }}
                        className="rounded-full border px-2 py-0.5 text-2xs hover:text-stage-light"
                      >
                        {tool}
                      </a>
                    ))}
                  </div>
                  <button
                    onClick={() => copy(recipe.prompt, `b-r-${recipe.id}`)}
                    className="inline-flex items-center gap-1 text-2xs"
                    style={{ ...mono, color: copiedKey === `b-r-${recipe.id}` ? 'var(--stage-accent)' : 'var(--stage-paper-dim)' }}
                  >
                    {copiedKey === `b-r-${recipe.id}` ? <Check size={12} /> : <Copy size={12} />}
                    {copiedKey === `b-r-${recipe.id}` ? t('mcp.mcpLanding.copied') : t('common.copy')}
                  </button>
                </div>
              </div>
            </article>
          ))}
        </div>

        {/* edge fades — purely cosmetic, must not eat clicks */}
        <div
          className="pointer-events-none absolute inset-y-0 left-0 w-16 transition-opacity"
          style={{
            background: `linear-gradient(to right, var(--stage-night) 10%, transparent)`,
            opacity: scrollState.atStart ? 0 : 1,
          }}
          aria-hidden
        />
        <div
          className="pointer-events-none absolute inset-y-0 right-0 w-32 transition-opacity"
          style={{
            background: `linear-gradient(to left, var(--stage-night) 10%, transparent)`,
            opacity: scrollState.atEnd ? 0 : 1,
          }}
          aria-hidden
        />
      </div>

      {/* pagination dots */}
      <div className="mx-auto mt-2 flex max-w-stage-content items-center justify-between gap-3 px-6">
        <span style={{ ...mono, color: 'var(--stage-paper-dim)' }} className="text-2xs uppercase tracking-stage-caps-20">
          {t('mcp.mcpLanding.recipesScrollCount', { count: RECIPES.length })}
        </span>
        <div className="flex items-center gap-1.5">
          {/* One dot per page (not per recipe), so as cards-per-page changes
              with viewport width the active highlight remains reachable. */}
          {Array.from({ length: scrollState.pages }, (_, i) => (
            <span
              key={i}
              className="block h-1 rounded-full transition-all"
              style={{
                background: i === scrollState.page ? 'var(--stage-accent)' : stageWash('var(--stage-paper)', 48),
                width: i === scrollState.page ? 18 : 6,
              }}
            />
          ))}
        </div>
      </div>
    </section>
  );
}

function CarouselButton({
  onClick,
  dir,
  disabled,
}: {
  onClick: () => void;
  dir: 'left' | 'right';
  disabled?: boolean;
}): ReactNode {
  const { t } = useTranslation(); return (
    <button
      onClick={onClick}
      disabled={disabled}
      className="inline-flex h-9 w-9 items-center justify-center rounded-full border transition-colors hover:bg-stage-light/5 disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent"
      style={{ borderColor: 'var(--stage-rule)', color: 'var(--stage-paper)' }}
      aria-label={dir === 'left' ? t('mcp.mcpLanding.scrollLeft') : t('mcp.mcpLanding.scrollRight')}
    >
      <ArrowUpRight
        size={14}
        style={{ transform: dir === 'left' ? 'rotate(225deg)' : 'rotate(45deg)' }}
      />
    </button>
  );
}

// ── catalog ─────────────────────────────────────────────────────────────────

function CatalogSection(): ReactNode {
  const { t } = useTranslation(); const grouped = useMemo(() => toolsByCategory(), []);
  const [activeCat, setActiveCat] = useState<ToolCategory>('Viewer');

  return (
    <section id="tools" className="relative z-10 py-24">
      <div className="mx-auto max-w-stage-content px-6">
        <SectionHeader
          number="03"
          eyebrow={t('mcp.mcpLanding.catalogEyebrow')}
          title={
            <>
              <span style={{ fontStyle: 'italic', color: 'var(--stage-accent)' }}>
                {t('mcp.mcpLanding.catalogTypedTools', { count: CATALOG.tools.length })}
              </span>{' '}
              <br className="hidden sm:block" />
              {t('mcp.mcpLanding.catalogEverything')}
            </>
          }
        />

        <div className="mt-12 grid grid-cols-12 gap-6">
          <div className="col-span-12 md:col-span-3">
            <div className="md:sticky md:top-6 flex flex-row flex-wrap gap-2 md:flex-col">
              {CATEGORY_ORDER.map((cat) => {
                const isActive = activeCat === cat;
                return (
                  <button
                    key={cat}
                    onClick={() => setActiveCat(cat)}
                    className={cn(
                      'group relative flex items-center justify-between gap-2 rounded-md px-3 py-2 text-left text-sm transition-all',
                      isActive ? 'border' : 'opacity-60 hover:opacity-100',
                    )}
                    style={{
                      borderColor: isActive ? 'var(--stage-accent)' : 'var(--stage-rule)',
                      background: isActive ? stageWash('var(--stage-accent)', 20) : 'transparent',
                      color: 'var(--stage-paper)',
                    }}
                  >
                    <span className="flex items-baseline gap-2 font-medium">
                      {cat}
                    </span>
                    <span
                      style={{ ...mono, color: isActive ? 'var(--stage-accent)' : 'var(--stage-paper-dim)' }}
                      className="text-2xs"
                    >
                      {(grouped.get(cat) ?? []).length.toString().padStart(2, '0')}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="col-span-12 md:col-span-9">
            <div className="rounded-xl border" style={{ borderColor: 'var(--stage-rule)', background: 'var(--stage-raised)' }}>
              <div className="border-b px-6 py-4" style={{ borderColor: 'var(--stage-rule)' }}>
                <h3 style={{ ...display, color: 'var(--stage-paper)' }} className="text-3xl leading-tight">
                  {activeCat}
                </h3>
                <p className="mt-1 text-sm" style={{ color: 'var(--stage-paper-dim)' }}>
                  {CATEGORY_BLURBS[activeCat]}
                </p>
              </div>
              <ul className="divide-y divide-stage-catalog-divider">
                {(grouped.get(activeCat) ?? []).map((tool) => (
                  <CatalogToolRow key={tool.name} tool={tool} />
                ))}
              </ul>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function CatalogToolRow({ tool }: { tool: CatalogTool }): ReactNode {
  const [open, setOpen] = useState(false);
  const params = useMemo(() => paramsFor(tool), [tool]);
  const example = useMemo(() => exampleCall(tool), [tool]);
  const signature = useMemo(() => buildSignature(tool.name, params), [tool.name, params]);
  return (
    <li id={tool.name} className="scroll-mt-16">
      <button
        onClick={() => setOpen((o) => !o)}
        className="grid w-full grid-cols-12 items-center gap-4 px-6 py-4 text-left transition-colors hover:bg-stage-light/2.5"
        aria-expanded={open}
      >
        <div className="col-span-12 sm:col-span-4 flex items-center gap-3">
          <span style={{ ...mono, color: 'var(--stage-accent)' }} className="text-sm">
            {tool.name}
          </span>
        </div>
        <div className="col-span-12 sm:col-span-7 text-sm" style={{ color: 'var(--stage-paper-dim)' }}>
          {tool.description}
        </div>
        <div className="col-span-12 flex items-center justify-end gap-2 sm:col-span-1">
          <ScopePill scope={tool.scope} />
          <ChevronRight
            size={14}
            className={cn('transition-transform', open && 'rotate-90')}
            style={{ color: 'var(--stage-paper-dim)' }}
          />
        </div>
      </button>
      {open && <CatalogToolDetail tool={tool} signature={signature} params={params} example={example} />}
    </li>
  );
}

/** Pretty function-style signature for the detail header. */
function buildSignature(name: string, params: ParamRow[]): string {
  if (params.length === 0) return `${name}()`;
  const reqd = params.filter((p) => p.required);
  if (reqd.length === 0) return `${name}({ … })`;
  return `${name}({ ${reqd.map((p) => p.name).join(', ')}${reqd.length < params.length ? ', …' : ''} })`;
}

function CatalogToolDetail({
  tool,
  signature,
  params,
  example,
}: {
  tool: CatalogTool;
  signature: string;
  params: ParamRow[];
  example: string;
}): ReactNode {
  const { t } = useTranslation(); const { copy, copiedKey } = useCopyToClipboard();
  return (
    <div className="mx-6 mb-5 grid grid-cols-12 gap-4 rounded-md border p-4" style={{ borderColor: 'var(--stage-rule)', background: 'var(--stage-night)' }}>
      {/* Signature */}
      <div className="col-span-12">
        <div className="mb-1 text-2xs uppercase tracking-stage-caps-22" style={{ ...mono, color: 'var(--stage-paper-dim)' }}>
          {t('mcp.mcpLanding.signature')}
        </div>
        <code className="block break-all text-sm" style={{ ...mono, color: 'var(--stage-accent)' }}>
          {signature}
        </code>
        <p className="mt-2 text-sm leading-stage-reading" style={{ color: 'var(--stage-paper-dim)' }}>
          {tool.description}
        </p>
      </div>

      {/* Parameter table */}
      <div className="col-span-12 lg:col-span-7">
        <div className="mb-2 text-2xs uppercase tracking-stage-caps-22" style={{ ...mono, color: 'var(--stage-paper-dim)' }}>
          {t('mcp.mcpLanding.parametersCount', { count: params.length })}
        </div>
        {params.length === 0 ? (
          <p className="text-xs" style={{ color: 'var(--stage-paper-dim)' }}>
            {t('mcp.mcpLanding.noParameters', { token: '{}' })}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full border-collapse">
              <thead>
                <tr style={{ ...mono, color: 'var(--stage-paper-dim)' }} className="text-2xs uppercase tracking-stage-caps-18">
                  <th className="border-b py-1.5 pr-4 text-left font-normal" style={{ borderColor: 'var(--stage-rule)' }}>{t('mcp.mcpLanding.colName')}</th>
                  <th className="border-b py-1.5 pr-4 text-left font-normal" style={{ borderColor: 'var(--stage-rule)' }}>{t('mcp.mcpLanding.colType')}</th>
                  <th className="border-b py-1.5 pr-4 text-left font-normal" style={{ borderColor: 'var(--stage-rule)' }}>{t('mcp.mcpLanding.colReq')}</th>
                  <th className="border-b py-1.5 text-left font-normal" style={{ borderColor: 'var(--stage-rule)' }}>{t('mcp.mcpLanding.colDescription')}</th>
                </tr>
              </thead>
              <tbody>
                {params.map((p) => (
                  <tr key={p.name} className="align-top">
                    <td className="border-b py-2 pr-4" style={{ borderColor: 'var(--stage-rule)' }}>
                      <code className="text-xs" style={{ ...mono, color: 'var(--stage-paper)' }}>{p.name}</code>
                    </td>
                    <td className="border-b py-2 pr-4" style={{ borderColor: 'var(--stage-rule)' }}>
                      <code className="text-xs" style={{ ...mono, color: 'var(--stage-validate)' }}>{p.type}</code>
                    </td>
                    <td className="border-b py-2 pr-4" style={{ borderColor: 'var(--stage-rule)' }}>
                      {p.required ? (
                        <span style={{ ...mono, color: 'var(--stage-magenta)' }} className="text-2xs uppercase tracking-stage-caps-18">
                          {t('mcp.mcpLanding.yes')}
                        </span>
                      ) : (
                        <span style={{ ...mono, color: 'var(--stage-paper-dim)' }} className="text-2xs uppercase tracking-stage-caps-18">
                          —
                        </span>
                      )}
                    </td>
                    <td className="border-b py-2 text-xs leading-stage-table" style={{ borderColor: 'var(--stage-rule)', color: 'var(--stage-paper-dim)' }}>
                      {p.description ?? <span className="opacity-40">—</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Example call */}
      <div className="col-span-12 lg:col-span-5">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="text-2xs uppercase tracking-stage-caps-22" style={{ ...mono, color: 'var(--stage-paper-dim)' }}>
            {t('mcp.mcpLanding.exampleCall')}
          </span>
          <button
            onClick={() => copy(example, `ex-${tool.name}`)}
            className="inline-flex items-center gap-1 text-2xs"
            style={{ ...mono, color: copiedKey === `ex-${tool.name}` ? 'var(--stage-accent)' : 'var(--stage-paper-dim)' }}
          >
            {copiedKey === `ex-${tool.name}` ? <Check size={12} /> : <Copy size={12} />}
            {copiedKey === `ex-${tool.name}` ? t('mcp.mcpLanding.copied') : t('mcp.mcpLanding.copyJsonRpc')}
          </button>
        </div>
        <pre
          className="overflow-x-auto rounded-md border p-3 text-xs leading-stage-reading"
          style={{ ...mono, background: 'var(--stage-example)', borderColor: 'var(--stage-rule)', color: 'var(--stage-paper)' }}
        >
          {example}
        </pre>
      </div>

      {/* Footer actions */}
      <div className="col-span-12 flex flex-wrap items-center justify-between gap-3 border-t pt-3" style={{ borderColor: 'var(--stage-rule)' }}>
        <a
          href={`#${tool.name}`}
          className="inline-flex items-center gap-1 text-2xs"
          style={{ ...mono, color: 'var(--stage-paper-dim)' }}
          onClick={(e) => {
            e.preventDefault();
            scrollToAnchor(tool.name);
            // also copy the deep link to clipboard for sharing
            const url = new URL(window.location.href);
            url.hash = tool.name;
            void navigator.clipboard?.writeText(url.toString()).catch(() => undefined);
          }}
        >
          {t('mcp.mcpLanding.toolShareLink', { name: tool.name })}
        </a>
        <a
          href={`/mcp/playground?prompt=${encodeURIComponent(`Call ${tool.name} with ${JSON.stringify(EXAMPLES[tool.name] ?? {})}`)}`}
          className="inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-2xs"
          style={{ ...mono, background: 'var(--stage-accent)', color: 'var(--stage-night)', fontWeight: 600 }}
        >
          {t('mcp.mcpLanding.tryInPlayground')} <ArrowUpRight size={12} />
        </a>
      </div>
    </div>
  );
}

function ScopePill({ scope }: { scope: CatalogTool['scope'] }): ReactNode {
  const colors: Record<CatalogTool['scope'], string> = {
    read: 'var(--stage-accent)',
    mutate: 'var(--stage-magenta)',
    export: 'var(--stage-validate)',
  };
  return (
    <span
      style={{ ...mono, color: colors[scope], borderColor: stageWash(colors[scope], 80) }}
      className="rounded-full border px-2 py-0.5 text-2xs uppercase tracking-stage-caps-18"
    >
      {scope}
    </span>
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

// ── shared shells ───────────────────────────────────────────────────────────

function SectionHeader({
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
