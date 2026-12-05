// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use ifc_lite_wasm::IfcAPI;
use wasm_bindgen::JsValue;

type TopologyResult = Result<String, JsValue>;

// Accept both signatures so the oracle can run the assertion on the
// incompatible revision instead of stopping at a Rust compile error.
trait DoorTopologyArity<Args> {
    const ARITY: usize;
}

impl<F> DoorTopologyArity<()> for F
where
    F: Fn(&IfcAPI, &[u8], Option<u32>, Option<u32>) -> TopologyResult,
{
    const ARITY: usize = 3;
}

impl<F> DoorTopologyArity<(Option<bool>,)> for F
where
    F: Fn(&IfcAPI, &[u8], Option<u32>, Option<u32>, Option<bool>) -> TopologyResult,
{
    const ARITY: usize = 4;
}

fn arity<F: DoorTopologyArity<Args>, Args>(_method: F) -> usize {
    F::ARITY
}

#[test]
fn door_topology_keeps_the_published_rust_signature_12832() {
    assert_eq!(arity(IfcAPI::door_topology), 3);
}
