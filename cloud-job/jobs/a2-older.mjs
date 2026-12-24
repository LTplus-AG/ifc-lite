// A room written by the new packages, read, edited and saved by the packages of main.
import { createRequire } from 'node:module'; import { pathToFileURL } from 'node:url';
const NEW = process.argv[2], OLD = process.argv[3];
const load = (r, p) => import(pathToFileURL(`${r}/packages/${p}/dist/index.js`).href);
const yjs = (r) => import(pathToFileURL(createRequire(`${r}/packages/collab/dist/index.js`).resolve('yjs').replace(/dist\/yjs\.cjs$/, 'dist/yjs.mjs')).href);
const [nc, oc, ny, oy, ne, oe, np, op, nm, om] = await Promise.all([load(NEW, 'collab'), load(OLD, 'collab'), yjs(NEW), yjs(OLD), load(NEW, 'export'), load(OLD, 'export'), load(NEW, 'parser'), load(OLD, 'parser'), load(NEW, 'mutations'), load(OLD, 'mutations')]);
const walls = ['wall', '/wall', '//wall', 'a/wall'];
const file = JSON.stringify({ header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'a', timestamp: 't' }, imports: [], schemas: {}, data: [
  { path: 'project', children: { s: 'storey' }, attributes: { 'bsi::ifc::class': { code: 'IfcProject', uri: '' } } }, { path: 'storey', children: Object.fromEntries(walls.map((p, i) => [`w${i}`, p])), attributes: { 'bsi::ifc::class': { code: 'IfcBuildingStorey', uri: '' } } },
  ...walls.map((p) => ({ path: p, attributes: { 'bsi::ifc::class': { code: 'IfcWall', uri: '' }, 'bsi::ifc::prop::Name': p, 'bsi::ifc::system::partofsystem': { ref: 'sys' } } })),
  { path: 'sys', attributes: { 'bsi::ifc::class': { code: 'IfcSystem', uri: '' } } } ] });
const room = nc.createCollabDoc();
nc.seedFromIfcx(room, file, { slot: nc.createModelSlot(room, 'm0', { name: 'm', order: 0, paths: 'verbatim' }) });
const old = oc.createCollabDoc(); oy.applyUpdate(old, ny.encodeStateAsUpdate(room));
const read = async (c, p, doc) => { const slot = c.listModelSlots(doc)[0]; const b = new TextEncoder().encode(JSON.stringify(c.snapshotToIfcx(doc, { slot }))).buffer; return { slot, store: p.buildIfcxDataStore(await p.parseIfcx(b), b) }; };
const names = (s) => Array.from(s.entities.expressId).slice(0, s.entities.count).map((id) => `${s.entities.getGlobalId(id)} "${s.entities.getName(id)}" "${s.entities.getDescription(id)}"`);
const o = await read(oc, op, old);
console.log('older viewer: slot', JSON.stringify(o.slot)); console.log('older viewer sees', names(o.store));
oc.setAttribute(old, '/m0//wall', 'bsi::ifc::prop::Description', 'by the older viewer'); ny.applyUpdate(room, oy.encodeStateAsUpdate(old));
nc.setAttribute(room, '/m0/wall', 'bsi::ifc::prop::Description', 'by the new viewer'); oy.applyUpdate(old, ny.encodeStateAsUpdate(room));
console.log('new viewer after both edits', names((await read(nc, np, room)).store)); const again = await read(oc, op, old); console.log('older viewer after both edits', names(again.store));
const save = (e, s, prefix) => JSON.parse(new e.Ifc5Exporter(s).export({ stripPathPrefix: prefix }).content).data.filter((n) => n.attributes?.['bsi::ifc::class']).map((n) => n.path);
console.log('saved by the older viewer', save(oe, again.store, '/m0')); console.log('saved by the new viewer', save(ne, (await read(nc, np, room)).store, '/m0/'));
// The older viewer rewrites the slot record when somebody changes its spatial context.
const m = old.getMap('models'); m.set('m0', { ...m.get('m0'), spatialContext: { a: 1 } }); ny.applyUpdate(room, oy.encodeStateAsUpdate(old)); console.log('entry after the older viewer wrote the slot:', nc.getModelSlot(room, 'm0').paths);
