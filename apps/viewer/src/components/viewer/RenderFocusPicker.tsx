/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback, useId, useRef, useState } from 'react';
import { Crosshair } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n';
import { useViewerStore } from '@/store';
import { photorealAvailable, subscribePhotoreal } from '@/lib/photoreal/photoreal-state';
import type { PhotorealSettings } from '@/lib/photoreal/photoreal-settings';
import { getPhotorealSettings, subscribePhotorealSettings, updatePhotorealSettings } from '@/lib/photoreal/photoreal-settings-store';
import {
  armPhotorealFocusPick, photorealFocusPickBlocker, type PhotorealFocusPickStatus,
} from '@/lib/photoreal/photoreal-focus-picker';

const FOCUS_PICK_HINTS = {
  perspective: 'renderPanel.camera.focusPickPerspective',
  select: 'renderPanel.camera.focusPickSelect',
  loading: 'renderPanel.camera.focusPickLoading',
} as const;

export function FocusPicker({ available, focus, distance }: {
  available: boolean;
  focus: PhotorealSettings['focus'];
  distance: number;
}) {
  const { t } = useTranslation();
  const hintId = useId();
  const blocker = useViewerStore(photorealFocusPickBlocker);
  const [status, setStatus] = useState<PhotorealFocusPickStatus>('idle');
  const release = useRef<(() => void) | undefined>(undefined);
  const armed = status !== 'idle';
  const bindButton = useCallback((button: HTMLButtonElement | null) => {
    if (button === null) release.current?.();
  }, []);

  const hint = blocker ? FOCUS_PICK_HINTS[blocker] : status === 'miss'
    ? 'renderPanel.camera.focusPickMiss' : armed ? 'renderPanel.camera.focusPickHint' : undefined;

  return (
    <div className="flex flex-col items-start gap-1">
      <Button ref={bindButton} type="button" variant="toggle" size="sm" aria-pressed={armed}
        disabled={!available || blocker !== null} aria-describedby={hint ? hintId : undefined}
        onClick={() => {
          if (armed) {
            release.current?.();
            return;
          }
          const focusMatches = () => {
            const current = getPhotorealSettings();
            return current.depthOfField && current.focus === focus && current.focusDistance === distance;
          };
          let stopWatching: (() => void) | undefined;
          const stop = armPhotorealFocusPick(
            (focusDistance) => {
              if (focusMatches()) updatePhotorealSettings({ focus: 'manual', focusDistance });
            },
            (next) => {
              if (next === 'idle') stopWatching?.();
              setStatus(next);
            },
          );
          if (!stop) return;
          release.current = stop;
          const unsubscribeSettings = subscribePhotorealSettings(() => { if (!focusMatches()) stop(); });
          const unsubscribeAvailability = subscribePhotoreal(() => { if (!photorealAvailable()) stop(); });
          stopWatching = () => {
            unsubscribeSettings();
            unsubscribeAvailability();
            release.current = undefined;
          };
        }}>
        <Crosshair aria-hidden="true" />
        {t('renderPanel.camera.focusPick')}
      </Button>
      <output id={hintId} className="text-2xs text-muted-foreground empty:hidden">
        {hint && t(hint)}
      </output>
    </div>
  );
}
