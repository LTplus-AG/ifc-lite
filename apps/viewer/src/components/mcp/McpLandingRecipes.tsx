/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Horizontal recipes carousel section split out of `McpLanding.tsx`.
 */

import { type ReactNode, useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Check, Copy } from 'lucide-react';
import { PlainButton } from '@/components/ui/plain-button';
import { useTranslation } from '@/i18n';
import { FAMILY_ACCENT_CHANNELS, RECIPES } from './data';
import { scrollToAnchor, useCopyToClipboard } from './use-mcp-page';
import { display, mono, SectionHeader, stageWash } from './McpLandingStage';

export function RecipesSection(): ReactNode {
  const { t } = useTranslation();
  const { copy, copiedKey } = useCopyToClipboard();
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
                  <PlainButton
                    onClick={() => copy(recipe.prompt, `b-r-${recipe.id}`)}
                    className="inline-flex items-center gap-1 text-2xs"
                    style={{ ...mono, color: copiedKey === `b-r-${recipe.id}` ? 'var(--stage-accent)' : 'var(--stage-paper-dim)' }}
                  >
                    {copiedKey === `b-r-${recipe.id}` ? <Check size={12} /> : <Copy size={12} />}
                    {copiedKey === `b-r-${recipe.id}` ? t('mcp.mcpLanding.copied') : t('common.copy')}
                  </PlainButton>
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
  const { t } = useTranslation();
  return (
    <PlainButton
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
    </PlainButton>
  );
}
