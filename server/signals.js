'use strict';
// Tiny in-process signal bus shared by server modules (singleton on globalThis).
// Producers (camera motion, goal due, ...) call emitSignal(kind, payload); the Hermes workspace
// module subscribes with onSignal(fn) and decides whether to wake the agent. Payload must never
// contain secrets. Handlers must not throw (errors are swallowed).
const KEY = '__homeSignals';
const bus = (globalThis[KEY] ||= { handlers: new Set() });
function emitSignal(kind, payload = {}) {
  const sig = { kind: String(kind), at: Date.now(), payload };
  for (const h of bus.handlers) { try { h(sig); } catch {} }
  return sig;
}
function onSignal(fn) { bus.handlers.add(fn); return () => bus.handlers.delete(fn); }
module.exports = { emitSignal, onSignal };
