// Room chat outside the room tab: the in-page bubble (extension iframe on the video page, also in fullscreen)
// and Chrome's side panel (?mode=panel), which stays beside whatever tab is showing.
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ChatPanel } from './ChatPanel';
import { APP, Avatar, Icon, Logo } from './ui';
import type { ChatMsg, Peer } from './shared/types';
import './style.css';

const PANEL = new URLSearchParams(location.search).get('mode') === 'panel';

function useRoomChat() {
  const [msgs, setMsgs] = useState<ChatMsg[]>([]);
  const [peers, setPeers] = useState<Peer[]>([]);
  const [unread, setUnread] = useState(0);
  const [closed, setClosed] = useState(false);
  useEffect(() => {
    const load = () =>
      chrome.runtime.sendMessage({ type: 'wt-chat-history' }).then(
        (r) => {
          if (!r) return setClosed(true);
          setMsgs(r.chat);
          setPeers(r.peers ?? []);
          setClosed(false);
        },
        () => setClosed(true),
      );
    void load();
    const onMsg = (m: any) => {
      if (m?.type === 'wt-chat') {
        setMsgs((prev) => [...prev, m.msg].slice(-300));
        setClosed(false);
        if (!m.msg.mine && !m.msg.sys) setUnread((u) => u + 1);
      }
      if (m?.type === 'wt-peers') setPeers(m.peers);
    };
    chrome.runtime.onMessage.addListener(onMsg);
    const retry = PANEL ? setInterval(load, 3000) : undefined; // the side panel may open before a room exists
    return () => {
      chrome.runtime.onMessage.removeListener(onMsg);
      clearInterval(retry);
    };
  }, []);
  const send = (text: string) => chrome.runtime.sendMessage({ type: 'wt-chat-send', text }).catch(() => setClosed(true));
  return { msgs, peers, unread, setUnread, closed, send };
}

function Faces({ peers }: { peers: Peer[] }) {
  return (
    <div className="row" style={{ gap: 0 }} title={peers.map((p) => p.name).join(', ')}>
      {peers.slice(0, 4).map((p, i) => (
        <span key={p.id + i} style={{ marginLeft: i ? -8 : 0, borderRadius: '50%', boxShadow: '0 0 0 2px var(--surface)' }}>
          <Avatar name={p.name} size={24} />
        </span>
      ))}
    </div>
  );
}

const Closed = () => (
  <div className="chat-empty">
    <span className="ico"><Icon name="chat" size={20} /></span>
    <b style={{ color: 'var(--muted)' }}>No room open</b>
    <span className="small">Start or join a room from the {APP} icon. The chat shows up here.</span>
  </div>
);

function Bubble() {
  const { msgs, peers, unread, setUnread, closed, send } = useRoomChat();
  const [open, setOpen] = useState(false);
  const toggle = (o: boolean) => {
    setOpen(o);
    if (o) setUnread(0);
    parent.postMessage({ wt: 'chat-size', open: o }, '*');
  };
  if (!open)
    return (
      <button className="launcher" data-testid="bubble" title={`${APP} chat`} onClick={() => toggle(true)}>
        <Icon name="chat" size={24} />
        {unread > 0 && <span className="badge">{unread > 9 ? '9+' : unread}</span>}
      </button>
    );
  return (
    <div className="bubble-panel" data-testid="bubble-panel">
      <div className="bubble-head">
        <Logo size={22} />
        <b className="grow">Room chat</b>
        <Faces peers={peers} />
        <button className="btn ghost sm icon" data-testid="minimize" aria-label="Minimize" onClick={() => toggle(false)}>
          <Icon name="minus" />
        </button>
      </div>
      {closed ? <Closed /> : <ChatPanel msgs={msgs} onSend={send} />}
    </div>
  );
}

function SidePanel() {
  const { msgs, peers, closed, send } = useRoomChat();
  return (
    <div className="panel-page">
      <div className="side-head">
        <Logo size={24} />
        <b className="grow">{APP} chat</b>
        {!closed && <span className="pill"><Icon name="users" size={13} /> {peers.length}</span>}
      </div>
      {closed ? <Closed /> : <ChatPanel msgs={msgs} onSend={send} />}
    </div>
  );
}

if (!PANEL) document.documentElement.classList.add('transparent');
document.title = `${APP} chat`;
createRoot(document.getElementById('root')!).render(PANEL ? <SidePanel /> : <Bubble />);
