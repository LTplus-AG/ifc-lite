/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Door symbol generator for architectural floor plans
 *
 * Generates standard door symbols including:
 * - Swing arc (quarter circle showing door travel)
 * - Door leaf line (panel in closed position)
 * - Support for single/double swing, sliding, folding doors
 */

import type {
  ArchitecturalSymbol,
  DoorSwingParameters,
  SlidingDoorParameters,
  OpeningInfo,
  Point2D,
  Line2D,
  DoorOperationType,
  Bounds2D,
} from '../types.js';
import { generateArc, arcSvgPath, handedness, unit } from './door-arc.js';

/**
 * Result of door symbol generation
 */
export interface DoorSymbolResult {
  /** The architectural symbol */
  symbol: ArchitecturalSymbol;
  /** Lines to draw (arc segments, leaf lines) */
  lines: Line2D[];
  /** Arc path for SVG (if applicable) */
  arcPath?: string;
}

/**
 * Configuration for door symbol generation
 */
export interface DoorSymbolConfig {
  /** Number of segments for arc approximation */
  arcSegments: number;
  /** Swing angle in degrees (default 90) */
  swingAngle: number;
  /** Show door leaf line */
  showLeaf: boolean;
  /**
   * Declared but never read. No threshold-rendering code exists anywhere in
   * the package, so this field cannot switch anything on: setting it to
   * `true` produces exactly the same geometry as leaving it at the default
   * `false`. There is no substitute option — a threshold line would have to
   * be drawn by the caller. Slated for removal; see issue #2731.
   *
   * @deprecated Ignored by the generator — no threshold is ever drawn.
   */
  showThreshold: boolean;
}

const DEFAULT_CONFIG: DoorSymbolConfig = {
  arcSegments: 16,
  swingAngle: 90,
  showLeaf: true,
  showThreshold: false,
};

/**
 * Generates door symbols for 2D floor plans
 */
export class DoorSymbolGenerator {
  private config: DoorSymbolConfig;

  constructor(config: Partial<DoorSymbolConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  /**
   * Generate door symbol from opening info.
   *
   * `doorAxes`, when given, are the door placement's local X and Y axes projected into the
   * drawing plane. The hinge side is then derived from the door's own frame per IFC4.3
   * IfcDoorTypeOperationEnum (SINGLE_SWING_LEFT: "hinges on the left side as viewed in the
   * direction of the positive y-axis", leaf opening to +Y): LEFT hinges on local -X, RIGHT on
   * local +X, the leaf swings to local +Y. A mirrored placement (negative determinant) therefore
   * flips the hand. Without `doorAxes`, `wallDirection` is the local X axis and its CCW
   * perpendicular the swing direction, as before.
   */
  generateFromOpening(
    opening: OpeningInfo,
    bounds2D: Bounds2D,
    wallDirection: Point2D,
    doorAxes?: { x: Point2D; y: Point2D }
  ): DoorSymbolResult {
    const operation = opening.doorOperation ?? 'SINGLE_SWING_LEFT';
    const width = opening.width;

    // Calculate center of opening
    const center: Point2D = {
      x: (bounds2D.min.x + bounds2D.max.x) / 2,
      y: (bounds2D.min.y + bounds2D.max.y) / 2,
    };

    const ax = doorAxes && unit(doorAxes.x);
    const ay = doorAxes && unit(doorAxes.y);
    if (ax && ay) {
      return this.generateSymbol(center, width, operation, ax, ay);
    }

    // Determine wall perpendicular direction (into room)
    const perpendicular = this.getPerpendicularDirection(wallDirection);

    return this.generateSymbol(center, width, operation, wallDirection, perpendicular);
  }

  /**
   * Generate a door symbol at a specific position
   */
  generateSymbol(
    center: Point2D,
    width: number,
    operation: DoorOperationType,
    wallDirection: Point2D,
    swingDirection: Point2D
  ): DoorSymbolResult {
    switch (operation) {
      case 'SINGLE_SWING_LEFT':
        return this.generateSwingDoor(center, width, wallDirection, swingDirection, 'left', false);
      case 'SINGLE_SWING_RIGHT':
        return this.generateSwingDoor(center, width, wallDirection, swingDirection, 'right', false);
      case 'DOUBLE_SWING_LEFT':
        return this.generateSwingDoor(center, width, wallDirection, swingDirection, 'left', true);
      case 'DOUBLE_SWING_RIGHT':
        return this.generateSwingDoor(center, width, wallDirection, swingDirection, 'right', true);
      case 'DOUBLE_DOOR_SINGLE_SWING':
      case 'DOUBLE_DOOR_DOUBLE_SWING':
        return this.generateDoubleDoor(center, width, wallDirection, swingDirection);
      case 'SLIDING_TO_LEFT':
        return this.generateSlidingDoor(center, width, wallDirection, swingDirection, 'left');
      case 'SLIDING_TO_RIGHT':
        return this.generateSlidingDoor(center, width, wallDirection, swingDirection, 'right');
      case 'DOUBLE_DOOR_SLIDING':
        return this.generateDoubleSlidingDoor(center, width, wallDirection, swingDirection);
      case 'FOLDING_TO_LEFT':
        return this.generateFoldingDoor(center, width, wallDirection, swingDirection, 'left');
      case 'FOLDING_TO_RIGHT':
        return this.generateFoldingDoor(center, width, wallDirection, swingDirection, 'right');
      case 'REVOLVING':
        return this.generateRevolvingDoor(center, width);
      default:
        // Default to single swing left
        return this.generateSwingDoor(center, width, wallDirection, swingDirection, 'left', false);
    }
  }

  /**
   * Generate single swing door symbol
   */
  private generateSwingDoor(
    center: Point2D,
    width: number,
    wallDir: Point2D,
    swingDir: Point2D,
    hingeSide: 'left' | 'right',
    bothWays: boolean
  ): DoorSymbolResult {
    const lines: Line2D[] = [];
    const halfWidth = width / 2;

    // Calculate hinge point (at edge of opening)
    const hingeOffset = hingeSide === 'left' ? -halfWidth : halfWidth;
    const hingePoint: Point2D = {
      x: center.x + wallDir.x * hingeOffset,
      y: center.y + wallDir.y * hingeOffset,
    };

    // Door leaf endpoint (open position)
    const swingAngleRad = (this.config.swingAngle * Math.PI) / 180;
    const leafEnd: Point2D = {
      x: hingePoint.x + swingDir.x * width,
      y: hingePoint.y + swingDir.y * width,
    };

    // Door leaf line (shows door in open position)
    if (this.config.showLeaf) {
      lines.push({ start: hingePoint, end: leafEnd });
    }

    // The arc's sense follows the frame: a swing direction clockwise of the wall direction
    // (mirrored placement) sweeps the other way.
    const hand = handedness(wallDir, swingDir);
    const arcSense: 1 | -1 = (hingeSide === 'left' ? 1 : -1) * hand as 1 | -1;

    // Generate swing arc
    const arcLines = generateArc(
      this.config.arcSegments,
      hingePoint,
      width,
      swingDir,
      arcSense,
      swingAngleRad
    );
    lines.push(...arcLines);

    // If door swings both ways, add arc on opposite side
    if (bothWays) {
      const oppositeSwingDir: Point2D = {
        x: -swingDir.x,
        y: -swingDir.y,
      };
      const oppositeArcLines = generateArc(
        this.config.arcSegments,
        hingePoint,
        width,
        oppositeSwingDir,
        -arcSense as 1 | -1,
        swingAngleRad
      );
      lines.push(...oppositeArcLines);
    }

    const params: DoorSwingParameters = {
      width,
      swingDirection: hingeSide === 'left' ? 1 : -1,
      swingAngle: swingAngleRad,
      hingePoint,
      isDouble: false,
    };

    return {
      symbol: {
        type: 'door-swing',
        position: center,
        rotation: Math.atan2(wallDir.y, wallDir.x),
        scale: 1,
        parameters: params,
      },
      lines,
      arcPath: arcSvgPath(
        hingePoint,
        width,
        swingDir,
        arcSense,
        swingAngleRad
      ),
    };
  }

  /**
   * Generate double door symbol (two leaves meeting in middle)
   */
  private generateDoubleDoor(
    center: Point2D,
    width: number,
    wallDir: Point2D,
    swingDir: Point2D
  ): DoorSymbolResult {
    const lines: Line2D[] = [];
    const halfWidth = width / 2;
    const leafWidth = halfWidth;

    // Left hinge point
    const leftHinge: Point2D = {
      x: center.x - wallDir.x * halfWidth,
      y: center.y - wallDir.y * halfWidth,
    };

    // Right hinge point
    const rightHinge: Point2D = {
      x: center.x + wallDir.x * halfWidth,
      y: center.y + wallDir.y * halfWidth,
    };

    const swingAngleRad = (this.config.swingAngle * Math.PI) / 180;

    // Left door leaf and arc
    if (this.config.showLeaf) {
      lines.push({
        start: leftHinge,
        end: {
          x: leftHinge.x + swingDir.x * leafWidth,
          y: leftHinge.y + swingDir.y * leafWidth,
        },
      });
    }
    const hand = handedness(wallDir, swingDir);
    lines.push(...generateArc(this.config.arcSegments, leftHinge, leafWidth, swingDir, hand, swingAngleRad));

    // Right door leaf and arc
    if (this.config.showLeaf) {
      lines.push({
        start: rightHinge,
        end: {
          x: rightHinge.x + swingDir.x * leafWidth,
          y: rightHinge.y + swingDir.y * leafWidth,
        },
      });
    }
    lines.push(...generateArc(this.config.arcSegments, rightHinge, leafWidth, swingDir, -hand as 1 | -1, swingAngleRad));

    const params: DoorSwingParameters = {
      width,
      swingDirection: 1,
      swingAngle: swingAngleRad,
      hingePoint: center,
      isDouble: true,
    };

    return {
      symbol: {
        type: 'door-swing',
        position: center,
        rotation: Math.atan2(wallDir.y, wallDir.x),
        scale: 1,
        parameters: params,
      },
      lines,
    };
  }

  /**
   * Generate sliding door symbol: the leaf across the opening and, beside it on the
   * swing (+Y) side, an arrow toward the side it slides to. `LEFT` is local -X, the
   * same viewing convention as the swing doors.
   */
  private generateSlidingDoor(
    center: Point2D,
    width: number,
    wallDir: Point2D,
    swingDir: Point2D,
    slideDirection: 'left' | 'right'
  ): DoorSymbolResult {
    const halfWidth = width / 2;
    const lines: Line2D[] = [
      {
        start: { x: center.x - wallDir.x * halfWidth, y: center.y - wallDir.y * halfWidth },
        end: { x: center.x + wallDir.x * halfWidth, y: center.y + wallDir.y * halfWidth },
      },
    ];

    const arrowDir = slideDirection === 'left' ? -1 : 1;
    lines.push(...this.slideArrow(center, width, wallDir, swingDir, arrowDir, width * 0.3));

    const params: SlidingDoorParameters = {
      width,
      slideDirection: arrowDir as 1 | -1,
      panelCount: 1,
    };

    return {
      symbol: {
        type: 'door-sliding',
        position: center,
        rotation: Math.atan2(wallDir.y, wallDir.x),
        scale: 1,
        parameters: params,
      },
      lines,
    };
  }

  /**
   * An arrow (shaft and two head strokes) centred on `center` along `wallDir`, set off the
   * opening axis toward `swingDir` so it does not lie on the leaf line, pointing along
   * `wallDir * dir`.
   */
  private slideArrow(
    center: Point2D,
    width: number,
    wallDir: Point2D,
    swingDir: Point2D,
    dir: 1 | -1,
    length: number
  ): Line2D[] {
    const off = width * 0.12;
    const head = Math.min(length * 0.3, width * 0.08);
    const at = (s: number, t: number): Point2D => ({
      x: center.x + wallDir.x * s + swingDir.x * t,
      y: center.y + wallDir.y * s + swingDir.y * t,
    });
    const tail = at(-dir * length * 0.5, off);
    const tip = at(dir * length * 0.5, off);
    return [
      { start: tail, end: tip },
      { start: tip, end: at(dir * length * 0.5 - dir * head, off + head) },
      { start: tip, end: at(dir * length * 0.5 - dir * head, off - head) },
    ];
  }

  /**
   * Generate double sliding door symbol
   */
  private generateDoubleSlidingDoor(
    center: Point2D,
    width: number,
    wallDir: Point2D,
    swingDir: Point2D
  ): DoorSymbolResult {
    const lines: Line2D[] = [];
    const quarterWidth = width / 4;

    // Two panel lines, each sliding away from the middle ("one is sliding to the left the
    // other is sliding to the right").
    const leftPanel: Line2D = {
      start: {
        x: center.x - wallDir.x * quarterWidth * 2,
        y: center.y - wallDir.y * quarterWidth * 2,
      },
      end: center,
    };
    const rightPanel: Line2D = {
      start: center,
      end: {
        x: center.x + wallDir.x * quarterWidth * 2,
        y: center.y + wallDir.y * quarterWidth * 2,
      },
    };
    lines.push(leftPanel, rightPanel);

    for (const dir of [-1, 1] as const) {
      const panelCenter: Point2D = {
        x: center.x + wallDir.x * quarterWidth * dir,
        y: center.y + wallDir.y * quarterWidth * dir,
      };
      lines.push(...this.slideArrow(panelCenter, width, wallDir, swingDir, dir, width * 0.2));
    }

    const params: SlidingDoorParameters = {
      width,
      slideDirection: 1,
      panelCount: 2,
    };

    return {
      symbol: {
        type: 'door-sliding',
        position: center,
        rotation: Math.atan2(wallDir.y, wallDir.x),
        scale: 1,
        parameters: params,
      },
      lines,
    };
  }

  /**
   * Generate folding door symbol
   */
  private generateFoldingDoor(
    center: Point2D,
    width: number,
    wallDir: Point2D,
    swingDir: Point2D,
    foldDirection: 'left' | 'right'
  ): DoorSymbolResult {
    const lines: Line2D[] = [];
    const halfWidth = width / 2;

    // Accordion-style zigzag: one connected polyline from the hinge side across the
    // opening, its vertices alternating to either side of the opening axis (local +Y).
    const sign = foldDirection === 'left' ? -1 : 1;
    const panelCount = 3;
    const panelWidth = width / panelCount;
    const foldDepth = panelWidth * 0.3;
    const vertex = (i: number): Point2D => {
      const s = -sign * (-halfWidth + panelWidth * i);
      const t = i === 0 || i === panelCount ? 0 : i % 2 === 1 ? foldDepth : -foldDepth;
      return {
        x: center.x + wallDir.x * s + swingDir.x * t,
        y: center.y + wallDir.y * s + swingDir.y * t,
      };
    };

    for (let i = 0; i < panelCount; i++) {
      lines.push({ start: vertex(i), end: vertex(i + 1) });
    }

    return {
      symbol: {
        type: 'door-folding',
        position: center,
        rotation: Math.atan2(wallDir.y, wallDir.x),
        scale: 1,
        parameters: { width, slideDirection: foldDirection === 'left' ? -1 : 1, panelCount },
      },
      lines,
    };
  }

  /**
   * Generate revolving door symbol
   */
  private generateRevolvingDoor(
    center: Point2D,
    width: number
  ): DoorSymbolResult {
    const lines: Line2D[] = [];
    const radius = width / 2;

    // Draw circle (as line segments)
    const circleSegments = 24;
    for (let i = 0; i < circleSegments; i++) {
      const angle1 = (i / circleSegments) * Math.PI * 2;
      const angle2 = ((i + 1) / circleSegments) * Math.PI * 2;
      lines.push({
        start: {
          x: center.x + Math.cos(angle1) * radius,
          y: center.y + Math.sin(angle1) * radius,
        },
        end: {
          x: center.x + Math.cos(angle2) * radius,
          y: center.y + Math.sin(angle2) * radius,
        },
      });
    }

    // Draw 4 door leaves (cross pattern)
    for (let i = 0; i < 4; i++) {
      const angle = (i / 4) * Math.PI * 2;
      lines.push({
        start: center,
        end: {
          x: center.x + Math.cos(angle) * radius,
          y: center.y + Math.sin(angle) * radius,
        },
      });
    }

    return {
      symbol: {
        type: 'door-revolving',
        position: center,
        rotation: 0,
        scale: 1,
        parameters: { width, swingDirection: 1, swingAngle: Math.PI / 2, hingePoint: center, isDouble: false },
      },
      lines,
    };
  }

  private getPerpendicularDirection(dir: Point2D): Point2D {
    return { x: -dir.y, y: dir.x };
  }
}
