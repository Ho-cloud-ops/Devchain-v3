// Tests Phase 1 : détail d'un projet, aperçu, téléchargements, ZIP, vérification, sécurité des chemins.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'devchain-proj-'));
process.env.DEVCHAIN_DATA = DATA;
process.env.DIFFICULTY = '2';
const { server } = require('../src/server');
const { createZip, crc32 } = require('../src/zip');
const projects = require('../src/projects');
const { sha256, merkleRoot } = require('../src/blockchain');

let base;
test.before(() => new Promise((r) => server.listen(0, () => { base = `http://localhost:${server.address().port}/api`; r(); })));
test.after(() => { server.close(); fs.rmSync(DATA, { recursive: true, force: true }); });

const b64 = (b) => Buffer.from(b).toString('base64');
const headers = (token) => ({ 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) });
const json = async (p, { token, body, method } = {}) => {
  const res = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'), headers: headers(token), body: body && JSON.stringify(body) });
  return { status: res.status, data: await res.json() };
};
const raw = async (p, token) => { const res = await fetch(base + p, { headers: headers(token) }); return { res, buf: Buffer.from(await res.arrayBuffer()) }; };

// Lecture d'un ZIP (pour vérifier ce que le serveur produit sans dépendance externe).
function readZip(buf) {
  const end = buf.length - 22;
  assert.strictEqual(buf.readUInt32LE(end), 0x06054b50, 'fin de répertoire ZIP présente');
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  const out = {};
  for (let i = 0; i < count; i++) {
    assert.strictEqual(buf.readUInt32LE(p), 0x02014b50);
    const method = buf.readUInt16LE(p + 10), crc = buf.readUInt32LE(p + 16), csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28), elen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    const lnlen = buf.readUInt16LE(off + 26), lelen = buf.readUInt16LE(off + 28);
    const body = buf.subarray(off + 30 + lnlen + lelen, off + 30 + lnlen + lelen + csize);
    const data = method === 8 ? zlib.inflateRawSync(body) : body;
    assert.strictEqual(data.length, usize); assert.strictEqual(crc32(data), crc, `CRC de ${name}`);
    out[name] = data;
    p += 46 + nlen + elen + clen;
  }
  return out;
}

const FILES = {
  'README.md': '# Mon projet\nUn test.\n',
  'src/app.js': "console.log('bonjour');\n".repeat(50),
  'src/éclair.txt': 'accent ✓',
  'logo.bin': Buffer.concat([Buffer.from([0, 1, 2, 3, 0, 255]), Buffer.alloc(100, 7)]),
  'gros.txt': 'x'.repeat(projects.PREVIEW_MAX + 5000),
};
let ama, bob, pid, block;

test('mise en place : deux utilisateurs, un projet déposé par ama', async () => {
  ama = (await json('/register', { body: { username: 'ama', password: 'secret123' } })).data.token;
  bob = (await json('/register', { body: { username: 'bob', password: 'secret123' } })).data.token;
  const r = await json('/projects', { token: ama, body: { name: 'Mon API', description: 'desc', version: '2.1.0', files: Object.entries(FILES).map(([name, c]) => ({ name, content: b64(c) })) } });
  assert.strictEqual(r.status, 201);
  block = r.data.block; pid = block.data.projectId;
});

test('zip.js : archive valide, noms UTF-8, contenu identique', () => {
  const z = readZip(createZip([{ name: 'a/é.txt', data: Buffer.from('héllo '.repeat(100)) }, { name: 'vide.txt', data: Buffer.alloc(0) }, { name: 'b.bin', data: Buffer.from([1, 2, 3]) }]));
  assert.deepStrictEqual(Object.keys(z), ['a/é.txt', 'vide.txt', 'b.bin']);
  assert.strictEqual(z['a/é.txt'].toString(), 'héllo '.repeat(100));
  assert.strictEqual(z['vide.txt'].length, 0);
});

test('détail du projet : fichiers, tailles, hash, bloc', async () => {
  const { status, data } = await json('/projects/' + pid, { token: ama });
  assert.strictEqual(status, 200);
  assert.strictEqual(data.name, 'Mon API'); assert.strictEqual(data.version, '2.1.0');
  assert.strictEqual(data.fileCount, Object.keys(FILES).length);
  assert.strictEqual(data.block.hash, block.hash); assert.strictEqual(data.merkleRoot, block.data.merkleRoot);
  const f = data.files.find((x) => x.name === 'src/app.js');
  assert.strictEqual(f.language, 'javascript'); assert.strictEqual(f.sha256, sha256(FILES['src/app.js']));
});

test('aperçu : texte, fichier binaire, fichier tronqué, accents', async () => {
  const q = (n) => `/projects/${pid}/preview?path=${encodeURIComponent(n)}`;
  const txt = (await json(q('README.md'), { token: ama })).data;
  assert.strictEqual(txt.text, FILES['README.md']); assert.strictEqual(txt.binary, false); assert.strictEqual(txt.language, 'markdown');
  const bin = (await json(q('logo.bin'), { token: ama })).data;
  assert.strictEqual(bin.binary, true); assert.strictEqual(bin.text, null);
  const big = (await json(q('gros.txt'), { token: ama })).data;
  assert.strictEqual(big.truncated, true); assert.strictEqual(big.text.length, projects.PREVIEW_MAX);
  assert.strictEqual((await json(q('src/éclair.txt'), { token: ama })).data.text, 'accent ✓');
});

test('téléchargement d\'un fichier : contenu exact, en pièce jointe, jamais interprété', async () => {
  const { res, buf } = await raw(`/projects/${pid}/file?path=${encodeURIComponent('src/éclair.txt')}`, ama);
  assert.strictEqual(res.status, 200);
  assert.strictEqual(buf.toString(), 'accent ✓');
  assert.match(res.headers.get('content-disposition'), /^attachment;.*filename\*=UTF-8''%C3%A9clair\.txt/);
  assert.strictEqual(res.headers.get('content-type'), 'application/octet-stream');
  assert.strictEqual(res.headers.get('x-content-type-options'), 'nosniff');
  const bin = (await raw(`/projects/${pid}/file?path=logo.bin`, ama)).buf;
  assert.ok(bin.equals(FILES['logo.bin']));
});

test('téléchargement ZIP : tous les fichiers + preuve DEVCHAIN-PROOF.json', async () => {
  const { res, buf } = await raw(`/projects/${pid}/zip`, ama);
  assert.strictEqual(res.headers.get('content-type'), 'application/zip');
  assert.match(res.headers.get('content-disposition'), /mon-api-v2-1-0\.zip/);
  const z = readZip(buf);
  const folder = 'mon-api-v2-1-0/';
  for (const [name, content] of Object.entries(FILES)) assert.ok(Buffer.from(content).equals(z[folder + name]), name);
  const proof = JSON.parse(z['DEVCHAIN-PROOF.json']);
  assert.strictEqual(proof.block.hash, block.hash);
  assert.strictEqual(proof.merkleRoot, merkleRoot(proof.files.map((f) => f.sha256)));   // la preuve est vérifiable hors ligne
  assert.deepStrictEqual(proof.verifiedAtExport, { filesIntact: true, merkleOk: true, blockValid: true });
});

test('vérification : bloc, empreintes, Merkle ; puis détection d\'un fichier modifié', async () => {
  let v = (await json(`/projects/${pid}/verify`, { token: ama })).data;
  assert.ok(v.blockValid && v.filesIntact && v.merkleOk && v.chainValid);
  assert.strictEqual(v.merkleExpected, v.merkleActual);
  fs.writeFileSync(path.join(DATA, 'storage', pid, 'README.md'), 'piraté');
  v = (await json(`/projects/${pid}/verify`, { token: ama })).data;
  assert.strictEqual(v.filesIntact, false); assert.strictEqual(v.merkleOk, false);
  assert.strictEqual(v.files.find((f) => f.name === 'README.md').ok, false);
  assert.strictEqual(v.blockValid, true, 'le bloc lui-même reste valide : seul le fichier a changé');
  const proof = JSON.parse(readZip((await raw(`/projects/${pid}/zip`, ama)).buf)['DEVCHAIN-PROOF.json']);
  assert.strictEqual(proof.verifiedAtExport.filesIntact, false, 'le ZIP signale l\'altération');
});

test('droits : un autre utilisateur ou un visiteur ne voit rien', async () => {
  for (const suffix of ['', '/verify', '/zip', '/file?path=README.md', '/preview?path=README.md']) {
    assert.strictEqual((await json(`/projects/${pid}${suffix}`, { token: bob })).status, 404, 'bob : ' + suffix);
    assert.strictEqual((await json(`/projects/${pid}${suffix}`)).status, 401, 'visiteur : ' + suffix);
  }
});

test('Path Traversal : impossible de sortir du dossier du projet', async () => {
  fs.writeFileSync(path.join(DATA, 'secret.txt'), 'TOP SECRET');
  for (const bad of ['../../secret.txt', '../chain.json', '/etc/passwd', 'src/../../../secret.txt', '..%2f..%2fsecret.txt', 'README.md\0.png', 'inconnu.txt', '']) {
    for (const action of ['file', 'preview']) {
      const { res, buf } = await raw(`/projects/${pid}/${action}?path=${encodeURIComponent(bad)}`, ama);
      assert.strictEqual(res.status, 404, `${action} ${JSON.stringify(bad)}`);
      assert.ok(!buf.toString().includes('TOP SECRET'));
    }
  }
});

test('resolveFile / verifyProject : un bloc piégé reçu d\'un voisin ne peut pas lire hors du dossier', () => {
  const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'devchain-st-'));
  fs.mkdirSync(path.join(storage, 'p1')); fs.writeFileSync(path.join(storage, 'secret'), 'hors du projet'); fs.writeFileSync(path.join(storage, 'p1', 'ok.txt'), 'ok');
  assert.ok(projects.resolveFile(storage, 'p1', 'ok.txt'));
  assert.ok(projects.resolveFile(storage, 'p1', 'dossier/sous/fichier.js'));
  for (const bad of ['../secret', '../../etc/passwd', '/etc/passwd', 'a/../../secret', '..', '.', '', 'x\0y']) assert.strictEqual(projects.resolveFile(storage, 'p1', bad), null, bad);
  assert.strictEqual(projects.resolveFile(storage, '../p1', 'ok.txt'), null, 'projectId piégé');
  const evil = { index: 1, hash: 'h', previousHash: 'p', data: { projectId: 'p1', merkleRoot: 'x', files: [{ name: '../secret', size: 14, sha256: sha256('hors du projet') }] } };
  const v = projects.verifyProject(storage, evil, { blocks: [{}, { ok: true }] });
  assert.strictEqual(v.files[0].ok, false); assert.strictEqual(v.files[0].error, 'nom de fichier invalide'); assert.strictEqual(v.filesIntact, false);
  fs.rmSync(storage, { recursive: true, force: true });
});
