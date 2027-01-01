// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Makes a finished WebAssembly file smaller without changing what it computes:
//! keeps one copy of identical functions and drops the debug names.
//!
//! Generic code compiled for several types often ends up as the same
//! instructions, and wasm-ld has no identical-code folding. Two functions are
//! the same here when their type, locals and instructions match and their calls
//! go to functions that are the same in turn, so copies that only call
//! themselves are found too. Nothing else is rewritten: the kept bodies differ
//! only in function numbers, and every table slot stays, so function pointers
//! keep their values and compare as before. The result is validated.
//!
//! The `name` section only labels functions in stack traces. wasm-bindgen writes
//! one even into a stripped build. Other custom sections may hold function
//! numbers that would be wrong afterwards, and no validator looks inside them,
//! so any section not listed in `COPIED` is an error.

use std::collections::HashMap;
use std::convert::Infallible;
use wasm_encoder::reencode::{self, Reencode};
use wasm_encoder::{CodeSection, Encode, FunctionSection, Module};
use wasmparser::{
    CustomSectionReader, FunctionBody, FunctionSectionReader, Parser, Payload, TypeRef, Validator,
};

type EncodeError = reencode::Error<Infallible>;

/// Custom sections that hold no function numbers and are copied as they are.
const COPIED: [&str; 2] = ["producers", "target_features"];

/// Encodes a body with every function number set to 0 and lists those numbers.
#[derive(Default)]
struct Shape {
    functions: Vec<u32>,
}

impl Reencode for Shape {
    type Error = Infallible;

    fn function_index(&mut self, function: u32) -> Result<u32, EncodeError> {
        self.functions.push(function);
        Ok(0)
    }
}

/// Copies the module, leaves out the names and the dropped functions, and
/// renumbers the rest.
struct Rewrite<'a> {
    next: usize,
    keep: &'a [bool],
    number: &'a [u32],
}

impl Reencode for Rewrite<'_> {
    type Error = Infallible;

    fn function_index(&mut self, function: u32) -> Result<u32, EncodeError> {
        Ok(self.number[function as usize])
    }

    fn parse_custom_section(
        &mut self,
        module: &mut Module,
        section: CustomSectionReader<'_>,
    ) -> Result<(), EncodeError> {
        if section.name() != "name" {
            reencode::utils::parse_custom_section(self, module, section)?;
        }
        Ok(())
    }

    fn parse_function_section(
        &mut self,
        out: &mut FunctionSection,
        section: FunctionSectionReader<'_>,
    ) -> Result<(), EncodeError> {
        let imports = self.keep.len() - section.count() as usize;
        for (type_index, &keep) in section.into_iter().zip(&self.keep[imports..]) {
            let type_index = type_index?;
            if keep {
                out.function(type_index);
            }
        }
        self.next = imports;
        Ok(())
    }

    fn parse_function_body(
        &mut self,
        code: &mut CodeSection,
        body: FunctionBody<'_>,
    ) -> Result<(), EncodeError> {
        self.next += 1;
        if self.keep[self.next - 1] {
            reencode::utils::parse_function_body(self, code, body)?;
        }
        Ok(())
    }
}

/// Number the distinct keys from `start` on, in order of first appearance.
fn classes<K: std::hash::Hash + Eq>(start: usize, keys: impl Iterator<Item = K>) -> Vec<usize> {
    let mut seen = HashMap::new();
    (0..start)
        .chain(keys.map(|key| {
            let next = start + seen.len();
            *seen.entry(key).or_insert(next)
        }))
        .collect()
}

fn shrink(wasm: &[u8]) -> Result<Vec<u8>, Box<dyn std::error::Error>> {
    let (mut imports, mut types, mut shapes) = (0, Vec::new(), Vec::new());
    for payload in Parser::new(0).parse_all(wasm) {
        match payload? {
            Payload::ImportSection(section) => {
                for import in section.into_imports() {
                    imports += usize::from(matches!(
                        import?.ty,
                        TypeRef::Func(_) | TypeRef::FuncExact(_)
                    ));
                }
            }
            Payload::FunctionSection(section) => {
                types = section.into_iter().collect::<Result<_, _>>()?;
            }
            Payload::CodeSectionEntry(body) => {
                let (mut shape, mut code, mut bytes) =
                    (Shape::default(), CodeSection::new(), Vec::new());
                reencode::utils::parse_function_body(&mut shape, &mut code, body)?;
                code.encode(&mut bytes);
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

    // Start with equal type and instructions, then split the groups until the
    // functions they call are in the same group as well.
    let mut class = classes(
        imports,
        types.iter().zip(shapes.iter().map(|shape| &shape.0)),
    );
    let mut count = 0;
    loop {
        let groups = class.iter().max().map_or(0, |last| last + 1);
        if groups == count {
            break;
        }
        count = groups;
        let keys = shapes.iter().enumerate().map(|(at, (_, functions))| {
            let called: Vec<usize> = functions.iter().map(|&f| class[f as usize]).collect();
            (class[imports + at], called)
        });
        class = classes(imports, keys);
    }

    // Groups are numbered by first appearance, so a group's number is also the
    // new number of the function that stays for it.
    let mut kept = 0;
    let keep: Vec<bool> = class
        .iter()
        .map(|&group| {
            let first = group == kept;
            kept += usize::from(first);
            first
        })
        .collect();
    let number: Vec<u32> = class.iter().map(|&group| group as u32).collect();

    let mut module = Module::new();
    let mut rewrite = Rewrite {
        next: 0,
        keep: &keep,
        number: &number,
    };
    rewrite.parse_core_module(&mut module, Parser::new(0), wasm)?;
    let out = module.finish();
    Validator::new().validate_all(&out)?;
    eprintln!(
        "merged {} functions into {kept}: {} -> {} bytes",
        keep.len(),
        wasm.len(),
        out.len()
    );
    Ok(out)
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [input, output] = args.as_slice() else {
        return Err("usage: ifc-lite-wasm-shrink <input.wasm> <output.wasm>".into());
    };
    std::fs::write(output, shrink(&std::fs::read(input)?)?)?;
    Ok(())
}

#[cfg(test)]
mod tests;
