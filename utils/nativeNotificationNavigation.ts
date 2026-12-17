// A cold-start notification can arrive before OSContext installs its UI listeners.
// Keep only the latest user click in memory; no chat data or network activity here.
type OpenTarget = [charId: string, spaceId?: string];
type Listener = (...target: OpenTarget) => void;
let pending: OpenTarget | undefined;
let listener: Listener | undefined;

export function requestNativeNotificationOpen(...target: OpenTarget): void {
  if (!target[0]) return;
  if (listener) listener(...target);
  else pending = target;
}

export function subscribeNativeNotificationOpen(next: Listener): () => void {
  listener = next;
  if (pending) {
    const target = pending;
    pending = undefined;
    next(...target);
  }
  return () => { if (listener === next) listener = undefined; };
}
