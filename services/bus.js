import { EventEmitter } from 'node:events';

// Anything that changes is announced here, and open browser tabs refresh themselves.
const bus = new EventEmitter();
bus.setMaxListeners(0);

export const announce = (topic, payload = {}) => bus.emit('change', { topic, ...payload, at: Date.now() });

export function streamChanges(req, res) {
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  res.write('retry: 2000\n\n');
  const send = (msg) => res.write(`data: ${JSON.stringify(msg)}\n\n`);
  const beat = setInterval(() => res.write(': ping\n\n'), 25000);
  bus.on('change', send);
  req.on('close', () => { clearInterval(beat); bus.off('change', send); });
}
