// Tests du réseau : 3 vrais serveurs (processus séparés) qui se synchronisent.
// Lancement : node --test test/network.test.js
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SERVER = path.join(__dirname, '..', 'src', 'server.js');
const BASE = 4100 + Math.floor(Math.random() * 500) * 3;
const URLS = [0, 1, 2].map((i) => `http://localhost:${BASE + i}`);
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'devchain-net-'));
const dirs = URLS.map((_, i) => path.join(ROOT, 'node' + i));
const procs = [];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = async (i, p) => (await fetch(URLS[i] + p)).json();
const post = async (i, p, body, token) => {
  const res = await fetch(URLS[i] + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) }, body: JSON.stringify(body) });
  return { status: res.status, data: await res.json() };
};
async function waitFor(fn, ms = 6000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch {} await sleep(100); }
  throw new Error('délai dépassé');
}

async function startNode(i) {
  const env = { ...process.env, PORT: String(BASE + i), PEERS: URLS.filter((_, j) => j !== i).join(','), DEVCHAIN_DATA: dirs[i], DIFFICULTY: '2', SYNC_INTERVAL: '300' };
  const p = spawn(process.execPath, [SERVER], { env, stdio: 'ignore' });
  procs[i] = p;
  await waitFor(() => get(i, '/api/peer/info'));
}
const stopNode = (i) => new Promise((r) => { procs[i].once('exit', r); procs[i].kill(); });

test.before(async () => { await Promise.all([0, 1, 2].map(startNode)); });
test.after(async () => { procs.forEach((p) => p.kill()); await sleep(200); fs.rmSync(ROOT, { recursive: true, force: true }); });

let token;
const deposit = async (i, name) => post(i, '/api/projects', { name, files: [{ name: 'a.js', content: Buffer.from(name).toString('base64') }] }, token);

test('les 3 nœuds démarrent avec le même bloc genesis', async () => {
  const hashes = await Promise.all([0, 1, 2].map(async (i) => (await get(i, '/api/chain')).chain[0].hash));
  assert.strictEqual(new Set(hashes).size, 1);
});

test('un projet déposé sur le nœud 1 apparaît sur les nœuds 2 et 3', async () => {
  token = (await post(0, '/api/register', { username: 'ama', password: 'secret123' })).data.token;
  const { status, data } = await deposit(0, 'API Paiement');
  assert.strictEqual(status, 201);
  // Chaque voisin accepte le bloc : « added » s'il le reçoit de nous en premier, « known » si l'autre
  // voisin le lui a déjà retransmis (les deux cas sont corrects, l'ordre dépend de la vitesse du réseau).
  assert.ok(data.network.every((n) => ['added', 'known'].includes(n.status)), JSON.stringify(data.network));
  for (const i of [1, 2]) {
    const chain = (await get(i, '/api/chain')).chain;
    assert.strictEqual(chain.length, 2);
    assert.strictEqual(chain[1].hash, data.block.hash, `nœud ${i + 1} a le même bloc`);
    assert.strictEqual((await get(i, '/api/validate')).valid, true);
  }
});

test('un nœud qui était éteint rattrape son retard au redémarrage', async () => {
  await stopNode(2);
  await deposit(0, 'Site vitrine');
  await deposit(0, 'Bibliothèque UI');
  await startNode(2);
  await waitFor(async () => (await get(2, '/api/chain')).chain.length === 4);
  const [a, c] = await Promise.all([0, 2].map((i) => get(i, '/api/peer/info')));
  assert.strictEqual(a.latestHash, c.latestHash);
});

test('un nœud dont la chaîne a été falsifiée est réparé par les voisins', async () => {
  await stopNode(1);
  const file = path.join(dirs[1], 'chain.json');
  const chain = JSON.parse(fs.readFileSync(file, 'utf8'));
  chain[1].data.name = 'Projet volé';                 // triche : on modifie un bloc à la main
  fs.writeFileSync(file, JSON.stringify(chain));
  await startNode(1);
  await waitFor(async () => (await get(1, '/api/validate')).valid);
  const fixed = (await get(1, '/api/chain')).chain;
  assert.strictEqual(fixed[1].data.name, 'API Paiement');
  assert.strictEqual((await get(1, '/api/peer/info')).latestHash, (await get(0, '/api/peer/info')).latestHash);
});

test('un faux bloc envoyé par un tricheur est rejeté', async () => {
  const before = (await get(0, '/api/peer/info')).length;
  const fake = { index: before, timestamp: new Date().toISOString(), data: { type: 'PROJECT', name: 'faux', owner: 'pirate', files: [] }, previousHash: 'abc', nonce: 1, hash: '00fake' };
  const { data } = await post(0, '/api/peer/block', { block: fake });
  assert.strictEqual(data.status, 'rejected');
  assert.strictEqual((await get(0, '/api/peer/info')).length, before);
});

test('la chaîne la plus longue gagne : une chaîne plus courte est refusée', async () => {
  const { Block, Blockchain } = require('../src/blockchain');
  const mine = (await get(0, '/api/chain')).chain;
  const node = new Blockchain({ difficulty: 2 });          // une copie locale, sans fichier
  node.chain = mine.map((b) => new Block(b));
  assert.strictEqual(node.replaceChain(mine.slice(0, 2)).ok, false);   // plus courte → non
  assert.strictEqual(node.replaceChain(mine).ok, false);                // identique → non
});

test('les statuts réseau indiquent que tout le monde est synchronisé', async () => {
  await waitFor(async () => (await get(0, '/api/peers')).peers.every((p) => p.online && p.inSync));
});
