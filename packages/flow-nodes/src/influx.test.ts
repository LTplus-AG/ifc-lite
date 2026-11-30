/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { describe, it, expect } from 'vitest';
import { fetchInfluxReadings, latestPerSeries, matchInfluxSeries, parseInfluxCsv, queryRequest, redactInfluxError, selectionContainsToken, type InfluxSelection } from './influx.js';

const selection: InfluxSelection = {
  url: 'https://influx.example.com', org: 'test', bucket: 'monitoring', measurement: 'environment',
  field: 'temperature', guidTag: 'ifc_guid', unit: '°C',
};
const header = ',result,table,_time,_value,_measurement,_field,ifc_guid,device\n';
const row = (value = '20', guid = 'space', device = 'a', time = '2026-10-24T10:00:00.000000001Z') => `,,0,${time},${value},environment,temperature,${guid},${device}\n`;
const csv = header + row('20') + row('22.5', 'space', 'a', '2026-10-24T10:00:00.000000002Z') + row('19', 'hall', 'b') + row('21', 'hall', 'c') + row('18', 'missing');
const token = 'test-token-never-persist';

describe('InfluxDB shared adapters (#8090)', () => {
  it('generates bounded escaped Flux and permits only HTTPS or http://localhost', () => {
    const body = JSON.parse(queryRequest({ ...selection, maxSamples: 12, tags: { device: 'room "A"' } }).body);
    expect(body.query).toContain('limit(n: 13)');
    expect(body.query).toContain('group(columns: [])');
    expect(body.dialect.annotations).toEqual([]);
    expect(queryRequest({ ...selection, url: 'http://localhost:8086' }).url).toContain('/api/v2/query?org=test');
    for (const url of ['http://192.168.1.2:8086', 'http://localhost.evil', 'https://u:p@example.com', 'https://example.com?token=secret']) {
      expect(() => queryRequest({ ...selection, url })).toThrow();
    }
    // Deliberately literal Flux interpolation is hostile input for this regression.
    // eslint-disable-next-line no-template-curly-in-string
    for (const patch of [{ bucket: '${http.post()}' }, { minutes: 1441 }, { maxSamples: 10001 }, { guidTag: '_value' }]) {
      expect(() => queryRequest({ ...selection, ...patch })).toThrow();
    }
  });
  it('#11991 matches series against another target attribute; shared names stay ambiguous', () => {
    const latest = parseInfluxCsv(csv, selection, 'unrelated-token').latest;
    const targets = [{ GlobalId: 'g1', Name: 'space', modelId: 'one' }, { GlobalId: 'g2', Name: 'hall', modelId: 'one' }, { GlobalId: 'g3', Name: 'hall', modelId: 'one' }];
    const result = matchInfluxSeries(latest, targets, target => target.Name);
    expect(result.matched.map(item => item.target.GlobalId)).toEqual(['g1']);
    expect(result.ambiguous).toHaveLength(2);
    expect(result.unmatched).toHaveLength(1);
    // The default key is still GlobalId.
    expect(matchInfluxSeries(latest, targets).matched).toHaveLength(0);
  });
  it('#11991 in Name mode a nameless element never matches a series tagged with its GlobalId', () => {
    // A nameless element displays its GlobalId as Name, but its attribute Name is empty.
    const latest = parseInfluxCsv(header + row('20', 'g-nameless', 'a'), selection, 'unrelated-token').latest;
    const targets = [{ GlobalId: 'g-nameless', Name: 'g-nameless', attributeName: '' }];
    const result = matchInfluxSeries(latest, targets, target => target.attributeName);
    expect(result.matched).toHaveLength(0);
    expect(result.unmatched).toHaveLength(1);
    // Keying on the display Name would match: the bug the empty attribute and guard prevent.
    expect(matchInfluxSeries(latest, targets, target => target.Name).matched).toHaveLength(1);
  });
  it('#11991 an empty target key never pairs with an untagged series', () => {
    // The parser rejects an empty tag, so build the table directly.
    const targets = [{ GlobalId: 'g-nameless', attributeName: '' }];
    const untagged = { columns: [], key: 'ifc_guid', rows: [{ ifc_guid: '', _value: 1 }] } as unknown as Parameters<typeof matchInfluxSeries>[0];
    const direct = matchInfluxSeries(untagged, targets, target => target.attributeName);
    expect(direct.matched).toHaveLength(0);
    expect(direct.unmatched).toHaveLength(1);
  });
  it('#11991 one series against two elements sharing a Name is ambiguous, not matched to the first', () => {
    // A single `hall` series: only the duplicate TARGET can make this ambiguous.
    const latest = parseInfluxCsv(header + row('20', 'space', 'a') + row('19', 'hall', 'b'), selection, 'unrelated-token').latest;
    const targets = [{ GlobalId: 'g1', Name: 'space' }, { GlobalId: 'g2', Name: 'hall' }, { GlobalId: 'g3', Name: 'hall' }];
    const result = matchInfluxSeries(latest, targets, target => target.Name);
    expect(result.matched.map(item => item.target.GlobalId)).toEqual(['g1']);
    expect(result.ambiguous).toHaveLength(1);
    expect(result.ambiguous[0].ifc_guid).toBe('hall');
    expect(result.unmatched).toHaveLength(0);
  });
  it('#11990 keeps the last hour by default and emits an absolute range when asked', () => {
    const flux = (patch: Partial<InfluxSelection>) => JSON.parse(queryRequest({ ...selection, ...patch }).body).query as string;
    expect(flux({})).toContain('range(start: -60m)');
    expect(flux({ start: '2026-01-01T00:00:00Z', end: '2026-01-02T00:00:00+01:00' }))
      .toContain('range(start: 2026-01-01T00:00:00Z, stop: 2026-01-02T00:00:00+01:00)');
    expect(flux({ start: '2026-01-01T00:00:00Z' })).toContain('range(start: 2026-01-01T00:00:00Z)');
    expect(flux({ start: '2026-01-01T00:00:00Z', end: '2026-01-02T00:00:00Z', maxSamples: 10000 })).toContain('limit(n: 10001)');
  });
  it('#11990 rejects empty, reversed, end-only, future-start and malformed ranges', () => {
    const t0 = '2026-01-01T00:00:00Z';
    expect(() => queryRequest({ ...selection, start: t0, end: t0 })).toThrow(/before/);
    expect(() => queryRequest({ ...selection, start: '2026-01-02T00:00:00Z', end: t0 })).toThrow(/before/);
    expect(() => queryRequest({ ...selection, end: t0 })).toThrow(/requires a start/);
    // A JSON null from the agent schema is a supplied-but-malformed bound, not an absent one.
    expect(() => queryRequest({ ...selection, start: null as unknown as string })).toThrow(/RFC 3339/);
    expect(() => queryRequest({ ...selection, start: '2026-01-01T00:00:00Z', end: null as unknown as string })).toThrow(/RFC 3339/);
    // No end means "until now": a start after now is an empty range.
    expect(() => queryRequest({ ...selection, start: '2999-01-01T00:00:00Z' })).toThrow(/before its end/);
    for (const start of ['', 'yesterday', '2026-01-01', '2026-01-01T00:00:00', '2026-01-01T00:00Z', '2026-01-01T24:00:00Z', '2026-02-30T00:00:00Z', '0050-01-01T00:00:00Z', '2026-13-01T00:00:00Z', '2026-01-01T00:00:00Z) |> drop(']) {
      expect(() => queryRequest({ ...selection, start }), start).toThrow(/RFC 3339/);
    }
  });
  it('#11990 orders nanosecond bounds that a Date would collapse and compares across offsets', () => {
    expect(() => queryRequest({ ...selection, start: '2026-01-01T00:00:00.000000001Z', end: '2026-01-01T00:00:00.000000002Z' })).not.toThrow();
    expect(() => queryRequest({ ...selection, start: '2026-01-01T00:00:00.000000002Z', end: '2026-01-01T00:00:00.000000001Z' })).toThrow(/before/);
    expect(() => queryRequest({ ...selection, start: '2026-01-01T01:00:00+01:00', end: '2026-01-01T00:00:00Z' })).toThrow(/before/);
  });
  it('#8297 accepts ordinary ASCII punctuation and rejects control bytes', () => {
    const request = queryRequest({ ...selection, bucket: 'ABC[]^_@' });
    expect(JSON.parse(request.body).query).toContain('from(bucket: "ABC[]^_@")');
    expect(() => queryRequest({ ...selection, bucket: String.fromCharCode(1) })).toThrow(/control/);
  });
  it('#8297 accepts an empty display unit while required Flux fields remain non-empty', () => {
    expect(queryRequest({ ...selection, unit: '' })).toEqual(queryRequest(selection));
    for (const field of ['bucket', 'measurement', 'field', 'guidTag'] as const) {
      expect(() => queryRequest({ ...selection, [field]: '' })).toThrow(/empty/);
    }
  });
  it('retains nanosecond ordering, history and separate tag sets', () => {
    const parsed = parseInfluxCsv(csv, selection, 'unrelated-token');
    expect(parsed.history.rows).toHaveLength(5);
    expect(parsed.latest.rows).toHaveLength(4);
    expect(parsed.latest.rows[0]._value).toBe(22.5);
    expect(latestPerSeries(parsed.history, selection).rows[0]._time).toBe('2026-10-24T10:00:00.000000002Z');
  });
  it('reports unmatched, competing series and duplicate model GUIDs without choosing', () => {
    const latest = parseInfluxCsv(csv, selection, 'unrelated-token').latest;
    const targets = [{ GlobalId: 'space', modelId: 'one' }, { GlobalId: 'hall', modelId: 'one' }];
    const result = matchInfluxSeries(latest, targets);
    expect(result.matched.map(item => item.row._value)).toEqual([22.5]);
    expect(result.unmatched).toHaveLength(1);
    expect(result.ambiguous).toHaveLength(2);
    const duplicate = matchInfluxSeries(latest, [...targets, { GlobalId: 'space', modelId: 'two' }]);
    expect(duplicate.matched).toHaveLength(0);
    expect(duplicate.ambiguous).toHaveLength(3);
  });
  it('fails on overflow, malformed data, error tables, invalid numbers/timestamps and conflicts', () => {
    expect(() => parseInfluxCsv(csv, { ...selection, maxSamples: 1 }, 'unrelated-token')).toThrow(/cap exceeded/);
    expect(() => parseInfluxCsv(csv, { ...selection, maxSamples: Number.NaN }, 'unrelated-token')).toThrow(/maxSamples/);
    for (const bad of [header + row('false'), header + row('NaN'), header + row('Infinity'), header + row('1', 'space', 'a', '2026-02-30T00:00:00Z'),
      header + row('20') + row('21'), header + 'wrong,width\n', ',error,reference\n,failed,123\n', csv + '\n,error,reference\n,failed,123\n',
      header + row('"20'), header + row('20"'), header.replace('device', '_value') + row(), header + row('20', '')]) {
      expect(() => parseInfluxCsv(bad, selection, 'unrelated-token')).toThrow();
    }
    expect(parseInfluxCsv('', selection, 'unrelated-token').latest.rows).toEqual([]);
    // An `error` tag on ordinary data is not a Flux error table.
    const tagged = header.replace('device', 'error') + row('20');
    expect(parseInfluxCsv(tagged, { ...selection, tags: { error: 'a' } }, 'unrelated-token').latest.rows).toHaveLength(1);
  });
  it('redacts literal and encoded credentials and suppresses upstream error content', async () => {
    expect(redactInfluxError(new Error(`failure ${token} ${token}`), token)).not.toContain(token);
    expect(redactInfluxError(new Error('secret a%2Fb'), 'a/b')).toBe('secret [REDACTED]');
    for (const transport of [async () => { throw new Error(`network ${token}`); }, async () => new Response(token, { status: 401 })]) {
      await expect(fetchInfluxReadings(selection, token, transport)).rejects.not.toThrow(token);
    }
    await expect(fetchInfluxReadings(selection, token, async () => { throw new TypeError(token); })).rejects.toMatchObject({ kind: 'network' });
    await expect(fetchInfluxReadings(selection, token, async () => new Response(header + row('20', token)))).rejects.toMatchObject({ kind: 'data' });
  });
  it('#8297 rejects CSV-escaped token echoes in decoded cells and headers', async () => {
    const credential = 'secret"quote';
    for (const echoed of [header + row('20', 'space', '"prefix-secret""quote-suffix"'), header.replace('device', '"secret""quote"') + row()]) {
      await expect(fetchInfluxReadings(selection, credential, async () => new Response(echoed))).rejects.toMatchObject({
        kind: 'data', message: 'InfluxDB response contains credentials',
      });
    }
  });
  it('#8297 rejects raw/encoded token echoes instead of collapsing distinct series', async () => {
    const credential = 'secret/a+b';
    const echoed = header + row('20', 'space', credential) + row('21', 'space', encodeURIComponent(credential), '2026-10-24T10:00:00.000000002Z');
    const unchanged = parseInfluxCsv(echoed, selection, '').latest;
    expect(unchanged.rows).toHaveLength(2);
    expect(matchInfluxSeries(unchanged, [{ GlobalId: 'space' }]).ambiguous).toHaveLength(2);
    await expect(fetchInfluxReadings(selection, credential, async () => new Response(echoed))).rejects.toMatchObject({
      kind: 'data', message: 'InfluxDB response contains credentials',
    });
    expect(() => parseInfluxCsv(header + row('22', 'space', 'secret%2fa%2bb'), selection, credential)).toThrow(/contains credentials/);
  });
  it('uses direct authenticated POST, fails oversized responses and sends no request with invalid config', async () => {
    let count = 0;
    const transport: typeof fetch = async (url, init) => {
      count++;
      expect(String(url)).toBe('https://influx.example.com/api/v2/query?org=test');
      expect(new Headers(init?.headers).get('Authorization')).toBe(`Token ${token}`);
      expect(init?.method).toBe('POST');
      expect(init?.redirect).toBe('error');
      return new Response(csv);
    };
    expect((await fetchInfluxReadings(selection, token, transport)).history.rows).toHaveLength(5);
    await expect(fetchInfluxReadings(selection, '', transport)).rejects.toMatchObject({ kind: 'config' });
    await expect(fetchInfluxReadings({ ...selection, org: token }, token, transport)).rejects.toMatchObject({ kind: 'config' });
    expect(count).toBe(1);
    await expect(fetchInfluxReadings(selection, token, async () => new Response('x'.repeat(2 * 1024 * 1024 + 1)))).rejects.toMatchObject({ kind: 'data' });
  });
  it('#8297 flags a token in any selection field or tag', () => {
    expect(selectionContainsToken({ ...selection, org: 'org-secret/a+b' }, 'secret/a+b')).toBe(true);
    expect(selectionContainsToken({ ...selection, tags: { site: encodeURIComponent('secret/a+b') } }, 'secret/a+b')).toBe(true);
    expect(selectionContainsToken({ ...selection, unit: 'secret%2fa%2bb' }, 'secret/a+b')).toBe(true);
    expect(selectionContainsToken({ ...selection, unit: 'secret%2Fa+b' }, 'secret/a+b')).toBe(true);
    expect(selectionContainsToken({ ...selection, unit: '100%' }, 'secret/a+b')).toBe(false);
    expect(selectionContainsToken({ ...selection, unit: '100% secret%2Fa+b' }, 'secret/a+b')).toBe(true);
    expect(selectionContainsToken(selection, 'secret/a+b')).toBe(false);
  });
  it('#8297 redacts case-variant and partially encoded tokens in errors', () => {
    for (const echoed of ['secret%2fa%2bb', 'secret%2Fa+b']) {
      expect(redactInfluxError(new Error(`bad ${echoed}`), 'secret/a+b')).not.toContain('secret');
    }
  });
});
