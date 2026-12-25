/** Same-origin invalidation only: never send identities, credentials or tokens. */
const CHANNEL = "pokefolio-session-change";
const CHANGED = "session-changed";
let channel: BroadcastChannel | null = null;
let subscribers = 0;

function available() {
  return typeof window !== "undefined" && typeof BroadcastChannel !== "undefined";
}

export function notifyAuthChanged() {
  if (!available()) return;
  // Reuse the subscribed object so BroadcastChannel excludes this sender tab.
  const output = channel ?? new BroadcastChannel(CHANNEL);
  output.postMessage(CHANGED);
  if (output !== channel) output.close();
}

export function subscribeAuthChanges(changed: () => void): () => void {
  if (!available()) return () => {};
  channel ??= new BroadcastChannel(CHANNEL);
  const current = channel;
  const listener = (event: MessageEvent) => { if (event.data === CHANGED) changed(); };
  current.addEventListener("message", listener);
  subscribers++;
  return () => {
    current.removeEventListener("message", listener);
    subscribers--;
    if (subscribers === 0) { current.close(); channel = null; }
  };
}
