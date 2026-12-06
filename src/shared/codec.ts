import type { Mode, SyncState, Wire } from './types';

const PREFIX = 'WT1.';

async function pipe(bytes: Uint8Array<ArrayBuffer>, t: CompressionStream | DecompressionStream) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(t)).arrayBuffer());
}

/** JSON -> deflate -> base64url, so an SDP (~4 KB) becomes a ~1.5 KB pasteable code. */
export async function encode(value: unknown): Promise<string> {
  const z = await pipe(new TextEncoder().encode(JSON.stringify(value)), new CompressionStream('deflate-raw'));
  let bin = '';
  for (const b of z) bin += String.fromCharCode(b);
  return PREFIX + btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function decode(code: string): Promise<unknown> {
  if (!code.startsWith(PREFIX)) throw new Error('bad prefix');
  const bin = atob(code.slice(PREFIX.length).replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(await pipe(bytes, new DecompressionStream('deflate-raw'))));
}

export type Signal = { m?: Mode; sdp: RTCSessionDescriptionInit };

/** Pasted codes are untrusted input: validate shape before handing to WebRTC. */
export async function decodeSignal(code: string, type: 'offer' | 'answer'): Promise<Signal> {
  let v: any;
  try {
    v = await decode(code.replace(/\s+/g, ''));
  } catch {
    throw new Error('That code is not valid. Copy the whole thing and try again.');
  }
  const ok = v?.sdp?.type === type && typeof v.sdp.sdp === 'string' && (type === 'answer' || v.m === 'stream' || v.m === 'sync');
  if (!ok) throw new Error(type === 'offer' ? 'That is not a host code.' : 'That is not a reply code.');
  return { m: v.m, sdp: { type, sdp: v.sdp.sdp } };
}

/** Peer-sent player state: accept only well-formed values. */
export function parseSyncState(v: any): SyncState | undefined {
  if (typeof v?.playing !== 'boolean' || !Number.isFinite(v.time) || !Number.isFinite(v.rate) || v.rate <= 0 || v.rate > 16) return;
  const url = typeof v.url === 'string' && /^https?:\/\//.test(v.url) ? v.url : undefined;
  return { playing: v.playing, time: v.time, rate: v.rate, live: v.live === true, url };
}

/** Everything arriving on the data channel is untrusted: validate and clamp before use. */
export function parseWire(raw: unknown): Wire | undefined {
  let v: any;
  try {
    v = JSON.parse(String(raw));
  } catch {
    return;
  }
  const str = (x: unknown, max: number) => (typeof x === 'string' ? x.trim().slice(0, max) : '');
  switch (v?.t) {
    case 'hello':
      return { t: 'hello', name: str(v.name, 32) || 'Guest' };
    case 'room':
      if ((v.mode !== 'stream' && v.mode !== 'sync') || !Array.isArray(v.peers)) return;
      return { t: 'room', mode: v.mode, peers: v.peers.slice(0, 50).map((p: any) => ({ id: str(p?.id, 16), name: str(p?.name, 32) || 'Guest' })) };
    case 'state':
    case 'control': {
      const s = parseSyncState(v.s);
      return s && { t: v.t, s };
    }
    case 'cmd':
      if (v.op === 'toggle') return { t: 'cmd', op: 'toggle' };
      if (v.op === 'seek' && Number.isFinite(v.sec) && Math.abs(v.sec) <= 600) return { t: 'cmd', op: 'seek', sec: v.sec };
      return;
    case 'chat': {
      const text = str(v.text, 500);
      return text ? { t: 'chat', name: str(v.name, 32) || 'Guest', text, ts: Number.isFinite(v.ts) ? v.ts : Date.now(), sys: v.sys === true } : undefined;
    }
  }
}
