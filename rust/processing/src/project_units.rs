// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The projects a scan passes, and the units of a file whose projects differ in
//! them (#14634). Native and browser scans note projects through here.

use ifc_lite_core::{EntityDecoder, ProjectUnitMap};

/// Note one `IFCPROJECT` of a scan in file order.
pub fn note_project(id: u32, first: &mut Option<u32>, later: &mut Vec<u32>) {
    if first.is_none() {
        *first = Some(id);
    } else {
        later.push(id);
    }
}

/// The units of a file whose projects differ in them (#14634). `None` without
/// any work when the scan noted one project, as in every ordinary file.
/// `decoder` has to see the complete index.
pub fn units_per_project(
    content: &[u8],
    first: Option<u32>,
    later: &[u32],
    decoder: &mut EntityDecoder,
) -> Option<ProjectUnitMap> {
    if later.is_empty() {
        return None;
    }
    let projects: Vec<u32> = first.into_iter().chain(later.iter().copied()).collect();
    ProjectUnitMap::resolve(content, &projects, decoder)
}

/// [`units_per_project`] for a caller without a scan: it finds the projects
/// itself, which reads the whole file once.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub fn units_of_file(content: &[u8], decoder: &mut EntityDecoder) -> Option<ProjectUnitMap> {
    ProjectUnitMap::resolve(content, &ifc_lite_core::find_project_ids(content), decoder)
}
