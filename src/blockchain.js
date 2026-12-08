// Cœur de la blockchain : blocs, preuve de travail, validation de la chaîne.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

// Racine de Merkle : un seul hash qui résume tous les fichiers d'un projet.
function merkleRoot(hashes) {
  if (hashes.length === 0) return sha256('');
  let level = [...hashes];
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) {
      const right = level[i + 1] ?? level[i];
      next.push(sha256(level[i] + right));
    }
    level = next;
  }
  return level[0];
}

class Block {
  constructor({ index, timestamp, data, previousHash, nonce = 0, hash }) {
    this.index = index;
    this.timestamp = timestamp;
    this.data = data;
    this.previousHash = previousHash;
    this.nonce = nonce;
    this.hash = hash ?? this.computeHash();
  }

  computeHash() {
    return sha256(
      this.index + this.timestamp + JSON.stringify(this.data) + this.previousHash + this.nonce
    );
  }

  mine(difficulty) {
    const target = '0'.repeat(difficulty);
    while (!this.hash.startsWith(target)) {
      this.nonce++;
      this.hash = this.computeHash();
    }
    return this;
  }
}

class Blockchain {
  constructor({ file, difficulty = 3 } = {}) {
    this.file = file;
    this.difficulty = difficulty;
    this.chain = [];
    this.load();
  }

  createGenesis() {
    return new Block({
      index: 0,
      timestamp: '2026-01-01T00:00:00.000Z',
      // La difficulté est gravée dans le genesis : tous les nœuds du réseau doivent s'accorder dessus.
      data: { type: 'GENESIS', message: 'DevChain - bloc genesis', difficulty: this.difficulty },
      previousHash: '0'.repeat(64),
    }).mine(this.difficulty);
  }

  load() {
    if (this.file && fs.existsSync(this.file)) {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.chain = raw.map((b) => new Block(b));
      // La difficulté officielle est celle du genesis, pas celle d'une variable d'environnement.
      this.difficulty = this.chain[0]?.data?.difficulty ?? this.difficulty;
    } else {
      this.chain = [this.createGenesis()];
      this.save();
    }
  }

  save() {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.chain, null, 2));
  }

  get latest() {
    return this.chain[this.chain.length - 1];
  }

  addBlock(data) {
    const block = new Block({
      index: this.chain.length,
      timestamp: new Date().toISOString(),
      data,
      previousHash: this.latest.hash,
    }).mine(this.difficulty);

    // On vérifie AVANT d'accepter que le nouveau bloc s'emboîte bien sur la chaîne.
    const check = Blockchain.validateLink(this.latest, block, this.difficulty);
    if (!check.ok) throw new Error('Bloc rejeté : ' + check.error);

    this.chain.push(block);
    this.save();
    return block;
  }

  // Vérifie qu'un bloc est correctement lié à son prédécesseur.
  static validateLink(prev, block, difficulty) {
    if (block.index !== prev.index + 1) return { ok: false, error: `index ${block.index} attendu ${prev.index + 1}` };
    if (block.previousHash !== prev.hash) return { ok: false, error: `bloc ${block.index} : previousHash ne correspond pas au hash du bloc ${prev.index}` };
    const recomputed = new Block({ ...block, hash: undefined }).hash;
    if (block.hash !== recomputed) return { ok: false, error: `bloc ${block.index} : contenu modifié (hash recalculé différent)` };
    if (!block.hash.startsWith('0'.repeat(difficulty))) return { ok: false, error: `bloc ${block.index} : preuve de travail invalide` };
    return { ok: true };
  }

  // Validation complète d'une liste de blocs (utilisable aussi sur la chaîne d'un voisin).
  static validateBlocks(blocks, difficulty) {
    const report = [];
    const genesis = blocks[0];
    const d = genesis?.data?.difficulty ?? difficulty;
    const genesisOk = genesis && genesis.index === 0 && genesis.hash === new Block({ ...genesis, hash: undefined }).hash;
    report.push({ index: 0, ok: !!genesisOk, error: genesisOk ? null : 'bloc genesis invalide' });
    for (let i = 1; i < blocks.length; i++) {
      const r = Blockchain.validateLink(blocks[i - 1], blocks[i], d);
      report.push({ index: i, ok: r.ok, error: r.error ?? null });
    }
    return { valid: report.every((r) => r.ok), length: blocks.length, blocks: report };
  }

  validate() {
    return Blockchain.validateBlocks(this.chain, this.difficulty);
  }

  // ---------- Réseau ----------

  // Un voisin nous envoie un bloc fraîchement miné.
  // 'added'    : il s'emboîte sur notre chaîne, on l'ajoute
  // 'known'    : on l'a déjà
  // 'mismatch' : il ne s'emboîte pas (on a du retard, ou une branche différente) → il faudra se synchroniser
  receiveBlock(raw) {
    const block = new Block(raw);
    const known = this.chain[block.index];
    if (known) return known.hash === block.hash ? 'known' : 'mismatch';
    if (block.index !== this.chain.length) return 'mismatch';
    const check = Blockchain.validateLink(this.latest, block, this.difficulty);
    if (!check.ok) return 'mismatch';
    this.chain.push(block);
    this.save();
    return 'added';
  }

  // Règle de la chaîne la plus longue : on adopte la chaîne d'un voisin seulement si
  //  - elle est entièrement valide, a le même genesis que nous
  //  - et soit elle est plus longue que la nôtre, soit la nôtre est abîmée (modifiée à la main).
  replaceChain(rawBlocks) {
    if (!Array.isArray(rawBlocks) || rawBlocks.length === 0) return { ok: false, error: 'chaîne vide' };
    const candidate = rawBlocks.map((b) => new Block(b));
    if (candidate[0].hash !== this.chain[0].hash) return { ok: false, error: 'genesis différent (autre réseau)' };
    const report = Blockchain.validateBlocks(candidate, this.difficulty);
    if (!report.valid) return { ok: false, error: 'chaîne du voisin invalide' };
    const ours = this.validate();
    if (ours.valid && candidate.length <= this.chain.length) return { ok: false, error: 'pas plus longue que la nôtre' };
    if (!ours.valid && candidate.length < this.chain.length) return { ok: false, error: 'plus courte que la nôtre' };
    this.chain = candidate;
    this.save();
    return { ok: true, repaired: !ours.valid, length: candidate.length };
  }
}

module.exports = { Block, Blockchain, sha256, merkleRoot };
