// SPDX-License-Identifier: MPL-2.0
//! Preserve each split-wall recess and ratchet #11604’s torn-host count.

mod voids_common;
// This target uses the finish-wall constructor from the shared fixture module.
#[allow(dead_code)]
#[path = "voids_common/split_wall.rs"]
mod split_wall;
#[path = "split_wall_recess/fixtures/host.rs"]
mod host;
use host::{finish_wall_volume, fixture_host};
use split_wall::Recess;

#[path = "split_wall_recess/fixtures/cases.rs"]
mod cases;

use ifc_lite_geometry::kernel::mesh_volume::mesh_volume;
use ifc_lite_geometry::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use ifc_lite_geometry::Mesh;
use std::collections::BTreeMap;
use std::process::Command;

#[derive(Debug)]
struct Cut {
    error_litres: f64,
    // Exact unmatched, exact overused, millimetre unmatched, millimetre overused.
    edges: [usize; 4],
}

impl Cut {
    fn measure(mesh: &Mesh, expected: f64) -> Self {
        let exact = EdgeLedger::build(mesh, VertexKey::BitsZeroFolded, Degenerate::SkipTriangle);
        let mm = EdgeLedger::build(mesh, VertexKey::GridMul(1.0e3), Degenerate::SkipTriangle);
        Self {
            error_litres: (mesh_volume(mesh) - expected) * 1000.0,
            edges: [
                exact.unbalanced().count(),
                exact.multiplicity_defects().over_used,
                mm.unbalanced().count(),
                mm.multiplicity_defects().over_used,
            ],
        }
    }
}

impl Cut {
    fn baseline(fields: &[&str]) -> Self {
        assert_eq!(fields.len(), 5);
        Self {
            error_litres: fields[0].parse().unwrap(),
            edges: std::array::from_fn(|i| fields[i + 1].parse().unwrap()),
        }
    }

    fn preserves(&self, base: &Self) -> bool {
        // One microlitre of slack for floating-point volume summation.
        self.error_litres.abs() <= base.error_litres.abs() + 1e-6
            && self
                .edges
                .iter()
                .zip(base.edges)
                .all(|(now, old)| *now <= old)
    }
}

fn merge_base(route: &str) -> BTreeMap<&'static str, Cut> {
    let mut baselines = BTreeMap::new();
    for line in include_str!("split_wall_recess/merge_base.tsv")
        .lines()
        .filter(|line| !line.starts_with('#'))
    {
        let fields: Vec<_> = line.split_whitespace().collect();
        if fields[0] != route {
            continue;
        }
        assert!(matches!(fields.len(), 7 | 12));
        let start = if fields.len() == 12 && cfg!(feature = "csg_manifold_gate") {
            7
        } else {
            2
        };
        assert!(baselines
            .insert(fields[1], Cut::baseline(&fields[start..start + 5]))
            .is_none());
    }
    baselines
}

// The production switches are cached on first use. Run each route in a fresh
// process so another test, or the caller's environment, cannot select it.
fn both_routes(test: &str, check: impl FnOnce(&str)) {
    const ROUTE: &str = "IFC_LITE_TEST_TILTED_ROUTE_11423";
    if let Ok(route) = std::env::var(ROUTE) {
        assert!(matches!(route.as_str(), "default" | "exact"));
        check(&route);
        return;
    }

    let mut failures = Vec::new();
    for route in ["default", "exact"] {
        let mut cmd = Command::new(std::env::current_exe().unwrap());
        cmd.args(["--exact", test, "--include-ignored", "--nocapture"])
            .env(ROUTE, route);
        for switch in [
            "IFC_LITE_PRISM_CUT",
            "IFC_LITE_VOID_2D",
            "IFC_LITE_RECT_FAST",
        ] {
            if route == "exact" {
                cmd.env(switch, "0");
            } else {
                cmd.env_remove(switch);
            }
        }
        let output = cmd.output().unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout);
        if !output.status.success() || !stdout.contains("1 passed; 0 failed") {
            failures.push(format!(
                "{route}\n{stdout}\n{}",
                String::from_utf8_lossy(&output.stderr)
            ));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn each_host_preserves_merge_base() {
    both_routes("each_host_preserves_merge_base", |route| {
        let mut base = merge_base(route);
        let mut torn = Vec::new();
        let mut turned_hosts = 0;
        let mut failures = Vec::new();
        cases::each(|id, content, expected, limit, aligned| {
            let prior = base
                .remove(id.as_str())
                .expect("missing merge-base measurement");
            let (mesh, _) = fixture_host(&content, false);
            let now = Cut::measure(&mesh, expected);
            // Pin each repaired witness at stored precision as well as at 1 mm.
            if route == "default" && id.starts_with("wall/") && prior.edges[2] > 0 {
                assert_eq!([now.edges[0], now.edges[2]], [0, 0], "{id}: {now:?}");
            }
            if route == "default" && matches!(id.as_str(),
                "wall/0.5/-0.1/FromInterface" | "wall/0.17/0.1/FromInterface") {
                assert_eq!(now.edges, [0; 4], "{id}: {now:?}");
            }
            if id.starts_with("wall/") {
                turned_hosts += 1;
                if now.edges[2] > 0 {
                    torn.push(id.clone());
                }
            }
            if !now.preserves(&prior)
                || (aligned
                    && (now.error_litres.abs() > limit || now.edges[0] != 0 || now.edges[2] != 0))
            {
                failures.push(format!("{id}: {now:?}, merge base {prior:?}"));
            }
        });
        // #11604 counts directed edge imbalances at 1 mm on the 90 turned hosts.
        let ceiling = match (route, cfg!(feature = "csg_manifold_gate")) {
            ("default", _) => 0,
            ("exact", true) => 46,
            _ => 13,
        };
        eprintln!("{route}: {} torn of {turned_hosts}", torn.len());
        assert_eq!(turned_hosts, 90);
        assert!(torn.len() <= ceiling, "{route}: {} torn, ceiling {ceiling}: {torn:?}", torn.len());
        assert!(
            base.is_empty(),
            "unused merge-base cases: {:?}",
            base.keys()
        );
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    });
}

/// Desired result for independently tilted cutters. Run the command in README.md
/// to see every open host or out-of-tolerance volume, including the review witness.
#[test]
#[ignore = "Independent cutter tilt is tracked by #11604"]
fn independently_tilted_authored_cut_11604() {
    both_routes("independently_tilted_authored_cut_11604", |route| {
        let mut failures = Vec::new();
        cases::each(|id, content, expected, limit, aligned| {
            if aligned {
                return;
            }
            let (mesh, _) = fixture_host(&content, false);
            let now = Cut::measure(&mesh, expected);
            if !(now.error_litres.abs() <= limit) || now.edges[0] != 0 || now.edges[2] != 0 {
                failures.push(format!(
                    "{route} {id}: {:+.6} L (allowed ±{limit}), unmatched {} exact / {} at 1 mm",
                    now.error_litres, now.edges[0], now.edges[2]
                ));
            }
        });
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    });
}

#[test]
#[ignore]
fn r1_probe() {
    cases::each(|id, content, expected, _, _| {
        let (mesh, _) = fixture_host(&content, false);
        let now = Cut::measure(&mesh, expected);
        println!("R1 {id} {:.4} {} {} {}", now.error_litres, now.edges[0], now.edges[2], now.edges[3]);
    });
}

/// #14853: a recess turned against its wall by less than 1° removes its own
/// volume, not that of its bounds along the axes, and leaves the wall closed.
#[test]
fn a_slightly_turned_recess_removes_its_own_volume_14853() {
    both_routes("a_slightly_turned_recess_removes_its_own_volume_14853", |route| {
        let mut failures = Vec::new();
        let mut total = 0;
        cases::each(|id, content, expected, _, aligned| {
            // The three-opening walls belong to #11604.
            if aligned || id.starts_with("mixed/") {
                return;
            }
            total += 1;
            let (mesh, _) = fixture_host(&content, false);
            let now = Cut::measure(&mesh, expected);
            // 50 um over the 1 m2 floor: what rounding to the grid can move it.
            if !(now.error_litres.abs() <= 0.05) || now.edges[0] != 0 || now.edges[2] != 0 {
                failures.push(format!(
                    "{route} {id}: {:+.3} l, unmatched {} exact / {} at 1 mm",
                    now.error_litres, now.edges[0], now.edges[2]
                ));
            }
        });
        eprintln!("[#14853] {route}: {} of {total} wrong", failures.len());
        assert!(failures.is_empty(), "{} of {total}:\n{}", failures.len(), failures.join("\n"));
    });
}
