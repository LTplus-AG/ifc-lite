/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The AI chat pane of the Script panel: its width beside the script, and in a
 * narrow panel, where it is stacked below the script, bringing it into view.
 */

import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { useViewerStore } from '@/store';

/** The script column's `min-w-70`. */
const SCRIPT_MIN_WIDTH = 280;
export const CHAT_MIN_WIDTH = 240;
const CHAT_MAX_WIDTH = 700;

/** Whether script and chat in this row sit below each other. */
export const isStacked = (row: Element) => getComputedStyle(row).flexDirection === 'column';

export function useScriptChatPane() {
  const visible = useViewerStore((s) => s.chatPanelVisible);
  const setVisible = useViewerStore((s) => s.setChatPanelVisible);
  const prompt = useViewerStore((s) => s.chatPendingPrompt);
  const repair = useViewerStore((s) => s.chatPendingRepairRequest);
  /** Holds script and chat; it scrolls only when they are stacked. */
  const rowRef = useRef<HTMLDivElement>(null);
  /** The width the person chose; what shows is limited by the room beside the script. */
  const [chosenWidth, setChosenWidth] = useState(380);
  const [maxWidth, setMaxWidth] = useState(CHAT_MAX_WIDTH);
  const width = Math.min(chosenWidth, maxWidth);
  /** Stacked and scrolled away: open, but the person does not see it. */
  const [outOfView, setOutOfView] = useState(false);
  const cleanupDragRef = useRef<(() => void) | null>(null);

  /** What the chat was last shown for. A request already waiting counts as new. */
  const seen = useRef<{ visible: boolean | null; prompt: typeof prompt; repair: typeof repair }>({ visible: null, prompt: null, repair: null });
  /** The panel opened the chat itself, so the script stays in view. */
  const openedByDefault = useRef(false);

  // Open chat by default when script panel mounts
  useEffect(() => {
    const open = () => { openedByDefault.current = true; setVisible(true); };
    try {
      if (localStorage.getItem('ifc-lite-chat-panel-visible') === null) open();
    } catch {
      open();
    }
    return () => { cleanupDragRef.current?.(); };
  }, [setVisible]);

  const reveal = useCallback(() => {
    const row = rowRef.current;
    if (!row || !isStacked(row)) return;
    row.scrollTop = row.scrollHeight;
    row.querySelector<HTMLElement>('[data-chat-input]')?.focus();
  }, []);

  /** Back to the script and its Output, for a run started from the bar. */
  const showScript = useCallback(() => { if (rowRef.current) rowRef.current.scrollTop = 0; }, []);

  const measure = useCallback(() => {
    const row = rowRef.current;
    if (!row) return;
    setOutOfView(isStacked(row) && row.scrollHeight - row.clientHeight - row.scrollTop > row.clientHeight / 2);
    if (row.clientWidth > 0) setMaxWidth(Math.max(CHAT_MIN_WIDTH, Math.min(CHAT_MAX_WIDTH, row.clientWidth - SCRIPT_MIN_WIDTH)));
  }, []);

  const attachRow = useCallback((row: HTMLDivElement) => {
    rowRef.current = row;
    const resized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    resized?.observe(row);
    return () => { resized?.disconnect(); rowRef.current = null; };
  }, [measure]);

  // Opened, or handed a request: show it. Not when the panel itself opens: then
  // the script stays in view, and a chat below it does not take the keyboard.
  useEffect(() => {
    const before = seen.current;
    seen.current = { visible, prompt, repair };
    if (!visible) return;
    const withPanel = before.visible === null || openedByDefault.current;
    const opened = !before.visible && !withPanel;
    openedByDefault.current = false;
    if (opened || (prompt && prompt !== before.prompt) || (repair && repair !== before.repair)) reveal();
  }, [visible, prompt, repair, reveal]);

  const toggle = useCallback(() => {
    if (visible && outOfView) reveal(); else setVisible(!visible);
  }, [visible, outOfView, setVisible, reveal]);

  const resize = useCallback((next: number) => {
    setChosenWidth(Math.max(CHAT_MIN_WIDTH, Math.min(maxWidth, next)));
  }, [maxWidth]);

  const startResize = useCallback((e: ReactMouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const onMouseMove = (move: MouseEvent) => resize(width + startX - move.clientX);
    const cleanup = () => {
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', cleanup);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      cleanupDragRef.current = null;
    };
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', cleanup);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    cleanupDragRef.current = cleanup;
  }, [width, resize]);

  return { visible, shown: visible && !outOfView, setVisible, toggle, showScript, attachRow, measure, width, maxWidth, resize, startResize };
}
