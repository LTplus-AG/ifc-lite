/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { afterEach, test } from 'node:test';
import { act } from 'react';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { cleanup, click, render, type, waitFor } from '@/test/render';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { useViewerStore } from '@/store';
import { DEFAULT_INFLUX_CONFIG, INFLUX_CONFIG_KEY, readInfluxConfig, saveInfluxConfig } from '@/lib/influx/config';
import { InfluxPanel } from './InfluxPanel';

const originalFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = originalFetch; localStorage.clear(); });

test('#8090 selected real IFC space shows latest/history, ambiguity stays explicit and save excludes token', async () => {
  const source = await readFile(new URL('../../../../public/samples/building-architecture.ifc', import.meta.url));
  const parsed = await new IfcParser().parseColumnar(new Uint8Array(source).buffer);
  const roomId = parsed.entities.getExpressIdByGlobalId('0xY$LvXaDEswJDk_VU74C_');
  const model = { ...fixtureModel('building'), ifcDataStore: parsed, maxExpressId: parsed.entities.expressId.reduce((max, id) => Math.max(max, id), 0) };
  useViewerStore.setState({ ...fixtureModels(model), selectedEntityId: roomId, mutationViews: new Map() });
  const token = 'panel-token-must-not-persist';
  const csv = await readFile(new URL('../../../../../../examples/headless-workflows/influx-demo.csv', import.meta.url), 'utf8');
  let requests = 0;
  globalThis.fetch = async (url, init) => {
    requests++;
    assert.equal(String(url), 'http://localhost:8086/api/v2/query?org=spike');
    assert.match(JSON.parse(String(init?.body)).query, /range\(start: -60m\)/, '#11990 default stays the last hour');
    assert.equal(new Headers(init?.headers).get('Authorization'), `Token ${token}`);
    return new Response(csv);
  };
  const ui = render(<InfluxPanel />);
  const values = ['http://localhost:8086', 'spike', 'monitoring', 'environment', 'temperature', 'ifc_guid', '°C', token];
  const inputs = ui.querySelectorAll('input');
  assert.equal(inputs.length, values.length + 4, 'connection fields, token, the match-attribute radios, then the optional start and end');
  values.forEach((value, index) => type(inputs[index], value));
  assert.equal(inputs[7].type, 'password');
  click(ui.querySelector('button')!);
  await waitFor(() => Boolean(ui.querySelector('svg[aria-label]')), 'real selected space history');
  assert.equal(requests, 1);
  assert.match(ui.textContent ?? '', /Latest: 22.5 °C/);
  assert.match(ui.textContent ?? '', /living room/);
  assert.equal(ui.querySelector('svg')?.getAttribute('aria-label'), 'History for living room: 3 samples');
  assert.equal(ui.querySelector('svg title')?.textContent, 'History for living room: 3 samples');
  assert.match(ui.querySelector('output')?.textContent ?? '', /6 samples/);
  assert.equal(ui.querySelector('polyline')?.getAttribute('points')?.split(' ').length, 3);
  assert.match(ui.textContent ?? '', /Ambiguous series \(2\)/);
  assert.match(ui.textContent ?? '', /hall-a/);
  assert.match(ui.textContent ?? '', /hall-b/);
  assert.match(ui.textContent ?? '', /Unmatched series \(1\)/);
  const saved = localStorage.getItem(INFLUX_CONFIG_KEY)!;
  assert.equal(JSON.parse(saved).bucket, 'monitoring');
  assert.equal(saved.includes(token), false);
  assert.equal(saved.includes('token'), false);

  // A competing entity in a second model must invalidate a previously unique
  // match; selection resolution also survives a nonzero federation offset.
  const second = { ...model, id: 'second', idOffset: 1_000_000 };
  act(() => useViewerStore.setState({ models: new Map([['building', model], ['second', second]]), selectedEntityId: roomId }));
  assert.doesNotMatch(ui.textContent ?? '', /Latest: 22.5/);
  assert.match(ui.textContent ?? '', /Ambiguous series \(3\)/);
  act(() => useViewerStore.setState({ ...fixtureModels(second), selectedEntityId: roomId + second.idOffset }));
  assert.match(ui.textContent ?? '', /Latest: 22.5/);
  globalThis.fetch = async () => { throw new TypeError(`network failure ${token}`); };
  click(ui.querySelector('button')!);
  await waitFor(() => Boolean(ui.querySelector('[role="alert"]')), 'CORS guidance');
  assert.match(ui.querySelector('[role="alert"]')?.textContent ?? '', /allow this viewer origin/);
  assert.equal(ui.textContent?.includes(token), false);
  assert.equal(localStorage.getItem(INFLUX_CONFIG_KEY)?.includes(token), false);
});

// #8297: token overlap must never corrupt a previously saved connection.
test('#8297 short and URI-encoded tokens skip persistence without rewriting fields', () => {
  const previous = { ...DEFAULT_INFLUX_CONFIG, url: 'https://monitor.example.org', org: 'o', bucket: 'monitoring', measurement: 'm', field: 'f' };
  saveInfluxConfig(previous, 'safe-token');
  const saved = localStorage.getItem(INFLUX_CONFIG_KEY);
  assert.deepEqual(JSON.parse(saved!), previous);
  for (const [token, url] of [['x', 'https://influx.example.com'], ['a/b', 'https://example.org/a%2Fb'], ['a/b', 'https://example.org/a%2fb']]) {
    const config = { ...previous, url };
    saveInfluxConfig(config, token);
    assert.equal(localStorage.getItem(INFLUX_CONFIG_KEY), saved);
    assert.equal(config.url, url);
    localStorage.removeItem(INFLUX_CONFIG_KEY);
    saveInfluxConfig(config, token);
    assert.equal(localStorage.getItem(INFLUX_CONFIG_KEY), null);
    localStorage.setItem(INFLUX_CONFIG_KEY, saved!);
  }
});

test('#8297 a URL the query would reject (credentials, query string) is never persisted', () => {
  localStorage.removeItem(INFLUX_CONFIG_KEY);
  const valid = { ...DEFAULT_INFLUX_CONFIG, org: 'o', bucket: 'b', measurement: 'm', field: 'f' };
  for (const url of ['https://alice:password@influx.example.com', 'https://influx.example.com/?token=other-secret']) {
    saveInfluxConfig({ ...valid, url }, 'safe-token');
    assert.equal(localStorage.getItem(INFLUX_CONFIG_KEY), null, url);
  }
  saveInfluxConfig({ ...valid, url: 'https://influx.example.com' }, 'safe-token');
  assert.notEqual(localStorage.getItem(INFLUX_CONFIG_KEY), null, 'a queryable config is saved');
});

// #8297: first-open Load must work when the optional display unit stays blank.
test('#8297 Load accepts the default blank display unit', async () => {
  useViewerStore.setState({ ...fixtureModels(), ifcDataStore: null, selectedEntityId: null, mutationViews: new Map() });
  let requests = 0;
  globalThis.fetch = async () => { requests++; return new Response(''); };
  const ui = render(<InfluxPanel />);
  const inputs = ui.querySelectorAll('input');
  const values = ['http://localhost:8086', 'spike', 'monitoring', 'environment', 'temperature', 'ifc_guid'];
  values.forEach((value, index) => type(inputs[index], value));
  assert.equal(inputs[6].value, '');
  type(inputs[7], 'valid-token-8297');
  click(ui.querySelector('button')!);
  await waitFor(() => Boolean(ui.querySelector('output')), 'Load with a blank unit');
  assert.equal(requests, 1);
  assert.match(ui.querySelector('output')?.textContent ?? '', /Loaded 0 samples/);
  assert.equal(ui.querySelector('[role="alert"]'), null);
  assert.equal(JSON.parse(localStorage.getItem(INFLUX_CONFIG_KEY)!).unit, '');
});

test('#11991 a series tagged by room name matches the selected space by Name; shared names stay ambiguous', async () => {
  const source = await readFile(new URL('../../../../public/samples/building-architecture.ifc', import.meta.url));
  const parsed = await new IfcParser().parseColumnar(new Uint8Array(source).buffer);
  const roomId = parsed.entities.getExpressIdByGlobalId('0xY$LvXaDEswJDk_VU74C_');
  const model = { ...fixtureModel('building'), ifcDataStore: parsed, maxExpressId: parsed.entities.expressId.reduce((max, id) => Math.max(max, id), 0) };
  useViewerStore.setState({ ...fixtureModels(model), selectedEntityId: roomId, mutationViews: new Map() });
  const header = ',result,table,_time,_value,_measurement,_field,room\n';
  const line = (value: string, room: string) => `,,0,2026-10-24T10:00:00.000000001Z,${value},environment,temperature,${room}\n`;
  // One series is tagged with the room's GlobalId, one with its Name; the values differ so the matched one is identifiable.
  let csv = header + line('21.5', '0xY$LvXaDEswJDk_VU74C_') + line('30', 'living room');
  globalThis.fetch = async () => new Response(csv);
  const ui = render(<InfluxPanel />);
  const inputs = ui.querySelectorAll('input');
  ['http://localhost:8086', 'spike', 'monitoring', 'environment', 'temperature'].forEach((value, index) => type(inputs[index], value));
  const tagKey = [...ui.querySelectorAll('label')].find(label => label.textContent?.startsWith('Tag key'))?.querySelector('input');
  assert.ok(tagKey, 'the tag key input is found by its label');
  type(tagKey, 'room');
  type(inputs[7], 'valid-token-11991');
  const load = async (expected: RegExp) => { click(ui.querySelector('button')!); await waitFor(() => expected.test(ui.textContent ?? ''), String(expected)); };
  const latestCount = () => (ui.textContent?.match(/Latest:/g) ?? []).length;
  // Default attribute is GlobalId: only the GlobalId-tagged series matches.
  await load(/Latest: 21.5/);
  const saved = () => JSON.parse(localStorage.getItem(INFLUX_CONFIG_KEY)!);
  assert.equal(saved().guidTag, 'room');
  assert.equal(saved().matchAttribute, 'GlobalId');
  assert.equal(latestCount(), 1);
  assert.match(ui.textContent ?? '', /Unmatched series \(1\)/);
  assert.match(ui.textContent ?? '', /living room/);
  click(ui.querySelector('input[type="radio"][value="Name"]')!);
  await load(/Latest: 30/);
  assert.equal(latestCount(), 1);
  assert.doesNotMatch(ui.textContent ?? '', /Latest: 21.5/);
  assert.match(ui.textContent ?? '', /Unmatched series \(1\)/);
  assert.equal(saved().matchAttribute, 'Name');
  // Two series for one name stay ambiguous; nothing is chosen.
  csv = ',result,table,_time,_value,_measurement,_field,room,device\n'
    + ',,0,2026-10-24T10:00:00.000000001Z,21.5,environment,temperature,living room,a\n'
    + ',,0,2026-10-24T10:00:00.000000001Z,22,environment,temperature,living room,b\n';
  await load(/Ambiguous series \(2\)/);
  assert.doesNotMatch(ui.textContent ?? '', /Latest:/);
});

test('#11991 an unknown saved matchAttribute falls back to GlobalId', () => {
  localStorage.setItem(INFLUX_CONFIG_KEY, JSON.stringify({ ...DEFAULT_INFLUX_CONFIG, matchAttribute: 'Description' }));
  assert.equal(readInfluxConfig().matchAttribute, 'GlobalId');
  localStorage.setItem(INFLUX_CONFIG_KEY, JSON.stringify({ ...DEFAULT_INFLUX_CONFIG, matchAttribute: 'Name' }));
  assert.equal(readInfluxConfig().matchAttribute, 'Name');
});

test('#11991 the closed matchAttribute choice is not scanned for the token', () => {
  const config = { ...DEFAULT_INFLUX_CONFIG, url: 'https://influx.example.com', org: 'o', bucket: 'b', measurement: 'm', field: 'f', matchAttribute: 'Name' as const };
  saveInfluxConfig(config, 'Name');
  assert.equal(JSON.parse(localStorage.getItem(INFLUX_CONFIG_KEY)!).matchAttribute, 'Name');
});

test('#11991 a token equal to a matchAttribute value does not block Load', async () => {
  useViewerStore.setState({ ...fixtureModels(), ifcDataStore: null, selectedEntityId: null, mutationViews: new Map() });
  let requests = 0;
  globalThis.fetch = async () => { requests++; return new Response(''); };
  const ui = render(<InfluxPanel />);
  const inputs = ui.querySelectorAll('input');
  ['http://localhost:8086', 'spike', 'monitoring', 'environment', 'temperature', 'ifc_guid'].forEach((value, index) => type(inputs[index], value));
  type(inputs[7], 'GlobalId');
  click(ui.querySelector('button')!);
  await waitFor(() => Boolean(ui.querySelector('output')), 'Load with a token equal to the default attribute');
  assert.equal(requests, 1);
  assert.equal(ui.querySelector('[role="alert"]'), null);
});

test('#11991 renaming an element after Load re-evaluates Name matches', async () => {
  const source = await readFile(new URL('../../../../public/samples/building-architecture.ifc', import.meta.url));
  const parsed = await new IfcParser().parseColumnar(new Uint8Array(source).buffer);
  const roomId = parsed.entities.getExpressIdByGlobalId('0xY$LvXaDEswJDk_VU74C_')!;
  const model = { ...fixtureModel('building'), ifcDataStore: parsed, maxExpressId: parsed.entities.expressId.reduce((max, id) => Math.max(max, id), 0) };
  const view = new MutablePropertyView(null, 'building');
  useViewerStore.setState({ ...fixtureModels(model), selectedEntityId: roomId, mutationViews: new Map([['building', view]]) });
  globalThis.fetch = async () => new Response(',result,table,_time,_value,_measurement,_field,room\n,,0,2026-10-24T10:00:00.000000001Z,21.5,environment,temperature,living room\n');
  const ui = render(<InfluxPanel />);
  const inputs = ui.querySelectorAll('input');
  ['http://localhost:8086', 'spike', 'monitoring', 'environment', 'temperature', 'room'].forEach((value, index) => type(inputs[index], value));
  type(inputs[7], 'valid-token-rename');
  click(ui.querySelector('input[type="radio"][value="Name"]')!);
  click(ui.querySelector('button')!);
  await waitFor(() => /Latest: 21.5/.test(ui.textContent ?? ''), 'match before the rename');
  view.setAttribute(roomId, 'Name', 'renamed room');
  await act(async () => { useViewerStore.setState({ mutationVersion: useViewerStore.getState().mutationVersion + 1 }); });
  await waitFor(() => !/Latest: 21.5/.test(ui.textContent ?? ''), 'the series no longer matches the renamed element');
  assert.match(ui.textContent ?? '', /Unmatched series \(1\)/);
});

test('#11990 a start/end range reaches the query; an empty range is refused before any request', async () => {
  useViewerStore.setState({ ...fixtureModels(), ifcDataStore: null, selectedEntityId: null, mutationViews: new Map() });
  const bodies: string[] = [];
  globalThis.fetch = async (_url, init) => { bodies.push(String(init?.body)); return new Response(''); };
  const ui = render(<InfluxPanel />);
  const inputs = ui.querySelectorAll('input');
  ['http://localhost:8086', 'spike', 'monitoring', 'environment', 'temperature', 'ifc_guid'].forEach((value, index) => type(inputs[index], value));
  type(inputs[7], 'valid-token-11990');
  assert.equal(inputs[10].type, 'datetime-local');
  type(inputs[10], '2026-01-01T10:00');
  type(inputs[11], '2026-01-01T10:00');
  click(ui.querySelector('button')!);
  await waitFor(() => Boolean(ui.querySelector('[role="alert"]')), 'empty-range message');
  assert.match(ui.querySelector('[role="alert"]')?.textContent ?? '', /range is empty/);
  assert.equal(bodies.length, 0);
  type(inputs[11], '2026-01-01T12:00');
  assert.equal(ui.querySelector('[role="alert"]'), null, 'editing the range clears the message');
  click(ui.querySelector('button')!);
  await waitFor(() => Boolean(ui.querySelector('output')), 'ranged load');
  const query = JSON.parse(bodies[0]).query as string;
  assert.match(query, /range\(start: \d{4}-\d{2}-\d{2}T[\d:.]+Z, stop: \d{4}-\d{2}-\d{2}T[\d:.]+Z\)/);
  assert.match(query, /limit\(n: 10001\)/);
  assert.match(ui.textContent ?? '', /No samples in this range/);
});

test('#11990 a half-typed range control (badInput, blank value, no event) shows the range error and does not query', async () => {
  useViewerStore.setState({ ...fixtureModels(), ifcDataStore: null, selectedEntityId: null, mutationViews: new Map() });
  let requests = 0;
  globalThis.fetch = async () => { requests++; return new Response(''); };
  const ui = render(<InfluxPanel />);
  const inputs = ui.querySelectorAll('input');
  ['http://localhost:8086', 'spike', 'monitoring', 'environment', 'temperature', 'ifc_guid'].forEach((value, index) => type(inputs[index], value));
  type(inputs[7], 'valid-token-11990');
  // Chromium: date typed but not the time. value stays '' and no input event fires.
  Object.defineProperty(inputs[10], 'validity', { configurable: true, value: { badInput: true } });
  assert.equal(inputs[10].value, '');
  click(ui.querySelector('button')!);
  await waitFor(() => Boolean(ui.querySelector('[role="alert"]')), 'range error');
  assert.match(ui.querySelector('[role="alert"]')?.textContent ?? '', /Enter a valid start date and time/);
  assert.equal(requests, 0);
});

const guid = (n: number) => String(n).padStart(22, '0');
const spaceModel = `ISO-10303-21;
HEADER;FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');FILE_NAME('t.ifc','2026-01-01T00:00:00',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'P',$,$,$,$,$,$);
#2=IFCSITE('${guid(2)}',$,'S',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#3=IFCBUILDING('${guid(3)}',$,'B',$,$,$,$,$,.ELEMENT.,$,$,$);
#4=IFCBUILDINGSTOREY('${guid(4)}',$,'L1',$,$,$,$,$,.ELEMENT.,$);
#5=IFCSPACE('${guid(5)}',$,'Office',$,$,$,$,$,.ELEMENT.,.INTERNAL.,$);
#6=IFCSENSOR('${guid(6)}',$,'T-in-office',$,$,$,$,$,.TEMPERATURESENSOR.);
#7=IFCSENSOR('${guid(7)}',$,'T-on-storey',$,$,$,$,$,.TEMPERATURESENSOR.);
#9=IFCSENSOR('${guid(9)}',$,'T-no-series',$,$,$,$,$,.TEMPERATURESENSOR.);
#8=IFCSPACE('${guid(8)}',$,'Empty room',$,$,$,$,$,.ELEMENT.,.INTERNAL.,$);
#10=IFCRELAGGREGATES('${guid(10)}',$,$,$,#1,(#2));
#11=IFCRELAGGREGATES('${guid(11)}',$,$,$,#2,(#3));
#12=IFCRELAGGREGATES('${guid(12)}',$,$,$,#3,(#4));
#13=IFCRELAGGREGATES('${guid(13)}',$,$,$,#4,(#5,#8));
#14=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(14)}',$,$,$,(#6,#9),#5);
#15=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(15)}',$,$,$,(#7),#4);
ENDSEC;
END-ISO-10303-21;
`;

test('#11992 selecting an IfcSpace also lists readings of sensors contained in it', async () => {
  const parsed = await new IfcParser().parseColumnar(new TextEncoder().encode(spaceModel).buffer);
  const idOf = (n: number) => parsed.entities.getExpressIdByGlobalId(guid(n))!;
  const model = { ...fixtureModel('building'), ifcDataStore: parsed, maxExpressId: 20 };
  useViewerStore.setState({ ...fixtureModels(model), selectedEntityId: idOf(5), mutationViews: new Map() });
  const row = (n: number, value: string) => `,,0,2026-10-24T10:00:00.000000001Z,${value},environment,temperature,${guid(n)}\n`;
  globalThis.fetch = async () => new Response(',result,table,_time,_value,_measurement,_field,ifc_guid\n' + row(5, '20') + row(6, '23.5') + row(7, '31'));
  const ui = render(<InfluxPanel />);
  const inputs = ui.querySelectorAll('input');
  ['http://localhost:8086', 'spike', 'monitoring', 'environment', 'temperature', 'ifc_guid'].forEach((value, index) => type(inputs[index], value));
  type(inputs[7], 'valid-token-11992');
  click(ui.querySelector('button')!);
  await waitFor(() => /Sensors in this space \(2\)/.test(ui.textContent ?? ''), 'contained sensor readings');
  const text = ui.textContent ?? '';
  assert.match(text, /Office/);
  assert.match(text, /T-in-office/);
  assert.match(text, /Latest: 23.5/);
  assert.match(text, /Without a unique reading: 1/, 'a contained sensor with no series is counted, not dropped');
  assert.doesNotMatch(text, /T-on-storey/, 'a sensor on the storey is not inside the space');
  assert.doesNotMatch(text, /Latest: 31/);

  // A space with no sensors shows no sensor section; selecting a sensor shows only its own reading.
  act(() => useViewerStore.setState({ selectedEntityId: idOf(8) }));
  assert.doesNotMatch(ui.textContent ?? '', /Sensors in this space/);
  act(() => useViewerStore.setState({ selectedEntityId: idOf(6) }));
  assert.doesNotMatch(ui.textContent ?? '', /Sensors in this space/);
  assert.match(ui.textContent ?? '', /Latest: 23.5/);
});

test('#11992 deleting a contained sensor refreshes the list without reselecting', async () => {
  const parsed = await new IfcParser().parseColumnar(new TextEncoder().encode(spaceModel).buffer);
  const idOf = (n: number) => parsed.entities.getExpressIdByGlobalId(guid(n))!;
  const model = { ...fixtureModel('building'), ifcDataStore: parsed, maxExpressId: 20 };
  const view = new MutablePropertyView(null, 'building');
  useViewerStore.setState({ ...fixtureModels(model), selectedEntityId: idOf(5), mutationViews: new Map([['building', view]]) });
  const row = (n: number, value: string) => `,,0,2026-10-24T10:00:00.000000001Z,${value},environment,temperature,${guid(n)}\n`;
  globalThis.fetch = async () => new Response(',result,table,_time,_value,_measurement,_field,ifc_guid\n' + row(6, '23.5') + row(9, '24'));
  const ui = render(<InfluxPanel />);
  const inputs = ui.querySelectorAll('input');
  ['http://localhost:8086', 'spike', 'monitoring', 'environment', 'temperature', 'ifc_guid'].forEach((value, index) => type(inputs[index], value));
  type(inputs[7], 'valid-token-11992b');
  click(ui.querySelector('button')!);
  await waitFor(() => /Sensors in this space \(2\)/.test(ui.textContent ?? ''), 'both contained sensors');
  view.deleteEntity(idOf(6));
  await act(async () => { useViewerStore.setState({ mutationVersion: useViewerStore.getState().mutationVersion + 1 }); });
  await waitFor(() => /Sensors in this space \(1\)/.test(ui.textContent ?? ''), 'list after the delete');
  assert.doesNotMatch(ui.textContent ?? '', /T-in-office/);
  assert.match(ui.textContent ?? '', /T-no-series/);
});
