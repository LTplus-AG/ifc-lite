// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Parsing and entity scanning methods for IFC-Lite API

use super::IfcAPI;
use ifc_lite_core::EntityScanner;
use wasm_bindgen::prelude::*;

/// The scanner's records, each with the 1-based line of its first byte.
///
/// The count resumes at each record's START, so the window to the next one
/// includes this record's own body and a newline inside a multi-line record
/// still advances it. Resuming at the record's END skipped those newlines
/// and every later `lineNumber` drifted low. The TypeScript tokenizer counts
/// every newline it walks (`packages/parser/src/tokenizer.ts`); the two
/// scans must agree on the same bytes.
struct NumberedRecords<'a> {
    scanner: EntityScanner<'a>,
    bytes: &'a [u8],
    counted_to: usize,
    line: usize,
}

impl<'a> NumberedRecords<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self { scanner: EntityScanner::new(bytes), bytes, counted_to: 0, line: 1 }
    }
}

impl<'a> Iterator for NumberedRecords<'a> {
    /// `(id, type, start, end, line)`.
    type Item = (u32, &'a str, usize, usize, usize);

    fn next(&mut self) -> Option<Self::Item> {
        let (id, type_name, start, end) = self.scanner.next_entity()?;
        if start > self.counted_to {
            self.line += self.bytes[self.counted_to..start].iter().filter(|&&b| b == b'\n').count();
            self.counted_to = start;
        }
        Some((id, type_name, start, end, self.line))
    }
}

#[wasm_bindgen]
impl IfcAPI {
    /// Fast entity scanning using SIMD-accelerated Rust scanner
    /// Returns array of entity references for data model parsing
    /// Much faster than TypeScript byte-by-byte scanning (5-10x speedup)
    ///
    /// The returned array also carries two own properties describing what the
    /// scan refused (#7393): `oversizedIdCount` (records skipped because their
    /// express id does not fit u32, #3395) and `malformedRecordCount` (0 or 1:
    /// whether a record was dropped for having no terminating `;`, #3695).
    #[wasm_bindgen(js_name = scanEntitiesFast)]
    pub fn scan_entities_fast(&self, content: &str) -> JsValue {
        Self::scan_entities_fast_inner(content.as_bytes())
    }

    /// Fast entity scanning from raw bytes (avoids TextDecoder.decode on JS side).
    /// Accepts Uint8Array directly — saves ~2-5s for 487MB files by skipping
    /// JS string creation and UTF-16→UTF-8 conversion.
    ///
    /// Carries the same `oversizedIdCount` / `malformedRecordCount` array
    /// properties as `scanEntitiesFast` (#7393).
    #[wasm_bindgen(js_name = scanEntitiesFastBytes)]
    pub fn scan_entities_fast_bytes(&self, data: &[u8]) -> JsValue {
        Self::scan_entities_fast_inner(data)
    }

    fn scan_entities_fast_inner(content: &[u8]) -> JsValue {
        let mut records = NumberedRecords::new(content);
        let arr = js_sys::Array::new();

        // Cache JS string handles for unique type names (~776 types repeated across 8M+ entities)
        let mut type_cache: rustc_hash::FxHashMap<&str, JsValue> = rustc_hash::FxHashMap::default();
        let k_express_id = JsValue::from_str("expressId");
        let k_type = JsValue::from_str("type");
        let k_byte_offset = JsValue::from_str("byteOffset");
        let k_byte_length = JsValue::from_str("byteLength");
        let k_line_number = JsValue::from_str("lineNumber");

        for (id, type_name, start, end, line_count) in records.by_ref() {
            let entity_type = type_cache
                .entry(type_name)
                .or_insert_with(|| JsValue::from_str(type_name));

            let obj = js_sys::Object::new();
            let _ = js_sys::Reflect::set(&obj, &k_express_id, &JsValue::from_f64(id as f64));
            let _ = js_sys::Reflect::set(&obj, &k_type, entity_type);
            let _ = js_sys::Reflect::set(&obj, &k_byte_offset, &JsValue::from_f64(start as f64));
            let _ = js_sys::Reflect::set(&obj, &k_byte_length, &JsValue::from_f64((end - start) as f64));
            let _ = js_sys::Reflect::set(&obj, &k_line_number, &JsValue::from_f64(line_count as f64));
            arr.push(&obj);
        }

        // The scanner drops records whose instance name does not fit `u32`
        // (#3395), and may have stopped the whole scan early on a malformed
        // record (#3695) — the Rust twin of the TS fix on
        // `EntityScanResult.malformedRecordCount`. Either way `refs` can come
        // back quietly short, so say it: the message and its destination are
        // core's (the module's `init` bound the sink to the browser console).
        let scanner = &records.scanner;
        let oversized_id_count = scanner.skipped_oversized_ids();
        let malformed_record_found = scanner.malformed_record_start().is_some();
        ifc_lite_core::report_scan_diagnostics(oversized_id_count, malformed_record_found);

        // The console line above reaches a human, not the caller. Hand the
        // two numbers back too, so `@ifc-lite/parser` can route them through
        // `onDiagnostic` exactly as its TypeScript tokenizer does (#7393).
        // Set as own properties of the returned array rather than wrapping it
        // in an object, so every existing caller that expects an array keeps
        // working; two property writes per scan, nothing per record.
        let out: JsValue = arr.into();
        let _ = js_sys::Reflect::set(
            &out,
            &JsValue::from_str("oversizedIdCount"),
            &JsValue::from_f64(oversized_id_count as f64),
        );
        let _ = js_sys::Reflect::set(
            &out,
            &JsValue::from_str("malformedRecordCount"),
            &JsValue::from_f64(if malformed_record_found { 1.0 } else { 0.0 }),
        );
        out
    }

    /// Fast geometry-only entity scanning
    /// Scans only entities that have geometry, skipping 99% of non-geometry entities
    /// Returns array of geometry entity references for parallel processing
    /// Much faster than scanning all entities (3x speedup for large files)
    #[wasm_bindgen(js_name = scanGeometryEntitiesFast)]
    pub fn scan_geometry_entities_fast(&self, content: &str) -> JsValue {
        let mut scanner = EntityScanner::new(content.as_bytes());
        let arr = js_sys::Array::new();
        let mut type_cache: rustc_hash::FxHashMap<&str, JsValue> = rustc_hash::FxHashMap::default();
        let k_express_id = JsValue::from_str("expressId");
        let k_type = JsValue::from_str("type");
        let k_byte_offset = JsValue::from_str("byteOffset");
        let k_byte_length = JsValue::from_str("byteLength");

        // Only scan entities that have geometry - skip IFCCARTESIANPOINT, IFCDIRECTION, etc.
        while let Some((id, type_name, start, end)) = scanner.next_entity() {
            // Fast filter: only process entities that can have geometry
            if ifc_lite_core::has_geometry_by_name(type_name) {
                let entity_type = type_cache
                    .entry(type_name)
                    .or_insert_with(|| JsValue::from_str(type_name));
                let obj = js_sys::Object::new();
                let _ = js_sys::Reflect::set(&obj, &k_express_id, &JsValue::from_f64(id as f64));
                let _ = js_sys::Reflect::set(&obj, &k_type, entity_type);
                let _ = js_sys::Reflect::set(&obj, &k_byte_offset, &JsValue::from_f64(start as f64));
                let _ = js_sys::Reflect::set(&obj, &k_byte_length, &JsValue::from_f64((end - start) as f64));
                arr.push(&obj);
            }
        }

        // Same refusals, same reports: this scan filters to geometry-bearing
        // entities, but the records the scanner refused or never reached
        // (past a #3695 malformed stop) are equally missing here (#3395).
        ifc_lite_core::report_scan_diagnostics(
            scanner.skipped_oversized_ids(),
            scanner.malformed_record_start().is_some(),
        );

        arr.into()
    }

}

#[cfg(test)]
#[path = "parsing_tests.rs"]
mod tests;
