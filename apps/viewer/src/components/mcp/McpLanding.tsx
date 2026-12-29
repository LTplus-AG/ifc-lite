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

import { type ReactNode, useMemo } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUpRight,
  Play,
  Sun,
  Terminal,
} from 'lucide-react';
import { PlainButton } from '@/components/ui/plain-button';
import { useTranslation } from '@/i18n';
import { styleInterpolatedValues } from '@/i18n/richInterpolate';
import { formatLocaleCount } from '@/components/viewer/lists/formatLocaleCount';
import { MCP_VERSION, catalogStats } from './data';
import { scrollToAnchor, STAGE_NIGHT_HEX, useDocumentMeta, useFonts } from './use-mcp-page';
import { display, mono, stage, stageWash } from './McpLandingStage';
import { WireframeStage } from './McpLandingHeroStage';
import { InstallSection } from './McpLandingInstall';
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
              <PlainButton
                onClick={() => scrollToAnchor('install')}
                className="inline-flex items-center gap-2 px-6 py-4 text-sm font-medium tracking-tight transition-colors hover:bg-stage-light/5 sm:text-base"
                style={{ border: `1px solid ${stageWash('var(--stage-paper)', 64)}`, color: 'var(--stage-paper)', borderRadius: 6 }}
              >
                <Terminal size={14} />
                {t('mcp.mcpLanding.installCta')}
              </PlainButton>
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

function FloatingScrollHint(): ReactNode {
  const { t } = useTranslation(); return (
    <PlainButton
      onClick={() => scrollToAnchor('install')}
      className="absolute bottom-6 left-1/2 z-10 hidden -translate-x-1/2 flex-col items-center gap-2 md:flex"
      style={{ color: 'var(--stage-paper-dim)' }}
    >
      <ArrowDown size={14} className="animate-bounce" />
      <span style={{ ...mono }} className="text-2xs uppercase tracking-stage-caps-20">{t('mcp.mcpLanding.scrollHint')}</span>
    </PlainButton>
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
