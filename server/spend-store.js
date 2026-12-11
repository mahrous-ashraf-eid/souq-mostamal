// The database side of the message budget: every send is a row, so the counters survive a restart.
// Same shape the in-memory budget already speaks, which is why messaging.js does not care which one
// it is holding.
//
// Statements are prepared on first use, not when the store is built: this store is created while the
// module graph loads, before runMigrations() has had a chance to create the tables.

export function createDbSpendStore(db) {
  let stmts = null;
  const prep = () => {
    if (stmts) return stmts;
    stmts = {
      insert: db.prepare('INSERT INTO message_sends(phone, channel, cost, at) VALUES (?,?,?,?)'),
      window: db.prepare('SELECT phone, channel, cost, at FROM message_sends WHERE at >= ? ORDER BY at'),
      markAlert: db.prepare('INSERT INTO message_alerts(key, at) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET at=excluded.at'),
      hasAlert: db.prepare('SELECT 1 FROM message_alerts WHERE key=?'),
      listAlerts: db.prepare('SELECT key, at FROM message_alerts WHERE at >= ? ORDER BY at'),
      prune: db.prepare('DELETE FROM message_sends WHERE at < ?'),
    };
    return stmts;
  };

  return {
    kind: 'database',
    record({ to, channel, cost, at }) { prep().insert.run(String(to), String(channel || 'whatsapp'), Number(cost) || 0, Number(at) || Date.now()); },
    window(since) { return prep().window.all(Number(since)).map((r) => ({ to: r.phone, channel: r.channel, cost: r.cost, at: r.at })); },
    markAlert(key, at) { prep().markAlert.run(String(key), Number(at) || Date.now()); },
    alerted(key) { return !!prep().hasAlert.get(String(key)); },
    alerts(since) { return prep().listAlerts.all(Number(since || 0)).map((r) => ({ key: r.key, at: r.at })); },
    prune(before) { prep().prune.run(Number(before)); },
  };
}
