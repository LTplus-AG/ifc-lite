/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import {
  auditIDSDocument,
  auditIDSStructure,
  createTranslationService,
} from '../index.js';
import { de, en, fr, it as itLocale, ru } from '../translation/locales/index.js';
import type { IDSDocument, SupportedLocale, TranslationService } from '../types.js';
import type { IDSAuditIssue } from './types.js';

const ALL_LOCALES = {
  en,
  de,
  fr,
  it: itLocale,
  ru,
} as const;

const LOCALE_CODES: SupportedLocale[] = ['en', 'de', 'fr', 'it', 'ru'];

function placeholdersOf(template: string): string[] {
  const names = new Set<string>();
  for (const match of template.matchAll(/\{(\w+)\}/g)) {
    names.add(match[1]);
  }
  return [...names].sort();
}

function interpolateCheck(
  template: string,
  detail: Record<string, string | number | undefined>,
  auditCatalogue?: Record<string, string>
): string {
  return template.replace(/\{(\w+)\}/g, (match, name) => {
    const raw = detail[name];
    if (raw === undefined) return match;
    if (
      name === 'required' &&
      typeof raw === 'string' &&
      auditCatalogue?.orConjunction &&
      raw.includes('" or "')
    ) {
      return raw.replaceAll('" or "', `" ${auditCatalogue.orConjunction} "`);
    }
    if (
      name === 'reason' &&
      raw === 'catastrophic-backtracking shape' &&
      auditCatalogue?.regexReasonCatastrophicBacktracking
    ) {
      return auditCatalogue.regexReasonCatastrophicBacktracking;
    }
    return String(raw);
  });
}

function assertSelfDescribing(issues: IDSAuditIssue[], auditCatalogue: Record<string, string>): void {
  expect(issues.length).toBeGreaterThan(0);
  for (const issue of issues) {
    const key = issue.detail?.key;
    expect(typeof key, `missing detail.key on ${issue.code}: ${issue.message}`).toBe('string');
    const template = auditCatalogue[key as string];
    expect(template, `unknown detail.key "${String(key)}"`).toBeDefined();
    for (const placeholder of placeholdersOf(template)) {
      expect(
        issue.detail?.[placeholder],
        `missing detail.${placeholder} for key "${String(key)}" (${issue.message})`
      ).not.toBeUndefined();
    }
    expect(issue.message).toBe(
      interpolateCheck(template, issue.detail!, auditCatalogue)
    );
  }
}

function wrapIds(specsXml: string, extraRootAttrs = '', infoXml = '<title>Audit i18n test</title>'): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<ids xmlns="http://standards.buildingsmart.org/IDS"
     xmlns:xs="http://www.w3.org/2001/XMLSchema"
     xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"${extraRootAttrs}>
  <info>${infoXml}</info>
  <specifications>${specsXml}</specifications>
</ids>`;
}

describe('IDS audit localisation (#13911)', () => {
  it('ships complete, placeholder-consistent audit catalogues for all five locales', () => {
    const enAudit = en.audit as Record<string, string>;
    const enKeys = Object.keys(enAudit).sort();
    expect(enKeys.length).toBeGreaterThanOrEqual(65);

    const passthroughKeys = new Set(['parseFacetError', 'parseUnknown']);

    for (const code of LOCALE_CODES) {
      const catalogue = ALL_LOCALES[code].audit as Record<string, string>;
      expect(Object.keys(catalogue).sort(), `${code} key set`).toEqual(enKeys);

      for (const key of enKeys) {
        const template = catalogue[key];
        expect(typeof template, `${code}.audit.${key}`).toBe('string');
        expect(template.trim().length, `${code}.audit.${key} non-empty`).toBeGreaterThan(0);
        expect(placeholdersOf(template), `${code}.audit.${key} placeholders`).toEqual(
          placeholdersOf(enAudit[key])
        );
        if (code !== 'en' && !passthroughKeys.has(key)) {
          expect(template, `${code}.audit.${key} should be translated`).not.toBe(enAudit[key]);
        }
      }
    }
  });

  it('localises parse errors via locale and translator without losing code or detail', async () => {
    const wrongRoot = await auditIDSDocument('<notids/>', { locale: 'de' });
    expect(wrongRoot.status).toBe('error');
    expect(wrongRoot.issues).toHaveLength(1);
    const [rootIssue] = wrongRoot.issues;
    expect(rootIssue.code).toBe('E_PARSE_ROOT');
    expect(rootIssue.detail).toEqual({
      key: 'parseRootInvalid',
      expected: 'ids',
      actual: 'notids',
    });
    expect(rootIssue.message).toBe(
      interpolateCheck(de.audit.parseRootInvalid, rootIssue.detail!)
    );

    const missingNameXml = wrapIds(`
      <specification name="S" ifcVersion="IFC4">
        <applicability><entity></entity></applicability>
        <requirements/>
      </specification>`);
    const facetRu = await auditIDSDocument(missingNameXml, { locale: 'ru' });
    expect(facetRu.issues).toHaveLength(1);
    expect(facetRu.issues[0].code).toBe('E_PARSE_FACET');
    expect(facetRu.issues[0].detail).toEqual({
      key: 'parseFacetMissingChild',
      facet: 'Entity',
      child: 'name',
    });
    expect(facetRu.issues[0].message).toBe(
      interpolateCheck(ru.audit.parseFacetMissingChild, facetRu.issues[0].detail!)
    );

    const badXml = await auditIDSDocument('<ids><broken', {
      translator: createTranslationService('fr'),
    });
    expect(badXml.issues).toHaveLength(1);
    expect(badXml.issues[0].code).toBe('E_PARSE_XML');
    expect(['parseXmlFailed', 'parseXmlInvalid', 'parseXmlFailedNoDetail', 'parseXmlInvalidNoDetail']).toContain(
      badXml.issues[0].detail?.key
    );
    const frKey = badXml.issues[0].detail!.key as keyof typeof fr.audit;
    expect(badXml.issues[0].message).toBe(
      interpolateCheck(fr.audit[frKey], badXml.issues[0].detail!)
    );
  });

  it('localises structural, XSD, coherence, cardinality, and IFC schema issues across all locales', async () => {
    const xml = wrapIds(
      `
      <specification name="Spec1" ifcVersion="IFC4 BADVER" bogus="1">
        <applicability minOccurs="3" maxOccurs="1">
          <entity>
            <name><simpleValue>IfcWall</simpleValue></name>
          </entity>
        </applicability>
        <requirements>
          <property cardinality="optional">
            <propertySet><simpleValue>Pset_WallCommon</simpleValue></propertySet>
            <baseName><simpleValue>FireRating</simpleValue></baseName>
          </property>
          <property dataType="IFCTEXT">
            <propertySet><simpleValue>Pset_WallCommon</simpleValue></propertySet>
            <baseName><simpleValue>FireRating</simpleValue></baseName>
          </property>
          <property>
            <propertySet><simpleValue>Pset_NotStandard</simpleValue></propertySet>
            <baseName><simpleValue>Foo</simpleValue></baseName>
            <value>
              <xs:restriction base="xs:string">
                <xs:pattern value="[unclosed"/>
              </xs:restriction>
            </value>
          </property>
          <attribute>
            <name><simpleValue>NoSuchAttr</simpleValue></name>
          </attribute>
          <partOf relation="INVALID_REL">
            <entity><name><simpleValue>IFCBUILDINGSTOREY</simpleValue></name></entity>
          </partOf>
        </requirements>
      </specification>
      <specification name="NoReq" ifcVersion="IFC4">
        <applicability>
          <entity><name><simpleValue>IFCWALL</simpleValue></name></entity>
        </applicability>
      </specification>`,
      ' xsi:schemaLocation="http://standards.buildingsmart.org/IDS http://example.com/bad.xsd"',
      '<title>Test</title><author>not-an-email</author><date>2025-02-30</date><extra/>'
    );

    const enReport = await auditIDSDocument(xml);
    assertSelfDescribing(enReport.issues, en.audit);

    const emittedKeys = new Set(enReport.issues.map((i) => i.detail?.key));
    expect(emittedKeys).toEqual(
      new Set([
        'unexpectedAttribute',
        'unexpectedChild',
        'schemaLocationUnrecognised',
        'invalidAuthorEmail',
        'invalidInfoDate',
        'invalidIfcVersionToken',
        'noRequirements',
        'occursInverted',
        'optionalPropertyNeedsDataType',
        'patternInvalid',
        'entityNameCase',
        'propertyDataTypeMismatch',
        'psetReservedPrefix',
        'attributeUnknownForEntity',
        'partOfRelationInvalid',
      ])
    );

    // Every non-English locale via `locale` AND via `translator` matches its catalogue.
    for (const code of ['de', 'fr', 'it', 'ru'] as const) {
      const byLocale = await auditIDSDocument(xml, { locale: code });
      const byTranslator = await auditIDSDocument(xml, {
        translator: createTranslationService(code),
      });
      const catalogue = ALL_LOCALES[code].audit;
      assertSelfDescribing(byLocale.issues, catalogue);
      expect(byTranslator.issues.map((i) => i.message)).toEqual(
        byLocale.issues.map((i) => i.message)
      );
      // Every localised message should differ from English for these keys.
      byLocale.issues.forEach((issue, idx) => {
        expect(issue.message).not.toBe(enReport.issues[idx].message);
      });
    }
  });

  it('localises auditIDSStructure and populates all detail params for structural/coherence/schema/preview edge cases', async () => {
    const doc: IDSDocument = {
      info: { title: '' },
      specifications: [
        {
          id: 's1',
          name: '',
          identifier: 'DUP-1',
          ifcVersions: ['IFC4'],
          minOccurs: -1,
          maxOccurs: 0,
          applicability: {
            cardinality: 'required',
            facets: [
              {
                type: 'entity',
                name: { type: 'simpleValue', value: 'IFCCURVE' },
              },
            ],
          },
          requirements: [
            {
              id: 'r1',
              optionality: 'prohibited',
              cardinalityRaw: 'Bogus',
              facet: {
                type: 'property',
                propertySet: { type: 'simpleValue', value: 'Pset_WallCommon' },
                baseName: { type: 'simpleValue', value: 'UnknownProp' },
                dataType: { type: 'simpleValue', value: 'IfcLabel' },
                value: {
                  type: 'bounds',
                  base: 'xs:integer',
                  minInclusive: 10,
                  maxInclusive: 5,
                  length: 4,
                  minLength: 5,
                  maxLength: 2,
                  unparseableFacets: [
                    { facet: 'minInclusive', rawValue: 'abc' },
                    { facet: 'minLength', rawValue: '-2' },
                  ],
                },
              },
            },
            {
              id: 'r2',
              optionality: 'optional',
              facet: { type: 'material' },
            },
            {
              id: 'r3',
              optionality: 'optional',
              facet: { type: 'classification' },
            },
            {
              id: 'r4',
              optionality: 'optional',
              facet: {
                type: 'partOf',
                relation: 'IfcRelAggregates',
                anyRelation: true,
                entity: {
                  type: 'entity',
                  name: { type: 'simpleValue', value: 'IFCSHAPEREPRESENTATION' },
                },
              },
            },
            {
              id: 'r5',
              optionality: 'required',
              facet: {
                type: 'entity',
                name: { type: 'simpleValue', value: 'IFCWALL' },
              },
            },
          ],
        },
        {
          id: 's2',
          name: 'Second',
          identifier: 'DUP-1',
          ifcVersions: ['IFC4'],
          applicability: {
            facets: [
              {
                type: 'entity',
                name: { type: 'simpleValue', value: 'IFCNOTANENTITY' },
              },
            ],
          },
          requirements: [
            {
              id: 'r6',
              optionality: 'required',
              facet: {
                type: 'attribute',
                name: { type: 'simpleValue', value: 'Name' },
                value: { type: 'enumeration', values: [], base: 'xs:string' },
              },
            },
          ],
        },
      ],
    };

    const enReport = await auditIDSStructure(doc, { preview: { ids11: true } });
    assertSelfDescribing(enReport.issues, en.audit);

    const deReport = await auditIDSStructure(doc, {
      locale: 'de',
      preview: { ids11: true },
    });
    assertSelfDescribing(deReport.issues, de.audit);

    // Multi-candidate partOf messages use localised conjunction while preserving detail.required.
    const dePartOfOwner = deReport.issues.find((i) => i.detail?.key === 'partOfOwnerInvalidAny');
    expect(dePartOfOwner?.detail?.required).toContain('" or "');
    expect(dePartOfOwner?.message).toContain('" oder "');
    expect(dePartOfOwner?.message).not.toContain('" or "');
    const dePartOfMember = deReport.issues.find((i) => i.detail?.key === 'partOfMemberInvalidAny');
    expect(dePartOfMember?.detail?.required).toContain('" or "');
    expect(dePartOfMember?.message).toContain('" oder "');
    expect(dePartOfMember?.message).not.toContain('" or "');

    const keys = new Set(enReport.issues.map((i) => i.detail?.key));
    expect(keys.has('missingDocumentTitle')).toBe(true);
    expect(keys.has('missingSpecName')).toBe(true);
    expect(keys.has('minOccursInvalid')).toBe(true);
    expect(keys.has('prohibitedWithRequirements')).toBe(true);
    expect(keys.has('cardinalityOnApplicability')).toBe(true);
    expect(keys.has('cardinalityInvalidValue')).toBe(true);
    expect(keys.has('prohibitedPropertyWithDataType')).toBe(true);
    expect(keys.has('boundsInverted')).toBe(true);
    expect(keys.has('lengthsInverted')).toBe(true);
    expect(keys.has('lengthMutuallyExclusive')).toBe(true);
    expect(keys.has('facetInvalidForBase')).toBe(true);
    expect(keys.has('facetNotNonNegativeInt')).toBe(true);
    expect(keys.has('optionalMaterialNeedsValue')).toBe(true);
    expect(keys.has('optionalClassificationNeedsConstraint')).toBe(true);
    expect(keys.has('partOfOptionalInvalid')).toBe(true);
    expect(keys.has('partOfOwnerInvalidAny')).toBe(true);
    expect(keys.has('partOfMemberInvalidAny')).toBe(true);
    expect(keys.has('entityCannotHaveMaterial')).toBe(true);
    expect(keys.has('entityCannotBeClassified')).toBe(true);
    expect(keys.has('entityRequirementImpossible')).toBe(true);
    expect(keys.has('entityUnknown')).toBe(true);
    expect(keys.has('enumerationEmpty')).toBe(true);
    expect(keys.has('ids11DuplicateIdentifier')).toBe(true);
  });

  it('respects translator precedence, invokes custom English translators once per issue, and falls back on unknown keys', async () => {
    const xml = wrapIds(`
      <specification name="NoReq" ifcVersion="IFC4">
        <applicability>
          <entity><name><simpleValue>IFCWALL</simpleValue></name></entity>
        </applicability>
      </specification>`);

    // translator beats locale
    const prec = await auditIDSDocument(xml, {
      locale: 'de',
      translator: createTranslationService('fr'),
    });
    expect(prec.issues).toHaveLength(1);
    expect(prec.issues[0].message).toBe(fr.audit.noRequirements);

    // custom translator on locale 'en' is called once per issue (no double translation)
    const base = createTranslationService('en');
    const calls: string[] = [];
    const custom: TranslationService = {
      locale: 'en',
      t(key, params) {
        calls.push(key);
        if (key === 'audit.noRequirements') return 'CUSTOM_NO_REQ';
        return base.t(key, params);
      },
      describeFacet: base.describeFacet.bind(base),
      describeConstraint: base.describeConstraint.bind(base),
      describeRequirement: base.describeRequirement.bind(base),
      describeFailure: base.describeFailure.bind(base),
      getStatusText: base.getStatusText.bind(base),
      getOptionalityText: base.getOptionalityText.bind(base),
      getRelationDescription: base.getRelationDescription.bind(base),
    };
    const customReport = await auditIDSDocument(xml, {
      locale: 'en',
      translator: custom,
    });
    expect(calls).toEqual(['audit.noRequirements']);
    expect(customReport.issues[0].message).toBe('CUSTOM_NO_REQ');

    // partial custom translator returning the raw key falls back to English
    const partial: TranslationService = {
      ...custom,
      t(key) {
        return key;
      },
    };
    const fallback = await auditIDSDocument(xml, { translator: partial });
    expect(fallback.issues[0].message).toBe(en.audit.noRequirements);
  });

  it('localises remaining schema, restriction, structural, and IDS 1.1 preview keys', async () => {
    const xml = wrapIds(
      `
      <specification name="PreviewAndMore" ifcVersion="IFC4X3_ADD2">
        <applicability>
          <entity instructions="Only exterior walls">
            <name><simpleValue>IFCWALL</simpleValue></name>
            <predefinedType>
              <xs:restriction base="xs:string">
                <xs:pattern value="(a+)+$"/>
              </xs:restriction>
            </predefinedType>
          </entity>
          <material uri="https://example.com/mat">
            <value><simpleValue>Concrete</simpleValue></value>
          </material>
        </applicability>
        <requirements>
          <property dataType="IFCNOTATYPE">
            <propertySet><simpleValue>Qto_NotStandard</simpleValue></propertySet>
            <baseName><simpleValue>Width</simpleValue></baseName>
          </property>
          <property dataType="IFCBOOLEAN">
            <propertySet><simpleValue>Pset_DoorCommon</simpleValue></propertySet>
            <baseName><simpleValue>IsExternal</simpleValue></baseName>
            <value><simpleValue>TRUE</simpleValue></value>
          </property>
          <property dataType="IFCINTEGER">
            <propertySet><simpleValue>CustomPset</simpleValue></propertySet>
            <baseName><simpleValue>Count</simpleValue></baseName>
            <value>
              <xs:restriction base="xs:string">
                <xs:enumeration value="notAnInt"/>
              </xs:restriction>
            </value>
          </property>
          <attribute>
            <name><simpleValue>ObjectPlacement</simpleValue></name>
            <value><simpleValue>X</simpleValue></value>
          </attribute>
          <partOf relation="IFCRELCONTAINEDINSPATIALSTRUCTURE">
            <entity><name><simpleValue>IFCWINDOW</simpleValue></name></entity>
            <entity><name><simpleValue>IFCBUILDINGSTOREY</simpleValue></name></entity>
          </partOf>
        </requirements>
      </specification>`,
      '',
      '<title>Preview test</title>'
    );

    const enReport = await auditIDSDocument(xml, { preview: { ids11: true } });
    assertSelfDescribing(enReport.issues, en.audit);
    const itReport = await auditIDSDocument(xml, {
      locale: 'it',
      preview: { ids11: true },
    });
    assertSelfDescribing(itReport.issues, itLocale.audit);

    const keys = new Set(enReport.issues.map((i) => i.detail?.key));
    expect(keys.has('partOfEntityCount')).toBe(true);
    expect(keys.has('ids11FeatureFacetUriInApplicability')).toBe(true);
    expect(keys.has('ids11FeatureFacetInstructionsInApplicability')).toBe(true);
    expect(keys.has('predefinedTypePatternUnsafe')).toBe(true);
    expect(keys.has('dataTypeUnknown')).toBe(true);
    expect(keys.has('qtoReservedPrefix')).toBe(true);
    expect(keys.has('psetNotApplicable')).toBe(true);
    expect(keys.has('simpleValueLexicalMismatch')).toBe(true);
    expect(keys.has('restrictionBaseMismatch')).toBe(true);
    expect(keys.has('attributeComplexValue')).toBe(true);
    expect(keys.has('partOfOwnerInvalid')).toBe(true);

    // IDS 1.1 preview feature descriptions are fully localised (no English label leakage).
    const itInstrNotice = itReport.issues.find(
      (i) => i.detail?.key === 'ids11FeatureFacetInstructionsInApplicability'
    );
    expect(itInstrNotice?.message).not.toContain('instructions on applicability facets');
    expect(itInstrNotice?.message).toContain('sulle facet di applicabilità');
  });

  it('localises truncated entity lists for both applicable and required sides while preserving detail', async () => {
    const doc: IDSDocument = {
      info: { title: 'Truncated lists' },
      specifications: [
        {
          id: 's1',
          name: 'Disjoint large sets',
          ifcVersions: ['IFC4'],
          applicability: {
            facets: [
              {
                type: 'entity',
                name: {
                  type: 'enumeration',
                  values: [
                    'IFCWALL',
                    'IFCSLAB',
                    'IFCBEAM',
                    'IFCCOLUMN',
                    'IFCDOOR',
                    'IFCWINDOW',
                    'IFCROOF',
                  ],
                },
              },
            ],
          },
          requirements: [
            {
              id: 'r1',
              optionality: 'required',
              facet: {
                type: 'entity',
                name: {
                  type: 'enumeration',
                  values: [
                    'IFCSTAIR',
                    'IFCRAMP',
                    'IFCRAILING',
                    'IFCCOVERING',
                    'IFCPLATE',
                    'IFCMEMBER',
                    'IFCFOOTING',
                    'IFCPILE',
                  ],
                },
              },
            },
          ],
        },
      ],
    };

    const enReport = await auditIDSStructure(doc);
    const enIssue = enReport.issues.find((i) => i.detail?.key === 'entityRequirementImpossible');
    expect(enIssue?.detail?.required).toContain('… 3 more');
    expect(enIssue?.detail?.applicable).toContain('… 2 more');
    expect(enIssue?.message).toContain('… 3 more');
    expect(enIssue?.message).toContain('… 2 more');

    const expectedMore: Record<Exclude<SupportedLocale, 'en'>, [string, string]> = {
      de: ['… 3 weitere', '… 2 weitere'],
      fr: ['… 3 de plus', '… 2 de plus'],
      it: ['… altri 3', '… altri 2'],
      ru: ['… ещё 3', '… ещё 2'],
    };

    for (const code of ['de', 'fr', 'it', 'ru'] as const) {
      const report = await auditIDSStructure(doc, { locale: code });
      const issue = report.issues.find((i) => i.detail?.key === 'entityRequirementImpossible');
      // Preserves existing detail values unchanged.
      expect(issue?.detail?.required).toBe(enIssue?.detail?.required);
      expect(issue?.detail?.applicable).toBe(enIssue?.detail?.applicable);
      // Localises both required (3) and applicable (2) truncation suffixes.
      const [reqSuffix, appSuffix] = expectedMore[code];
      expect(issue?.message).toContain(reqSuffix);
      expect(issue?.message).toContain(appSuffix);
      expect(issue?.message).not.toContain(' more');
    }

    // Partial custom translator without audit.moreCount keeps the English suffix cleanly.
    const deBase = createTranslationService('de');
    const partial: TranslationService = {
      locale: 'de',
      t(key, params) {
        if (key === 'audit.moreCount') return key;
        return deBase.t(key, params);
      },
      describeFacet: deBase.describeFacet.bind(deBase),
      describeConstraint: deBase.describeConstraint.bind(deBase),
      describeRequirement: deBase.describeRequirement.bind(deBase),
      describeFailure: deBase.describeFailure.bind(deBase),
      getStatusText: deBase.getStatusText.bind(deBase),
      getOptionalityText: deBase.getOptionalityText.bind(deBase),
      getRelationDescription: deBase.getRelationDescription.bind(deBase),
    };
    const partialReport = await auditIDSStructure(doc, { translator: partial });
    const partialIssue = partialReport.issues.find(
      (i) => i.detail?.key === 'entityRequirementImpossible'
    );
    expect(partialIssue?.message).toContain('… 3 more');
    expect(partialIssue?.message).toContain('… 2 more');
    expect(partialIssue?.message).not.toContain('audit.moreCount');
  });

  it('localises repository-generated regex rejection reasons while preserving detail.reason', async () => {
    const longPattern = 'A'.repeat(260);
    const xml = wrapIds(`
      <specification name="RegexReasons" ifcVersion="IFC4">
        <applicability>
          <entity>
            <name><simpleValue>IFCWALL</simpleValue></name>
            <predefinedType>
              <xs:restriction base="xs:string">
                <xs:pattern value="${longPattern}"/>
              </xs:restriction>
            </predefinedType>
          </entity>
        </applicability>
        <requirements>
          <property>
            <propertySet><simpleValue>CustomPset</simpleValue></propertySet>
            <baseName><simpleValue>Code</simpleValue></baseName>
            <value>
              <xs:restriction base="xs:string">
                <xs:pattern value="\\q"/>
              </xs:restriction>
            </value>
          </property>
          <property>
            <propertySet><simpleValue>CustomPset</simpleValue></propertySet>
            <baseName><simpleValue>Block</simpleValue></baseName>
            <value>
              <xs:restriction base="xs:string">
                <xs:pattern value="\\p{IsNoSuchBlock}"/>
              </xs:restriction>
            </value>
          </property>
        </requirements>
      </specification>`);

    const enReport = await auditIDSDocument(xml);
    const enLength = enReport.issues.find((i) => i.detail?.key === 'predefinedTypePatternUnsafe');
    const enEscape = enReport.issues.find(
      (i) => i.detail?.key === 'patternUnverified' && i.detail?.pattern === '\\q'
    );
    const enBlock = enReport.issues.find(
      (i) => i.detail?.key === 'patternUnverified' && i.detail?.pattern === '\\p{IsNoSuchBlock}'
    );
    expect(enLength?.detail?.reason).toBe('exceeds 256-character limit');
    expect(enEscape?.detail?.reason).toBe('\\q is not a valid XSD regex escape');
    expect(enBlock?.detail?.reason).toBe(
      '\\p{IsNoSuchBlock} names no Unicode block XML Schema defines'
    );

    const expected: Record<
      Exclude<SupportedLocale, 'en'>,
      { length: string; escape: string; block: string }
    > = {
      de: {
        length: 'überschreitet das Limit von 256 Zeichen',
        escape: '\\q ist keine gültige XSD-Regex-Escape-Sequenz',
        block: '\\p{IsNoSuchBlock} benennt keinen von XML Schema definierten Unicode-Block',
      },
      fr: {
        length: 'dépasse la limite de 256 caractères',
        escape: "\\q n'est pas une séquence d'échappement regex XSD valide",
        block: '\\p{IsNoSuchBlock} ne désigne aucun bloc Unicode défini par XML Schema',
      },
      it: {
        length: 'supera il limite di 256 caratteri',
        escape: '\\q non è una sequenza di escape regex XSD valida',
        block: '\\p{IsNoSuchBlock} non indica alcun blocco Unicode definito da XML Schema',
      },
      ru: {
        length: 'превышает ограничение в 256 символов',
        escape: '\\q не является допустимой escape-последовательностью регулярного выражения XSD',
        block: '\\p{IsNoSuchBlock} не соответствует ни одному блоку Unicode, определённому в XML Schema',
      },
    };

    for (const code of ['de', 'fr', 'it', 'ru'] as const) {
      const report = await auditIDSDocument(xml, { locale: code });
      const lengthIssue = report.issues.find((i) => i.detail?.key === 'predefinedTypePatternUnsafe');
      const escapeIssue = report.issues.find(
        (i) => i.detail?.key === 'patternUnverified' && i.detail?.pattern === '\\q'
      );
      const blockIssue = report.issues.find(
        (i) => i.detail?.key === 'patternUnverified' && i.detail?.pattern === '\\p{IsNoSuchBlock}'
      );
      expect(lengthIssue?.detail?.reason).toBe(enLength?.detail?.reason);
      expect(escapeIssue?.detail?.reason).toBe(enEscape?.detail?.reason);
      expect(blockIssue?.detail?.reason).toBe(enBlock?.detail?.reason);

      expect(lengthIssue?.message).toContain(expected[code].length);
      expect(lengthIssue?.message).not.toContain('exceeds 256-character limit');
      expect(escapeIssue?.message).toContain(expected[code].escape);
      expect(escapeIssue?.message).not.toContain('is not a valid XSD regex escape');
      expect(blockIssue?.message).toContain(expected[code].block);
      expect(blockIssue?.message).not.toContain('names no Unicode block');
    }
  });

  it('localises invalid XSD escapes containing line terminators and DOMParser availability failures', async () => {
    const lineTermXml = wrapIds(`
      <specification name="LineTermEscape" ifcVersion="IFC4">
        <applicability>
          <entity><name><simpleValue>IFCWALL</simpleValue></name></entity>
        </applicability>
        <requirements>
          <property>
            <propertySet><simpleValue>CustomPset</simpleValue></propertySet>
            <baseName><simpleValue>Newline</simpleValue></baseName>
            <value>
              <xs:restriction base="xs:string">
                <xs:pattern value="\\&#10;"/>
              </xs:restriction>
            </value>
          </property>
          <property>
            <propertySet><simpleValue>CustomPset</simpleValue></propertySet>
            <baseName><simpleValue>LineSep</simpleValue></baseName>
            <value>
              <xs:restriction base="xs:string">
                <xs:pattern value="\\&#x2028;"/>
              </xs:restriction>
            </value>
          </property>
        </requirements>
      </specification>`);

    for (const code of ['de', 'fr', 'it', 'ru'] as const) {
      const report = await auditIDSDocument(lineTermXml, { locale: code });
      const unverified = report.issues.filter((i) => i.detail?.key === 'patternUnverified');
      expect(unverified).toHaveLength(2);
      for (const issue of unverified) {
        expect(issue.detail?.reason).toContain('is not a valid XSD regex escape');
        expect(issue.message).not.toContain('is not a valid XSD regex escape');
      }
    }

    // Exercise DOMParser unavailability end-to-end when both globalThis.DOMParser
    // and the Node fallback are absent.
    const savedDomParser = Object.getOwnPropertyDescriptor(globalThis, 'DOMParser');
    const savedGetBuiltin = Object.getOwnPropertyDescriptor(
      globalThis.process,
      'getBuiltinModule'
    );
    try {
      Object.defineProperty(globalThis, 'DOMParser', {
        value: undefined,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis.process, 'getBuiltinModule', {
        value: undefined,
        configurable: true,
        writable: true,
      });

      const enReport = await auditIDSDocument('<ids/>');
      expect(enReport.issues).toHaveLength(1);
      expect(enReport.issues[0].detail?.key).toBe('parseNoDomParser');
      expect(enReport.issues[0].detail?.reason).toBe(
        'Neither globalThis.DOMParser nor @xmldom/xmldom is available: this runtime has no globalThis.DOMParser and is not Node.'
      );

      for (const code of ['de', 'fr', 'it', 'ru'] as const) {
        const report = await auditIDSDocument('<ids/>', { locale: code });
        expect(report.issues).toHaveLength(1);
        expect(report.issues[0].detail?.reason).toBe(enReport.issues[0].detail?.reason);
        expect(report.issues[0].message).not.toContain('Neither globalThis.DOMParser');
        expect(report.issues[0].message).not.toContain('this runtime has no');
      }
    } finally {
      if (savedDomParser) Object.defineProperty(globalThis, 'DOMParser', savedDomParser);
      if (savedGetBuiltin) {
        Object.defineProperty(globalThis.process, 'getBuiltinModule', savedGetBuiltin);
      }
    }
  });
});
