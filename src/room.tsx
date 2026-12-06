// The room tab: host (invites, members, chat) or friend (join, watch, chat).
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { ChatPanel } from './ChatPanel';
import { acceptReply, endRoom, initViewer, invite, join, remote, rid, sendChat, startHost, store, type Invite } from './session';
import { APP, Avatar, CopyButton, Icon, Logo, errText } from './ui';
import type { Mode, Peer } from './shared/types';
import './style.css';

const q = new URLSearchParams(location.search);
const role = q.get('role') === 'host' ? 'host' : 'viewer';
let windowId: number | undefined;
chrome.windows.getCurrent().then((w) => (windowId = w.id));
const openSidePanel = () => windowId !== undefined && chrome.sidePanel.open({ windowId }); // must run inside the click
const useSession = () => useSyncExternalStore(store.subscribe, store.get);
const readClipboard = () => navigator.clipboard.readText().then((t) => t.trim(), () => '');

function Members({ peers, me }: { peers: Peer[]; me: Peer }) {
  return (
    <div className="card stack" data-testid="members">
      <div className="section-head">
        <h2>In this room</h2>
        <span className="pill"><Icon name="users" size={13} /> <span data-testid="member-count">{peers.length}</span></span>
      </div>
      <div className="members">
        {peers.map((p) => (
          <div className="member" key={p.id}>
            <Avatar name={p.name} />
            <span className="grow ellipsis" data-testid="member">{p.name}</span>
            {p.id === 'host' && <span className="pill brand">Host</span>}
            {p.name === me.name && (p.id === me.id || (me.id === 'host') === (p.id === 'host')) && <span className="pill">You</span>}
          </div>
        ))}
      </div>
    </div>
  );
}

function InviteCard({ inv, n }: { inv: Invite; n: number }) {
  const [reply, setReply] = useState('');
  const [err, setErr] = useState('');
  const connect = (code: string) => {
    setErr('');
    acceptReply(inv.id, code).catch((e) => setErr(errText(e)));
  };
  if (inv.status === 'connected' || inv.status === 'left')
    return (
      <div className="card invite-row" data-testid={inv.status === 'connected' ? 'invite-joined' : 'invite-left'}>
        <Avatar name={inv.name ?? '?'} />
        <span className="grow"><b>{inv.name ?? 'Friend'}</b> {inv.status === 'connected' ? 'joined' : 'left'}</span>
        <span className={inv.status === 'connected' ? 'pill ok' : 'pill'}>{inv.status === 'connected' ? 'Connected' : 'Left'}</span>
      </div>
    );
  if (inv.status === 'failed')
    return (
      <div className="notice danger">
        <Icon name="alert" />
        <span>Invite #{n} couldn't connect. Their network may block direct connections. Try a new invite.</span>
      </div>
    );
  const sent = inv.status === 'connecting';
  return (
    <div className="card invite" data-testid="invite">
      <div className="invite-head">
        <h3>Invite #{n}</h3>
        <span className={sent ? 'pill brand' : 'pill warn'}>{sent ? 'Connecting…' : 'Waiting for reply'}</span>
      </div>
      <div className="step active">
        <span className="num">1</span>
        <div className="stack tight">
          <b>Send this invite code to one friend</b>
          <textarea className="code" readOnly data-testid="invite-code" value={inv.code ?? 'Creating invite…'} onFocus={(e) => e.target.select()} />
          <div className="row"><CopyButton text={inv.code} label="Copy invite code" testid="copy-invite" /></div>
        </div>
      </div>
      <div className={sent ? 'step done' : 'step active'}>
        <span className="num">2</span>
        <div className="stack tight">
          <b>Paste the reply code they send back</b>
          <textarea className="code" data-testid="reply-input" value={reply} onChange={(e) => setReply(e.target.value)} placeholder="WT1.…" disabled={sent} />
          <div className="row">
            <button className="btn" disabled={sent} onClick={() => readClipboard().then((t) => (setReply(t), t && connect(t)))}>
              <Icon name="paste" /> Paste & connect
            </button>
            <button className="btn primary" data-testid="connect" disabled={!reply.trim() || sent} onClick={() => connect(reply)}>
              {sent ? 'Connecting…' : 'Connect'}
            </button>
          </div>
          {err && <div className="notice danger"><Icon name="alert" /><span>{err}</span></div>}
        </div>
      </div>
    </div>
  );
}

function Host() {
  const s = useSession();
  const [busy, setBusy] = useState(false);
  const creating = s.invites.some((i) => i.status === 'waiting' && !i.code);
  const list = [...s.invites].reverse(); // newest first
  return (
    <>
      <div className="stack">
        <div className="section-head">
          <div>
            <h1>Invite friends</h1>
            <p className="muted">Each friend gets their own invite. Codes work once.</p>
          </div>
          <button className="btn" data-testid="invite-more" disabled={busy || creating} onClick={() => (setBusy(true), invite().finally(() => setBusy(false)))}>
            <Icon name="plus" /> Invite another
          </button>
        </div>
        {list.map((i) => <InviteCard key={i.id} inv={i} n={s.invites.indexOf(i) + 1} />)}
      </div>
      <Members peers={s.peers} me={s.me} />
      <div className="notice info">
        <Icon name="chat" />
        <span>Chat is also in the 💬 bubble on the video page (even in fullscreen), or click <b>Chat beside video</b> to keep it in Chrome's side panel.</span>
      </div>
    </>
  );
}

function Stepper({ at }: { at: 1 | 2 | 3 }) {
  const steps = ['Paste invite', 'Send reply', 'Watch'];
  return (
    <div className="stepper">
      {steps.map((label, i) => (
        <div key={label} style={{ display: 'contents' }}>
          {i > 0 && <span className="line" />}
          <span className={i + 1 < at ? 's done' : i + 1 === at ? 's active' : 's'}>
            <span className="num">{i + 1 < at ? <Icon name="check" size={12} /> : i + 1}</span>
            {label}
          </span>
        </div>
      ))}
    </div>
  );
}

function Viewer() {
  const s = useSession();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const video = useRef<HTMLVideoElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (video.current && s.stream) video.current.srcObject = s.stream;
  }, [s.stream, s.phase]);

  const doJoin = (c: string) => {
    setBusy(true);
    setErr('');
    join(c).catch((e) => setErr(errText(e))).finally(() => setBusy(false));
  };

  if (s.phase === 'setup')
    return (
      <>
        <Stepper at={1} />
        <div className="card stack">
          <h1>Join a room</h1>
          <p className="muted">Paste the invite code your friend sent you.</p>
          <textarea className="code" data-testid="join-input" value={code} onChange={(e) => setCode(e.target.value)} placeholder="WT1.…" />
          <div className="row">
            <button className="btn" onClick={() => readClipboard().then((t) => (setCode(t), t && doJoin(t)))} disabled={busy}>
              <Icon name="paste" /> Paste & join
            </button>
            <button className="btn primary" data-testid="join-btn" disabled={busy || !code.trim()} onClick={() => doJoin(code)}>
              {busy ? 'Preparing…' : 'Join'}
            </button>
          </div>
          {err && <div className="notice danger"><Icon name="alert" /><span>{err}</span></div>}
        </div>
      </>
    );
  if (s.phase === 'reply')
    return (
      <>
        <Stepper at={2} />
        <div className="card stack">
          <h1>Send this reply back</h1>
          <p className="muted">Send it to the friend who invited you. Keep this tab open: it's your connection to the room.</p>
          <textarea className="code" readOnly data-testid="reply-code" value={s.replyCode} onFocus={(e) => e.target.select()} />
          <div className="row">
            <CopyButton text={s.replyCode} label="Copy reply code" />
            <span className="row muted"><span className="dot live" style={{ background: 'var(--warn)', boxShadow: '0 0 0 3px var(--warn-soft)' }} /> Waiting for the host…</span>
          </div>
        </div>
      </>
    );
  if (s.phase === 'ended')
    return (
      <div className="card hero" data-testid="ended">
        <span className="big" style={{ background: 'var(--surface-2)', color: 'var(--muted)' }}><Icon name="leave" size={24} /></span>
        <h1>Room ended</h1>
        <p className="muted">{s.error ?? 'The host ended the room or left.'}</p>
        <button className="btn" onClick={() => location.reload()}>Join another room</button>
      </div>
    );
  if (s.mode === 'stream')
    return (
      <div ref={stage} className="stage">
        <video ref={video} autoPlay playsInline controls />
        <div className="controls">
          <button className="btn" data-testid="remote-back" onClick={() => remote('seek', -10)}><Icon name="back" /> 10s</button>
          <button className="btn primary" data-testid="remote-toggle" onClick={() => remote('toggle')}><Icon name="playpause" /> Play / pause</button>
          <button className="btn" data-testid="remote-fwd" onClick={() => remote('seek', 10)}>10s <Icon name="fwd" /></button>
          <button className="btn ghost" onClick={() => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen())}>
            <Icon name="expand" /> Fullscreen with chat
          </button>
        </div>
        <p className="faint center">Controls apply to the host's video for everyone.</p>
        <Members peers={s.peers} me={s.me} />
      </div>
    );
  return (
    <>
      <div className="card hero" data-testid="synced">
        <span className="big"><Icon name="check" size={26} /></span>
        <h1>You're in sync</h1>
        <p className="muted ellipsis" style={{ maxWidth: '100%' }}>{s.syncUrl ? <>Playing in its own tab: {new URL(s.syncUrl).hostname}</> : 'Waiting for the host to start a video…'}</p>
        <div className="row wrap" style={{ justifyContent: 'center' }}>
          <button className="btn primary" disabled={!s.mediaTabId} onClick={() => chrome.tabs.update(s.mediaTabId!, { active: true })}><Icon name="external" /> Go to video</button>
          <button className="btn" onClick={openSidePanel}><Icon name="panel" /> Chat beside video</button>
        </div>
      </div>
      <Members peers={s.peers} me={s.me} />
      <div className="notice info">
        <Icon name="sync" />
        <span>Play, pause or seek in the video tab and everyone follows. Netflix, Prime and Disney+ need your own login. On Prime, press play on the title once.</span>
      </div>
    </>
  );
}

function Room() {
  const s = useSession();
  const host = s.peers.find((p) => p.id === 'host')?.name;
  const title = s.role === 'host' ? `${s.me.name}'s room` : host ? `${host}'s room` : 'Join a room';
  const live = s.role === 'host' || s.phase === 'connected';
  useEffect(() => void (document.title = `${title} · ${APP}`), [title]);
  return (
    <div className="app">
      <header className="topbar">
        <Logo size={28} />
        <b>{APP}</b>
        <span className="sep" />
        <span className="title ellipsis">{title}</span>
        {s.mode && <span className="pill brand"><Icon name={s.mode === 'stream' ? 'stream' : 'sync'} size={13} /> {s.mode === 'stream' ? 'Streaming' : 'Synced playback'}</span>}
        {live && s.phase !== 'ended' && <span className="pill ok"><span className="dot live" /> {s.peers.length} watching</span>}
        <span className="grow" />
        {s.role === 'host' && (
          <>
            <button className="btn sm" onClick={openSidePanel}><Icon name="panel" /> Chat beside video</button>
            <button className="btn sm" onClick={() => s.mediaTabId && chrome.tabs.update(s.mediaTabId, { active: true })}><Icon name="external" /> Go to video</button>
            <button className="btn sm danger" data-testid="end-room" onClick={() => endRoom().then(() => window.close())}><Icon name="leave" /> End room</button>
          </>
        )}
        {s.role === 'viewer' && s.phase === 'connected' && (
          <button className="btn sm danger" onClick={() => endRoom().then(() => window.close())}><Icon name="leave" /> Leave</button>
        )}
      </header>
      <div className="body">
        <main className="main">
          <div className="main-inner">
            {s.error && s.role === 'host' && <div className="notice danger"><Icon name="alert" /><span>{s.error}</span></div>}
            {s.role === 'host' ? <Host /> : <Viewer />}
          </div>
        </main>
        <aside className="side">
          <div className="side-head">
            <Icon name="chat" />
            <b className="grow">Chat</b>
            {live && <span className="pill"><Icon name="users" size={13} /> {s.peers.length}</span>}
          </div>
          <ChatPanel msgs={s.chat} onSend={sendChat} disabled={s.role === 'viewer' && s.phase !== 'connected'} />
        </aside>
      </div>
    </div>
  );
}

function Failed({ msg }: { msg: string }) {
  return (
    <div className="empty-page">
      <div className="card hero" style={{ maxWidth: 460 }}>
        <span className="big" style={{ background: 'var(--danger-soft)', color: 'var(--danger)' }}><Icon name="alert" size={24} /></span>
        <h1>Couldn't start the room</h1>
        <p className="muted">{msg}</p>
        <p className="faint">Go back to the video tab, click the {APP} icon and start again.</p>
      </div>
    </div>
  );
}

(async () => {
  const root = createRoot(document.getElementById('root')!);
  const { name } = await chrome.storage.local.get('name');
  const me = { id: role === 'host' ? 'host' : rid(), name: (name as string) || 'Guest' };
  try {
    if (role === 'host') {
      const sid = q.get('sid') ?? undefined;
      history.replaceState(null, '', `?role=host&mode=${q.get('mode')}&tab=${q.get('tab')}`); // stream ids are single-use
      await startHost(q.get('mode') as Mode, Number(q.get('tab')), me, sid);
    } else initViewer(me);
    root.render(<Room />);
  } catch (e) {
    root.render(<Failed msg={errText(e)} />);
  }
})();
