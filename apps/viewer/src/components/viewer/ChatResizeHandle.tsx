/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { KeyboardEvent, MouseEvent } from 'react';
import { useTranslation } from '@/i18n';
import { CHAT_MIN_WIDTH } from './useScriptChatPane';

interface ChatResizeHandleProps {
  width: number;
  maxWidth: number;
  onWidthChange: (width: number) => void;
  onMouseDown: (event: MouseEvent) => void;
}

export function ChatResizeHandle({ width, maxWidth, onWidthChange, onMouseDown }: ChatResizeHandleProps) {
  const { t } = useTranslation();
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    let next: number;
    switch (event.key) {
      case 'ArrowLeft': next = width + 20; break;
      case 'ArrowRight': next = width - 20; break;
      case 'Home': next = CHAT_MIN_WIDTH; break;
      case 'End': next = maxWidth; break;
      default: return;
    }
    event.preventDefault();
    onWidthChange(next);
  };

  return (
    <div
      onMouseDown={onMouseDown}
      onKeyDown={onKeyDown}
      tabIndex={0}
      // This separator changes the pane width; a decorative <hr> cannot be operated by keyboard.
      // eslint-disable-next-line jsx-a11y/prefer-tag-over-role
      role="separator"
      aria-orientation="vertical"
      aria-label={t('scriptPanel.chat.resizeAriaLabel')}
      aria-valuemin={CHAT_MIN_WIDTH}
      aria-valuemax={maxWidth}
      aria-valuenow={width}
      className="shell-splitter-v h-full @max-2xl:hidden focus-visible:outline-2 focus-visible:outline-primary"
    />
  );
}
