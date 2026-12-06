// MAIN-world script on netflix.com: the only way to seek without crashing Netflix's player.
// Receives { wt: 'netflix-seek', ms } from content.ts (isolated world) via window.postMessage.
addEventListener('message', (e) => {
  if (e.source !== window || e.data?.wt !== 'netflix-seek' || !Number.isFinite(e.data.ms)) return;
  const vp = (window as any).netflix?.appContext?.state?.playerApp?.getAPI?.()?.videoPlayer;
  const ids: string[] | undefined = vp?.getAllPlayerSessionIds?.();
  const player = ids?.length ? vp.getVideoPlayerBySessionId(ids[ids.length - 1]) : undefined;
  player?.seek(e.data.ms);
});
