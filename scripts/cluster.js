#!/usr/bin/env node
// Lance plusieurs nœuds DevChain sur ta machine, qui se connaissent entre eux.
// Usage : npm run cluster          (3 nœuds : ports 3001, 3002, 3003)
//         node scripts/cluster.js 5 (5 nœuds)
const { spawn } = require('child_process');
const path = require('path');

const COUNT = Math.max(2, Number(process.argv[2] || 3));
const BASE_PORT = Number(process.env.BASE_PORT || 3001);
const server = path.join(__dirname, '..', 'src', 'server.js');
const COLORS = ['\x1b[36m', '\x1b[35m', '\x1b[33m', '\x1b[32m', '\x1b[34m', '\x1b[31m'];

const urls = Array.from({ length: COUNT }, (_, i) => `http://localhost:${BASE_PORT + i}`);
const children = urls.map((url, i) => {
  const env = {
    ...process.env,
    PORT: String(BASE_PORT + i),
    PEERS: urls.filter((u) => u !== url).join(','),
    DEVCHAIN_DATA: path.join(__dirname, '..', 'data', `node${i + 1}`),
    SYNC_INTERVAL: process.env.SYNC_INTERVAL || '2000',
  };
  const child = spawn(process.execPath, [server], { env });
  const tag = `${COLORS[i % COLORS.length]}nœud ${i + 1}\x1b[0m`;
  const pipe = (d) => d.toString().split('\n').filter(Boolean).forEach((l) => console.log(`${tag} ${l}`));
  child.stdout.on('data', pipe);
  child.stderr.on('data', pipe);
  return child;
});

console.log(`\n${COUNT} nœuds DevChain lancés :\n${urls.map((u, i) => `  nœud ${i + 1} → ${u}`).join('\n')}\n(Ctrl+C pour tout arrêter)\n`);
const stop = () => { children.forEach((c) => c.kill()); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
