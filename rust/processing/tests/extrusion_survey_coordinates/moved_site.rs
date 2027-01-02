// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;

/// Sites that are moved while the solids on them hold survey coordinates of
/// their own: only a height, a height and a turn, a shift in plan as well.
const SITES: [([f64; 3], f64); 3] =
    [([0.0, 0.0, 400.0], 0.0), ([0.0, 0.0, 400.0], 0.5), ([120.0, -80.0, 400.0], 0.5)];

/// The native pipeline takes a moved site as the frame of the model, which
/// leaves such a solid as far from the origin of that frame as it was.
#[test]
fn a_survey_wall_on_a_moved_site_keeps_its_size() {
    let mut cases = Cases::default();
    let (thick, thin) = (rect(0.0, 0.0, 5.0, 0.3), rect(0.0, 0.0, 5.0, 0.2));
    let walls = [("Swiss grid", &thick, SWISS, 4.5), ("UTM, 0.3 m", &thick, UTM, 4.5), ("UTM, 0.2 m", &thin, UTM, 3.0),
        ("20 km", &thick, NEARER[0], 4.5), ("100 km", &thick, NEARER[1], 4.5)];
    for (site, angle) in SITES {
        for (grid, ring, at, volume) in walls {
            let drawn = moved(ring, at);
            let world = turned(&drawn, angle);
            let lowest = [site[0], site[1], site[2] + at[2]];
            let name = format!("{grid}, site at {site:?} turned by {angle}");
            let text = model(20, &extrusion(20, ring, at, 3.0, 1.0), 1.0);
            cases.wall(&format!("{name}, by Position"), &on_site(&text, site, angle), &world, lowest, volume);
            let text = model(20, &extrusion(20, &drawn, [0.0, 0.0, at[2]], 3.0, 1.0), 1.0);
            cases.wall(&format!("{name}, by profile"), &on_site(&text, site, angle), &world, lowest, volume);
        }
    }
    cases.finish();
}

#[test]
fn a_window_in_a_survey_wall_on_a_moved_site_is_cut_where_it_is_drawn() {
    let mut cases = Cases::default();
    // The 0.2 m wall in UTM has no thickness on the f32 grid there.
    for (grid, thick, at) in [("Swiss grid", 0.3, SWISS), ("UTM", 0.3, UTM), ("UTM", 0.2, UTM)] {
        let ring = rect(0.0, 0.0, 5.0, thick);
        for (site, angle) in SITES {
            let text = model(20, &(extrusion(20, &ring, at, 3.0, 1.0) + &window(EXTRA, true, at)), 1.0);
            let text = on_site(&text, site, angle);
            let name = format!("{grid}, {thick} m, site at {site:?} turned by {angle}");
            let lowest = [site[0], site[1], site[2] + at[2]];
            let world = turned(&moved(&ring, at), angle);
            cases.wall_within(CUT_TOLERANCE, &name, &text, &world, lowest, thick * (5.0 * 3.0 - 1.0));
            cases.window_corners(&name, &text, thick, |p| {
                let [x, y] = turned(&[[at[0] + p[0], at[1] + p[1]]], angle)[0];
                [site[0] + x, site[1] + y, lowest[2] + p[2]]
            });
        }
    }
    cases.finish();
}

#[test]
fn other_survey_solids_on_a_moved_site_keep_their_size() {
    let mut cases = Cases::default();
    let (ring, end) = (rect(0.0, 0.0, 5.0, 0.3), rect(0.0, 0.0, 5.0, 0.1));
    for (grid, at) in [("Swiss grid", SWISS), ("UTM", UTM)] {
        for (site, angle) in SITES {
            let world = turned(&moved(&ring, at), angle);
            let lowest = [site[0], site[1], site[2] + at[2]];
            let mut solid = |kind: &str, item: u32, records: String, volume: f64| {
                let name = format!("{grid}, {kind}, site at {site:?} turned by {angle}");
                cases.wall(&name, &on_site(&model(item, &records, 1.0), site, angle), &world, lowest, volume);
            };
            let position = placement(21, at, 1.0);
            solid("block", 20, format!("#20=IFCBLOCK(#21,5.,0.3,3.);\n{position}"), 4.5);
            let tapered = format!("#20=IFCEXTRUDEDAREASOLIDTAPERED(#23,#21,#7,3.,#{EXTRA});\n{position}")
                + &profile(23, &ring, 1.0)
                + &profile(EXTRA, &end, 1.0);
            solid("tapered", 20, tapered, 3.0);
            // The whole wall, minus a block 1 m wide and high through it.
            let block = extrusion(600, &rect(2.0, -1.0, 1.0, 2.0), [at[0], at[1], at[2] + 1.0], 1.0, 1.0);
            let holed = format!("#{EXTRA}=IFCBOOLEANRESULT(.DIFFERENCE.,#20,#600);\n")
                + &extrusion(20, &ring, at, 3.0, 1.0)
                + &block;
            solid("boolean", EXTRA, holed, 4.2);
        }
    }
    cases.finish();
}

/// Items that list their vertices are read by the same rule.
#[test]
fn listed_survey_bodies_on_a_moved_site_keep_their_size() {
    let mut cases = Cases::default();
    for (grid, thick, at) in [("Swiss grid", 0.3, SWISS), ("UTM", 0.3, UTM), ("UTM", 0.2, UTM), ("20 km", 0.3, NEARER[0])] {
        let ring = rect(0.0, 0.0, 5.0, thick);
        for (site, angle) in SITES {
            let world = turned(&moved(&ring, at), angle);
            let lowest = [site[0], site[1], site[2] + at[2]];
            for (kind, records) in [("face set", face_set(20, &ring, at, 3.0)), ("brep", brep(20, &ring, at, 3.0))] {
                let name = format!("{grid}, {thick} m, {kind}, site at {site:?} turned by {angle}");
                cases.wall(&name, &on_site(&model(20, &records, 1.0), site, angle), &world, lowest, 15.0 * thick);
            }
        }
    }
    cases.finish();
}
