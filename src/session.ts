// Room engine, shared by host and viewer. Lives in the room tab (an extension page), which keeps
// the peer connections alive and has the tabs API to drive the video tab.
import { decodeSignal, parseWire } from './shared/codec';
import { localCode, newPeer } from './shared/rtc';
import type { ChatMsg, Mode, Peer, Role, SyncState, Wire } from './shared/types';

export type Invite = { id: string; code?: string; status: 'waiting' | 'connecting' | 'connected' | 'left' | 'failed'; name?: string };
export type Session = {
  role: Role;
  mode?: Mode;
  me: Peer;
  peers: Peer[];
  chat: ChatMsg[];
  invites: Invite[]; // host only
  phase: 'setup' | 'reply' | 'connected' | 'ended'; // viewer progress; host is 'connected' once started
  replyCode?: string;
  stream?: MediaStream; // viewer, stream mode
  mediaTabId?: number; // host: the watched tab; viewer: the synced tab
  syncUrl?: string;
  error?: string;
};

let s: Session;
const subs = new Set<() => void>();
const set = (patch: Partial<Session>) => {
  s = { ...s, ...patch };
  subs.forEach((f) => f());
  if (patch.peers) chrome.runtime.sendMessage({ type: 'wt-peers', peers: s.peers }).catch(() => {}); // bubble + side panel
};
export const store = { get: () => s, subscribe: (f: () => void) => (subs.add(f), () => void subs.delete(f)) };
export const rid = () => crypto.randomUUID().slice(0, 8);

type Conn = { id: string; pc: RTCPeerConnection; dc: RTCDataChannel; name?: string };
const conns = new Map<string, Conn>(); // host: one per invited viewer
let media: MediaStream | undefined; // host, stream mode
let hostDc: RTCDataChannel | undefined; // viewer
let viewerPc: RTCPeerConnection | undefined;

const send = (dc: RTCDataChannel | undefined, w: Wire) => dc?.readyState === 'open' && dc.send(JSON.stringify(w));
const toTab = (msg: object) => s.mediaTabId !== undefined && chrome.tabs.sendMessage(s.mediaTabId, msg).catch(() => {});

// ---------------- chat ----------------
function addChat(m: ChatMsg, relayExcept?: string) {
  set({ chat: [...s.chat, m].slice(-300) });
  chrome.runtime.sendMessage({ type: 'wt-chat', msg: m }).catch(() => {}); // in-page chat bubbles
  if (s.role === 'host') broadcast({ t: 'chat', name: m.name, text: m.text, ts: m.ts, sys: m.sys }, relayExcept);
}
export function sendChat(raw: string) {
  const text = raw.trim().slice(0, 500);
  if (!text) return;
  const m = { name: s.me.name, text, ts: Date.now() };
  if (s.role === 'viewer') send(hostDc, { t: 'chat', ...m });
  addChat({ ...m, mine: true });
}

// ---------------- host ----------------
export async function startHost(mode: Mode, tabId: number, me: Peer, streamId?: string) {
  s = { role: 'host', mode, me, peers: [me], chat: [], invites: [], phase: 'connected', mediaTabId: tabId };
  if (mode === 'stream') {
    if (!streamId) throw new Error('Tab capture expired. Start the room again from the extension icon.');
    const tab = { chromeMediaSource: 'tab', chromeMediaSourceId: streamId };
    media = await navigator.mediaDevices.getUserMedia({
      audio: { mandatory: tab },
      video: { mandatory: { ...tab, maxWidth: 1920, maxHeight: 1080, maxFrameRate: 30 } },
    } as unknown as MediaStreamConstraints);
    // Capturing a tab mutes it for the host; play the audio back so the host still hears it.
    const audio = new Audio();
    audio.srcObject = media;
    void audio.play();
    media.getVideoTracks()[0].onended = () => set({ error: 'Tab sharing stopped (the tab was closed).' });
  }
  await ensureContent(tabId);
  toTab({ type: 'wt-attach', role: 'host' });
  await invite();
}

/** A tab opened before the extension was installed (or updated) has no content script yet: add it now. */
async function ensureContent(tabId: number) {
  const alive = await chrome.tabs.sendMessage(tabId, { type: 'wt-ping' }).catch(() => false);
  if (alive) return;
  await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['content.js'] }).catch(() => {});
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  if (tab?.url && /^https:\/\/([^/]+\.)?netflix\.com\//.test(tab.url))
    await chrome.scripting.executeScript({ target: { tabId }, files: ['netflix-main.js'], world: 'MAIN' }).catch(() => {});
}

function updInvite(id: string, patch: Partial<Invite>) {
  set({ invites: s.invites.map((i) => (i.id === id ? { ...i, ...patch } : i)) });
}

function broadcast(w: Wire, except?: string) {
  for (const c of conns.values()) if (c.id !== except) send(c.dc, w);
}

function sendRoom() {
  const peers = [s.me, ...[...conns.values()].filter((c) => c.dc.readyState === 'open').map((c) => ({ id: c.id, name: c.name ?? 'Guest' }))];
  set({ peers });
  broadcast({ t: 'room', mode: s.mode!, peers });
}

export async function invite() {
  const id = rid();
  const pc = newPeer();
  media?.getTracks().forEach((t) => pc.addTrack(t, media!));
  // Opened in both modes: chat + sync, and its close tells the other side at once that someone left.
  const dc = pc.createDataChannel('wt');
  const c: Conn = { id, pc, dc };
  conns.set(id, c);
  set({ invites: [...s.invites, { id, status: 'waiting' }] });
  dc.onopen = () => {
    updInvite(id, { status: 'connected' });
    sendRoom();
  };
  dc.onclose = () => {
    conns.delete(id);
    updInvite(id, { status: 'left' });
    sendRoom();
    if (c.name && s.phase !== 'ended') addChat({ name: '', text: `${c.name} left`, ts: Date.now(), sys: true });
  };
  dc.onmessage = (e) => onHostWire(c, parseWire(e.data));
  pc.onconnectionstatechange = () => pc.connectionState === 'failed' && updInvite(id, { status: 'failed' });
  updInvite(id, { code: await localCode(pc, { m: s.mode }) });
}

export async function acceptReply(id: string, code: string) {
  const c = conns.get(id);
  if (!c) throw new Error('That invite is no longer open.');
  await c.pc.setRemoteDescription((await decodeSignal(code, 'answer')).sdp);
  updInvite(id, { status: 'connecting' });
}

function onHostWire(c: Conn, w?: Wire) {
  if (!w) return;
  if (w.t === 'hello') {
    c.name = w.name; // the host assigns ids and owns names; viewers can't impersonate each other
    updInvite(c.id, { name: w.name });
    sendRoom();
    addChat({ name: '', text: `${w.name} joined the room`, ts: Date.now(), sys: true });
  }
  if (w.t === 'chat') addChat({ name: c.name ?? 'Guest', text: w.text, ts: w.ts }, c.id); // viewers can't send sys notes
  if (w.t === 'control' && s.mode === 'sync') toTab({ type: 'wt-apply', state: w.s, role: 'host' }); // host tab then reports to everyone
  if (w.t === 'cmd') toTab({ type: 'wt-cmd', op: w.op, sec: w.op === 'seek' ? w.sec : undefined });
}

// ---------------- viewer ----------------
export function initViewer(me: Peer) {
  s = { role: 'viewer', me, peers: [], chat: [], invites: [], phase: 'setup' };
}

export async function join(code: string) {
  const sig = await decodeSignal(code, 'offer');
  const pc = (viewerPc = newPeer());
  set({ mode: sig.m, error: undefined });
  pc.ontrack = (e) => set({ stream: e.streams[0] });
  pc.ondatachannel = (e) => {
    hostDc = e.channel;
    hostDc.onopen = () => {
      set({ phase: 'connected' });
      send(hostDc, { t: 'hello', name: s.me.name });
    };
    hostDc.onclose = () => set({ phase: 'ended' });
    hostDc.onmessage = (ev) => onViewerWire(parseWire(ev.data));
  };
  pc.onconnectionstatechange = () =>
    pc.connectionState === 'failed' && set({ phase: 'ended', error: 'Connection failed: the networks may block direct peer-to-peer.' });
  await pc.setRemoteDescription(sig.sdp);
  set({ phase: 'reply', replyCode: await localCode(pc) });
}

function onViewerWire(w?: Wire) {
  if (!w) return;
  if (w.t === 'room') set({ peers: w.peers, mode: w.mode });
  if (w.t === 'chat') addChat(w);
  if (w.t === 'state' && s.mode === 'sync') void applyHostState(w.s);
}

async function applyHostState(st: SyncState) {
  if (st.url && st.url !== s.syncUrl) {
    s.syncUrl = st.url; // set before awaiting so concurrent heartbeats don't open two tabs
    const tab = s.mediaTabId === undefined ? await chrome.tabs.create({ url: st.url }) : await chrome.tabs.update(s.mediaTabId, { url: st.url });
    set({ syncUrl: st.url, mediaTabId: tab?.id });
  }
  toTab({ type: 'wt-apply', state: st, role: 'viewer' }); // page still loading: the next heartbeat retries
}

export const remote = (op: 'toggle' | 'seek', sec = 0) => send(hostDc, op === 'toggle' ? { t: 'cmd', op } : { t: 'cmd', op, sec });

// ---------------- both ----------------
/** Messages from our content script in the video tab, and from in-page chat bubbles. */
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!s) return;
  const fromMediaTab = sender.tab?.id !== undefined && sender.tab.id === s.mediaTabId;
  if (msg?.type === 'wt-hello' && fromMediaTab) reply({ role: s.role });
  if (msg?.type === 'wt-local' && fromMediaTab) {
    if (s.role === 'host') broadcast({ t: 'state', s: { ...msg.state, url: sender.tab!.url } });
    else if (s.mode === 'sync') send(hostDc, { t: 'control', s: msg.state });
  }
  if (msg?.type === 'wt-chat-send' && typeof msg.text === 'string') sendChat(msg.text);
  if (msg?.type === 'wt-chat-history') reply({ chat: s.chat, peers: s.peers, me: s.me.name, live: s.phase === 'connected' });
});

chrome.tabs.onRemoved.addListener((id) => {
  if (s?.role === 'viewer' && id === s.mediaTabId) set({ mediaTabId: undefined, syncUrl: undefined }); // reopens on next heartbeat
});

export async function endRoom() {
  await toTab({ type: 'wt-detach' }); // delivered before the room tab closes
  for (const c of conns.values()) c.pc.close();
  conns.clear();
  viewerPc?.close();
  media?.getTracks().forEach((t) => t.stop());
  set({ phase: 'ended' });
}
addEventListener('pagehide', () => toTab({ type: 'wt-detach' }));
