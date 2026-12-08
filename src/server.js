// Serveur HTTP DevChain — aucune dépendance externe (Node.js >= 18).
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Blockchain, sha256, merkleRoot } = require('./blockchain');
const projects = require('./projects');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = process.env.DEVCHAIN_DATA || path.join(ROOT, 'data');
const PORT = Number(process.env.PORT || 3000);
const MAX_BODY = 20 * 1024 * 1024; // 20 Mo

const chain = new Blockchain({ file: path.join(DATA_DIR, 'chain.json'), difficulty: Number(process.env.DIFFICULTY || 3) });
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const STORAGE = path.join(DATA_DIR, 'storage');
fs.mkdirSync(STORAGE, { recursive: true });

// Secret de signature des jetons : variable d'environnement, sinon un secret aléatoire
// généré une seule fois et gardé dans data/.secret (plus de secret par défaut écrit dans le code).
function loadSecret() {
  if (process.env.DEVCHAIN_SECRET) return process.env.DEVCHAIN_SECRET;
  const f = path.join(DATA_DIR, '.secret');
  if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  return fs.readFileSync(f, 'utf8').trim();
}
const SECRET = loadSecret();

// ---------- Réseau pair-à-pair ----------
// PEERS=http://localhost:3002,http://localhost:3003  → les autres nœuds que ce serveur connaît.
const SELF = (process.env.NODE_URL || `http://localhost:${PORT}`).replace(/\/+$/, '');
const PEERS = (process.env.PEERS || '').split(',').map((u) => u.trim().replace(/\/+$/, '')).filter((u) => u && u !== SELF);
const SYNC_MS = Number(process.env.SYNC_INTERVAL || 5000);
const log = (...a) => console.log(`[${SELF}]`, ...a);

const nodeInfo = () => ({ url: SELF, length: chain.chain.length, latestHash: chain.latest.hash, difficulty: chain.difficulty });

// Envoie un bloc fraîchement miné à tous les voisins et note ce que chacun répond.
const broadcast = (block) => Promise.all(PEERS.map(async (peer) => {
  try {
    const r = await fetch(peer + '/api/peer/block', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ block, from: SELF }), signal: AbortSignal.timeout(4000),
    });
    return { peer, status: (await r.json()).status };
  } catch { return { peer, status: 'injoignable' }; }
}));

// Télécharge la chaîne d'un voisin et l'adopte si elle est valide ET plus longue (consensus).
async function syncFrom(peer) {
  try {
    const r = await fetch(peer + '/api/chain', { signal: AbortSignal.timeout(5000) });
    const res = chain.replaceChain((await r.json()).chain);
    if (res.ok) log(res.repaired ? `chaîne locale abîmée → réparée depuis ${peer}` : `chaîne synchronisée depuis ${peer}`, `(${res.length} blocs)`);
    return res.ok;
  } catch { return false; }
}
const syncAll = async () => ({ changed: (await Promise.all(PEERS.map(syncFrom))).some(Boolean) });

async function networkStatus() {
  const self = nodeInfo();
  const peers = await Promise.all(PEERS.map(async (url) => {
    try {
      const d = await (await fetch(url + '/api/peer/info', { signal: AbortSignal.timeout(2000) })).json();
      return { url, online: true, length: d.length, latestHash: d.latestHash, inSync: d.latestHash === self.latestHash };
    } catch { return { url, online: false }; }
  }));
  return { self, peers };
}

// ---------- Utilisateurs ----------
const readUsers = () => (fs.existsSync(USERS_FILE) ? JSON.parse(fs.readFileSync(USERS_FILE, 'utf8')) : {});
const writeUsers = (u) => fs.writeFileSync(USERS_FILE, JSON.stringify(u, null, 2));

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  return { salt, hash: crypto.scryptSync(password, salt, 64).toString('hex') };
}

const ADMIN_USERS = (process.env.DEVCHAIN_ADMINS || '').split(',').map((name) => name.trim()).filter(Boolean);
const isAdmin = (username) => {
  const users = readUsers();
  return ADMIN_USERS.includes(username) || users[username]?.role === 'admin';
};

function signToken(username) {
  const payload = Buffer.from(JSON.stringify({ u: username, exp: Date.now() + 24 * 3600e3, admin: isAdmin(username) })).toString('base64url');
  const sig = crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyToken(token) {
  if (!token) return null;
  const [payload, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', SECRET).update(payload || '').digest('base64url');
  if (!sig || sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
  return data.exp > Date.now() ? data.u : null;
}

// ---------- Helpers HTTP ----------
const send = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
};

// Envoi d'un fichier déposé : toujours en téléchargement, jamais interprété par le navigateur.
const sendDownload = (res, filename, data, type = 'application/octet-stream') => {
  const ascii = filename.replace(/[^\w.\-]/g, '_');
  res.writeHead(200, {
    'Content-Type': type, 'Content-Length': data.length, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store',
    'Content-Disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
  });
  res.end(data);
};

const readBody = (req) =>
  new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('Fichiers trop volumineux (max 20 Mo)')); req.destroy(); }
      else chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}); }
      catch { reject(new Error('JSON invalide')); }
    });
  });

const safeName = (n) => n.replace(/\\/g, '/').split('/').filter((p) => p && p !== '..' && p !== '.').join('/');

// Vérifie le bloc et les fichiers d'un projet (la logique est dans src/projects.js).
const verifyProject = (block) => projects.verifyProject(STORAGE, block, chain.validate());

const projectBlocks = () => chain.chain.filter((b) => b.data.type === 'PROJECT');

// ---------- Routes ----------
async function api(req, res, url) {
  const user = verifyToken((req.headers.authorization || '').replace('Bearer ', ''));
  const route = `${req.method} ${url.pathname}`;

  if (route === 'POST /api/register' || route === 'POST /api/login') {
    const { username, password } = await readBody(req);
    if (!username || !password || password.length < 6) return send(res, 400, { error: 'Identifiant et mot de passe (6 caractères min.) requis' });
    const users = readUsers();
    if (route.endsWith('register')) {
      if (users[username]) return send(res, 409, { error: 'Ce nom est déjà pris' });
      users[username] = { ...hashPassword(password), createdAt: new Date().toISOString(), role: ADMIN_USERS.includes(username) ? 'admin' : 'developer' };
      writeUsers(users);
    } else {
      const u = users[username];
      if (!u || hashPassword(password, u.salt).hash !== u.hash) return send(res, 401, { error: 'Identifiants incorrects' });
    }
    return send(res, 200, { token: signToken(username), username, isAdmin: isAdmin(username) });
  }

  if (route === 'GET /api/chain') return send(res, 200, { difficulty: chain.difficulty, chain: chain.chain });
  if (route === 'GET /api/validate') return send(res, 200, chain.validate());

  if (route === 'GET /api/stats') {
    const p = projectBlocks();
    return send(res, 200, {
      blocks: chain.chain.length,
      projects: p.length,
      developers: Object.keys(readUsers()).length,
      files: p.reduce((n, b) => n + b.data.files.length, 0),
      valid: chain.validate().valid,
    });
  }

  // --- Routes entre nœuds (publiques : un bloc n'est jamais cru sans être vérifié) ---
  if (route === 'GET /api/peer/info') return send(res, 200, nodeInfo());
  if (route === 'GET /api/peers') {
    const status = await networkStatus();
    if (isAdmin(user)) return send(res, 200, status);
    return send(res, 200, {
      nodeCount: 1 + status.peers.length,
      onlineCount: 1 + status.peers.filter((peer) => peer.online).length,
      syncCount: 1 + status.peers.filter((peer) => peer.inSync).length,
      chainLength: status.self.length,
      chainValid: chain.validate().valid,
      peers: status.peers.map((peer) => ({ online: peer.online, inSync: !!peer.inSync, chainLength: peer.length || null })),
    });
  }
  if (route === 'POST /api/peer/block') {
    const { block } = await readBody(req);
    if (!block || typeof block.index !== 'number') return send(res, 400, { error: 'bloc manquant' });
    let status = chain.receiveBlock(block);
    if (status === 'mismatch') status = (await syncAll()).changed ? 'synced' : 'rejected';
    // Un bloc nouveau pour nous est transmis à nos propres voisins (les "known" arrêtent la boucle).
    if (status === 'added' || status === 'synced') broadcast(chain.latest);
    return send(res, 200, { status, length: chain.chain.length });
  }

  if (!user) return send(res, 401, { error: 'Connexion requise' });

  if (route === 'GET /api/profile') {
    const users = readUsers();
    const account = users[user] || {};
    return send(res, 200, { username: user, createdAt: account.createdAt || null, role: isAdmin(user) ? 'admin' : 'developer', isAdmin: isAdmin(user) });
  }

  if (route === 'GET /api/activity') {
    const ownProjects = projectBlocks().filter((block) => block.data.owner === user);
    return send(res, 200, ownProjects.slice().reverse().slice(0, 12).map((block) => ({
      id: block.data.projectId,
      type: 'project',
      title: block.data.name,
      description: `Projet inscrit au bloc #${block.index}`,
      timestamp: block.timestamp,
    })));
  }

  if (route === 'GET /api/projects') {
    return send(res, 200, projectBlocks().filter((b) => b.data.owner === user));
  }

  if (route === 'POST /api/projects') {
    const { name, description = '', version = '1.0.0', category = 'backend', files = [] } = await readBody(req);
    if (!name || !files.length) return send(res, 400, { error: 'Nom du projet et au moins un fichier requis' });

    const projectId = crypto.randomUUID();
    const dir = path.join(STORAGE, projectId);
    const manifest = files.map((f) => {
      const buf = Buffer.from(f.content, 'base64');
      const name = safeName(f.name);
      const dest = path.join(dir, name);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, buf);
      return { name, size: buf.length, sha256: sha256(buf) };
    });

    const previousLength = chain.chain.length;
    const t0 = Date.now();
    const block = chain.addBlock({
      type: 'PROJECT',
      projectId,
      name,
      description,
      version,
      category,
      owner: user,
      files: manifest,
      merkleRoot: merkleRoot(manifest.map((f) => f.sha256)),
    });

    // Le bloc est diffusé aux autres nœuds, qui le vérifient avant de l'ajouter à leur copie.
    const network = await broadcast(block);

    // Preuve renvoyée au développeur que le bloc est bien ajouté et chaîné.
    return send(res, 201, {
      block,
      network,
      proof: {
        miningTimeMs: Date.now() - t0,
        chainLengthBefore: previousLength,
        chainLengthAfter: chain.chain.length,
        linkedToPrevious: block.previousHash === chain.chain[block.index - 1].hash,
        chainValid: chain.validate().valid,
      },
    });
  }

  // --- Détail d'un projet : /api/projects/:id[/verify | /preview | /file | /zip] ---
  const m = url.pathname.match(/^\/api\/projects\/([\w-]+)(?:\/(verify|preview|file|zip))?$/);
  if (req.method === 'GET' && m) {
    const block = projectBlocks().find((b) => b.data.projectId === m[1]);
    // Même réponse « introuvable » si le projet n'existe pas ou n'est pas à nous : on ne révèle rien.
    if (!block || !projects.canAccess(user, block)) return send(res, 404, { error: 'Projet introuvable' });
    const filePath = url.searchParams.get('path');

    if (!m[2]) return send(res, 200, projects.projectDetail(block));
    if (m[2] === 'verify') {
      const report = chain.validate();
      return send(res, 200, { ...projects.verifyProject(STORAGE, block, report), chainValid: report.valid });
    }
    if (m[2] === 'preview') {
      const preview = projects.readPreview(STORAGE, block, filePath);
      return preview ? send(res, 200, preview) : send(res, 404, { error: 'Fichier introuvable' });
    }
    if (m[2] === 'file') {
      const item = projects.readFileBuffer(STORAGE, block, filePath);
      return item ? sendDownload(res, path.basename(item.entry.name), item.data) : send(res, 404, { error: 'Fichier introuvable' });
    }
    if (m[2] === 'zip') {
      const zip = projects.buildZip(STORAGE, block, chain.validate());
      return sendDownload(res, zip.filename, zip.data, 'application/zip');
    }
  }

  send(res, 404, { error: 'Route inconnue' });
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    const file = path.join(ROOT, 'public', url.pathname === '/' ? 'index.html' : safeName(url.pathname));
    if (!fs.existsSync(file)) return send(res, 404, { error: 'Introuvable' });
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    send(res, 400, { error: e.message });
  }
});

if (require.main === module) {
  server.listen(PORT, () => {
    log(`DevChain démarré (blocs : ${chain.chain.length}, voisins : ${PEERS.length ? PEERS.join(', ') : 'aucun'})`);
    if (PEERS.length) {
      syncAll();                                  // rattrape le retard au démarrage
      setInterval(syncAll, SYNC_MS).unref();      // puis vérifie régulièrement les voisins
    }
  });
}

module.exports = { server, chain, verifyProject };
