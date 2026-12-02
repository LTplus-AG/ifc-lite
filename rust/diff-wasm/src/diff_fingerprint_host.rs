// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//! Host-only operations for the private fingerprint deserializer (#8114).
//! No callback into an owning Rust frame is used to catch an observation.
use wasm_bindgen::prelude::*;

// Value results go through `out`/take (see crate::taken).
#[wasm_bindgen(inline_js = r#"
let out;
export function fpTake() { const value = out; out = undefined; return value; }
export function fpLength(value) { return value.length >>> 0; }
// Sparse collections follow Array.prototype.map instead (#8114): ToLength,
// then ArrayCreate's RangeError above 2^32 - 1, never a ToUint32 wrap into a
// walk. One length Get and one ToNumber (unary plus throws for BigInt/Symbol,
// like ToLength). Plain arithmetic, not mutable Math/Number globals.
export function fpSparseLength(value) {
    const number = +value.length;
    if (!(number > 0)) return 0; // NaN, -0, negative and -Infinity
    // The intrinsic Array length setter raises Array(len)'s own RangeError.
    if (number >= 4294967296) [].length = number;
    return number - number % 1;
}
// Whether this engine can build a string of `length` UTF-16 units (#8114).
// The oracle's JSON.stringify and stableSerialize join throw a RangeError past
// the engine's maximum, which `+` enforces too. Binary doubling builds rope
// strings in O(log length) time and memory, and performs no property lookup
// (unlike String.prototype.repeat), so it observes nothing mutable.
export function fpStringFits(length) {
    let unit = ' ', text = '';
    for (let rest = length; rest > 0; rest = (rest - rest % 2) / 2) {
        if (rest % 2 === 1) text += unit;
        if (rest > 1) unit += unit;
    }
}
export function fpIterable(value) { return Symbol.iterator in value; }
// Keep wasm-bindgen 0.2.126's non-throwing instanceof cast probes. Unlike
// member observations, a failed cast probe has always meant false here.
function instance(value, type) {
    try { return value instanceof type; }
    catch (error) { return false; }
}
export function fpMap(value) { return instance(value, Map); }
export function fpIterator(value) { out = iteratorOf(value); }
function iteratorOf(value) {
    const method = Reflect.get(value, Symbol.iterator);
    if (typeof method !== 'function') return undefined;
    const iterator = method.call(value);
    return typeof iterator === 'object' && iterator !== null && typeof iterator.next === 'function'
        ? iterator : undefined;
}
export function fpNext(iterator) { out = iterator.next(); }
// Iterator completion follows JavaScript truthiness, as in the TS oracle.
// Coerce before crossing the integer ABI: ToUint32 would turn truthy strings,
// fractional numbers and objects into false (and invoke user coercions).
export function fpDone(step) { return !!step.done; }
export function fpEntries(value) { out = Object.entries(value); }
export function fpBytes(value) { out = bytesOf(value); }
function bytesOf(value) {
    if (instance(value, Uint8Array)) {
        // Copy inside this caught import; a proxy can pass instanceof yet
        // reject typed-array access. Only a fresh owned array reaches Rust.
        // Mirror js-sys to_vec's capacity, raw-slice and copy_to length reads
        // (unchanged from 0.3.103 to 0.3.107), each wasm u32 coercion, in order.
        const capacity = value.length >>> 0;
        const copy = new Uint8Array(capacity);
        const sliceLength = value.length >>> 0;
        const checkedLength = value.length >>> 0;
        // Changing lengths can violate the original unsafe allocation/slice
        // assumptions or panic copy_to. Reject without claiming parity there.
        if (capacity !== sliceLength || sliceLength !== checkedLength) {
            throw new TypeError('inconsistent Uint8Array length during fingerprint decode');
        }
        copy.set(value);
        return copy;
    }
    if (instance(value, ArrayBuffer)) return new Uint8Array(value).slice();
    return undefined;
}
// Match wasm-bindgen 0.2.126's diagnostic formatting without invoking its
// uncaught debug-string import on a host object. 0.2.130's debugString quotes
// strings with JSON.stringify and prints bigints as `1n`; not adopted
// here. This is only an invalid-type path.
function debug(value) {
    const type = typeof value;
    if (type === 'number' || type === 'boolean' || value == null) return `${value}`;
    if (type === 'string') return `"${value}"`;
    if (type === 'symbol') {
        const description = value.description;
        return description == null ? 'Symbol' : `Symbol(${description})`;
    }
    if (type === 'function') {
        const name = value.name;
        return typeof name === 'string' && name.length > 0 ? `Function(${name})` : 'Function';
    }
    if (Array.isArray(value)) {
        const length = value.length;
        let result = '[';
        if (length > 0) result += debug(value[0]);
        for (let i = 1; i < length; i++) result += ', ' + debug(value[i]);
        return result + ']';
    }
    const match = /\[object ([^\]]+)\]/.exec(Object.prototype.toString.call(value));
    if (!match || match.length <= 1) return Object.prototype.toString.call(value);
    const name = match[1];
    if (name === 'Object') {
        try { return 'Object(' + JSON.stringify(value) + ')'; }
        catch (error) { return 'Object'; } // wasm-bindgen's circular-object diagnostic
    }
    if (value instanceof Error) return `${value.name}: ${value.message}\n${value.stack}`;
    return name;
}
export function fpDebug(value) { return `JsValue(${debug(value)})`; }
"#)]
extern "C" {
    #[wasm_bindgen(catch, js_name = fpLength)]
    pub fn array_length(value: &JsValue) -> Result<u32, JsValue>;
    #[wasm_bindgen(catch, js_name = fpSparseLength)]
    pub fn sparse_array_length(value: &JsValue) -> Result<u32, JsValue>;
    #[wasm_bindgen(catch, js_name = fpStringFits)]
    pub fn string_fits(length: f64) -> Result<(), JsValue>;
    #[wasm_bindgen(catch, js_name = fpIterable)]
    pub fn iterable(value: &JsValue) -> Result<bool, JsValue>;
    #[wasm_bindgen(catch, js_name = fpMap)]
    pub fn map(value: &JsValue) -> Result<bool, JsValue>;
    #[wasm_bindgen(js_name = fpTake)]
    fn take() -> JsValue;
    #[wasm_bindgen(catch, js_name = fpIterator)]
    fn iterator_into(value: &JsValue) -> Result<(), JsValue>;
    #[wasm_bindgen(catch, js_name = fpNext)]
    fn next_into(value: &JsValue) -> Result<(), JsValue>;
    #[wasm_bindgen(catch, js_name = fpDone)]
    pub fn done(value: &JsValue) -> Result<u32, JsValue>;
    #[wasm_bindgen(catch, js_name = fpEntries)]
    fn entries_into(value: &JsValue) -> Result<(), JsValue>;
    #[wasm_bindgen(catch, js_name = fpBytes)]
    fn bytes_into(value: &JsValue) -> Result<(), JsValue>;
    #[wasm_bindgen(catch, js_name = fpDebug)]
    pub fn debug(value: &JsValue) -> Result<String, JsValue>;
}
pub fn iterator(value: &JsValue) -> Result<JsValue, JsValue> { crate::taken(iterator_into(value), take) }
pub fn next(value: &JsValue) -> Result<JsValue, JsValue> { crate::taken(next_into(value), take) }
pub fn entries(value: &JsValue) -> Result<JsValue, JsValue> { crate::taken(entries_into(value), take) }
pub fn bytes(value: &JsValue) -> Result<JsValue, JsValue> { crate::taken(bytes_into(value), take) }
