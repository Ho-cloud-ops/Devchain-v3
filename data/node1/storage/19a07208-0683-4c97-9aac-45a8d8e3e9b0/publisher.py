"""Publication d'un site sur DevChain (outils inspirés de l'article) :
  dossier du site -> bundle -> [chiffrement AES-128-GCM si site privé] -> stockage par CID (type IPFS)
  -> transaction SIGNÉE Ed25519 (CID + version + site_root…) -> file d'attente -> consensus -> bloc.
Le site lui-même n'est jamais écrit dans la blockchain : seul son CID l'est."""
import crypto
import website
import storage
from ipfs_sim import IPFSSim
from transaction import Transaction


def aad_for(developer: str, project: str, version: str) -> str:
    """Contexte authentifié par AES-GCM : le chiffré est lié à SA publication."""
    return f"{developer}|{project}|{version}"


class Publisher:
    def __init__(self, developer: str, ipfs: IPFSSim = None):
        self.developer = developer
        self.ipfs = ipfs or IPFSSim()
        self.wallet = storage.get_or_create_wallet(developer)      # paire de clés Ed25519 du développeur

    def next_version(self, project: str) -> str:
        """v1, v2, v3… selon les publications déjà enregistrées ou en attente."""
        count = 0
        bc = storage.load_chain()
        txs = [t for b in (bc.chain if bc else []) for t in b.transactions] + storage.load_pending()
        for t in txs:
            if t.developer == self.developer and t.project == project and t.meta.get("site_root"):
                count += 1
        return f"v{count + 1}"

    def publish(self, project: str, project_type: str, files: dict, version: str = None,
                private: bool = False, aes_key: str = None):
        version = version or self.next_version(project)
        bundle = website.make_bundle(files)
        blob = bundle
        if private:
            key = aes_key or storage.get_or_create_aes_key()
            blob = crypto.aes_encrypt(key, bundle, aad_for(self.developer, project, version))
        cid = self.ipfs.put(blob)
        meta = {"version": version, "files": len(files), "size": len(bundle),
                "site_root": website.site_root(files), "encrypted": private}
        tx = Transaction(self.developer, project, project_type, cid, address=self.wallet["address"],
                         public_key=self.wallet["public_key"], meta=meta)
        tx.sign(self.wallet["private_key"])
        storage.add_pending(tx)
        return tx, blob


def format_publication(tx, files: dict, blob: bytes) -> str:
    m = tx.meta
    L = [f"Publication : {tx.project} {m['version']}  ({tx.project_type})  par {tx.developer}",
         f"    adresse du développeur : {tx.address}",
         f"    fichiers ({m['files']}) et leur empreinte SHA-256 :"]
    for path, h in website.file_hashes(files).items():
        L.append(f"       {path:<22} {h}")
    L.append(f"    racine de Merkle des fichiers (site_root) : {m['site_root']}")
    if m["encrypted"]:
        L.append(f"    site PRIVÉ -> AES-128-GCM : nonce={blob[:12].hex()}  chiffré={blob[12:28].hex()}…  ({len(blob)} octets)")
    else:
        L.append(f"    site public : {len(blob)} octets stockés en clair")
    L += [f"    CID (SHA-256 du contenu stocké) : {tx.cid}",
          f"    transaction {tx.tx_id}",
          f"       hash      : {tx.compute_hash()}",
          f"       signature : {tx.signature[:48]}…  (Ed25519, clé de {tx.developer})",
          "    -> envoyée à la file d'attente, en attente du prochain bloc"]
    return "\n".join(L)
