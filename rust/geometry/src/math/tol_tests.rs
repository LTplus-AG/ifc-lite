// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Pins for the tolerance catalogue (F2c, #7774): every value is the literal it
//! replaced, the clash twins still agree, every constant is documented, and the
//! inline epsilon count in `rust/geometry/src` only goes down.

use super::tol::*;
use std::path::{Path, PathBuf};

/// F2c is a refactor, so each constant must equal the literal that shipped. A
/// deliberate policy change edits this table in the same commit (C3 does).
#[test]
#[allow(deprecated)] // MIN_PROFILE_DIMENSION stays public until the next major version
fn values_are_the_shipped_literals() {
    let pins: &[(&str, f64, f64)] = &[
        ("SINGULAR_DET_EPS", SINGULAR_DET_EPS, 1e-18),
        ("NORMALIZE_NONZERO", NORMALIZE_NONZERO, 0.0),
        ("DIRECTION_MIN_LEN", DIRECTION_MIN_LEN, 1e-12),
        ("AXIS_MIN_LEN", AXIS_MIN_LEN, 1e-9),
        ("EDGE_CROSS_MIN_LEN", EDGE_CROSS_MIN_LEN, 1e-10),
        ("COARSE_DIRECTION_MIN_LEN", COARSE_DIRECTION_MIN_LEN, 1e-6),
        ("IDENTITY_EPS", IDENTITY_EPS, 1e-9),
        ("IDENTITY_EPS_STRICT", IDENTITY_EPS_STRICT, 1e-12),
        ("PLACEMENT_2D_EPS", PLACEMENT_2D_EPS, 1e-10),
        ("PARALLEL_EPS", PARALLEL_EPS, 1e-9),
        ("ORTHO_EPS", ORTHO_EPS, 1.0e-4),
        ("MIN_SIN_THETA", MIN_SIN_THETA, 1.0e-3),
        ("F32_HALF_ULP_REL", F32_HALF_ULP_REL, 2f64.powi(-24)),
        ("F32_ULP_REL", F32_ULP_REL, f64::from(f32::EPSILON)),
        ("F32_ULP_SCALE", F32_ULP_SCALE, 2f64.powi(-22)),
        ("F32_ULP_8", F32_ULP_8, 9.5367431640625e-7),
        ("POINT_COINCIDENT_EPS", POINT_COINCIDENT_EPS, 1e-9),
        ("LENGTH_ZERO_EPS", LENGTH_ZERO_EPS, 1e-9),
        ("CURVE_JUNCTION_EPS", CURVE_JUNCTION_EPS, 1e-6),
        ("SEAM_EPS", SEAM_EPS, 1e-9),
        ("PARAM_EPS", PARAM_EPS, 1e-9),
        ("SAMPLE_COINCIDENT_SQ", SAMPLE_COINCIDENT_SQ, 1e-12),
        ("SAMPLE_END_COINCIDENT_SQ", SAMPLE_END_COINCIDENT_SQ, 1e-18),
        ("TRIM_SPAN_MIN", TRIM_SPAN_MIN, 1e-12),
        ("EDGE_SEGMENT_ANGLE", EDGE_SEGMENT_ANGLE, std::f64::consts::TAU / 30.0),
        ("PARAM_END_MARGIN", PARAM_END_MARGIN, 1e-6),
        ("BASIS_EPS", BASIS_EPS, 1e-10),
        ("ANGLE_EPS", ANGLE_EPS, 1e-6),
        ("ARC_COINCIDENT_REL", ARC_COINCIDENT_REL, 1e-6),
        ("ARC_SWEEP_MIN", ARC_SWEEP_MIN, 1e-9),
        ("CHORD_TOL_M", CHORD_TOL_M, 5.0e-4),
        ("EDGE_OFF_CYLINDER_M", EDGE_OFF_CYLINDER_M, 2.5e-5),
        ("CYLINDER_GROWTH_M", CYLINDER_GROWTH_M, 2.4e-5),
        ("FACES_APART_M", FACES_APART_M, 2.5e-4),
        ("SIDES_APART_REL", SIDES_APART_REL, 1e-4),
        ("REPAIR_FROM_ZERO_M", REPAIR_FROM_ZERO_M, 10.0),
        ("PARTIAL_VOID_EPS", PARTIAL_VOID_EPS, 0.001),
        ("MIN_PROFILE_DIMENSION", MIN_PROFILE_DIMENSION, 0.001),
        ("EXTRUSION_AXIS_COMPONENT_EPS", EXTRUSION_AXIS_COMPONENT_EPS, 0.001),
        ("SEAM_PLANE_TOL", SEAM_PLANE_TOL, 1.0e-5),
        ("PHYSICAL_WELD_M", f64::from(PHYSICAL_WELD_M), f64::from(1.0e-5_f32)),
        ("RETAINED_MIN_LENGTH_M", RETAINED_MIN_LENGTH_M, 1e-12),
        ("RETAINED_RECTANGLE_EDGE_EPS_M", RETAINED_RECTANGLE_EDGE_EPS_M, 1e-12),
        ("RETAINED_BOUNDARY_JOIN_EPS_M", RETAINED_BOUNDARY_JOIN_EPS_M, 1e-10),
        ("RETAINED_TWICE_AREA_EPS_M2", RETAINED_TWICE_AREA_EPS_M2, 1e-18),
        ("RETAINED_TWICE_AREA_REL", RETAINED_TWICE_AREA_REL, 1e-9),
        ("RETAINED_ARC_INTERVAL_EPS_RAD", RETAINED_ARC_INTERVAL_EPS_RAD, 1e-12),
        ("RETAINED_CIRCLE_BASIS_EPS", RETAINED_CIRCLE_BASIS_EPS, 1e-12),
        ("RETAINED_RIGID_DOT_EPS", RETAINED_RIGID_DOT_EPS, 1e-10),
        #[cfg(any(all(test, any(not(target_arch = "wasm32"), feature = "wasm_source_capture")), feature = "retained-runtime"))]
        ("RETAINED_DEPENDENCY_RIGID_EPS", RETAINED_DEPENDENCY_RIGID_EPS, 1e-12),
    ];
    for (name, got, want) in pins {
        assert_eq!(got.to_bits(), want.to_bits(), "{name} moved: {got:e} != {want:e}");
    }
}

fn read_clash(file: &str) -> String {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../clash/src").join(file);
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

/// D21: `ifc-lite-clash` does not depend on geometry, so it keeps its own
/// copies of three catalogue values. They must not drift.
#[test]
fn clash_copies_agree_with_the_catalogue() {
    let depth = read_clash("depth.rs");
    assert!(
        depth.contains("F32_ULP_SCALE: f64 = 1.0 / 4_194_304.0;"),
        "clash depth.rs F32_ULP_SCALE no longer 2^-22 (catalogue: {F32_ULP_SCALE:e})"
    );
    let obb = read_clash("obb_detect.rs");
    assert!(
        obb.contains("MIN_SIN_THETA: f64 = 1.0e-3;"),
        "clash obb_detect.rs MIN_SIN_THETA moved (catalogue: {MIN_SIN_THETA:e})"
    );
}

fn rust_files(dir: &Path, out: &mut Vec<PathBuf>) {
    for entry in std::fs::read_dir(dir).unwrap().flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if path.is_dir() {
            rust_files(&path, out);
        } else if name.ends_with(".rs") && !name.ends_with("_tests.rs") && name != "tests.rs" {
            out.push(path);
        }
    }
}

/// Counts `1e-N` / `1.0e-N` literals outside comments.
fn count_epsilon_literals(src: &str) -> usize {
    let mut n = 0;
    for line in src.lines() {
        let code = line.split("//").next().unwrap_or("");
        let b = code.as_bytes();
        for i in 0..b.len().saturating_sub(2) {
            if b[i] != b'e' || b[i + 1] != b'-' || !b[i + 2].is_ascii_digit() {
                continue;
            }
            let (mantissa, start) = if i >= 3 && &b[i - 3..i] == b"1.0" {
                (true, i - 3)
            } else if i >= 1 && b[i - 1] == b'1' {
                (true, i - 1)
            } else {
                (false, 0)
            };
            let boundary = start == 0 || !(b[start - 1].is_ascii_alphanumeric() || b[start - 1] == b'.' || b[start - 1] == b'_');
            if mantissa && boundary {
                n += 1;
            }
        }
    }
    n
}

/// The ratchet: new tolerance literals go through `math::tol` (or a named,
/// documented local constant), so this ceiling only ever goes down (lower it when you remove literals).
/// Counts every `1e-N` / `1.0e-N` outside comments in `rust/geometry/src`, test
/// modules inside files included, excluding `*_tests.rs` files.
///
/// 480 is the merged count: 477 on this branch's base, plus the three
/// `triangulation.rs` literals #7826 landed concurrently (GEOM-38 territory, C3
/// names them), minus one that #7834 removed, plus `math/geom2d.rs`'s
/// `PARALLEL_EPS` (left local: #7834 moved that file, see the PR review).
///
/// 455 since F2b (#7955): the catalogue (now `math/tol/*.rs`) is no longer
/// counted (its 24 definitions were inside the 479 measured then), so naming a
/// new tolerance there no longer raises the count. Inline literals are unchanged.
/// Only files directly in that folder are left out, and
/// `catalogue_files_contain_only_documented_constants` keeps code out of them.
/// 409: moved inline `#[cfg(test)]` modules from 10 geometry files into
/// sibling `*_tests.rs` files (-46).
const MAX_INLINE_EPSILON_LITERALS: usize = 409;

#[test]
fn inline_epsilon_literals_only_go_down() {
    let mut files = Vec::new();
    rust_files(&Path::new(env!("CARGO_MANIFEST_DIR")).join("src"), &mut files);
    // The catalogue itself is where named tolerances belong; counting its
    // definitions would charge every newly named tolerance to the ratchet.
    let catalogue = catalogue_dir();
    let total: usize = files
        .iter()
        .filter(|f| f.parent() != Some(catalogue.as_path()))
        .map(|f| count_epsilon_literals(&std::fs::read_to_string(f).unwrap()))
        .sum();
    assert!(
        total <= MAX_INLINE_EPSILON_LITERALS,
        "{total} inline epsilon literals in rust/geometry/src, ceiling {MAX_INLINE_EPSILON_LITERALS}. \
         Name the new tolerance in math/tol/ (value, unit, why) instead of a bare literal."
    );
}

fn catalogue_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("src").join("math").join("tol")
}

/// Ways a doc comment names a unit. The bare word "unit" is not one of them,
/// because "a unit vector" says nothing about the constant.
const UNIT_PHRASES: &[&str] = &[
    "no unit", "metres", "radians", "dimensionless", "relative", "ulps", "length^", "model units",
    "parameter units", "fraction of",
];

/// Whether a constant's doc comment has a unit, and at least six words besides
/// the `Unit: ...` sentence to say what the value is for.
fn states_unit_and_reason(doc: &str) -> bool {
    let doc = doc.to_lowercase();
    let (has_unit_label, reason) = match doc.split_once("unit:") {
        Some((before, after)) => {
            let (unit_text, rest) = after.split_once(". ").unwrap_or((after, ""));
            let has_unit = unit_text.chars().any(char::is_alphanumeric);
            (has_unit, format!("{before} {rest}"))
        }
        None => (false, doc.clone()),
    };
    (has_unit_label || UNIT_PHRASES.iter().any(|phrase| doc.contains(phrase)))
        && reason.split_whitespace().count() >= 6
}

/// Everything in one catalogue file that is not a documented constant or, in
/// `mod.rs`, a module declaration or re-export.
fn catalogue_file_problems(name: &str, src: &str) -> Vec<String> {
    let (mut problems, mut doc, mut constants) = (Vec::new(), String::new(), 0);
    for (index, line) in src.lines().enumerate() {
        let at = format!("{name}:{}", index + 1);
        if let Some(text) = line.trim_start().strip_prefix("///") {
            doc.push_str(text);
            doc.push(' ');
            continue;
        }
        // Attribute strings such as a deprecation note are not code either.
        let code: String = line.split("//").next().unwrap_or("").split('"').step_by(2).collect();
        if code.contains("/*") {
            problems.push(format!("{at}: block comment, use line comments"));
        }
        let words: Vec<&str> =
            code.split(|c: char| !c.is_alphanumeric() && c != '_').filter(|word| !word.is_empty()).collect();
        for (position, word) in words.iter().enumerate() {
            match *word {
                "const" => {
                    constants += 1;
                    if !states_unit_and_reason(&std::mem::take(&mut doc)) {
                        let constant = words.get(position + 1).unwrap_or(&"?");
                        problems.push(format!("{at}: {constant} needs a /// comment with its unit and the reason"));
                    }
                }
                "fn" | "impl" | "struct" | "enum" | "union" | "trait" | "type" | "static" | "macro_rules" => {
                    problems.push(format!("{at}: `{word}` does not belong in the catalogue"));
                }
                "mod" if name != "mod.rs" => problems.push(format!("{at}: nested module")),
                _ => {}
            }
        }
        if code.contains(';') {
            doc.clear();
        }
    }
    if constants == 0 && name != "mod.rs" {
        problems.push(format!("{name}: no constants"));
    }
    problems
}

/// Every problem in the catalogue folder: anything but plain source files, and
/// whatever [`catalogue_file_problems`] finds in those.
fn catalogue_problems(dir: &Path) -> Vec<String> {
    let mut problems = Vec::new();
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        if !path.is_file() || !name.ends_with(".rs") || name.ends_with("_tests.rs") || name == "tests.rs" {
            problems.push(format!("{name}: only catalogue source files belong here"));
        } else {
            problems.extend(catalogue_file_problems(&name, &std::fs::read_to_string(&path).unwrap()));
        }
    }
    problems
}

/// The files the epsilon ratchet leaves out hold nothing but named, documented
/// constants, so no inline tolerance can hide there.
#[test]
fn catalogue_files_contain_only_documented_constants() {
    let dir = catalogue_dir();
    for file in ["mod.rs", "linear.rs", "curves.rs", "retained.rs", "voids.rs"] {
        assert!(dir.join(file).is_file(), "the tolerance catalogue has no math/tol/{file}");
    }
    let problems = catalogue_problems(&dir);
    assert!(problems.is_empty(), "math/tol/ breaks the catalogue rules:\n{}", problems.join("\n"));
}

#[test]
fn catalogue_rules_refuse_undocumented_constants_and_code() {
    const GOOD: &str = "/// Points this close are one point in a profile. Unit: metres.\npub const A: f64 = 1e-9;\n";
    assert_eq!(catalogue_file_problems("a.rs", GOOD), Vec::<String>::new());
    let refused = [
        ("no comment", "pub const B: f64 = 1e-9;"),
        ("plain comment", "// Points this close are one point in a profile. Unit: metres.\npub const B: f64 = 1e-9;"),
        ("no unit", "/// Smallest sum of normals accepted as a unit vector here.\npub const B: f64 = 1e-9;"),
        ("empty unit", "/// Points this close are one point in a profile. Unit:\npub const B: f64 = 1e-9;"),
        ("no reason", "/// Unit: metres.\npub(crate) const B: f64 = 1e-9;"),
        ("function", "pub fn foo() -> f64 { 1e-9 }"),
        ("static", "pub static B: f64 = 1e-9;"),
        ("macro", "macro_rules! eps { () => { 1e-9 } }"),
        ("module", "mod inner { }"),
        ("block comment", "/* hidden */"),
    ];
    for (what, bad) in refused {
        assert_eq!(catalogue_file_problems("a.rs", &format!("{GOOD}{bad}\n")).len(), 1, "{what}: {bad}");
    }
}
