// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::{parse_module, section_bytes};
use std::{ops::Range, panic::catch_unwind};

const MODULE_BYTES: &[u8] = b"prefixsectionsuffix";

#[test]
fn section_bytes_returns_exact_in_bounds_bytes() {
    assert_eq!(section_bytes(MODULE_BYTES, 6..13).unwrap(), b"section");
}

// #13514 / #13515: wasmparser reports section offsets as u64.
fn assert_rejected(range: Range<u64>) {
    let result = catch_unwind(|| section_bytes(MODULE_BYTES, range.clone()));
    assert!(
        matches!(result, Ok(Err(_))),
        "expected {range:?} to return an error without panicking, got {result:?}"
    );
}

#[test]
fn section_bytes_rejects_reversed_range() {
    let (start, end) = (13, 6);
    assert_rejected(start..end);
}

#[test]
fn section_bytes_rejects_range_past_end() {
    assert_rejected(6..(MODULE_BYTES.len() as u64 + 1));
}

#[test]
fn section_bytes_rejects_maximum_offset() {
    assert_rejected(u64::MAX..u64::MAX);
}

/// One import of `ty`, then one defined function, all of type `() -> ()`.
fn module_with_import(ty: wasm_encoder::EntityType) -> Vec<u8> {
    let mut types = wasm_encoder::TypeSection::new();
    types.ty().function([], []);
    let mut imports = wasm_encoder::ImportSection::new();
    imports.import("m", "f", ty);
    let mut functions = wasm_encoder::FunctionSection::new();
    functions.function(0);
    let mut body = wasm_encoder::Function::new([]);
    body.instructions().end();
    let mut code = wasm_encoder::CodeSection::new();
    code.function(&body);
    let mut module = wasm_encoder::Module::new();
    module.section(&types).section(&imports).section(&functions).section(&code);
    module.finish()
}

// An exact function import occupies a function index like a plain one. If it
// went uncounted, main.rs would give the `charge` helper index 1, which the
// defined function already holds.
#[test]
fn exact_function_import_counts_toward_the_function_index_space() {
    for ty in [wasm_encoder::EntityType::Function(0), wasm_encoder::EntityType::FunctionExact(0)] {
        let bytes = module_with_import(ty);
        let parsed = parse_module(&bytes).unwrap();
        assert_eq!(parsed.imported_func_count, 1, "{ty:?}");
        assert_eq!(parsed.functions, [0], "{ty:?}");
    }
}
