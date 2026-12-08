// Gestion des projets déposés : accès aux fichiers (en toute sécurité), aperçu, ZIP, vérification.
// Les fichiers déposés sont uniquement LUS et renvoyés comme données : jamais exécutés.
const fs = require('fs');
const path = require('path');
const { sha256, merkleRoot } = require('./blockchain');
const { createZip } = require('./zip');

const PREVIEW_MAX = 200 * 1024; // on n'envoie que les 200 premiers Ko d'un fichier à l'aperçu

// Extensions / noms reconnus comme « texte ou code » (pour l'icône et le langage affichés).
const LANGUAGES = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript',
  json: 'json', html: 'html', htm: 'html', css: 'css', scss: 'scss', md: 'markdown', txt: 'text',
  py: 'python', java: 'java', kt: 'kotlin', php: 'php', rb: 'ruby', go: 'go', rs: 'rust', c: 'c', h: 'c',
  cpp: 'cpp', cs: 'csharp', sh: 'shell', bash: 'shell', yml: 'yaml', yaml: 'yaml', xml: 'xml', sql: 'sql',
  vue: 'vue', svelte: 'svelte', env: 'text', ini: 'ini', toml: 'toml', csv: 'csv', log: 'text', gitignore: 'text',
};
const TEXT_NAMES = new Set(['dockerfile', 'makefile', 'readme', 'license', 'procfile']);

const extOf = (name) => path.extname(name).slice(1).toLowerCase();
const languageOf = (name) => {
  const base = path.basename(name).toLowerCase();
  return LANGUAGES[extOf(name)] || (TEXT_NAMES.has(base) ? 'text' : base.startsWith('.') ? LANGUAGES[base.slice(1)] || null : null);
};

// Dossier d'un projet, garanti à l'intérieur du stockage.
function projectDir(storage, projectId) {
  const root = path.resolve(storage);
  const dir = path.resolve(root, String(projectId));
  return dir.startsWith(root + path.sep) ? dir : null;
}

// Chemin d'un fichier du projet, GARANTI à l'intérieur du dossier du projet (protection Path Traversal).
// Même si un bloc reçu d'un autre nœud contient un nom piégé comme « ../../etc/passwd », il est refusé.
function resolveFile(storage, projectId, name) {
  if (typeof name !== 'string' || !name || name.includes('\0')) return null;
  const dir = projectDir(storage, projectId);
  if (!dir) return null;
  const full = path.resolve(dir, name);
  return full.startsWith(dir + path.sep) ? full : null;
}

// Qui a le droit de lire un projet ? Pour l'instant : son propriétaire.
// (Point d'extension unique pour les projets publics et les collaborateurs.)
const canAccess = (user, block) => !!user && block.data.owner === user;

const findManifestFile = (block, name) => block.data.files.find((f) => f.name === name);

function describeFile(f) {
  return { name: f.name, size: f.size, sha256: f.sha256, language: languageOf(f.name) };
}

function projectDetail(block) {
  const d = block.data;
  return {
    projectId: d.projectId, name: d.name, description: d.description, version: d.version, category: d.category,
    owner: d.owner, timestamp: block.timestamp, merkleRoot: d.merkleRoot,
    block: { index: block.index, hash: block.hash, previousHash: block.previousHash, nonce: block.nonce, timestamp: block.timestamp },
    files: d.files.map(describeFile),
    fileCount: d.files.length,
    totalSize: d.files.reduce((n, f) => n + f.size, 0),
  };
}

// Vérifie le bloc du projet, chaque fichier (SHA-256) et la racine de Merkle.
// `chainReport` est le résultat de chain.validate() (calculé une seule fois par l'appelant).
function verifyProject(storage, block, chainReport) {
  const files = block.data.files.map((f) => {
    const p = resolveFile(storage, block.data.projectId, f.name);
    if (!p || !fs.existsSync(p)) return { name: f.name, ok: false, error: p ? 'fichier manquant' : 'nom de fichier invalide', expected: f.sha256 };
    const buf = fs.readFileSync(p);
    const actual = sha256(buf);
    const sizeOk = buf.length === f.size;
    const hashOk = actual === f.sha256;
    return { name: f.name, ok: hashOk && sizeOk, expected: f.sha256, actual, size: buf.length, ...(hashOk && sizeOk ? {} : { error: hashOk ? 'taille différente' : 'contenu modifié' }) };
  });
  const merkleActual = merkleRoot(files.map((f) => f.actual || ''));
  const blockReport = chainReport?.blocks?.[block.index];
  return {
    blockIndex: block.index,
    blockHash: block.hash,
    linkedTo: block.previousHash,
    nonce: block.nonce,
    timestamp: block.timestamp,
    blockValid: blockReport ? blockReport.ok : null,       // le bloc est bien lié et sa preuve de travail est valide
    blockError: blockReport?.error ?? null,
    filesIntact: files.every((f) => f.ok),
    merkleOk: merkleActual === block.data.merkleRoot,
    merkleExpected: block.data.merkleRoot,
    merkleActual,
    files,
  };
}

// Aperçu texte d'un fichier. Renvoie du texte brut dans du JSON : le navigateur ne l'interprète jamais comme du HTML.
function readPreview(storage, block, name) {
  const entry = findManifestFile(block, name);                // seuls les fichiers du manifeste sont accessibles
  const p = entry && resolveFile(storage, block.data.projectId, entry.name);
  if (!p || !fs.existsSync(p)) return null;
  const fd = fs.openSync(p, 'r');
  try {
    const buf = Buffer.alloc(Math.min(entry.size, PREVIEW_MAX));
    const read = fs.readSync(fd, buf, 0, buf.length, 0);
    const head = buf.subarray(0, read);
    const binary = head.subarray(0, 8000).includes(0);
    return {
      name: entry.name, size: entry.size, sha256: entry.sha256, language: languageOf(entry.name),
      binary, truncated: entry.size > PREVIEW_MAX, text: binary ? null : head.toString('utf8'),
    };
  } finally { fs.closeSync(fd); }
}

function readFileBuffer(storage, block, name) {
  const entry = findManifestFile(block, name);
  const p = entry && resolveFile(storage, block.data.projectId, entry.name);
  return p && fs.existsSync(p) ? { entry, data: fs.readFileSync(p) } : null;
}

const slug = (s) => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'projet';

// ZIP : les fichiers du projet + DEVCHAIN-PROOF.json (preuve pour vérifier hors ligne).
function buildZip(storage, block, chainReport) {
  const d = block.data;
  const folder = `${slug(d.name)}-v${slug(d.version)}`;
  const entries = [];
  for (const f of d.files) {
    const item = readFileBuffer(storage, block, f.name);
    if (item) entries.push({ name: `${folder}/${f.name}`, data: item.data });
  }
  const check = verifyProject(storage, block, chainReport);
  const proof = {
    generatedBy: 'DevChain',
    exportedAt: new Date().toISOString(),
    project: { id: d.projectId, name: d.name, version: d.version, owner: d.owner, category: d.category },
    block: { index: block.index, hash: block.hash, previousHash: block.previousHash, nonce: block.nonce, timestamp: block.timestamp },
    merkleRoot: d.merkleRoot,
    files: d.files.map((f) => ({ name: f.name, size: f.size, sha256: f.sha256 })),
    verifiedAtExport: { filesIntact: check.filesIntact, merkleOk: check.merkleOk, blockValid: check.blockValid },
    howToVerify: "Recalculer le SHA-256 de chaque fichier, puis la racine de Merkle (hash de la concaténation des paires, le dernier élément étant dupliqué s'il est seul) et comparer à merkleRoot.",
  };
  entries.push({ name: 'DEVCHAIN-PROOF.json', data: Buffer.from(JSON.stringify(proof, null, 2)) });
  return { filename: `${folder}.zip`, data: createZip(entries) };
}

module.exports = { PREVIEW_MAX, canAccess, resolveFile, projectDetail, verifyProject, readPreview, readFileBuffer, buildZip, languageOf };
