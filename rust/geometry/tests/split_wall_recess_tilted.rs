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
use ifc_lite_geometry::mesh_check::{Degenerate, EdgeLedger, Key3, VertexKey};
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

/// OPS + ASTRA 1 scoped #14571 exception: on forced-exact without
/// `csg_manifold_gate`, removing the 1 mm finish skin on these three straight
/// `ToInterfaceAtTop` walls leaves two touching closed solids whose outer
/// perimeter at the core/finish interface (`y = 2.474`, snapped to `1/65536`)
/// shares the exact five `(2f, 2r)` seam edges already present on `default` and
/// on `exact wall/0/0/ToInterfaceAtTop`. Pin those exact five segments and
/// `(2f, 2r)` counts on both exact and 1 mm keys instead of loosening
/// `merge_base.tsv`.
fn is_exact_interface_perimeter_exception(route: &str, id: &str) -> bool {
    !cfg!(feature = "csg_manifold_gate")
        && route == "exact"
        && matches!(
            id,
            "straight/0.0005/4/ToInterfaceAtTop"
                | "straight/0.001/4/ToInterfaceAtTop"
                | "straight/0.002/4/ToInterfaceAtTop"
        )
}

fn has_exact_five_interface_perimeter_seam_edges(mesh: &Mesh) -> bool {
    // 2.274 + 0.2 = 2.474 snapped onto the kernel's 1/65536 grid (162136/65536).
    let y = (162_136.0_f64 / 65_536.0) as f32;
    let expected_segments: [([f32; 3], [f32; 3]); 5] = [
        ([3.0, y, 0.5], [3.0, y, 3.5]),
        ([3.0, y, 0.5], [7.0, y, 0.5]),
        ([3.0, y, 3.5], [4.0, y, 3.5]),
        ([5.0, y, 3.5], [7.0, y, 3.5]),
        ([7.0, y, 0.5], [7.0, y, 3.5]),
    ];
    for key_mode in [VertexKey::BitsZeroFolded, VertexKey::GridMul(1.0e3)] {
        let mut expected: BTreeMap<(Key3, Key3), (u32, u32)> = BTreeMap::new();
        for (a, b) in expected_segments {
            let (ka, kb) = (key_mode.point(a).unwrap(), key_mode.point(b).unwrap());
            let edge = if ka < kb { (ka, kb) } else { (kb, ka) };
            expected.insert(edge, (2, 2));
        }
        let mut uses: BTreeMap<(Key3, Key3), (u32, u32)> = BTreeMap::new();
        for tri in mesh.indices.chunks_exact(3) {
            let ks = [tri[0], tri[1], tri[2]].map(|idx| {
                let i = idx as usize * 3;
                key_mode
                    .point([mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]])
                    .unwrap()
            });
            if ks[0] == ks[1] || ks[1] == ks[2] || ks[2] == ks[0] {
                continue;
            }
            for (a, b) in [(ks[0], ks[1]), (ks[1], ks[2]), (ks[2], ks[0])] {
                if a < b {
                    uses.entry((a, b)).or_insert((0, 0)).0 += 1;
                } else {
                    uses.entry((b, a)).or_insert((0, 0)).1 += 1;
                }
            }
        }
        let overused: BTreeMap<_, _> = uses
            .into_iter()
            .filter(|(_, (f, r))| f + r > 2)
            .collect();
        if overused != expected {
            return false;
        }
    }
    true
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
            let preserved = if is_exact_interface_perimeter_exception(route, &id) {
                now.error_litres.abs() <= prior.error_litres.abs() + 1e-6
                    && now.edges == [0, 5, 0, 5]
                    && has_exact_five_interface_perimeter_seam_edges(&mesh)
            } else {
                now.preserves(&prior)
            };
            if !preserved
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
