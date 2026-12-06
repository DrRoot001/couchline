import { expect, test } from 'vitest';
import { decodeSignal, encode, parseSyncState, parseWire } from './codec';

const sdp = 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n'.repeat(50);

test('offer round-trips through a code', async () => {
  const code = await encode({ m: 'stream', sdp: { type: 'offer', sdp } });
  expect(code.startsWith('WT1.')).toBe(true);
  expect(code.length).toBeLessThan(sdp.length);
  expect(await decodeSignal(`  ${code.slice(0, 20)}\n${code.slice(20)} `, 'offer')).toEqual({ m: 'stream', sdp: { type: 'offer', sdp } });
});

test('rejects garbage and wrong code kinds', async () => {
  await expect(decodeSignal('hello', 'offer')).rejects.toThrow('not valid');
  const answer = await encode({ sdp: { type: 'answer', sdp } });
  await expect(decodeSignal(answer, 'offer')).rejects.toThrow('not a host code');
  await expect(decodeSignal(await encode({ m: 'evil', sdp: { type: 'offer', sdp } }), 'offer')).rejects.toThrow();
  expect((await decodeSignal(answer, 'answer')).sdp.type).toBe('answer');
});

test('sync state validation drops bad fields and non-http urls', () => {
  expect(parseSyncState({ playing: true, time: 3, rate: 1, url: 'https://x.com/v' })).toEqual({ playing: true, time: 3, rate: 1, live: false, url: 'https://x.com/v' });
  expect(parseSyncState({ playing: true, time: 3, rate: 1, url: 'javascript:alert(1)' })?.url).toBeUndefined();
  expect(parseSyncState({ playing: 'yes', time: 3, rate: 1 })).toBeUndefined();
  expect(parseSyncState({ playing: true, time: 3, rate: 1e9 })).toBeUndefined();
});

test('wire messages are validated and clamped', () => {
  expect(parseWire('not json')).toBeUndefined();
  expect(parseWire('{"t":"nope"}')).toBeUndefined();
  expect(parseWire(JSON.stringify({ t: 'hello', name: 'x'.repeat(99) }))).toEqual({ t: 'hello', name: 'x'.repeat(32) });
  expect(parseWire(JSON.stringify({ t: 'chat', name: '', text: '  hi  ', ts: 5 }))).toEqual({ t: 'chat', name: 'Guest', text: 'hi', ts: 5, sys: false });
  expect(parseWire(JSON.stringify({ t: 'chat', name: 'a', text: '   ' }))).toBeUndefined();
  expect((parseWire(JSON.stringify({ t: 'chat', text: 'y'.repeat(900) })) as any).text).toHaveLength(500);
  expect(parseWire(JSON.stringify({ t: 'cmd', op: 'seek', sec: 10 }))).toEqual({ t: 'cmd', op: 'seek', sec: 10 });
  expect(parseWire(JSON.stringify({ t: 'cmd', op: 'seek', sec: 1e6 }))).toBeUndefined();
  expect(parseWire(JSON.stringify({ t: 'control', s: { playing: false, time: 9, rate: 1 } }))).toEqual({ t: 'control', s: { playing: false, time: 9, rate: 1, live: false, url: undefined } });
  expect(parseWire(JSON.stringify({ t: 'room', mode: 'sync', peers: [{ id: 'h', name: 'Ali' }, {}] }))).toEqual({ t: 'room', mode: 'sync', peers: [{ id: 'h', name: 'Ali' }, { id: '', name: 'Guest' }] });
});
