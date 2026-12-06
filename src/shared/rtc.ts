import { encode } from './codec';

// STUN only helps each side learn its public address; media still flows device to device.
// shortcut: no TURN relay, so strict/symmetric NATs (some corporate/mobile networks) fail; add a TURN server if that matters.
export const newPeer = () => new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });

function iceGathered(pc: RTCPeerConnection, timeoutMs = 4000) {
  return new Promise<void>((resolve) => {
    if (pc.iceGatheringState === 'complete') return resolve();
    const done = () => pc.iceGatheringState === 'complete' && resolve();
    pc.addEventListener('icegatheringstatechange', done);
    setTimeout(resolve, timeoutMs);
  });
}

/** Create our offer/answer, wait for all ICE candidates (no trickle: codes are exchanged once), return it as a code. */
export async function localCode(pc: RTCPeerConnection, extra: object = {}) {
  await pc.setLocalDescription();
  await iceGathered(pc);
  return encode({ ...extra, sdp: pc.localDescription!.toJSON() });
}
