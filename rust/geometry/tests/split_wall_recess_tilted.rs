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
use ifc_lite_geometry::mesh_check::{signed_volume, Degenerate, EdgeLedger, Key3, VertexKey};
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
            error_litres: match fields[0] {
                "calculated" => LITRES,
                value => value.parse().unwrap(),
            },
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
            .env(ROUTE, route)
            .env("IFC_LITE_CUT_CACHE", "off");
        for switch in [
            "IFC_LITE_PRISM_CUT",
            "IFC_LITE_VOID_2D",
            "IFC_LITE_RECT_FAST",
            "IFC_LITE_RECT_PARAM",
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
        let mut calculated = 0;
        let mut failures = Vec::new();
        cases::each(|id, content, expected, limit, aligned| {
            let prior = base
                .remove(id.as_str())
                .expect("missing merge-base measurement");
            let (mesh, _) = fixture_host(&content, false);
            let now = Cut::measure(&mesh, expected);
            // #14853. On opposite sides of the world-axis threshold the
            // floor must still rise with the authored wall-relative turn.
            if matches!(id.as_str(), "wall/0.17/0.1/FromInterface" | "wall/0.5/0.1/FromInterface"
                | "wall/1/0.1/FromInterface" | "wall/1/0.1/ToInterfaceAtTop") {
                let points = in_wall(&mesh, &content);
                let z = if id.ends_with("AtTop") { 2.413 } else { 1.413 };
                for offset in [0.23, 0.76] {
                    let hits = section_hits(&mesh, &points, 1.0 + offset, z);
                    assert_eq!(hits.len(), 2, "{route} {id}: {hits:?}");
                    let floor = INTERFACE + offset * 0.1_f64.to_radians().tan();
                    assert!((hits[1] - floor).abs() < 2e-5, "{route} {id}: {hits:?}");
                }
            }
            // #14853: the short finish loses a narrow bevel, not its
            // whole end. Probe within the 21 micrometre trim at mid-height.
            if id == "straight/0.1/1/FromInterface" {
                let points = in_wall(&mesh, &content);
                let hits = wall_hits(&mesh, &points, 1.0 - 1e-5);
                let face = INTERFACE + 1e-5 / 0.1_f64.to_radians().tan();
                assert!((hits.last().unwrap() - face).abs() < 0.00025, "{route} {id}: {hits:?}");
            }
            // The rising floor exits the face before the far jamb.
            if id == "straight/0.9/4/ToInterfaceAtTop" {
                let points = in_wall(&mesh, &content);
                for offset in [0.33, 0.91] {
                    let hits = section_hits(&mesh, &points, 1.0 + offset, 2.413);
                    let angle = 0.9_f64.to_radians();
                    let face = OUTER - (OUTER - INTERFACE) / angle.cos() + offset * angle.tan();
                    assert!((hits.last().unwrap() - face.min(OUTER)).abs() < 2e-5, "{route} {id}: {hits:?}");
                }
            }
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
            // A fully paired replacement needs no seam exception.
            let preserved = if is_exact_interface_perimeter_exception(route, &id) && now.edges != [0; 4] {
                now.error_litres.abs() <= prior.error_litres.abs() + 1e-6
                    && now.edges == [0, 5, 0, 5]
                    && has_exact_five_interface_perimeter_seam_edges(&mesh)
            } else {
                now.preserves(&prior)
            };
            let tilted = !aligned && !id.starts_with("mixed/");
            calculated += usize::from(tilted);
            if !preserved
                || (tilted && (now.error_litres.abs() > LITRES || now.edges[0] != 0 || now.edges[2] != 0))
                || (aligned
                    && (now.error_litres.abs() > limit || now.edges[0] != 0 || now.edges[2] != 0))
            {
                failures.push(format!("{id}: {now:?}, merge base {prior:?}"));
            }
        });
        // #11604 counts directed edge imbalances at 1 mm on the 90 turned hosts.
        eprintln!("{route}: {} torn of {turned_hosts}", torn.len());
        assert_eq!(turned_hosts, 90);
        assert_eq!(calculated, 104);
        assert!(torn.is_empty(), "{route}: torn walls: {torn:?}");
        assert!(
            base.is_empty(),
            "unused merge-base cases: {:?}",
            base.keys()
        );
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    });
}

type Point = [f64; 3];
const INTERFACE: f64 = 0.2;
const OUTER: f64 = 0.212;
const LITRES: f64 = 0.15;

/// The numbers of the entity `#id` in `content`, less those of references.
fn numbers(content: &str, id: u32) -> Vec<f64> {
    let start = format!("#{id}=");
    let at = content.find(&start).unwrap_or_else(|| panic!("no #{id}")) + start.len();
    let record = &content[at..at + content[at..].find(';').expect("a closed record")];
    record.split(['(', ')', ',']).filter_map(|word| word.trim().parse().ok()).collect()
}

/// The points of `mesh` in the frame of the wall that `content` places.
fn in_wall(mesh: &Mesh, content: &str) -> Vec<Point> {
    let (origin, along) = (numbers(content, 30), numbers(content, 31));
    mesh.positions
        .chunks_exact(3)
        .map(|p| {
            let [x, y, z]: Point = std::array::from_fn(|k| mesh.origin[k] + f64::from(p[k]) - origin[k]);
            [x * along[0] + y * along[1], y * along[0] - x * along[1], z]
        })
        .collect()
}

/// The faces of `mesh` that reach into the open box from `low` to `high`, in the
/// wall's frame.
fn faces_inside(mesh: &Mesh, content: &str, low: Point, high: Point) -> usize {
    let points = in_wall(mesh, content);
    mesh.indices
        .chunks_exact(3)
        .filter(|t| {
            let mut face: Vec<Point> = t.iter().map(|&i| points[i as usize]).collect();
            for (k, bound, sign) in (0..3).flat_map(|k| [(k, low[k], 1.0), (k, high[k], -1.0)]) {
                let depth = |p: Point| sign * (p[k] - bound);
                face = (0..face.len())
                    .flat_map(|i| {
                        let (a, b) = (face[i], face[(i + 1) % face.len()]);
                        let (da, db) = (depth(a), depth(b));
                        let cut = (da * db < 0.0).then(|| std::array::from_fn(|k| a[k] + (b[k] - a[k]) * da / (da - db)));
                        (da > 0.0).then_some(a).into_iter().chain(cut)
                    })
                    .collect();
            }
            !face.is_empty()
        })
        .count()
}

/// #14853: use the original positions for rays, never the millimetre keys.
fn wall_hits(mesh: &Mesh, points: &[[f64; 3]], x: f64) -> Vec<f64> {
    section_hits(mesh, points, x, 1.413)
}

fn section_hits(mesh: &Mesh, points: &[Point], x: f64, z: f64) -> Vec<f64> {
    let side = |a: [f64; 3], b: [f64; 3]| (b[0] - a[0]) * (z - a[2]) - (b[2] - a[2]) * (x - a[0]);
    let mut hits = Vec::new();
    for tri in mesh.indices.chunks_exact(3) {
        let [a, b, c] = [tri[0], tri[1], tri[2]].map(|i| points[i as usize]);
        let [u, v, w] = [side(b, c), side(c, a), side(a, b)];
        if (u > 0.0 && v > 0.0 && w > 0.0) || (u < 0.0 && v < 0.0 && w < 0.0) {
            hits.push((u * a[1] + v * b[1] + w * c[1]) / (u + v + w));
        }
    }
    hits.sort_by(f64::total_cmp);
    hits
}

/// A through-core subtraction can be closed at both precisions. The short
/// finish ends at x=1, so these rays must still cross the whole 200 mm core.
/// The actual zero-turn walls in the sweep expose the same core face.
fn assert_core(id: &str, mesh: &Mesh, content: &str) {
    let points = in_wall(mesh, content);
    for x in [1.15, 1.4, 1.85] {
        let hits = wall_hits(mesh, &points, x);
        assert_eq!(hits.len(), 2, "{id} x={x}: {hits:?}");
        assert!(hits[0].abs() < 2e-5 && (hits[1] - INTERFACE).abs() < 2e-5,
            "{id} x={x}: {hits:?}");
    }
}

/// #14853: the floor at the near jamb is a single surface. Further
/// along, the inward slope must leave the thin outer finish intact.
fn assert_retained_skin(mesh: &Mesh, content: &str, expected: f64, angle: f64) {
    let cut = Cut::measure(mesh, expected);
    assert!(cut.error_litres.abs() <= LITRES, "{cut:?}");
    assert_eq!(&cut.edges[..3], &[0, 0, 0], "{cut:?}");
    let points = in_wall(mesh, content);
    let crossings = |x| wall_hits(mesh, &points, x);
    let jamb = crossings(1.00015);
    let floor_hits = jamb.iter().filter(|&&y| (y - INTERFACE).abs() < 2e-5).count();
    assert_eq!(floor_hits, 1, "expected one recess floor: {jamb:?}");
    // The near jamb advances along x as the cutter turns inward.
    let inside = 1.00002 + (OUTER - INTERFACE) * angle.to_radians().sin();
    assert_eq!(faces_inside(mesh, content, [inside, 0.20002, 1.01], [1.00034, 0.21198, 1.99]), 0);
    for offset in [0.15, 0.4, 0.85] {
        let hits = crossings(1.0 + offset);
        assert_eq!(hits.len(), 4, "missing finish: {hits:?}");
        let depth = offset * angle.to_radians().tan();
        assert!((hits[1] - (INTERFACE - depth)).abs() < 2e-5);
        assert!((hits[3] - OUTER).abs() < 2e-5);
        assert!((hits[3] - hits[2] - depth).abs() < 2e-5, "{hits:?}");
    }
}

/// #14853. Check both an exposed core and the wedge on a full-length finish.
#[test]
fn tilted_recess_keeps_the_core_and_finish_14853() {
    both_routes("tilted_recess_keeps_the_core_and_finish_14853", |route| {
        let cases = [
            "straight/0.0005/1/FromInterface",
            "straight/0.001/1/FromInterface",
            "straight/0.002/1/FromInterface",
            "straight/0.1/1/FromInterface",
            "wall/0/0/FromInterface",
            "wall/0.5/0/FromInterface",
            "wall/0.5/-0.01/FromInterface",
            "wall/0.5/-0.1/FromInterface",
            "wall/0.5/-0.2/FromInterface",
        ];
        let mut seen = [false; 9];
        cases::each(|id, content, expected, _, _| {
            let Some(index) = cases.iter().position(|&case| case == id.as_str()) else { return };
            seen[index] = true;
            let (mesh, _) = fixture_host(&content, false);
            let cut = Cut::measure(&mesh, expected);
            // `Cut::measure` reads the volume on the kernel grid. That rounds the
            // corners of a turned wall again, by up to 0.18 L on this face, so
            // take the stored corners here.
            let error_litres = (signed_volume(&mesh) - expected) * 1000.0;
            assert!(error_litres.abs() <= LITRES, "{route} {id}: {error_litres} L, {cut:?}");
            assert_eq!([cut.edges[0], cut.edges[2]], [0, 0], "{route} {id}: {cut:?}");
            if id == "wall/0.5/-0.01/FromInterface" {
                assert_retained_skin(&mesh, &content, expected, 0.01);
                // Profile #66 is centred at x=2. Shortening it equally at
                // both ends leaves the recess covered, with no shared corner.
                let profile = "#66=IFCRECTANGLEPROFILEDEF(.AREA.,$,#65,4.0,";
                let inset = content.replacen(profile, "#66=IFCRECTANGLEPROFILEDEF(.AREA.,$,#65,3.8,", 1);
                assert_ne!(inset, content);
                let (inset_mesh, _) = fixture_host(&inset, false);
                assert_retained_skin(&inset_mesh, &inset, expected - 0.2 * 3.0 * 0.012, 0.01);
            } else if matches!(id.as_str(), "wall/0.5/-0.1/FromInterface" | "wall/0.5/-0.2/FromInterface") {
                let angle = if id == "wall/0.5/-0.1/FromInterface" { 0.1 } else { 0.2 };
                assert_retained_skin(&mesh, &content, expected, angle);
            } else {
                assert_core(&id, &mesh, &content);
            }
        });
        assert_eq!(seen, [true; 9], "{route}");
    });
}

/// #14853: a turned opening covering both layers is a consumed host, not
/// a rejected shallow recess. Centre the box on (2, 0.106, 1.5) in wall space.
#[test]
fn a_turned_opening_can_consume_both_wall_layers_14853() {
    both_routes("a_turned_opening_can_consume_both_wall_layers_14853", |route| {
        let source = split_wall::wall_with_finish([0.0; 2], 0.0, 2.274, Recess::FromInterface, 4.0);
        let (sin, cos) = 0.01_f64.to_radians().sin_cos();
        let start = source.find("#110=").unwrap();
        let end = source.find("#124=").unwrap();
        let mut content = source;
        content.replace_range(start..end, &format!(
            "#110=IFCCARTESIANPOINT(({x:?},{y:?},1.5));\n\
             #140=IFCDIRECTION(({dx:?},{cos:?},0.));\n\
             #141=IFCDIRECTION(({cos:?},{sin:?},0.));\n\
             #111=IFCAXIS2PLACEMENT3D(#110,#140,#141);\n\
             #112=IFCLOCALPLACEMENT(#33,#111);\n\
             #120=IFCCARTESIANPOINT((0.,0.));\n\
             #121=IFCAXIS2PLACEMENT2D(#120,$);\n\
             #122=IFCRECTANGLEPROFILEDEF(.AREA.,$,#121,4.2,3.2);\n\
             #123=IFCEXTRUDEDAREASOLID(#122,#11,#14,0.4);\n",
            x = 2.0 + 0.2 * sin, y = 0.106 - 0.2 * cos, dx = -sin,
        ));
        let (mesh, router) = fixture_host(&content, false);
        assert!(mesh.is_empty(), "{route}: the opening covers the entire wall");
        assert!(router.host_consumed_by_void(100), "{route}: missing consumption record");
    });
}
