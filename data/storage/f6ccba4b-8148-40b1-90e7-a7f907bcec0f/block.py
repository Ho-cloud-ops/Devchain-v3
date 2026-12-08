"""Bloc DevChain : en-tête (hash, hash précédent, racine de Merkle…) + transactions + votes signés."""
import json

import crypto
from crypto import sha256_hex
from transaction import Transaction, now_iso


class Block:
    def __init__(self, number, transactions, previous_hash, validator_id, timestamp=None,
                 hash_=None, votes=None, merkle_root=None, extra_data=None):
        self.number = number
        self.timestamp = timestamp or now_iso()
        self.transactions = transactions          # liste d'objets Transaction
        self.previous_hash = previous_hash        # hash du bloc précédent = le chaînage
        self.validator_id = validator_id          # validateur qui a PROPOSÉ le bloc
        self.extra_data = extra_data or {}        # Genesis : Chain ID + liste des validateurs
        self.merkle_root = merkle_root or self.compute_merkle_root()
        # Votes signés du consensus (preuve d'acceptation). Hors du hash : ils n'existent
        # qu'après la création du bloc, comme les « commit seals » de QBFT.
        self.votes = votes or []
        self.hash = hash_ or self.compute_hash()

    def compute_merkle_root(self) -> str:
        return crypto.merkle_root([t.leaf_hash() for t in self.transactions])

    def compute_hash(self) -> str:
        """SHA-256 de l'EN-TÊTE du bloc. Comme la racine de Merkle résume les transactions,
        modifier une transaction change la racine, donc ce hash."""
        header = {
            "number": self.number,
            "timestamp": self.timestamp,
            "merkle_root": self.merkle_root,
            "previous_hash": self.previous_hash,
            "validator_id": self.validator_id,
            "extra_data": self.extra_data,
        }
        return sha256_hex(json.dumps(header, sort_keys=True))

    def to_dict(self) -> dict:
        return {
            "number": self.number, "timestamp": self.timestamp, "hash": self.hash,
            "previous_hash": self.previous_hash, "merkle_root": self.merkle_root,
            "validator_id": self.validator_id, "extra_data": self.extra_data,
            "transactions": [t.to_dict() for t in self.transactions], "votes": self.votes,
        }

    @classmethod
    def from_dict(cls, d: dict) -> "Block":
        return cls(d["number"], [Transaction.from_dict(t) for t in d["transactions"]],
                   d["previous_hash"], d["validator_id"], timestamp=d["timestamp"], hash_=d["hash"],
                   votes=d.get("votes", []), merkle_root=d.get("merkle_root"),
                   extra_data=d.get("extra_data"))
