// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Bounded Oxigraph WebAssembly runtime for extension SPARQL and SHACL evaluation.

pub mod canonical;
pub mod graph;

#[cfg(target_arch = "wasm32")]
mod wasm_api {
    use crate::graph::{BoundedGraph, ConstructOptions, ReturnTriplesMode};
    use wasm_bindgen::prelude::*;

    fn js_error(error: impl std::fmt::Display) -> JsError {
        JsError::new(&error.to_string())
    }

    #[wasm_bindgen]
    pub struct SemanticGraph {
        inner: BoundedGraph,
    }

    #[wasm_bindgen]
    impl SemanticGraph {
        #[wasm_bindgen(constructor)]
        pub fn new(
            max_graph_triples: usize,
            max_import_bytes: usize,
        ) -> Result<SemanticGraph, JsError> {
            Ok(Self {
                inner: BoundedGraph::new(max_graph_triples, max_import_bytes)
                    .map_err(js_error)?,
            })
        }

        pub fn len(&self) -> Result<usize, JsError> {
            self.inner.len().map_err(js_error)
        }

        pub fn is_empty(&self) -> Result<bool, JsError> {
            Ok(self.inner.len().map_err(js_error)? == 0)
        }

        pub fn load(
            &mut self,
            input: &str,
            format: &str,
            skolem_prefix: Option<String>,
            canonicalize_numbers: bool,
        ) -> Result<String, JsError> {
            let summary = self
                .inner
                .load(input, format, skolem_prefix.as_deref(), canonicalize_numbers)
                .map_err(js_error)?;
            serde_json::to_string(&summary).map_err(js_error)
        }

        #[allow(clippy::too_many_arguments)]
        pub fn construct(
            &mut self,
            query: &str,
            triple_limit: usize,
            byte_limit: usize,
            skolem_prefix: Option<String>,
            canonicalize_numbers: bool,
            accumulate: bool,
            return_mode: &str,
        ) -> Result<String, JsError> {
            let mode = ReturnTriplesMode::parse(return_mode).map_err(js_error)?;
            let summary = self
                .inner
                .construct(
                    query,
                    ConstructOptions {
                        triple_limit,
                        byte_limit,
                        skolem_prefix: skolem_prefix.as_deref(),
                        canonicalize_numbers,
                        accumulate,
                        return_mode: mode,
                    },
                )
                .map_err(js_error)?;
            serde_json::to_string(&summary).map_err(js_error)
        }

        pub fn select_json(
            &mut self,
            query: &str,
            row_limit: usize,
            byte_limit: usize,
        ) -> Result<String, JsError> {
            self.inner
                .select_json(query, row_limit, byte_limit)
                .map_err(js_error)
        }
    }
}

#[cfg(target_arch = "wasm32")]
pub use wasm_api::SemanticGraph;

#[cfg(test)]
#[path = "lib_tests.rs"]
mod tests;
