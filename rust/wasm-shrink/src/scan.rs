// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Scans a core WebAssembly module to extract function shapes and the set of
//! function indices whose identity is externally observable (exports,
//! imported/exported function tables, and exported function globals).

use std::collections::HashSet;
use std::convert::Infallible;
use wasm_encoder::reencode::{self, Reencode};
use wasm_encoder::{CodeSection, Encode, Instruction};
use wasmparser::{
    BinaryReaderError, ConstExpr, ElementItems, ElementKind, ExternalKind, GlobalType, Operator,
    Parser, Payload, RefType, TableInit, TypeRef, ValType,
};

type EncodeError = reencode::Error<Infallible>;

/// Custom sections that hold no function numbers and are copied as they are.
const COPIED: [&str; 2] = ["producers", "target_features"];

/// Encodes a body with every function number set to 0 and lists those numbers.
#[derive(Default)]
struct Shape {
    functions: Vec<u32>,
    ref_funcs: Vec<u32>,
}

impl Reencode for Shape {
    type Error = Infallible;

    fn function_index(&mut self, function: u32) -> Result<u32, EncodeError> {
        self.functions.push(function);
        Ok(0)
    }

    fn instruction<'a>(&mut self, arg: Operator<'a>) -> Result<Instruction<'a>, EncodeError> {
        if let Operator::RefFunc { function_index } = &arg {
            self.ref_funcs.push(*function_index);
        }
        reencode::utils::instruction(self, arg)
    }
}

pub(crate) struct ParsedModule {
    pub(crate) imports: usize,
    pub(crate) types: Vec<u32>,
    pub(crate) shapes: Vec<(Vec<u8>, Vec<u32>)>,
    pub(crate) pinned: HashSet<u32>,
}

fn can_hold_func(ty: RefType) -> bool {
    ty.is_func_ref() || ty.is_concrete_type_ref()
}

fn const_expr_funcs(expr: ConstExpr<'_>, out: &mut Vec<u32>) -> Result<(), BinaryReaderError> {
    for op in expr.get_operators_reader() {
        if let Operator::RefFunc { function_index } = op? {
            out.push(function_index);
        }
    }
    Ok(())
}

fn element_funcs(items: ElementItems<'_>) -> Result<Vec<u32>, BinaryReaderError> {
    let mut out = Vec::new();
    match items {
        ElementItems::Functions(funcs) => {
            for func in funcs {
                out.push(func?);
            }
        }
        ElementItems::Expressions(_, exprs) => {
            for expr in exprs {
                const_expr_funcs(expr?, &mut out)?;
            }
        }
    }
    Ok(out)
}

#[derive(Default)]
struct ObservableScan {
    pinned: HashSet<u32>,
    table_types: Vec<RefType>,
    observable_tables: HashSet<u32>,
    table_init_funcs: Vec<(u32, Vec<u32>)>,
    global_types: Vec<GlobalType>,
    observable_globals: HashSet<u32>,
    global_init_funcs: Vec<(u32, Vec<u32>)>,
    active_elements: Vec<(u32, Vec<u32>)>,
    passive_elements: Vec<u32>,
}

impl ObservableScan {
    fn finish(mut self, body_ref_funcs: Vec<u32>) -> HashSet<u32> {
        for (idx, funcs) in self.active_elements.into_iter().chain(self.table_init_funcs) {
            if self.observable_tables.contains(&idx) {
                self.pinned.extend(funcs);
            }
        }
        for (idx, funcs) in self.global_init_funcs {
            if self.observable_globals.contains(&idx) {
                self.pinned.extend(funcs);
            }
        }
        let has_func_table = self.observable_tables.iter().any(|&idx| {
            self.table_types
                .get(idx as usize)
                .is_some_and(|&ty| can_hold_func(ty))
        });
        let has_func_global = self.observable_globals.iter().any(|&idx| {
            self.global_types.get(idx as usize).is_some_and(|ty| {
                ty.mutable && matches!(ty.content_type, ValType::Ref(r) if can_hold_func(r))
            })
        });
        if has_func_table {
            self.pinned.extend(self.passive_elements);
        }
        if has_func_table || has_func_global {
            self.pinned.extend(body_ref_funcs);
        }
        self.pinned
    }
}

pub(crate) fn parse_module(wasm: &[u8]) -> Result<ParsedModule, Box<dyn std::error::Error>> {
    let (mut imports, mut types, mut shapes) = (0, Vec::new(), Vec::new());
    let mut obs = ObservableScan::default();
    let mut body_ref_funcs = Vec::new();

    for payload in Parser::new(0).parse_all(wasm) {
        match payload? {
            Payload::ImportSection(section) => {
                for import in section.into_imports() {
                    match import?.ty {
                        TypeRef::Func(_) | TypeRef::FuncExact(_) => imports += 1,
                        TypeRef::Table(table) => {
                            let idx = obs.table_types.len() as u32;
                            obs.table_types.push(table.element_type);
                            obs.observable_tables.insert(idx);
                        }
                        TypeRef::Global(global) => {
                            let idx = obs.global_types.len() as u32;
                            obs.global_types.push(global);
                            obs.observable_globals.insert(idx);
                        }
                        _ => {}
                    }
                }
            }
            Payload::FunctionSection(section) => {
                types = section.into_iter().collect::<Result<_, _>>()?;
            }
            Payload::TableSection(section) => {
                for table in section {
                    let table = table?;
                    let idx = obs.table_types.len() as u32;
                    obs.table_types.push(table.ty.element_type);
                    if let TableInit::Expr(expr) = table.init {
                        let mut funcs = Vec::new();
                        const_expr_funcs(expr, &mut funcs)?;
                        if !funcs.is_empty() {
                            obs.table_init_funcs.push((idx, funcs));
                        }
                    }
                }
            }
            Payload::GlobalSection(section) => {
                for global in section {
                    let global = global?;
                    let idx = obs.global_types.len() as u32;
                    obs.global_types.push(global.ty);
                    let mut funcs = Vec::new();
                    const_expr_funcs(global.init_expr, &mut funcs)?;
                    if !funcs.is_empty() {
                        obs.global_init_funcs.push((idx, funcs));
                    }
                }
            }
            Payload::ExportSection(section) => {
                for export in section {
                    let export = export?;
                    match export.kind {
                        ExternalKind::Func | ExternalKind::FuncExact => {
                            obs.pinned.insert(export.index);
                        }
                        ExternalKind::Table => {
                            obs.observable_tables.insert(export.index);
                        }
                        ExternalKind::Global => {
                            obs.observable_globals.insert(export.index);
                        }
                        _ => {}
                    }
                }
            }
            Payload::ElementSection(section) => {
                for element in section {
                    let element = element?;
                    match element.kind {
                        ElementKind::Active { table_index, .. } => {
                            let target = table_index.unwrap_or(0);
                            obs.active_elements.push((target, element_funcs(element.items)?));
                        }
                        ElementKind::Passive => {
                            obs.passive_elements.extend(element_funcs(element.items)?);
                        }
                        ElementKind::Declared => {}
                    }
                }
            }
            Payload::CodeSectionEntry(body) => {
                let (mut shape, mut code, mut bytes) =
                    (Shape::default(), CodeSection::new(), Vec::new());
                reencode::utils::parse_function_body(&mut shape, &mut code, body)?;
                code.encode(&mut bytes);
                body_ref_funcs.extend(shape.ref_funcs);
                shapes.push((bytes, shape.functions));
            }
            Payload::CustomSection(section)
                if section.name() != "name" && !COPIED.contains(&section.name()) =>
            {
                return Err(format!(
                    "custom section `{}`: check that it holds no function numbers, then add it to COPIED",
                    section.name()
                )
                .into());
            }
            _ => {}
        }
    }

    Ok(ParsedModule {
        imports,
        types,
        shapes,
        pinned: obs.finish(body_ref_funcs),
    })
}
