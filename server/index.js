import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';

const staticDir = fileURLToPath(new URL('./public', import.meta.url));
const server = createApp({ staticDir }).listen(8080, (error) => {
  if (error) throw error;
});

// Longer than the 60 seconds that a load balancer commonly keeps an idle
// connection, so it never sends a request on a connection closed here.
server.keepAliveTimeout = 65_000;

// Node runs as PID 1 in the container and ignores SIGTERM without a handler.
process.on('SIGTERM', () => server.close());
