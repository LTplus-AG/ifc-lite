/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
/**
 * Fixtures and pure helpers for the prepass class boundary cases in
 * ./prepass-class-boundary.mjs (#2088): the two inline STEP files, the
 * class byte layout and the expected class per keyword. No wasm import, so
 * ./prepass-class-fixture.test.mjs can check them without a built package.
 */

// Synthetic-but-real STEP file: one instance of every keyword the classifier
// names, plus an IFCWALL (geometry job -> 0x80) and an IFCWALLTYPE (type
// candidate -> 0x40) so the flag bytes are exercised too. Inline rather than a
// fetched fixture because the assertion is a per-keyword class contract, not a
// property of any particular model, and no shipped fixture carries all 13.
const CLASS_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('prepass-classes','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0p00000000000000000001',$,'P',$,$,$,$,$,$);
#2=IFCSITE('0p00000000000000000002',$,'S',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#3=IFCSTYLEDITEM($,(#4),$);
#4=IFCPRESENTATIONSTYLEASSIGNMENT((#5));
#5=IFCSURFACESTYLE('s',.BOTH.,(#6));
#6=IFCSURFACESTYLERENDERING(#7,0.,$,$,$,$,$,$,.NOTDEFINED.);
#7=IFCCOLOURRGB($,1.,0.,0.);
#8=IFCINDEXEDCOLOURMAP(#9,$,#7,(1));
#9=IFCTRIANGULATEDFACESET($,$,$,((1,2,3)),$);
#10=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#11),#12);
#11=IFCSTYLEDREPRESENTATION($,$,$,(#3));
#12=IFCMATERIAL('M',$,$);
#13=IFCRELASSOCIATESMATERIAL('0p00000000000000000013',$,$,$,(#20),#12);
#14=IFCRELVOIDSELEMENT('0p00000000000000000014',$,$,$,#20,#21);
#15=IFCRELFILLSELEMENT('0p00000000000000000015',$,$,$,#21,#20);
#16=IFCRELAGGREGATES('0p00000000000000000016',$,$,$,#1,(#2));
#17=IFCMAPPEDITEM(#18,$);
#18=IFCREPRESENTATIONMAP($,$);
#19=IFCRELDEFINESBYTYPE('0p00000000000000000019',$,$,$,(#20),#23);
#20=IFCWALL('0p00000000000000000020',$,'W',$,$,$,$,$,$);
#21=IFCOPENINGELEMENT('0p00000000000000000021',$,'O',$,$,$,$,$,$);
#22=IFCMATERIALLAYERSET((#24),'L',$);
#23=IFCWALLTYPE('0p00000000000000000023',$,'WT',$,$,$,$,$,$,.STANDARD.);
#24=IFCMATERIALLAYER(#12,0.1,$,$,$,$,$);
#25=IFCMATERIALLAYERSETUSAGE(#22,.AXIS2.,.POSITIVE.,0.,$);
ENDSEC;
END-ISO-10303-21;
`;
export const CLASS_BYTES = new TextEncoder().encode(CLASS_IFC);

/**
 * The #1910 instance-level exception, which the fixture above cannot express:
 * a spatial container whose `Representation` (slot 6) is exceptionally
 * NON-null. `IFCSITE` is the only named arm that is also an `IfcProduct`
 * spatial container, so it is the one keyword where a named code could start
 * arriving flagged; `IFCBUILDING` is the control that shows the exception is
 * live in this fixture rather than simply not firing.
 */
const SPATIAL_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('prepass-spatial','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCSITE('0p00000000000000000001',$,'S',$,$,$,#9,$,.ELEMENT.,$,$,$,$,$);
#2=IFCBUILDING('0p00000000000000000002',$,'B',$,$,$,#9,$,.ELEMENT.,$,$,$);
#9=IFCPRODUCTDEFINITIONSHAPE($,$,(#10));
#10=IFCSHAPEREPRESENTATION($,'Body','Tessellation',(#11));
#11=IFCTRIANGULATEDFACESET($,$,$,((1,2,3)),$);
ENDSEC;
END-ISO-10303-21;
`;
export const SPATIAL_BYTES = new TextEncoder().encode(SPATIAL_IFC);

/** Mirrors `PREPASS_CLASS_*` in `rust/processing/src/shard_classes.rs`. */
export const CLASS_CODE_MASK = 0x3f;
export const CLASS_FLAG_GEOMETRY_JOB = 0x80;
export const CLASS_FLAG_TYPE_CANDIDATE = 0x40;
/** The classes the browser HOST builds span lists for (`HOST_SPAN_CLASSES`). */
export const HOST_CONSUMED_CODES = [4, 5, 6, 7, 8, 9, 10, 12];
/** Expected class byte per keyword, as the producer defines it today. */
export const EXPECTED_CLASS = {
  IFCPROJECT: 2,
  IFCSITE: 3,
  IFCSTYLEDITEM: 4,
  IFCINDEXEDCOLOURMAP: 5,
  IFCMATERIALDEFINITIONREPRESENTATION: 6,
  IFCRELASSOCIATESMATERIAL: 7,
  IFCRELVOIDSELEMENT: 8,
  IFCRELFILLSELEMENT: 9,
  IFCRELAGGREGATES: 10,
  IFCMAPPEDITEM: 11,
  IFCRELDEFINESBYTYPE: 12,
  IFCMATERIALLAYERSET: 13,
  IFCMATERIALLAYERSETUSAGE: 13,
  IFCWALL: CLASS_FLAG_GEOMETRY_JOB,
  IFCOPENINGELEMENT: CLASS_FLAG_GEOMETRY_JOB,
  IFCWALLTYPE: CLASS_FLAG_TYPE_CANDIDATE,
};

/**
 * Set BOTH flag bits on every record that carries a NAMED code, leaving
 * pure-flag records (masked code 0 — the classifier's `_` arm) untouched.
 *
 * The distinction is the whole point of the mask. On a named code the flags are
 * decoration that both consumers must ignore; on a pure-flag byte they ARE the
 * payload, and ORing 0x80 onto the 0x40 IFCWALLTYPE record legitimately turns
 * it into a geometry job. Flagging indiscriminately made the discovery
 * comparison in ./prepass-class-boundary.mjs fail for that reason alone,
 * which would have read as a masking bug.
 */
export const flagNamedCodes = (classes) =>
  Uint8Array.from(classes, (c) =>
    c & CLASS_CODE_MASK ? c | CLASS_FLAG_GEOMETRY_JOB | CLASS_FLAG_TYPE_CANDIDATE : c,
  );

/** `[id, start, length]` triples of a span list, as plain arrays. */
export function triples(spans) {
  const out = [];
  for (let i = 0; i < spans.length; i += 3) out.push([spans[i], spans[i + 1], spans[i + 2]]);
  return out;
}

/** The STEP keyword of the record occupying `[start, start + length)` of `bytes`. */
export function keywordInBytes(bytes, start, length) {
  const span = new TextDecoder().decode(bytes.subarray(start, start + length));
  const eq = span.indexOf('=');
  return span.slice(eq + 1, span.indexOf('(', eq)).trim();
}

/** The STEP keyword of the record occupying `[start, start + length)`. */
export function keywordIn(start, length) {
  return keywordInBytes(CLASS_BYTES, start, length);
}
