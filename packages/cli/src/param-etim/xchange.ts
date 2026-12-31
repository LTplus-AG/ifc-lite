/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The parts of an ETIM xChange V2.0 file that the importer reads, each checked for the form that
 * the schema gives it. The schema itself is not in this repository: {@link XCHANGE_SCHEMA} says
 * which one the checks were written from.
 */

import { ETIM_DECIMAL } from './decimal.js';
import { shown } from '../param/finding.js';
import { Findings, type Budget } from './findings.js';
import { InputError, isObject, type JsonObject } from '../param/json-input.js';

/** The limits of the file. */
export const MAX_CATALOGUE_BYTES = 100 * 1024 * 1024;
/** xChange V2.0 nests about 12 deep. */
export const MAX_CATALOGUE_DEPTH = 32;

export const XCHANGE_SCHEMA = {
  title: 'ETIM xChange V2.0',
  file: 'ETIM xChange_Schema_V2.0-2025-11-27.json',
  sha256: '5d05577f392661397fbbeff7a1e0486796a515ae65afbe8ab069ab1c9697f20a',
  package: 'https://www.etim-international.com/wp-content/uploads/2025/11/ETIM-xChange_V2.0-2026-04-30.zip',
  packageSha256: '002d047aba9d03c645d94e144e421a7a937666ce85c16f97c402dc16d67e27c2',
} as const;

/** One feature with the members that hold its value, by their name in the file. */
export interface XFeature {
  code: string;
  path: string;
  /** Only the members present: strings, and a boolean for `EtimValueLogical`. */
  values: Readonly<Record<string, string | boolean>>;
  matrix: boolean;
  details: boolean;
  reasonNoValue?: string;
}

export interface XPort { code: string; path: string; connectionType?: string; features: XFeature[] }

export interface XEntry {
  path: string;
  product?: { code: string; version?: string };
  modelling?: { code: string; version?: string };
  features: XFeature[];
  ports: XPort[];
}

export interface XProduct {
  path: string;
  maker: string;
  article: string;
  gtins: string[];
  gln?: string;
  validFrom?: string;
  validTo?: string;
  status?: string;
  descriptions: { language?: string; text: string }[];
  /** Article numbers of the products that replace this one. */
  successors: string[];
  entries: XEntry[];
  /** Where the product breaks the schema. */
  faults: Findings;
}

export interface XCatalogue {
  /** The language of texts that name none, when the file has exactly one. */
  language?: string;
  /** Every product with one of the two classes. */
  products: XProduct[];
  /** The products of other classes, which are not read further. */
  otherProducts: number;
}

/** Half of a character: no text that JSON in UTF-8 can hold. */
const LONE_SURROGATE = /\p{Surrogate}/u;
const LANGUAGE = /^[a-z]{2}-[A-Z]{2}$/;
const VALUE_FORMS: Readonly<Record<string, RegExp>> = {
  EtimValueCode: /^EV[0-9]{6}$/,
  EtimValueNumeric: ETIM_DECIMAL,
  EtimValueRangeLower: ETIM_DECIMAL,
  EtimValueRangeUpper: ETIM_DECIMAL,
  EtimValueCoordinateX: ETIM_DECIMAL,
  EtimValueCoordinateY: ETIM_DECIMAL,
  EtimValueCoordinateZ: ETIM_DECIMAL,
};
const COORDINATE = /^EtimValueCoordinate[XYZ]$/;

/** Five packages of the greatest size: a bound on the products of one report. */
const MAX_PRODUCTS = 50_000;
/** Far above any class or product, and a bound on what one product can take. */
const MAX_ITEMS = 10_000;

/** The members of each object that the importer reads. The schema allows no others. */
const MEMBERS = {
  file: ['SchemaVersion', 'CatalogueId', 'CatalogueName', 'CatalogueVersion', 'ContractReferenceNumber', 'CatalogueType', 'ChangeReferenceCatalogueVersion', 'GenerationDate', 'NameDataCreator', 'EmailDataCreator', 'BuyerName', 'BuyerIdGln', 'BuyerIdDuns', 'DatapoolName', 'DatapoolGln', 'CatalogueValidityStart', 'CatalogueValidityEnd', 'Country', 'Language', 'CurrencyCode', 'CountrySpecificExtensions', 'Supplier'],
  supplier: ['SupplierName', 'SupplierIdGln', 'SupplierIdDuns', 'SupplierVatNo', 'SupplierAttachments', 'Product'],
  product: ['ProductIdentification', 'ProductDetails', 'ProductRelations', 'Legislation', 'LcaEnvironmental', 'ProductAttachments', 'EtimClassification', 'OtherClassifications', 'ProductCountrySpecificFields', 'ProductCountrySpecificExtensions', 'TradeItem'],
  identification: ['ManufacturerIdGln', 'ManufacturerIdDuns', 'ManufacturerName', 'ManufacturerShortname', 'ManufacturerProductNumber', 'ProductGtin', 'UnbrandedProduct', 'BrandName', 'BrandDetails', 'ProductAnnouncementDate', 'ProductValidityDate', 'ProductObsolescenceDate', 'CustomsCommodityCode', 'FactorCustomsCommodityCode', 'CountryOfOrigin'],
  details: ['ProductStatus', 'ProductType', 'CustomisableProduct', 'ProductDescriptions', 'HasSerialNumber', 'WarrantyConsumer', 'WarrantyBusiness', 'RelatedManufacturerProductGroup'],
  description: ['DescriptionLanguage', 'MinimalProductDescription', 'UniqueMainProductDescription', 'FullProductDescription', 'ProductMarketingText', 'ProductSpecificationText', 'ProductApplicationInstructions', 'ProductKeyword', 'ProductPageUrl'],
  relation: ['RelationType', 'RelatedProducts'],
  related: ['RelatedManufacturerProductNumber', 'RelatedProductGtin', 'RelatedProductQuantity'],
  entry: ['EtimReleaseVersion', 'EtimClassCode', 'EtimClassVersion', 'EtimDynamicReleaseDate', 'EtimFeatures', 'EtimModellingClassCode', 'EtimModellingClassVersion', 'EtimModellingPorts'],
  port: ['EtimModellingPortcode', 'EtimModellingConnectionTypeCode', 'EtimModellingConnectionTypeVersion', 'EtimModellingFeatures'],
} as const;

const RELATION = /^(?:ACCESSORY|CONSISTS_OF|CONSUMABLES|CROSS-SELLING|MAIN_PRODUCT|MANDATORY|PREDECESSOR|REFURBISHED|SELECT|SIMILAR|SPAREPART|SUCCESSOR|UPSELLING|USED|OTHER)$/;

/** Reads members of one product and notes each that has another form, so that all are reported. */
class Shape {
  readonly faults: Findings;
  constructor(budget: Budget) {
    this.faults = new Findings(budget);
  }

  fault(path: string, what: string): undefined {
    this.faults.add({ code: 'schema', path, message: `does not fit ${XCHANGE_SCHEMA.title}: ${what}` });
    return undefined;
  }
  text(from: JsonObject, name: string, path: string, form: RegExp | number): string | undefined {
    const value = from[name];
    if (value === undefined) return undefined;
    const good = typeof value === 'string' && !LONE_SURROGATE.test(value)
      && (typeof form === 'number' ? value.trim() !== '' && [...value].length <= form : form.test(value));
    return good ? value : this.fault(`${path}/${name}`, shown(value));
  }
  /** `form` is a pattern, or the greatest length of a text. */
  needed(from: JsonObject, name: string, path: string, form: RegExp | number): string {
    if (from[name] === undefined) this.fault(path, `${name} is missing`);
    return this.text(from, name, path, form) ?? '';
  }
  whole(from: JsonObject, name: string, path: string, least: number): string | undefined {
    const value = from[name];
    if (value === undefined) return undefined;
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= least ? String(value) : this.fault(`${path}/${name}`, shown(value));
  }
  date(from: JsonObject, name: string, path: string): string | undefined {
    const value = this.text(from, name, path, /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/);
    if (value === undefined) return undefined;
    const day = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(value) ? value : this.fault(`${path}/${name}`, shown(value));
  }
  objects(from: JsonObject, name: string, path: string): [JsonObject, string][] {
    const value = from[name];
    if (value === undefined) return [];
    if (!Array.isArray(value)) {
      this.fault(`${path}/${name}`, 'not a list');
      return [];
    }
    if (value.length > MAX_ITEMS) {
      this.fault(`${path}/${name}`, `a list of ${value.length}, and no more than ${MAX_ITEMS} are read`);
      return [];
    }
    return value.flatMap((item, i): [JsonObject, string][] => {
      const at = `${path}/${name}/${i}`;
      if (isObject(item)) return [[item, at]];
      this.fault(at, 'not an object');
      return [];
    });
  }
  /** A misspelt member would otherwise read as a value that is not stated. */
  only(from: JsonObject, path: string, names: readonly string[]): void {
    for (const name of Object.keys(from)) if (!names.includes(name)) this.fault(path, `the member ${shown(name)} is not in the schema`);
  }
}

export function readCatalogue(value: unknown, name: string, classes: { product: string; modelling: string }, budget: Budget): XCatalogue {
  const refuse = (what: string): never => { throw new InputError(`${name}: ${what}`); };
  const only = (object: JsonObject, path: string, names: readonly string[]) => {
    const other = Object.keys(object).find((key) => !names.includes(key));
    if (other !== undefined) refuse(`${path}/${shown(other)} is not in the schema of ${XCHANGE_SCHEMA.title}`);
  };
  if (!isObject(value)) return refuse('is not an ETIM xChange file');
  if (value.SchemaVersion !== '2.0') refuse(`SchemaVersion is ${shown(value.SchemaVersion)}, and only ${XCHANGE_SCHEMA.title} is read`);
  if (value.CatalogueType !== 'FULL') refuse(`CatalogueType is ${shown(value.CatalogueType)}. Only a FULL catalogue is imported, since one with changes does not hold every product`);
  only(value, '', MEMBERS.file);
  for (const member of ['CatalogueId', 'CatalogueValidityStart']) if (typeof value[member] !== 'string') refuse(`${member} is missing`);
  const languages = value.Language;
  if (!Array.isArray(languages) || !languages.every((l) => typeof l === 'string' && LANGUAGE.test(l))) refuse('Language is not a list of languages');
  if (!Array.isArray(value.Supplier) || value.Supplier.length === 0) return refuse('Supplier is missing or empty');
  const catalogue: XCatalogue = { products: [], otherProducts: 0 };
  if ((languages as string[]).length === 1) catalogue.language = (languages as string[])[0];
  value.Supplier.forEach((supplier: unknown, s) => {
    if (!isObject(supplier) || !Array.isArray(supplier.Product)) return refuse(`/Supplier/${s} has no list of products`);
    only(supplier, `/Supplier/${s}`, MEMBERS.supplier);
    if (typeof supplier.SupplierName !== 'string') refuse(`/Supplier/${s}/SupplierName is missing`);
    supplier.Product.forEach((product: unknown, p) => {
      const path = `/Supplier/${s}/Product/${p}`;
      if (!isObject(product)) return refuse(`${path} is not an object`);
      if (!hasClass(product, classes)) {
        catalogue.otherProducts++;
        return;
      }
      if (catalogue.products.length === MAX_PRODUCTS) refuse(`has more than ${MAX_PRODUCTS} products of ${classes.product} or ${classes.modelling}. Split the file`);
      catalogue.products.push(readProduct(product, path, new Shape(budget)));
    });
  });
  return catalogue;
}

function hasClass(product: JsonObject, classes: { product: string; modelling: string }): boolean {
  const entries = product.EtimClassification;
  // Without a classification, a member that the schema does not know can be the misspelt one.
  if (entries === undefined) return Object.keys(product).some((name) => !(MEMBERS.product as readonly string[]).includes(name));
  // A form that cannot be read is not another class: the product is read and refused.
  return !Array.isArray(entries) || entries.some((e) => !isObject(e) || typeof e.EtimClassCode !== 'string' || e.EtimClassCode === classes.product
    || e.EtimModellingClassCode === classes.modelling || Object.keys(e).some((name) => !(MEMBERS.entry as readonly string[]).includes(name)));
}

function readProduct(product: JsonObject, path: string, shape: Shape): XProduct {
  shape.only(product, path, MEMBERS.product);
  const at = `${path}/ProductIdentification`;
  const id = isObject(product.ProductIdentification) ? product.ProductIdentification : {};
  if (id !== product.ProductIdentification) shape.fault(at, 'missing or not an object');
  const details = isObject(product.ProductDetails) ? product.ProductDetails : {};
  if (product.ProductDetails !== undefined && details !== product.ProductDetails) shape.fault(`${path}/ProductDetails`, 'not an object');
  shape.only(id, at, MEMBERS.identification);
  shape.only(details, `${path}/ProductDetails`, MEMBERS.details);
  if (product.ProductDetails !== undefined && details.ProductDescriptions === undefined) shape.fault(`${path}/ProductDetails`, 'ProductDescriptions is missing');
  const gtins = id.ProductGtin ?? [];
  const gtinForm = (g: unknown): g is string => typeof g === 'string' && /^[0-9]{8,14}$/.test(g);
  const out: XProduct = {
    path,
    // Two spellings of one name, with the accent apart or not, are one maker.
    maker: shape.needed(id, 'ManufacturerName', at, 80).normalize('NFC'),
    article: shape.needed(id, 'ManufacturerProductNumber', at, 35),
    gtins: Array.isArray(gtins) && gtins.every(gtinForm) ? gtins : (shape.fault(`${at}/ProductGtin`, shown(gtins)), []),
    gln: shape.text(id, 'ManufacturerIdGln', at, /^[0-9]{13}$/),
    validFrom: shape.date(id, 'ProductValidityDate', at),
    validTo: shape.date(id, 'ProductObsolescenceDate', at),
    status: shape.text(details, 'ProductStatus', `${path}/ProductDetails`, /^(?:PRE-LAUNCH|ACTIVE|ON HOLD|PLANNED WITHDRAWAL|OBSOLETE)$/),
    descriptions: shape.objects(details, 'ProductDescriptions', `${path}/ProductDetails`).map(([d, where]) => {
      shape.only(d, where, MEMBERS.description);
      return { language: shape.text(d, 'DescriptionLanguage', where, LANGUAGE), text: shape.needed(d, 'MinimalProductDescription', where, 80) };
    }),
    successors: shape.objects(product, 'ProductRelations', path).flatMap(([relation, where]) => readRelation(shape, relation, where)),
    entries: shape.objects(product, 'EtimClassification', path).map(([entry, where]) => readEntry(shape, entry, where)),
    faults: shape.faults,
  };
  return out;
}

/** The products that replace this one. Every relation is checked, since a misspelt type would hide a successor. */
function readRelation(shape: Shape, relation: JsonObject, path: string): string[] {
  shape.only(relation, path, MEMBERS.relation);
  if (relation.RelatedProducts === undefined) shape.fault(path, 'RelatedProducts is missing');
  const type = shape.needed(relation, 'RelationType', path, RELATION);
  const numbers = shape.objects(relation, 'RelatedProducts', path).map(([related, at]) => {
    shape.only(related, at, MEMBERS.related);
    return shape.needed(related, 'RelatedManufacturerProductNumber', at, 35);
  });
  return type === 'SUCCESSOR' ? numbers : [];
}

function readEntry(shape: Shape, entry: JsonObject, path: string): XEntry {
  shape.only(entry, path, MEMBERS.entry);
  shape.needed(entry, 'EtimReleaseVersion', path, /^(?:[0-9]{1,2}\.[0-9]|DYNAMIC)$/);
  const out: XEntry = {
    path,
    product: { code: shape.needed(entry, 'EtimClassCode', path, /^EC[0-9]{6}$/), version: shape.whole(entry, 'EtimClassVersion', path, 1) },
    features: shape.objects(entry, 'EtimFeatures', path).map(([f, at]) => readFeature(shape, f, at, false)),
    ports: shape.objects(entry, 'EtimModellingPorts', path).map(([port, at]) => {
      shape.only(port, at, MEMBERS.port);
      if (port.EtimModellingPortcode === undefined) shape.fault(at, 'EtimModellingPortcode is missing');
      return {
        code: shape.whole(port, 'EtimModellingPortcode', at, 0) ?? '',
        path: at,
        connectionType: shape.text(port, 'EtimModellingConnectionTypeCode', at, /^CT[0-9]{6}$/),
        features: shape.objects(port, 'EtimModellingFeatures', at).map(([f, where]) => readFeature(shape, f, where, true)),
      };
    }),
  };
  const modelling = shape.text(entry, 'EtimModellingClassCode', path, /^MC[0-9]{6}$/);
  const version = shape.whole(entry, 'EtimModellingClassVersion', path, 1);
  if (modelling !== undefined) out.modelling = { code: modelling, version };
  return out;
}

function readFeature(shape: Shape, feature: JsonObject, path: string, modelling: boolean): XFeature {
  const forms = Object.keys(VALUE_FORMS).filter((name) => modelling || !COORDINATE.test(name));
  shape.only(feature, path, ['EtimFeatureCode', 'EtimValueLogical', ...forms, ...(modelling ? ['EtimValueMatrix'] : ['EtimValueDetails', 'ReasonNoValue'])]);
  const values: Record<string, string | boolean> = {};
  for (const name of forms) {
    const value = shape.text(feature, name, path, VALUE_FORMS[name]!);
    if (value !== undefined) values[name] = value;
  }
  const logical = feature.EtimValueLogical;
  if (typeof logical === 'boolean') values.EtimValueLogical = logical;
  else if (logical !== undefined) shape.fault(`${path}/EtimValueLogical`, shown(logical));
  return {
    code: shape.needed(feature, 'EtimFeatureCode', path, modelling ? /^EF(?:[0-9]{6}|I[0-9]{5})$/ : /^EF(?:[0-9]{6}|I[0-9]{5}|[A-Z]{2}[0-9]{4})$/),
    path,
    values,
    matrix: feature.EtimValueMatrix !== undefined,
    details: feature.EtimValueDetails !== undefined,
    reasonNoValue: shape.text(feature, 'ReasonNoValue', path, /^(?:MV|NA|UN)$/),
  };
}
