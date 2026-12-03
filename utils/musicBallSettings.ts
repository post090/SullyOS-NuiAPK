import { useSyncExternalStore } from 'react';

export const MINIPLAYER_ENABLED_KEY = 'globalMiniPlayer.enabled.v1';
export const MINIPLAYER_CMD_EVENT = 'sully-miniplayer-cmd';
export const MUSIC_BALL_POSITION_KEY = 'globalMiniPlayer.bubblePos.v1';
export const MUSIC_BALL_EXPANDED_KEY = 'globalMiniPlayer.expandedBottom.v1';
export const MUSIC_BALL_HIDDEN_KEY = 'globalMiniPlayer.hidden.v1';
export type MiniPlayerCmd = { type: 'set-enabled'; enabled: boolean } | { type: 'reset-pos' };

let sessionEnabled = true;
function readEnabled() {
  try { return localStorage.getItem(MINIPLAYER_ENABLED_KEY) !== '0'; }
  catch { return sessionEnabled; }
}

function subscribe(listener: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === MINIPLAYER_ENABLED_KEY || event.key === null) listener();
  };
  window.addEventListener(MINIPLAYER_CMD_EVENT, listener);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(MINIPLAYER_CMD_EVENT, listener);
    window.removeEventListener('storage', onStorage);
  };
}

export const useMusicBallEnabled = () => useSyncExternalStore(subscribe, readEnabled, () => true);

function notify(command: MiniPlayerCmd) {
  window.dispatchEvent(new CustomEvent(MINIPLAYER_CMD_EVENT, { detail: command }));
}

export function setMusicBallEnabled(enabled: boolean) {
  sessionEnabled = enabled;
  try {
    if (enabled) localStorage.removeItem(MINIPLAYER_ENABLED_KEY);
    else localStorage.setItem(MINIPLAYER_ENABLED_KEY, '0');
    if (enabled) sessionStorage.removeItem(MUSIC_BALL_HIDDEN_KEY);
  } catch { /* In-memory controls still work without storage. */ }
  notify({ type: 'set-enabled', enabled });
}

export function resetMusicBallPosition() {
  try {
    localStorage.removeItem(MUSIC_BALL_POSITION_KEY);
    localStorage.removeItem(MUSIC_BALL_EXPANDED_KEY);
    sessionStorage.removeItem(MUSIC_BALL_HIDDEN_KEY);
  } catch { /* The mounted player also resets its local state. */ }
  notify({ type: 'reset-pos' });
}
