// Live channel for the mobile clients: Server-Sent Events, one stream per signed-in user.
// SSE rather than WebSocket on purpose: it reconnects by itself, survives proxies, needs no
// handshake library on either side, and the app only ever receives here (it sends over REST).
// Events carry an id so a client that reconnects with Last-Event-ID gets what it missed.
const clients = new Map(); // userId -> Set<res>
const backlog = new Map(); // userId -> [{id, event, data}] (last BACKLOG per user)
const BACKLOG = 100;
let seq = 0;

const id = () => String(++seq);

function frame(ev) {
  return `id: ${ev.id}\nevent: ${ev.event}\ndata: ${JSON.stringify(ev.data)}\n\n`;
}

export function addClient(userId, res) {
  if (!clients.has(userId)) clients.set(userId, new Set());
  clients.get(userId).add(res);
}

export function removeClient(userId, res) {
  const set = clients.get(userId);
  if (!set) return;
  set.delete(res);
  if (!set.size) clients.delete(userId);
}

export function publish(userId, event, data) {
  const ev = { id: id(), event, data };
  const list = backlog.get(userId) || [];
  list.push(ev);
  if (list.length > BACKLOG) list.shift();
  backlog.set(userId, list);
  const set = clients.get(userId);
  if (!set) return ev;
  for (const res of set) {
    try { res.write(frame(ev)); } catch { set.delete(res); }
  }
  return ev;
}

// Everything this user missed after `lastId`, in order. Empty when the id is unknown or too old.
export function replay(userId, lastId) {
  const list = backlog.get(userId) || [];
  const n = Number(lastId);
  if (!Number.isFinite(n)) return [];
  return list.filter((e) => Number(e.id) > n);
}

export const frameOf = frame;
export const clientCount = (userId) => (clients.get(userId)?.size || 0);
