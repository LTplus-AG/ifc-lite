// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The native warning describes what happened to the mesh. Open-topology
//! findings (#4067) and suspect opening volumes (#14997) can both leave a
//! cut in place. Use the aggregated labels because several diagnostics
//! share the free-form KernelError variant.

pub(super) fn warning(dropped: usize, open: usize, suspect: usize) -> &'static str {
    if suspect == 0 {
        return csg_summary_message(dropped, open);
    }
    match (dropped > 0, open > 0) {
        (false, false) => "CSG diagnostics during geometry extraction (opening cuts kept with suspect volume)",
        (false, true) => "CSG diagnostics during geometry extraction (opening cuts kept with suspect volume and open-topology findings on accepted results)",
        (true, false) => "CSG diagnostics during geometry extraction (some cuts dropped, other opening cuts kept with suspect volume)",
        (true, true) => "CSG diagnostics during geometry extraction (some cuts dropped, opening cuts kept with suspect volume and open-topology findings on accepted results)",
    }
}

/// Preserve the existing text when there are no suspect opening volumes.
pub(super) fn csg_summary_message(dropped: usize, open_topology_accepted: usize) -> &'static str {
    if dropped == 0 && open_topology_accepted > 0 {
        "CSG diagnostics during geometry extraction (accepted result(s) recorded an open-topology audit finding; mesh unchanged, non-gating)"
    } else if open_topology_accepted == 0 {
        "CSG failures during geometry extraction (cut dropped, host kept uncut)"
    } else {
        "CSG diagnostics during geometry extraction (mix of cuts dropped with host kept uncut, and accepted results that recorded an open-topology audit finding with mesh unchanged)"
    }
}
