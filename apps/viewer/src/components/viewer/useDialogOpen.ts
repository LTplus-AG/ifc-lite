/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useState } from 'react';

/** Given by whoever opens a dialog from elsewhere, such as a menu; the dialog then draws no button of its own. */
export interface DialogControl {
  open: boolean;
  setOpen: (open: boolean) => void;
  /** Gives the focus back to whatever opened the dialog. */
  onCloseAutoFocus?: (event: Event) => void;
}

/** The open state of a dialog: its own, or that of its `control`. */
export function useDialogOpen(control: DialogControl | undefined): DialogControl {
  const [open, setOpen] = useState(false);
  return control ?? { open, setOpen };
}
