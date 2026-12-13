/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useId, useState } from 'react';
import { ArrowUpRight, Play, X } from 'lucide-react';
import { IconButton } from '@/components/ui/icon-button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { useTranslation } from '@/i18n';
import { isFeatureEnabled } from '@/lib/features';
import { msSinceLoadIntent, subscribeLoadIntent } from '@/lib/load-intent';
import { dismissNotice, isNoticeDismissed } from '@/lib/tours/storage';
import { useTourStore } from '@/lib/tours/tour-store';
import { FILM, FILM_END, FILM_START } from './film';

const NOTICE = 'year-one-film';
const FOCUS = 'cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring';
const CROSS = `shrink-0 grid size-8 place-items-center text-muted-foreground hover:bg-muted hover:text-foreground ${FOCUS}`;

interface Props {
  wide: boolean;
  intentHoldMs: number;
}

export function YearOneFilm(props: Props) {
  if (!isFeatureEnabled('promo.year-one-film') || !isFeatureEnabled('help.product-links')
    || !isFeatureEnabled('privacy.third-party')) return null;
  return <FilmInvite {...props} />;
}

function FilmInvite({ wide, intentHoldMs }: Props) {
  const { t } = useTranslation();
  const soundHintId = useId();
  const touring = useTourStore(state => state.status !== 'idle');
  const [hidden, setHidden] = useState(() => isNoticeDismissed(NOTICE) || msSinceLoadIntent() < intentHoldMs);
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    if (hidden || now > FILM_END) return;
    // A file pick retires the film for this welcome screen, even if cancelled.
    const retire = () => setHidden(true);
    const unsubscribe = subscribeLoadIntent(retire);
    if (msSinceLoadIntent() < intentHoldMs) retire();
    // Long-lived tabs can cross either boundary. Stay below the timer overflow limit.
    const next = now < FILM_START ? FILM_START : FILM_END + 1;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(next - Date.now(), 2_000_000_000));
    return () => { unsubscribe(); window.clearTimeout(timer); };
  }, [hidden, intentHoldMs, now]);

  if (hidden || touring || now < FILM_START || now > FILM_END) return null;
  const soundHint = t('yearOneFilm.soundHint');
  const dismiss = t('yearOneFilm.dismiss');

  return (
    <Dialog>
      <div className={wide ? 'absolute inset-x-0 top-[calc(50%+min(38%,51cqw))]' : 'mt-5'}>
        <div className={`relative flex w-fit max-w-full items-center text-xs ${wide
          ? 'mx-auto border-b border-line-strong @min-[410px]:mr-[5%]'
          : 'rounded-full border border-border px-1'}`}>
          {wide && (
            <svg aria-hidden="true" viewBox="0 0 70 52" className="pointer-events-none absolute right-full bottom-0 hidden h-13 w-17.5 translate-y-px overflow-visible text-muted-foreground @min-[410px]:block">
              <path d="M2 2 52 51.5H70" fill="none" stroke="currentColor" />
              <circle cx="2" cy="2" r="2.5" fill="currentColor" />
            </svg>
          )}
          <span id={soundHintId} hidden>{soundHint}</span>
          <DialogTrigger aria-describedby={soundHintId} title={soundHint}
            className={`group flex min-h-9 items-center gap-2 px-2 font-medium ${FOCUS}`}>
            <span className="grid size-5 place-items-center rounded-full border border-current group-hover:bg-primary group-hover:text-primary-foreground">
              <Play className="ml-px size-2.5 fill-current" aria-hidden="true" />
            </span>
            {t('yearOneFilm.title')}{' '}
            <span className="font-mono text-muted-foreground">{FILM.duration}</span>
          </DialogTrigger>
          <IconButton size="icon-sm" label={dismiss}
            className={`motion-reduce:transition-none [&_svg]:size-3.5 ${CROSS}`}
            onClick={() => { dismissNotice(NOTICE); setHidden(true); }}>
            <X className="size-3.5" aria-hidden="true" />
          </IconButton>
        </div>
      </div>
      <DialogContent hideCloseButton scrollBody overlayClassName="motion-reduce:animate-none!"
        className="max-w-[min(64rem,145dvh)] gap-0 overflow-y-auto rounded-xl border-border p-0 shadow-xl motion-reduce:animate-none!">
        <div className="flex shrink-0 items-center justify-between gap-3 py-2 ps-4 pe-2">
          <DialogTitle className="text-sm leading-snug sm:text-base">{t('yearOneFilm.intro')}</DialogTitle>
          <DialogClose className={CROSS} aria-label={t('common.close')}>
            <X className="size-4" aria-hidden="true" />
          </DialogClose>
        </div>
        <FilmPlayer />
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3">
          <DialogDescription className="text-xs">{t('yearOneFilm.note')}</DialogDescription>
          <a href={FILM.master} target="_blank" rel="noopener noreferrer"
            className={`inline-flex min-h-6 items-center gap-1 rounded text-xs font-medium underline-offset-4 hover:underline ${FOCUS}`}>
            {t('yearOneFilm.master')}
            <ArrowUpRight className="size-3.5" aria-hidden="true" />
          </a>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// Radix mounts the player only after activation. Native controls remain
// available if browser policy requires another gesture to start with sound.
function startPlayback(video: HTMLVideoElement | null) {
  if (!video) return;
  // A ref can reattach to the same element in Strict Mode. Restore its sources
  // on each attachment so the cleanup below is reversible.
  const sources = video.querySelectorAll('source');
  for (const source of sources) {
    if (source.dataset.src) source.src = source.dataset.src;
  }
  void video.play().catch((error: unknown) => {
    if (!(error instanceof DOMException && error.name === 'AbortError')) console.warn('[welcome] Film playback failed', error);
  });
  return () => {
    video.pause();
    for (const source of sources) source.removeAttribute('src');
    video.removeAttribute('src');
    // Reset resource selection to abort outstanding range requests and release the buffer.
    video.load();
  };
}

function FilmPlayer() {
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);
  return (
    <>
      <video ref={startPlayback} controls playsInline preload="none" aria-label={t('yearOneFilm.title')}
        onError={event => {
          // React bubbles source errors. An AV1 miss still has a playable fallback.
          if (event.target === event.currentTarget) setFailed(true);
        }}
        className="aspect-video min-h-0 w-full bg-black object-contain focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
        <source data-src={FILM.av1} type='video/mp4; codecs="av01.0.08M.10, opus"' />
        <source data-src={FILM.h264} type='video/mp4; codecs="avc1.64001f, mp4a.40.2"' onError={() => setFailed(true)} />
        <track kind="captions" src={FILM.captions} srcLang="en" label={t('yearOneFilm.captions')} />
      </video>
      {failed && <output className="px-4 pt-3 text-sm">{t('yearOneFilm.unavailable')}</output>}
    </>
  );
}
