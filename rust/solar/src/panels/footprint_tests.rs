// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::{Bounds, Footprint, Surface, WorkBudget};
use crate::panels::CellValues;

#[test]
fn overlapping_triangulations_cannot_fill_a_hole_by_area() {
    let surface = Surface {
        key: "roof".into(),
        width: 1.0,
        height: 1.0,
        cell_size: None,
        nx: 1.0,
        ny: 1.0,
        // Both diagonals triangulate the same half of the module footprint.
        triangles: vec![
            0.0, 0.0, 1.0, 0.0, 1.0, 0.5, 0.0, 0.0, 1.0, 0.5, 0.0, 0.5, 0.0, 0.0, 1.0, 0.0, 0.0,
            0.5, 1.0, 0.0, 1.0, 0.5, 0.0, 0.5,
        ],
        values: CellValues { ac: None },
    };
    let mut work = WorkBudget(10_000);
    let footprint = Footprint::new(&surface, &mut work).unwrap();
    let module = Bounds {
        left: 0.0,
        bottom: 0.0,
        right: 1.0,
        top: 1.0,
    };
    assert!(!footprint.contains(module, 0.0, &mut work).unwrap());
    let covered = Bounds { top: 0.5, ..module };
    assert!(footprint.contains(covered, 0.0, &mut work).unwrap());
}

#[test]
fn an_overflowing_setback_area_is_not_covered_by_an_empty_face_14190() {
    let surface = Surface {
        key: "roof".into(),
        width: 3e155,
        height: 3e155,
        cell_size: None,
        nx: 1.0,
        ny: 1.0,
        triangles: Vec::new(),
        values: CellValues { ac: None },
    };
    let mut work = WorkBudget(10_000);
    let footprint = Footprint::new(&surface, &mut work).unwrap();
    let module = Bounds {
        left: 1e155,
        bottom: 1e155,
        right: 1e155 + 1e141,
        top: 1e155 + 1e141,
    };
    assert!(module.area().is_finite());
    assert!(!footprint.contains(module, 1e155, &mut work).unwrap());
}
