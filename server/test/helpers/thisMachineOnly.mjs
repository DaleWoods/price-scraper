/**
 * Loaded into an app that a test starts as a program of its own. It can reach
 * this machine and nothing else, so no test asks a real website for anything:
 * the app looks for its competitors' logos as soon as it has started.
 */
import net from 'node:net';

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const [first] = args;
  const to = Array.isArray(first) ? first[0] : typeof first === 'object' ? first : { host: args[1] };
  if (to?.path || !to?.host || ['127.0.0.1', '::1', 'localhost'].includes(to.host)) return connect.apply(this, args);
  process.nextTick(() => this.destroy(Object.assign(new Error('a test may not reach this'), { code: 'ECONNREFUSED' })));
  return this;
};
