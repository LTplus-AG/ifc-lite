/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { TranslationValue } from '../types';

/**
 * Command names and keyboard reference labels (#5836, #5858): what each row
 * of `lib/commands/keyboard-commands.ts` does, plus the non-key Copy GlobalId
 * action, category headings, and pointer gestures listed beside the keys.
 * The key glyphs themselves are
 * not strings here: they are formatted from chords per platform.
 */
export const commandsEn = {
  // Categories
  'commands.category.editing': 'Editing',
  'commands.category.tools': 'Tools',
  'commands.category.selection': 'Selection',
  'commands.category.visibility': 'Visibility',
  'commands.category.camera': 'Camera',
  'commands.category.search': 'Search',
  'commands.category.ui': 'UI',
  'commands.category.help': 'Help',

  // Editing
  'commands.edit.undo': 'Undo last model move or active-model authoring change',
  'commands.edit.redo': 'Redo last undone change',
  'commands.edit.toggleEditMode': 'Enter or leave the Model workspace (draw and edit geometry)',
  'commands.edit.rotate': 'Rotate selected entity +15° / −15° about Z (requires edit mode)',
  'commands.edit.duplicate': 'Duplicate the selected entity (+X; add Shift for +Z, Alt for +Y)',
  'commands.edit.copyGlobalId': 'Copy GlobalId',

  // Tools
  'commands.tool.select': 'Select tool',
  'commands.tool.walk': 'Walk mode',
  'commands.tool.measure': 'Measure tool',
  'commands.tool.annotate': 'Annotate tool — drop a pin with a note',
  'commands.tool.section': 'Section tool',
  'commands.tool.split': 'Split the selected entity (press again to leave Split)',
  'commands.walk.move': 'Walk forward / left / back / right (Walk mode, Shift = run, or up while floating)',
  'commands.walk.moveArrows': 'Walk with the arrow keys (Walk mode)',
  'commands.walk.jump': 'Jump, or go up while floating (Walk mode)',
  'commands.walk.crouch': 'Crouch while held, or go down while floating (Walk mode)',
  'commands.walk.toggleCollision': 'Collision and gravity on / off (Walk mode)',
  'commands.section.previousPlane': 'Previous cutting plane (Section tool)',
  'commands.section.nextPlane': 'Next cutting plane (Section tool)',
  'commands.measure.toggleSnap': 'Toggle snapping (Measure tool)',
  'commands.measure.toggleXray': 'Toggle X-ray while picking (Measure tool)',
  'commands.measure.cancel': 'Cancel the measurement in progress (Measure tool)',
  'commands.measure.finish': 'Finish the polyline as open length, or the radius fit (Measure tool)',
  'commands.command.commit': 'Place what the command has drawn so far (Model workspace)',
  'commands.command.cancel': 'Reset the step in progress; press again to leave the command (Model workspace)',
  'commands.command.undoPoint': 'Remove the last placed point (Model workspace)',
  'commands.command.nextField': 'Type the next value: length, angle, … (Model workspace)',
  'commands.command.typeValue': 'Start typing a value into the command bar (Model workspace)',
  'commands.command.toggleSnap': 'Toggle snapping (Model workspace)',
  'commands.command.columnRotate': 'Turn the column 15° (placing a column)',
  'commands.model.wall': 'Draw walls (Model workspace)',
  'commands.model.slab': 'Draw slabs, roofs and plates (Model workspace)',
  'commands.model.roof': 'Draw roofs at the top of the walls (Model workspace)',
  'commands.model.column': 'Place columns (Model workspace)',
  'commands.model.beam': 'Draw beams and members (Model workspace)',
  'commands.model.storeyUp': 'Work on the storey above (Model workspace)',
  'commands.model.storeyDown': 'Work on the storey below (Model workspace)',
  'commands.drawing2d.cancel': 'Cancel the 2D tool and clear its selection (2D drawing)',
  'commands.drawing2d.delete': 'Delete the selected 2D annotation (2D drawing)',
  'commands.drawing2d.orthogonal': 'Hold to keep the 2D measurement horizontal or vertical (2D drawing)',
  'commands.reposition.apply': 'Apply the move (Reposition panel)',
  'commands.reposition.cancel': 'Cancel the move (Reposition panel)',
  'commands.reposition.constrain': 'Constrain the move to the X, Y or Z axis (Reposition panel)',
  'commands.reposition.toggleXray': 'Toggle X-ray while picking (Reposition panel)',
  'commands.reposition.nudge': 'Nudge along the chosen axis (Reposition panel)',
  'commands.schedule.cancelDrag': 'Cancel the bar drag (Schedule)',
  'commands.schedule.undo': 'Undo the last schedule edit (Schedule panel)',
  'commands.schedule.redo': 'Redo the schedule edit (Schedule panel)',
  'commands.script.run': 'Run the script (script editor)',
  'commands.script.save': 'Save the script (script editor)',
  'commands.script.undo': 'Undo in the script editor',
  'commands.script.redo': 'Redo in the script editor',

  // Selection
  'commands.selection.escape': 'Cancel the current step, leave the tool, then clear the selection (keeps visibility)',

  // Visibility
  'commands.visibility.hideSelection': 'Hide selection',
  'commands.visibility.showAll': 'Show all',
  'commands.basket.isolate': 'Isolate current context (set collection)',
  'commands.basket.add': 'Add current context to collection',
  'commands.basket.remove': 'Remove current context from collection',
  'commands.basket.toggleDock': 'Toggle presentation dock',
  'commands.basket.saveView': 'Save collection as presentation view',

  // Camera
  'commands.camera.home': 'Home (isometric camera + fit)',
  'commands.camera.fitAll': 'Fit all (zoom extents)',
  'commands.camera.frameSelection': 'Frame selection',
  'commands.camera.viewTop': 'Top view',
  'commands.camera.viewBottom': 'Bottom view',
  'commands.camera.viewFront': 'Front view',
  'commands.camera.viewBack': 'Back view',
  'commands.camera.viewLeft': 'Left view',
  'commands.camera.viewRight': 'Right view',
  'commands.camera.pan': 'Pan the view',
  'commands.flight.move': 'Fly forward / left / back / right (Shift = 3× faster, Alt = 3× slower)',
  'commands.flight.upDown': 'Fly up / down',

  // Search
  'commands.search.focus': 'Focus the search field',
  'commands.search.openAdvanced': 'Open advanced search',
  'commands.search.openAdvancedFromField': 'Open the query in advanced search (search field)',
  'commands.search.nextMatch': 'Next match (while stepping through matches)',
  'commands.search.previousMatch': 'Previous match (while stepping through matches)',
  'commands.search.exitCycle': 'Stop stepping through matches',

  // UI
  'commands.ui.commandPalette': 'Command palette',
  'commands.ui.openPanel': 'Open a panel from the rail ({sidePanels}; {bottomPanels} open at the bottom)',
  'commands.ui.openPanelSideOnly': 'Open a panel from the rail ({sidePanels})',
  /** One panel in the Alt+digit row: its key's digit and its title. */
  'commands.ui.openPanelEntry': '{digit} {panel}',
  'commands.ui.toggleSidebar': 'Toggle sidebar (expand ⇄ collapse to icons)',
  'commands.ui.closeAllPanels': 'Close all panels (keeps visibility)',
  'commands.ui.closeOverlay': 'Close the open menu or dialog',
  'commands.ui.toggleTheme': 'Toggle theme',
  'commands.chat.focusInput': 'Focus the chat input (AI chat)',
  'commands.chat.close': 'Close chat when the input is empty',

  // Help
  'commands.help.shortcuts': 'Show keyboard shortcuts',

  // Pointer gestures
  'commands.gesture.flightLook.keys': 'Right mouse (hold)',
  'commands.gesture.flightLook': 'Fly: move the mouse to look around; add W/A/S/D and E/Q to move',
  'commands.gesture.flightSpeed.keys': 'Right mouse + wheel',
  'commands.gesture.flightSpeed': 'Change fly speed',
  'commands.gesture.panDrag.keys': 'Middle mouse drag',
  'commands.gesture.panDrag': 'Pan',
  'commands.gesture.fineZoom.keys': '{mod} + wheel',
  'commands.gesture.fineZoom': 'Zoom in finer steps',
} as const satisfies Record<string, TranslationValue>;
