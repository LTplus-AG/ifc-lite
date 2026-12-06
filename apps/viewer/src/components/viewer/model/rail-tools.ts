/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The Model tool rail's rows (charter #6232, M2 §1.3). One row per tool;
 * `ModelToolRail` renders them in table order with a divider between
 * groups, and each row's key is a `KEY_COMMANDS` row so the tooltip, the
 * shortcuts dialog and the palette name the same key. A tool whose command
 * does not exist yet has no row: each command's PR adds its own.
 */

import '@/i18n/catalogues/hosted-place.register';
import '@/i18n/catalogues/stair-railing.register';
import type { ComponentType } from 'react';
import { AlignHorizontalJustifyStart, ArrowRightToLine, ArrowUpFromLine, CopyPlus, LogOut, MousePointer2, Move, RotateCw, ScissorsLineDashed, Slice } from 'lucide-react';
import { BeamIcon, ColumnIcon, CurtainWallIcon, DoorIcon, GridIcon, OpeningIcon, RoofIcon, RoomIcon, SlabIcon, WallIcon, WindowIcon } from './model-icons';
import { RailingIcon, StairIcon } from './stair-railing-icons';
import type { TranslationKey } from '@/i18n';
import type { KeyCommandId } from '@/lib/commands/keyboard-commands';
import { launchModelCommand, launchSlabTool } from '@/lib/commands/modeling/keys-workspace';
import { useViewerStore, type ViewerState } from '@/store';
import { leaveModelWorkspace } from './leave-model-workspace';

type RailGroup = 'select' | 'build' | 'host' | 'edit' | 'circulation';

export interface RailTool {
  /** The command id it starts, or what it does (`select`, `roof`: one class of `slab.place`). Also its tour anchor. */
  readonly id: string;
  readonly group: RailGroup;
  readonly labelKey: TranslationKey;
  readonly Icon: ComponentType<{ className?: string }>;
  readonly shortcut: KeyCommandId;
  /** Draws on the session's workplane, so it is disabled while there is none. */
  readonly drawsOnWorkplane: boolean;
  isActive(s: ViewerState): boolean;
  /** Why the tool cannot start right now, beyond the workplane (null: it can). */
  blockedKey?(s: ViewerState): TranslationKey | null;
  run(): void;
}

const commandActive = (id: string) => (s: ViewerState) => s.session?.activeCommandId === id;
const drawingSlab = commandActive('slab.place');

export const RAIL_TOOLS: readonly RailTool[] = [
  {
    id: 'select', group: 'select', labelKey: 'modelWorkspace.tool.select', Icon: MousePointer2,
    shortcut: 'tool.select', drawsOnWorkplane: false,
    isActive: (s) => s.activeTool === 'select',
    run: () => useViewerStore.getState().setActiveTool('select'),
  },
  {
    id: 'wall.place', group: 'build', labelKey: 'modelWorkspace.tool.wall', Icon: WallIcon,
    shortcut: 'model.wall', drawsOnWorkplane: true,
    isActive: commandActive('wall.place'),
    run: () => { launchModelCommand('wall.place'); },
  },
  {
    id: 'slab.place', group: 'build', labelKey: 'modelWorkspace.tool.slab', Icon: SlabIcon,
    shortcut: 'model.slab', drawsOnWorkplane: true,
    isActive: (s) => drawingSlab(s) && s.authoringDefaults.slabClass !== 'roof',
    run: () => { launchSlabTool('slab'); },
  },
  {
    id: 'roof', group: 'build', labelKey: 'modelWorkspace.tool.roof', Icon: RoofIcon,
    shortcut: 'model.roof', drawsOnWorkplane: true,
    isActive: (s) => drawingSlab(s) && s.authoringDefaults.slabClass === 'roof',
    run: () => { launchSlabTool('roof'); },
  },
  {
    id: 'column.place', group: 'build', labelKey: 'modelWorkspace.tool.column', Icon: ColumnIcon,
    shortcut: 'model.column', drawsOnWorkplane: true,
    isActive: commandActive('column.place'),
    run: () => { launchModelCommand('column.place'); },
  },
  {
    id: 'beam.place', group: 'build', labelKey: 'modelWorkspace.tool.beam', Icon: BeamIcon,
    shortcut: 'model.beam', drawsOnWorkplane: true,
    isActive: commandActive('beam.place'),
    run: () => { launchModelCommand('beam.place'); },
  },
  {
    id: 'room.place', group: 'build', labelKey: 'roomTool.label', Icon: RoomIcon,
    shortcut: 'model.room', drawsOnWorkplane: true,
    isActive: commandActive('room.place'),
    run: () => { launchModelCommand('room.place'); },
  },
  {
    id: 'curtainwall.place', group: 'build', labelKey: 'curtainWall.label', Icon: CurtainWallIcon,
    shortcut: 'model.curtainWall', drawsOnWorkplane: true,
    isActive: commandActive('curtainwall.place'),
    run: () => { launchModelCommand('curtainwall.place'); },
  },
  {
    id: 'grid.place', group: 'build', labelKey: 'grid.label', Icon: GridIcon,
    shortcut: 'model.grid', drawsOnWorkplane: true,
    isActive: commandActive('grid.place'),
    run: () => { launchModelCommand('grid.place'); },
  },
  {
    id: 'opening.place', group: 'host', labelKey: 'hostedPlace.tool.opening', Icon: OpeningIcon,
    shortcut: 'model.opening', drawsOnWorkplane: true,
    isActive: commandActive('opening.place'),
    run: () => { launchModelCommand('opening.place'); },
  },
  {
    id: 'door.place', group: 'host', labelKey: 'hostedPlace.tool.door', Icon: DoorIcon,
    shortcut: 'model.door', drawsOnWorkplane: true,
    isActive: commandActive('door.place'),
    run: () => { launchModelCommand('door.place'); },
  },
  {
    id: 'window.place', group: 'host', labelKey: 'hostedPlace.tool.window', Icon: WindowIcon,
    shortcut: 'model.window', drawsOnWorkplane: true,
    isActive: commandActive('window.place'),
    run: () => { launchModelCommand('window.place'); },
  },
  {
    id: 'element.split', group: 'edit', labelKey: 'modelWorkspace.tool.split', Icon: Slice,
    shortcut: 'tool.split', drawsOnWorkplane: false,
    isActive: commandActive('element.split'),
    blockedKey: (s) => (s.selectedEntityId === null ? 'modelWorkspace.blocked.split' : null),
    run: () => { launchModelCommand('element.split', { drawsOnWorkplane: false }); },
  },
  {
    id: 'element.array', group: 'edit', labelKey: 'copyArray.tool.array', Icon: CopyPlus,
    shortcut: 'model.array', drawsOnWorkplane: true,
    isActive: commandActive('element.array'),
    blockedKey: (s) => (s.selectedEntityId === null && s.selectedEntityIds.size === 0 ? 'copyArray.blocked.array' : null),
    run: () => { launchModelCommand('element.array'); },
  },
  {
    id: 'element.move', group: 'edit', labelKey: 'moveRotate.tool.move', Icon: Move,
    shortcut: 'model.move', drawsOnWorkplane: true,
    isActive: commandActive('element.move'),
    blockedKey: (s) => (s.selectedEntityId === null ? 'moveRotate.noSelection' : null),
    run: () => { launchModelCommand('element.move'); },
  },
  {
    id: 'element.rotate', group: 'edit', labelKey: 'moveRotate.tool.rotate', Icon: RotateCw,
    shortcut: 'model.rotate', drawsOnWorkplane: true,
    isActive: commandActive('element.rotate'),
    blockedKey: (s) => (s.selectedEntityId === null ? 'moveRotate.noSelection' : null),
    run: () => { launchModelCommand('element.rotate'); },
  },
  {
    id: 'element.mirror', group: 'edit', labelKey: 'moveRotate.mirror.label', Icon: AlignHorizontalJustifyStart,
    shortcut: 'model.mirror', drawsOnWorkplane: true,
    isActive: commandActive('element.mirror'),
    blockedKey: (s) => (s.selectedEntityId === null ? 'moveRotate.noSelection' : null),
    run: () => { launchModelCommand('element.mirror'); },
  },
  {
    id: 'element.offset', group: 'edit', labelKey: 'moveRotate.offset.label', Icon: CopyPlus,
    shortcut: 'model.offset', drawsOnWorkplane: true,
    isActive: commandActive('element.offset'),
    blockedKey: (s) => (s.selectedEntityId === null ? 'moveRotate.noSelection' : null),
    run: () => { launchModelCommand('element.offset'); },
  },
  {
    id: 'split.multi', group: 'edit', labelKey: 'multiSplit.tool', Icon: ScissorsLineDashed,
    shortcut: 'model.splitMulti', drawsOnWorkplane: true,
    isActive: commandActive('split.multi'),
    run: () => { launchModelCommand('split.multi'); },
  },
  {
    id: 'stair.place', group: 'circulation', labelKey: 'stairRailing.tool.stair', Icon: StairIcon,
    shortcut: 'model.stair', drawsOnWorkplane: true,
    isActive: commandActive('stair.place'),
    run: () => { launchModelCommand('stair.place'); },
  },
  {
    id: 'railing.place', group: 'circulation', labelKey: 'stairRailing.tool.railing', Icon: RailingIcon,
    shortcut: 'model.railing', drawsOnWorkplane: true,
    isActive: commandActive('railing.place'),
    run: () => { launchModelCommand('railing.place'); },
  },
  {
    id: 'element.pushPull', group: 'edit', labelKey: 'modelWorkspace.tool.pushPull', Icon: ArrowUpFromLine,
    shortcut: 'model.pushPull', drawsOnWorkplane: false,
    isActive: commandActive('element.pushPull'),
    blockedKey: (s) => (s.selectedEntityId === null ? 'modelWorkspace.blocked.pushPull' : null),
    run: () => { launchModelCommand('element.pushPull', { drawsOnWorkplane: false }); },
  },
  {
    id: 'element.align', group: 'edit', labelKey: 'modelWorkspace.tool.align', Icon: AlignHorizontalJustifyStart,
    shortcut: 'model.align', drawsOnWorkplane: true,
    isActive: commandActive('element.align'),
    run: () => { launchModelCommand('element.align'); },
  },
  {
    id: 'element.trimExtend', group: 'edit', labelKey: 'trimExtend.tool', Icon: ArrowRightToLine,
    shortcut: 'model.trimExtend', drawsOnWorkplane: true,
    isActive: commandActive('element.trimExtend'),
    run: () => { launchModelCommand('element.trimExtend'); },
  },
];

/** The rail's footer: leave the workspace (M, like the tab row's Model button). */
export const LEAVE_TOOL = {
  id: 'leave',
  labelKey: 'modelWorkspace.tool.leave',
  Icon: LogOut,
  shortcut: 'edit.toggleEditMode',
  run: leaveModelWorkspace,
} as const satisfies Pick<RailTool, 'id' | 'labelKey' | 'Icon' | 'shortcut' | 'run'>;
