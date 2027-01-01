// SPDX-License-Identifier: MPL-2.0
//! Writing IFC2X3 through a plan checks each record as it is written, without
//! an index of the output. What that check keeps per record must stay small:
//! a large file has tens of millions of them. A binary of its own, because it
//! counts the process's allocations.

use std::alloc::{GlobalAlloc, Layout, System};
use std::io::Write;
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};

use ifc_lite_export::plan::{execute, ExportPlan};

struct Counting;
static LIVE: AtomicUsize = AtomicUsize::new(0);

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        LIVE.fetch_add(layout.size(), Relaxed);
        System.alloc(layout)
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        LIVE.fetch_sub(layout.size(), Relaxed);
        System.dealloc(ptr, layout)
    }
}

#[global_allocator]
static ALLOCATOR: Counting = Counting;

/// An output that notes the bytes allocated at its latest write: the file's
/// end, after every record has been checked.
struct LiveAtEnd(usize);

impl Write for LiveAtEnd {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0 = LIVE.load(Relaxed);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

const RECORDS: usize = 500_000;

/// Bytes an unedited export of `RECORDS` points holds when it writes the end.
fn held_at_end(schema: &str) -> usize {
    let mut file = format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('{schema}'));\nENDSEC;\nDATA;\n"
    )
    .into_bytes();
    for id in 1..=RECORDS {
        writeln!(file, "#{id}=IFCCARTESIANPOINT((0.,0.,0.));").unwrap();
    }
    file.extend_from_slice(b"ENDSEC;\nEND-ISO-10303-21;\n");
    let before = LIVE.load(Relaxed);
    let mut out = LiveAtEnd(0);
    execute(&file, &ExportPlan::new(vec![]), &mut out).unwrap();
    out.0 - before
}

#[test]
fn issue_16146_an_ifc2x3_export_holds_under_two_bytes_per_record_more_than_an_ifc4_one() {
    let (ifc4, ifc2x3) = (held_at_end("IFC4"), held_at_end("IFC2X3"));
    let extra = ifc2x3.saturating_sub(ifc4);
    assert!(extra < 2 * RECORDS, "IFC4 {ifc4}, IFC2X3 {ifc2x3}: {extra} bytes more for {RECORDS} records");
}
