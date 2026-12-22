/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** English messages for IDS document audit findings. */
export const auditEn = {
  // Parse
  parseXmlFailed: 'Failed to parse IDS XML: {reason}',
  parseXmlFailedNoDetail: 'Failed to parse IDS XML',
  parseXmlInvalid: 'Invalid XML format: {reason}',
  parseXmlInvalidNoDetail: 'Invalid XML format',
  parseNoDomParser: 'No DOMParser implementation available: {reason}',
  parseRootInvalid: 'Invalid root element: expected "{expected}", got "{actual}"',
  parseFacetMissingChild: '{facet} facet must have a {child} element',
  parseFacetError: '{reason}',
  parseUnknown: '{reason}',

  // Structural
  unexpectedAttribute: 'unexpected attribute "{attribute}" on <{element}>',
  missingRequiredAttr: '<{element}> is missing required @{attribute}',
  unexpectedXsdChild: 'unexpected XSD child <{child}> in <{parent}>',
  unexpectedChild: 'unexpected child <{child}> in <{parent}>',
  partOfEntityCount: '<partOf> needs exactly one <entity> (IDS 1.1 preview reading of #379/#380), found {entities}',

  // XSD
  schemaLocationUnrecognised: 'xsi:schemaLocation references "{url}", not a recognised IDS XSD',
  missingDocumentTitle: 'IDS document is missing a non-empty <info><title> element',
  invalidAuthorEmail: 'info/author "{value}" is not an e-mail address',
  invalidInfoDate: 'info/date "{value}" is not a valid xs:date',
  noSpecifications: '<specifications> must contain at least one <specification>',
  missingSpecName: 'specification is missing a non-empty @name attribute',
  missingSpecIfcVersion: 'specification is missing the @ifcVersion attribute',
  invalidIfcVersion: '@ifcVersion "{value}" is not in {{allowed}}',
  invalidIfcVersionToken: '@ifcVersion token "{value}" is not in {{allowed}}',
  emptyApplicability: 'specification has an empty <applicability> — at least one facet is required',
  noRequirements: 'specification has no <requirements>; matched entities will not be checked',
  unknownFacetType: 'unknown facet type "{facetType}"',
  dataTypeCase: 'dataType "{value}" does not match ids:upperCaseName ([A-Z]+) — must be all upper-case letters',
  fieldRequired: '{field} is required',
  fieldNonEmpty: '{field} must have a non-empty value',

  // Coherence & cardinality
  minOccursInvalid: 'minOccurs must be a non-negative integer; got {value}',
  maxOccursInvalid: 'maxOccurs must be a non-negative integer or "unbounded"; got {value}',
  occursInverted: 'minOccurs ({min}) is greater than maxOccurs ({max})',
  prohibitedWithRequirements: 'a prohibited specification (maxOccurs="0") cannot have requirements; it has {requirements}',
  cardinalityOnApplicability: 'cardinality="{value}" has no effect on <applicability>',
  enumerationEmpty: 'xs:enumeration must have at least one value',
  enumerationBlankEntry: 'xs:enumeration has an empty entry',
  enumerationInvalidValue: 'xs:enumeration value "{value}" is not valid for xs:restriction @base="{base}"',
  boundsInverted: 'xs:restriction bounds inverted: lower ({min}) > upper ({max})',
  lengthsInverted: 'xs:restriction lengths inverted: minLength ({min}) > maxLength ({max})',
  lengthMutuallyExclusive: 'xs:length is mutually exclusive with xs:minLength/xs:maxLength',
  facetNotNonNegativeInt: 'xs:{facet} @value="{rawValue}" is not a non-negative integer — this facet is dropped and, until fixed, the whole restriction rejects every value (it does not fall back to unbounded)',
  facetInvalidForBase: 'xs:{facet} @value="{rawValue}" is not a valid value for xs:restriction @base="{base}" — this facet is dropped and, until fixed, the whole restriction rejects every value (it does not fall back to unbounded)',
  facetNotNumber: 'xs:{facet} @value="{rawValue}" could not be parsed as a number — this facet is dropped and, until fixed, the whole restriction rejects every value (it does not fall back to unbounded)',
  restrictionEmpty: 'xs:restriction has no min/max bounds, length or digit facets',
  patternEmpty: 'xs:pattern @value is empty',
  patternInvalid: 'xs:pattern is not a valid regular expression: {reason}',
  patternUnverified: 'xs:pattern cannot be evaluated exactly, so validation will refuse it: {reason}',
  cardinalityInvalidValue: '@cardinality="{value}" is not a valid value; expected one of {expected}',
  optionalPropertyNeedsDataType: 'optional <property> requirement requires @dataType to be specified',
  prohibitedPropertyWithDataType: 'prohibited <property> requirement is incompatible with @dataType',
  optionalMaterialNeedsValue: 'optional <material> requirement must specify a non-empty <value> constraint',
  optionalClassificationNeedsConstraint: 'optional <classification> requirement must specify <system> or <value>',
  partOfOptionalInvalid: '<partOf> cardinality="optional" is invalid; only required or prohibited (ids:simpleCardinality)',

  // IFC schema
  entityUnknown: 'entity name "{value}" is not a known IFC entity for {version}',
  predefinedTypeUnsupported: '{entity} has no PredefinedType in {version}, so a predefinedType constraint on it can never match',
  predefinedTypeInvalid: 'predefined type "{value}" is not valid for {entity} ({version})',
  predefinedTypeEnumInvalid: 'predefined type enumeration value "{value}" is not valid for {entity} ({version})',
  predefinedTypePatternUnsafe: 'predefined type pattern for {entity} ({version}) was rejected: {reason}',
  predefinedTypePatternRejected: 'predefined type pattern for {entity} ({version}) was rejected by the regex guard',
  predefinedTypePatternNoMatch: 'predefined type pattern "{pattern}" matches no value for {entity} ({version})',
  entityNameCase: 'entity name "{value}" must be upper case ("{expected}"); IDS entity names are case-sensitive',
  entityRequirementImpossible: 'the required entity ({required}) is never one of the applicable entities ({applicable}) in {version}, so every applicable element fails; IDS entity facets match the exact class, not subclasses',
  dataTypeUnknown: 'dataType "{value}" is not a known IFC measure/type for {version}',
  psetReservedPrefix: 'property set "{value}" uses a reserved buildingSMART prefix but is not a known standard pset for {version}',
  qtoReservedPrefix: 'property set "{value}" uses a reserved buildingSMART prefix but is not a known standard quantity set for {version}',
  psetNotApplicable: '{pset} is not applicable to {entity} in {version}',
  propertyNotInPset: 'property "{property}" is not part of {pset} ({version})',
  propertyDataTypeMismatch: '{pset}.{property} is typed {expected} in the standard, not {actual}',
  restrictionBaseMismatch: 'xs:restriction base ({inferred}) is not compatible with dataType "{dataType}" (backing {expected})',
  simpleValueLexicalMismatch: 'value "{value}" is not a valid {base} literal, so it can never equal a {dataType} value',
  entityCannotBeClassified: 'applicability entity "{value}" cannot be classified in {version} (must be a subtype of {required})',
  entityCannotHaveMaterial: 'applicability entity "{value}" cannot have a material in {version} (must be a subtype of {required})',
  attributeUnknownForEntity: 'attribute "{attribute}" is not defined on {entity} ({version})',
  attributeComplexValue: 'attribute "{attribute}" on {entity} is a complex/entity-typed attribute and cannot carry a simple <value> constraint ({version})',
  partOfRelationInvalid: 'partOf relation "{value}" is not valid for {version}',
  partOfEntityUnknown: 'partOf entity "{value}" is not a known IFC entity for {version}',
  partOfOwnerInvalid: 'partOf @entity "{value}" is not a subtype of "{required}" required by {relation} ({version})',
  partOfOwnerInvalidAny: 'partOf @entity "{value}" is not a subtype of "{required}" required by any partOf relation ({version})',
  partOfMemberInvalid: 'applicability entity "{applicability}" cannot be the member of {relation}; {relation} requires the member to be a subtype of "{required}" ({version})',
  partOfMemberInvalidAny: 'applicability entity "{applicability}" cannot be the member of any partOf relation; any partOf relation requires the member to be a subtype of "{required}" ({version})',

  // Shared fragments
  orConjunction: 'or',
  moreCount: '… {count} more',
  regexReasonSubtractionUnsupported: 'XSD character-class subtraction is not supported in JS regex',
  regexReasonLoneBackslash: 'pattern ends with a lone backslash',
  regexReasonUnicodeEscapeMissingName: '{escape} must be followed by {name}',
  regexReasonUnknownUnicodeBlock: '{escape} names no Unicode block XML Schema defines',
  regexReasonInvalidCategoryOrBlock: '{escape} is not an XSD category or block escape',
  regexReasonInvalidEscape: '{escape} is not a valid XSD regex escape',
  regexReasonExceedsLengthLimit: 'exceeds {limit}-character limit',
  regexReasonCatastrophicBacktracking: 'catastrophic-backtracking shape',
  parseReasonNoRootElement: 'Parser returned a document with no root element.',
  parseReasonDomParserUnavailable: 'Neither globalThis.DOMParser nor @xmldom/xmldom is available: {cause}',
  parseReasonDomParserNotNode: 'this runtime has no globalThis.DOMParser and is not Node.',
  parseReasonDomParserMissingExport: '@xmldom/xmldom did not export a DOMParser.',
  parseReasonDomParserLoadFailed: '@xmldom/xmldom could not be loaded: {detail}',
  parseReasonUnknown: 'unknown reason',

  // IDS 1.1 preview
  ids11DuplicateIdentifier: 'specification identifier "{identifier}" is also used by specifications[{firstIndex}] (IDS 1.1 preview, #339)',
  ids11FeatureFacetUriInApplicability: 'IDS 1.1 preview feature: uri on property, classification and material facets in applicability ({upstream}); not valid IDS 1.0',
  ids11FeatureFacetInstructionsInApplicability: 'IDS 1.1 preview feature: instructions on applicability facets ({upstream}); not valid IDS 1.0',
  ids11FeaturePartOfNestedFacets: 'IDS 1.1 preview feature: attribute, property, classification and material facets nested in partOf ({upstream}); not valid IDS 1.0',
  ids11FeatureTolerance418: 'IDS 1.1 preview feature: inclusive numeric tolerance with bounds rounded to 15 decimals ({upstream}); not valid IDS 1.0',
};

/** Stable message key for every IDS audit issue shape. */
export type IDSAuditMessageKey = keyof typeof auditEn;

export type AuditMessages = Record<IDSAuditMessageKey, string>;
