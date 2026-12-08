#!/usr/bin/env node
// Vérifie depuis le terminal que chaque bloc est bien ajouté et chaîné au précédent,
// et que les fichiers de chaque projet n'ont pas été modifiés.
// Usage : node scripts/verify-chain.js [dossier-data]
const fs = require('fs');
const path = require('path');
const { Blockchain, sha256, merkleRoot } = require('../src/blockchain');

const DATA = process.argv[2] || process.env.DEVCHAIN_DATA || path.join(__dirname, '..', 'data');
const file = path.join(DATA, 'chain.json');
if (!fs.existsSync(file)) { console.error(`Aucune chaîne trouvée dans ${file}`); process.exit(1); }

const chain = new Blockchain({ file, difficulty: Number(process.env.DIFFICULTY || 3) });
const report = chain.validate();
const G = '\x1b[32m', R = '\x1b[31m', D = '\x1b[2m', X = '\x1b[0m';
let ok = report.valid;

console.log(`\nDevChain — vérification de ${report.length} bloc(s)\n`);
for (const b of chain.chain) {
  const r = report.blocks[b.index];
  const label = b.data.type === 'GENESIS' ? 'GENESIS' : `${b.data.name} (${b.data.owner})`;
  console.log(`${r.ok ? G + '✓' : R + '✗'} #${b.index}${X} ${label}`);
  console.log(`${D}   hash     ${b.hash}\n   previous ${b.previousHash}${X}`);
  if (!r.ok) console.log(`${R}   → ${r.error}${X}`);

  if (b.data.type === 'PROJECT') {
    const hashes = b.data.files.map((f) => {
      const p = path.join(DATA, 'storage', b.data.projectId, f.name);
      const actual = fs.existsSync(p) ? sha256(fs.readFileSync(p)) : null;
      if (actual !== f.sha256) { ok = false; console.log(`${R}   → fichier ${f.name} : ${actual ? 'modifié' : 'manquant'}${X}`); }
      return actual || '';
    });
    if (merkleRoot(hashes) !== b.data.merkleRoot) ok = false;
  }
}
console.log(ok ? `\n${G}Chaîne VALIDE : tous les blocs sont chaînés et les fichiers intacts.${X}\n`
               : `\n${R}Chaîne INVALIDE : voir les erreurs ci-dessus.${X}\n`);
process.exit(ok ? 0 : 1);
