// Preloaded in every offline test worker and spawned server.
import net from 'node:net';
import { syncBuiltinESMExports } from 'node:module';
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const value = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = typeof value === 'object' && value !== null ? value.host : args[1];
  if (!['127.0.0.1', '::1'].includes(host)) throw new Error('External TCP disabled in offline tests');
  return connect.apply(this, args);
};
syncBuiltinESMExports();
