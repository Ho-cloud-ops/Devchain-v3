// Tests : node --test   (aucune dépendance)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'devchain-'));
process.env.DEVCHAIN_DATA = DATA;
process.env.DIFFICULTY = '2';
const { Blockchain } = require('../src/blockchain');
const { server, chain } = require('../src/server');

let base;
test.before(() => new Promise((r) => server.listen(0, () => { base = `http://localhost:${server.address().port}/api`; r(); })));
test.after(() => { server.close(); fs.rmSync(DATA, { recursive: true, force: true }); });

const call = async (p, { token, ...opts } = {}) => {
  const res = await fetch(base + p, { ...opts, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) }, body: opts.body && JSON.stringify(opts.body) });
  return { status: res.status, data: await res.json() };
};
const b64 = (s) => Buffer.from(s).toString('base64');

test('la chaîne démarre avec un bloc genesis valide', () => {
  assert.strictEqual(chain.chain.length, 1);
  assert.strictEqual(chain.validate().valid, true);
});

test('un développeur dépose un projet → le bloc est ajouté ET chaîné au précédent', async () => {
  const { data: auth } = await call('/register', { method: 'POST', body: { username: 'ama', password: 'secret123' } });
  const before = chain.latest;

  const { status, data } = await call('/projects', {
    method: 'POST', token: auth.token,
    body: { name: 'API Paiement', files: [{ name: 'server.js', content: b64('console.log(1)') }, { name: 'src/db.js', content: b64('module.exports={}') }] },
  });

  assert.strictEqual(status, 201);
  assert.strictEqual(chain.chain.length, 2, 'la chaîne a grandi d’un bloc');
  assert.strictEqual(data.block.index, before.index + 1);
  assert.strictEqual(data.block.previousHash, before.hash, 'le nouveau bloc pointe sur le hash du précédent');
  assert.ok(data.block.hash.startsWith('00'), 'preuve de travail respectée');
  assert.strictEqual(chain.validate().valid, true);

  // La chaîne persistée sur disque contient bien le bloc
  const onDisk = new Blockchain({ file: path.join(DATA, 'chain.json'), difficulty: 2 });
  assert.strictEqual(onDisk.latest.hash, data.block.hash);

  const { data: v } = await call(`/projects/${data.block.data.projectId}/verify`, { token: auth.token });
  assert.ok(v.filesIntact && v.merkleOk && v.chainValid);
});

test('plusieurs dépôts successifs forment une chaîne continue', async () => {
  const { data: auth } = await call('/login', { method: 'POST', body: { username: 'ama', password: 'secret123' } });
  for (let i = 0; i < 3; i++) {
    await call('/projects', { method: 'POST', token: auth.token, body: { name: 'Site ' + i, files: [{ name: 'index.html', content: b64('<h1>' + i + '</h1>') }] } });
  }
  assert.strictEqual(chain.chain.length, 5);
  for (let i = 1; i < chain.chain.length; i++) assert.strictEqual(chain.chain[i].previousHash, chain.chain[i - 1].hash);
  assert.strictEqual(chain.validate().valid, true);
});

test('une modification d’un bloc est détectée', () => {
  const copy = new Blockchain({ difficulty: 2 });
  copy.chain = JSON.parse(JSON.stringify(chain.chain)).map((b) => new (require('../src/blockchain').Block)(b));
  copy.chain[2].data.name = 'Projet volé';
  const r = copy.validate();
  assert.strictEqual(r.valid, false);
  assert.match(r.blocks[2].error, /contenu modifié/);
});

test('un fichier modifié après dépôt est détecté', async () => {
  const { data: auth } = await call('/login', { method: 'POST', body: { username: 'ama', password: 'secret123' } });
  const blk = chain.chain[1];
  fs.writeFileSync(path.join(DATA, 'storage', blk.data.projectId, 'server.js'), 'code piraté');
  const { data: v } = await call(`/projects/${blk.data.projectId}/verify`, { token: auth.token });
  assert.strictEqual(v.filesIntact, false);
});

test('dépôt refusé sans connexion', async () => {
  const { status } = await call('/projects', { method: 'POST', body: { name: 'x', files: [] } });
  assert.strictEqual(status, 401);
});
