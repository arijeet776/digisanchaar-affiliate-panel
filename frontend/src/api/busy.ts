// Counts requests the person is waiting for. Background auto-refresh is ignored: only requests that
// start shortly after a click, tap, key press or first page load count.
let lastAction = Date.now();
let pending = 0;
let timer: number | undefined;
const listeners = new Set<(busy: boolean) => void>();
const emit = (busy: boolean) => listeners.forEach((l) => l(busy));
const touch = () => { lastAction = Date.now(); };
["pointerdown", "keydown", "submit", "popstate"].forEach((e) => window.addEventListener(e, touch, true));

export function subscribeBusy(listener: (busy: boolean) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Call when a request starts; call the returned function when it ends. */
export function trackRequest(): () => void {
  if (Date.now() - lastAction > 1500) return () => {};
  pending += 1;
  if (pending === 1) timer = window.setTimeout(() => emit(true), 250); // fast answers never flash
  return () => {
    pending -= 1;
    lastAction = Date.now(); // follow-up requests of the same action count too
    if (pending === 0) { window.clearTimeout(timer); emit(false); }
  };
}
