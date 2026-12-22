// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Section parser and bulk-op scanner for WebAssembly fuel instrumentation.

use std::{collections::BTreeMap, ops::Range};
use wasmparser::{Operator, Parser, Payload, RefType};

pub struct ParsedSections<'a> {
    pub imported_func_count: u32,
    pub imported_global_count: u32,
    pub table_elem_types: Vec<RefType>,
    pub types: Vec<wasmparser::RecGroup>,
    pub functions: Vec<u32>,
    pub memories: Vec<wasmparser::MemoryType>,
    pub globals: Vec<wasmparser::Global<'a>>,
    pub exports: Vec<wasmparser::Export<'a>>,
    pub bodies: Vec<wasmparser::FunctionBody<'a>>,
    pub order: Vec<SectionEntry<'a>>,
}

pub enum SectionEntry<'a> {
    Types,
    Functions,
    Memories,
    Globals,
    Exports,
    Code,
    Raw { id: u8, data: &'a [u8] },
}

#[derive(Default)]
pub struct BulkSummary {
    pub has_mem_copy: bool,
    pub has_mem_fill: bool,
    pub has_mem_grow: bool,
    pub table_grows: BTreeMap<u32, RefType>,
}

pub fn parse_module(bytes: &[u8]) -> Result<ParsedSections<'_>, String> {
    let mut parsed = ParsedSections {
        imported_func_count: 0,
        imported_global_count: 0,
        table_elem_types: Vec::new(),
        types: Vec::new(),
        functions: Vec::new(),
        memories: Vec::new(),
        globals: Vec::new(),
        exports: Vec::new(),
        bodies: Vec::new(),
        order: Vec::new(),
    };
    for payload in Parser::new(0).parse_all(bytes) {
        let payload = payload.map_err(|e| format!("parse error: {e}"))?;
        match payload {
            Payload::Version { .. } | Payload::End(_) | Payload::CustomSection(_) => {}
            Payload::TypeSection(reader) => {
                parsed.order.push(SectionEntry::Types);
                for group in reader {
                    parsed.types.push(group.map_err(|e| e.to_string())?);
                }
            }
            Payload::ImportSection(reader) => {
                let range = reader.range();
                for imp in reader.into_imports() {
                    let imp = imp.map_err(|e| e.to_string())?;
                    match imp.ty {
                        // An exact import still takes a function index, so the
                        // `charge` helper must be placed after it too.
                        wasmparser::TypeRef::Func(_) | wasmparser::TypeRef::FuncExact(_) => {
                            parsed.imported_func_count += 1
                        }
                        wasmparser::TypeRef::Global(_) => parsed.imported_global_count += 1,
                        wasmparser::TypeRef::Table(t) => parsed.table_elem_types.push(t.element_type),
                        _ => {}
                    }
                }
                parsed.order.push(SectionEntry::Raw {
                    id: wasm_encoder::SectionId::Import as u8,
                    data: section_bytes(bytes, range)?,
                });
            }
            Payload::FunctionSection(reader) => {
                parsed.order.push(SectionEntry::Functions);
                for ty in reader {
                    parsed.functions.push(ty.map_err(|e| e.to_string())?);
                }
            }
            Payload::TableSection(reader) => {
                let range = reader.range();
                for table in reader {
                    let table = table.map_err(|e| e.to_string())?;
                    parsed.table_elem_types.push(table.ty.element_type);
                }
                parsed.order.push(SectionEntry::Raw {
                    id: wasm_encoder::SectionId::Table as u8,
                    data: section_bytes(bytes, range)?,
                });
            }
            Payload::MemorySection(reader) => {
                parsed.order.push(SectionEntry::Memories);
                for mem in reader {
                    parsed.memories.push(mem.map_err(|e| e.to_string())?);
                }
            }
            Payload::GlobalSection(reader) => {
                parsed.order.push(SectionEntry::Globals);
                for global in reader {
                    parsed.globals.push(global.map_err(|e| e.to_string())?);
                }
            }
            Payload::ExportSection(reader) => {
                parsed.order.push(SectionEntry::Exports);
                for export in reader {
                    parsed.exports.push(export.map_err(|e| e.to_string())?);
                }
            }
            Payload::CodeSectionStart { .. } => parsed.order.push(SectionEntry::Code),
            Payload::CodeSectionEntry(body) => parsed.bodies.push(body),
            other => {
                if let Some((id, range)) = other.as_section() {
                    parsed.order.push(SectionEntry::Raw {
                        id,
                        data: section_bytes(bytes, range)?,
                    });
                }
            }
        }
    }
    Ok(parsed)
}

fn section_bytes(bytes: &[u8], range: Range<u64>) -> Result<&[u8], String> {
    let start = usize::try_from(range.start).map_err(|_| "section offset exceeds address space")?;
    let end = usize::try_from(range.end).map_err(|_| "section offset exceeds address space")?;
    bytes
        .get(start..end)
        .ok_or_else(|| "section range lies outside the module".to_string())
}

pub fn scan_bulk_ops(parsed: &ParsedSections<'_>) -> Result<BulkSummary, String> {
    let mut summary = BulkSummary::default();
    for body in &parsed.bodies {
        let reader = body.get_operators_reader().map_err(|e| e.to_string())?;
        for op in reader {
            match op.map_err(|e| e.to_string())? {
                Operator::MemoryCopy { dst_mem: 0, src_mem: 0 } => summary.has_mem_copy = true,
                Operator::MemoryCopy { .. } => {
                    return Err("unsupported multi-memory memory.copy".to_string())
                }
                Operator::MemoryFill { mem: 0 } => summary.has_mem_fill = true,
                Operator::MemoryFill { .. } => {
                    return Err("unsupported multi-memory memory.fill".to_string())
                }
                Operator::MemoryGrow { mem: 0 } => summary.has_mem_grow = true,
                Operator::MemoryGrow { .. } => {
                    return Err("unsupported multi-memory memory.grow".to_string())
                }
                Operator::TableGrow { table } => {
                    let elem = *parsed
                        .table_elem_types
                        .get(table as usize)
                        .ok_or_else(|| format!("unknown table index {table}"))?;
                    summary.table_grows.insert(table, elem);
                }
                op @ (Operator::MemoryInit { .. }
                | Operator::TableCopy { .. }
                | Operator::TableFill { .. }
                | Operator::TableInit { .. }) => {
                    return Err(format!("unsupported bulk operation: {op:?}"));
                }
                _ => {}
            }
        }
    }
    Ok(summary)
}

#[cfg(test)]
#[path = "parse_tests.rs"]
mod tests;
