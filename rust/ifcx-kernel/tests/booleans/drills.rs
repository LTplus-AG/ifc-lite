// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Two drills that cross in a block at many angles and offsets. Beside the lines where they cross,
//! the kernel splits off triangles thinner than a micrometre, and no result may come out open for
//! them.

#[cfg(target_arch = "wasm32")]
use wasm_bindgen_test::wasm_bindgen_test as test;

use super::solids::{block, cylinder, turned, volume};
use super::{assert_volume, difference, union};
use ifc_lite_ifcx_kernel::IfcLiteKernel;
use ifcx_param::hash::digest;
use ifcx_param::kernel::{Kernel, KernelFailure, Mesh};

/// The pairs whose results the kernel leaves with a thin gap.
const WITH_A_GAP: [u32; 6] = [100, 123, 219, 235, 260, 311];

/// Pair `k`, of the radii `r`.
fn drills(k: u32, r: [f64; 2]) -> [Mesh; 2] {
    // Evenly spread over 0 to 1, differently for each `step`.
    let of = |step: f64| (f64::from(k + 1) * step).fract();
    let [first, second] = r.map(|r| cylinder([0.0, 0.0, -1.0], r, 2.0));
    let first = turned(&first, [of(0.618_034), of(0.754_878), 0.0]);
    let mut second = turned(&second, [of(0.569_84) - 1.2, of(0.819_173), of(0.671_044)]);
    for p in &mut second.points {
        p[0] += 0.12 * (of(0.549_7) - 0.5);
    }
    [first, second]
}

/// The digest of what the pairs leave of a block, and of what they are together.
fn digest_of(pairs: impl Iterator<Item = u32>) -> String {
    let host = block([-0.5; 3], [0.5; 3]);
    let mut all = String::new();
    for k in pairs {
        let pair = drills(k, [0.05; 2]);
        let [left, both] = [difference(&host, &pair), union(&pair)].map(|m| short_digest(&m));
        all += &format!("{k} {left} {both}\n");
    }
    digest(all.as_bytes())
}

fn short_digest(mesh: &Mesh) -> String {
    let points = mesh.points.iter().flatten();
    let corners = mesh.triangles.iter().flatten();
    let mut bytes: Vec<u8> = points.flat_map(|v| v.to_bits().to_le_bytes()).collect();
    bytes.extend(corners.flat_map(|i| i.to_le_bytes()));
    bytes.push(b'|');
    digest(&bytes)["sha256-".len()..][..16].to_string()
}

/// The same bytes on every target, and the same as before thin gaps were closed. A debug build
/// takes the first 24 pairs, a release build 400.
#[test]
fn pairs_without_a_gap_are_pinned() {
    let (pairs, pin) = if cfg!(debug_assertions) {
        let pin = "sha256-1e5d5dfa98cbb0fbc025da0cd3581432645e55c0381757b1f783825aa18a02a1";
        (0..24, pin)
    } else {
        let pin = "sha256-76ee1e4651d57bea6844aaa7a30fea3044a8730d295df7a47c274902dc8b8e17";
        (0..400, pin)
    };
    assert_eq!(digest_of(pairs.filter(|k| !WITH_A_GAP.contains(k))), pin);
}

#[test]
fn pairs_with_a_gap_are_pinned() {
    assert_eq!(
        digest_of(WITH_A_GAP.into_iter()),
        "sha256-cb1d3a1e1af22d0a5a8814654a5a4c8e9db10d913c63ad60794637f23083fd5b"
    );
}

/// Closing a gap neither adds nor loses volume: the same solids come from other calls.
#[test]
fn a_closed_gap_keeps_the_volume() {
    for k in WITH_A_GAP {
        assert_volumes(k, [0.05; 2]);
    }
}

/// Pairs beyond the 400, of other radii too.
fn radii(k: u32) -> [f64; 2] {
    [[0.05, 0.05], [0.05, 0.03], [0.2, 0.05], [0.004, 0.003]][k as usize % 4]
}

/// More pairs with a gap.
#[cfg(not(debug_assertions))]
#[test]
fn a_closed_gap_keeps_the_volume_at_other_radii() {
    for k in [437, 465, 513, 557, 591, 640, 788, 884, 997] {
        assert_volumes(k, radii(k));
    }
}

/// This pair leaves a gap 74 micrometres wide. It is not closed, and no open solid comes out.
#[test]
fn a_wide_gap_is_refused() {
    let host = block([-0.5; 3], [0.5; 3]);
    let pair = drills(609, radii(609));
    let open = "ifc-lite boolean: the result is not closed".to_string();
    let refused = Err(KernelFailure::Rejected(open));
    assert_eq!(IfcLiteKernel.difference(&host, &pair), refused);
    assert_eq!(IfcLiteKernel.union(&pair), refused);
}

fn assert_volumes(k: u32, radii: [f64; 2]) {
    let host = block([-0.5; 3], [0.5; 3]);
    let pair = drills(k, radii);
    let [first, second] = pair.each_ref().map(std::slice::from_ref);
    // Two micrometres over the drills' faces.
    let faces = std::f64::consts::TAU * 2.0 * (radii[0] + radii[1]);
    let within = 2e-6 * faces;
    let one_by_one = difference(&difference(&host, first), second);
    assert_volume(&difference(&host, &pair), volume(&one_by_one), within);
    let beside = difference(&pair[1], first);
    assert_volume(&union(&pair), volume(&pair[0]) + volume(&beside), within);
}
