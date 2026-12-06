export type Mode = 'stream' | 'sync';
export type Role = 'host' | 'viewer';

/** What a <video> is doing. `live` = no shared timeline (Twitch/Kick live): only play/pause sync. */
export type SyncState = { playing: boolean; time: number; rate: number; live?: boolean; url?: string };

export type Peer = { id: string; name: string };
export type ChatMsg = { name: string; text: string; ts: number; mine?: boolean; sys?: boolean }; // sys = "Ali joined" notes

/** Data-channel messages. Star topology: viewers talk only to the host, which relays. */
export type Wire =
  | { t: 'hello'; name: string } // viewer -> host, once connected
  | { t: 'room'; mode: Mode; peers: Peer[] } // host -> all, on membership change
  | { t: 'state'; s: SyncState } // host -> all: host player state (events + 2 s heartbeat)
  | { t: 'control'; s: SyncState } // viewer -> host: viewer did play/pause/seek in sync mode
  | { t: 'cmd'; op: 'toggle' } // viewer -> host: remote control in stream mode
  | { t: 'cmd'; op: 'seek'; sec: number }
  | { t: 'chat'; name: string; text: string; ts: number; sys?: boolean };
