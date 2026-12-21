/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useState, useRef, useCallback, useEffect, useLayoutEffect, useImperativeHandle, forwardRef } from 'react';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/i18n';
import { VIEW_CUBE_EDGE_BAND_PX, VIEW_CUBE_PERSPECTIVE_PER_EDGE, VIEW_CUBE_SIZE_PX } from './viewcube-box';
import { fitViewCubeLabels } from './viewcube-label-fit';
import {
  CUBE_FACES,
  faceOfDirection,
  facesOfDirection,
  isZoneHighlighted,
  zonesForFace,
  type CubeDirection,
  type CubeFace,
  type CubeZone,
} from './viewcube-zones';
import { PlainButton } from '@/components/ui/plain-button';

interface ViewCubeProps {
  onViewChange?: (view: string) => void;
  /** An edge or corner was clicked: camera offset in the preset face frame. */
  onDirectionChange?: (direction: CubeDirection) => void;
  onDrag?: (deltaX: number, deltaY: number) => void;
  rotationX?: number;
  rotationY?: number;
  /** Edge length in CSS px; the box is `size` square, the drawn silhouette about 1.53 times that. */
  size?: number;
  /** Faces only, no edge or corner pieces: a coarse pointer (a phone) gets
   *  each face as one whole target, and its label the whole face. */
  facesOnly?: boolean;
}

export interface ViewCubeRef {
  updateRotation: (x: number, y: number) => void;
}

const FACE_VIEWS: Record<string, { rx: number; ry: number }> = {
  front: { rx: 0, ry: 0 },
  back: { rx: 0, ry: 180 },
  top: { rx: -90, ry: 0 },
  bottom: { rx: 90, ry: 0 },
  right: { rx: 0, ry: -90 },
  left: { rx: 0, ry: 90 },
};

const FACES: { id: CubeFace; transform: (h: number) => string }[] = [
  { id: 'front', transform: (h) => `translateZ(${h}px)` },
  { id: 'back', transform: (h) => `translateZ(${-h}px) rotateY(180deg)` },
  { id: 'top', transform: (h) => `translateY(${-h}px) rotateX(90deg)` },
  { id: 'bottom', transform: (h) => `translateY(${h}px) rotateX(-90deg)` },
  { id: 'right', transform: (h) => `translateX(${h}px) rotateY(90deg)` },
  { id: 'left', transform: (h) => `translateX(${-h}px) rotateY(-90deg)` },
];

const ZONES_BY_FACE = Object.fromEntries(CUBE_FACES.map((f) => [f, zonesForFace(f)])) as Record<CubeFace, CubeZone[]>;

// Lines between cells: hairlines that stay invisible until the pointer is over
// the cube, then fade in very faintly. Each face draws its own outline on the
// grid, so an idle cube is as clean as a plain one.
const SEPARATORS = [
  'group-hover/cube:border-l-foreground/[0.045]',
  'group-hover/cube:border-r-foreground/[0.045]',
  'group-hover/cube:border-t-foreground/[0.045]',
  'group-hover/cube:border-b-foreground/[0.045]',
];

const cubeTransform = (x: number, y: number) => `rotateX(${x}deg) rotateY(${y}deg)`;

export const ViewCube = forwardRef<ViewCubeRef, ViewCubeProps>(
  ({ onViewChange, onDirectionChange, onDrag, rotationX = -25, rotationY = 45, size = VIEW_CUBE_SIZE_PX, facesOnly = false }, ref) => {
    const { t } = useTranslation();
    const [hoveredKey, setHoveredKey] = useState<string | null>(null);
    const [isMouseDown, setIsMouseDown] = useState(false);
    const dragStartRef = useRef<{ x: number; y: number } | null>(null);
    const didDragRef = useRef(false);
    const isDraggingRef = useRef(false);
    const onDragRef = useRef(onDrag);
    const rotationContainerRef = useRef<HTMLDivElement>(null);

    // Keep onDrag ref up to date
    useEffect(() => {
      onDragRef.current = onDrag;
    }, [onDrag]);

    // Expose updateRotation for direct updates (no React re-renders). Applied
    // synchronously: the caller already runs once per camera change (pointer
    // move or animation-loop tick), and deferring to another animation frame
    // is what made the cube trail the model by a frame while orbiting.
    useImperativeHandle(ref, () => ({
      updateRotation: (x: number, y: number) => {
        if (rotationContainerRef.current) {
          rotationContainerRef.current.style.transform = cubeTransform(x, y);
        }
      },
    }), []);

    // Initial rotation from props (only on mount)
    useEffect(() => {
      if (rotationContainerRef.current) {
        rotationContainerRef.current.style.transform = cubeTransform(rotationX, rotationY);
      }
    }, []); // Empty deps - only set initial rotation

    const half = size / 2;
    const band = facesOnly ? 0 : VIEW_CUBE_EDGE_BAND_PX;
    // The label's room: the whole face, less its 1px frame and 2px of air each
    // side. The label is drawn above the edge pieces, so they never cover it.
    const labelRoom = size - 6;
    const labels = FACES.map(({ id }) => t(`viewportLighting.viewCube.face.${id}`)).join('|');
    // Before paint, and again once the brand font has loaded: measured, not estimated.
    useLayoutEffect(() => {
      const root = rotationContainerRef.current;
      if (!root) return;
      fitViewCubeLabels(root);
      let live = true;
      void document.fonts?.ready.then(() => { if (live) fitViewCubeLabels(root); });
      return () => { live = false; };
    }, [labels, labelRoom]);

    const handleMouseDown = useCallback((e: React.MouseEvent) => {
      // Track mouse position for potential drag
      dragStartRef.current = { x: e.clientX, y: e.clientY };
      didDragRef.current = false;
      isDraggingRef.current = false;
      setIsMouseDown(true);
    }, []);

    // Document-level mouse handlers
    useEffect(() => {
      if (!isMouseDown) {
        document.body.style.cursor = '';
        return;
      }

      const handleDocumentMouseMove = (e: MouseEvent) => {
        if (!dragStartRef.current) return;

        const deltaX = e.clientX - dragStartRef.current.x;
        const deltaY = e.clientY - dragStartRef.current.y;

        // Start dragging after threshold (distinguishes from clicks)
        if (!isDraggingRef.current && (Math.abs(deltaX) > 5 || Math.abs(deltaY) > 5)) {
          isDraggingRef.current = true;
          didDragRef.current = true;
          document.body.style.cursor = 'grabbing';
        }

        if (isDraggingRef.current) {
          onDragRef.current?.(deltaX * 2, deltaY * 2);
          dragStartRef.current = { x: e.clientX, y: e.clientY };
        }
      };

      const handleDocumentMouseUp = () => {
        setIsMouseDown(false);
        isDraggingRef.current = false;
        dragStartRef.current = null;
        document.body.style.cursor = '';
        // Reset didDragRef after a brief delay to allow click to check it
        setTimeout(() => {
          didDragRef.current = false;
        }, 50);
      };

      document.addEventListener('mousemove', handleDocumentMouseMove);
      document.addEventListener('mouseup', handleDocumentMouseUp);

      return () => {
        document.removeEventListener('mousemove', handleDocumentMouseMove);
        document.removeEventListener('mouseup', handleDocumentMouseUp);
        document.body.style.cursor = '';
      };
    }, [isMouseDown]);

    const handleZoneClick = useCallback((zone: CubeZone) => {
      // Only trigger click if we didn't drag
      if (didDragRef.current) return;
      const face = faceOfDirection(zone.direction);
      if (face) onViewChange?.(face);
      else onDirectionChange?.(zone.direction);
    }, [onViewChange, onDirectionChange]);

    return (
      // Mouse dragging changes the cube orientation; the child face buttons provide keyboard views.
      // eslint-disable-next-line jsx-a11y/no-static-element-interactions
      <div
        className="group/cube relative select-none"
        style={{
          width: size,
          height: size,
          perspective: size * VIEW_CUBE_PERSPECTIVE_PER_EDGE,
        }}
        onMouseDown={handleMouseDown}
      >
        <div
          ref={rotationContainerRef}
          className="relative w-full h-full"
          style={{
            transformStyle: 'preserve-3d',
            transform: cubeTransform(rotationX, rotationY),
          }}
        >
          {FACES.map(({ id, transform }) => (
            <div
              key={id}
              className="absolute w-full h-full grid border border-foreground/30"
              style={{
                transform: transform(half),
                backfaceVisibility: 'hidden',
                gridTemplate: `${band}px 1fr ${band}px / ${band}px 1fr ${band}px`,
              }}
            >
              {ZONES_BY_FACE[id].filter((zone) => !facesOnly || zone.kind === 'face').map((zone) => {
                const lit = isZoneHighlighted(zone, id, hoveredKey);
                const isFace = zone.kind === 'face';
                return (
                  <PlainButton
                    key={zone.key}
                    aria-label={t('viewportLighting.viewCube.zoneAria', {
                      faces: facesOfDirection(zone.direction)
                        .map((f) => t(`viewportLighting.viewCube.face.${f}`))
                        .join(' / '),
                    })}
                    data-viewcube-zone={zone.kind}
                    // The face button's box spans the whole face; the edge and corner pieces sit on
                    // top and take the clicks in the outer band, so only the middle of the face
                    // selects the face view.
                    style={isFace
                      ? { gridArea: '1 / 1 / -1 / -1' }
                      : { gridColumn: zone.col + 2, gridRow: zone.row + 2, zIndex: 1 }}
                    // Keyboard users get the six face views (as before) plus the view shortcuts;
                    // 20 more stops, many of them facing away, would bloat the tab order.
                    tabIndex={isFace ? undefined : -1}
                    className={cn(
                      'flex items-center justify-center font-mono text-2xs cursor-pointer border text-foreground',
                      'transition-[background-color,border-color,color] duration-150 ease-out',
                      // Every cell shares the face fill (white / black by theme), solid so nothing
                      // bleeds through from the viewport behind. The hovered piece (and its twins on
                      // the neighbouring faces) gets a clear outline of its own.
                      'border-transparent',
                      ...SEPARATORS,
                      lit
                        ? 'bg-[color-mix(in_srgb,var(--color-primary)_50%,var(--color-card))] text-foreground active:bg-[color-mix(in_srgb,var(--color-primary)_70%,var(--color-card))]'
                        : 'bg-card',
                      zone.key === hoveredKey && '!border-primary/80',
                    )}
                    onMouseEnter={() => setHoveredKey(zone.key)}
                    onMouseLeave={() => setHoveredKey(null)}
                    onClick={() => handleZoneClick(zone)}
                  />
                );
              })}
              {/* The face's name, above the edge and corner pieces so it can use the whole
                  face; clicks pass through to the piece underneath. */}
              <span aria-hidden="true" className="pointer-events-none absolute inset-0 z-2 flex items-center justify-center">
                <span data-viewcube-label="" data-room={labelRoom} className="inline-block whitespace-nowrap font-mono text-2xs uppercase leading-none text-foreground">
                  {t(`viewportLighting.viewCube.face.${id}`)}
                </span>
              </span>
            </div>
          ))}
        </div>
      </div>
    );
  });

ViewCube.displayName = 'ViewCube';

export { FACE_VIEWS };
