// The unread count behind the badge. One number, one place: the notifications screen writes it after a load or a
// mark-read, the tabs layout and the account row read it. Same shape as the session state in api.ts - a module
// value plus subscribers - so nothing has to thread a count through props.
import { useSyncExternalStore } from 'react';

let count = 0;
const listeners = new Set<() => void>();

export const getUnread = (): number => count;

export function setUnread(next: number): void {
  const n = Math.max(0, Math.floor(Number(next) || 0));
  if (n === count) return;
  count = n;
  listeners.forEach((f) => f());
}

export function subscribeUnread(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function useUnread(): number {
  return useSyncExternalStore(subscribeUnread, getUnread, getUnread);
}
