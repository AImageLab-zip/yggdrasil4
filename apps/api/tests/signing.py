"""Identities and signed log records for tests, built with the SDK's record encoding."""

import base64
import os
import uuid
from dataclasses import dataclass, field
from typing import Any

from nacl.public import PrivateKey
from nacl.signing import SigningKey

from yggdrasil_processor.crypto import (
    ExportStatement,
    JobStatement,
    Record,
    StatementGrant,
    StatementTarget,
    Ygg1Error,
    encode_record,
    grants_digest,
    record_hash,
    sign_export_statement,
    sign_job_statement,
    statement_parameters,
)


@dataclass
class Identity:
    """A user's identity keys (specs/ygg1 §10)."""

    signing: SigningKey = field(default_factory=SigningKey.generate)
    encryption: PrivateKey = field(default_factory=PrivateKey.generate)

    @property
    def ed25519(self) -> bytes:
        return bytes(self.signing.verify_key)

    @property
    def x25519(self) -> bytes:
        return bytes(self.encryption.public_key)


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


@dataclass
class Log:
    """A client's view of a project's log: signs records that continue its head."""

    project_id: uuid.UUID
    seq: int = 0
    head: bytes = bytes(32)
    root: bytes | None = None
    """The genesis record's hash, once this log signed it."""

    def sign(
        self,
        identity: Identity,
        signer: uuid.UUID,
        type_: str,
        *,
        advance: bool = True,
        **fields: Any,
    ) -> dict[str, str]:
        """The `SignedRecord` body for the next record; ``advance`` moves the head past it."""
        record = encode_record(
            Record(type_, str(self.project_id), self.seq + 1, self.head, str(signer), fields)
        )
        if advance:
            self.seq, self.head = self.seq + 1, record_hash(record)
            if self.seq == 1:
                self.root = self.head
        signature = identity.signing.sign(record).signature
        return {"record": b64(record), "signature": b64(signature), "signer": str(signer)}


def job_statement(
    identity: Identity,
    signer: uuid.UUID | str,
    root: bytes,
    body: dict[str, Any],
) -> dict[str, str]:
    """The statement a member's client signs for a job create request ``body`` (YGG1 1.3 §6.3):
    its ID, processor, targets, parameters and grants. A body the encoder refuses (a grant listed
    twice) gets a statement of random bytes: the server refuses it before reading the statement."""
    parameters = body.get("parameters")
    grants = body.get("grants")
    try:
        data, signature = sign_job_statement(
            bytes(identity.signing),
            JobStatement(
                root,
                str(body["id"]),
                str(signer),
                str(body["processor"]),
                tuple(StatementTarget(t["kind"], str(t["id"])) for t in body["targets"]),
                None
                if parameters is None
                else statement_parameters(
                    str(parameters["id"]),
                    int(parameters["epoch"]),
                    base64.b64decode(parameters["ciphertext"]),
                ),
                None
                if grants is None
                else grants_digest(
                    StatementGrant(str(g["object"]), int(g["epoch"]), base64.b64decode(g["key"]))
                    for g in grants
                ),
            ),
        )
    except Ygg1Error:
        data, signature = os.urandom(100), os.urandom(64)
    return {"statement": b64(data), "signature": b64(signature)}


def export_statement(
    identity: Identity,
    signer: uuid.UUID | str,
    root: bytes,
    body: dict[str, Any],
) -> dict[str, str]:
    """The statement an admin's client signs for an export create request ``body`` (YGG1 1.3
    §6.3): its ID, worker, destination, days (7 when absent) and parameters."""
    parameters = body["parameters"]
    data, signature = sign_export_statement(
        bytes(identity.signing),
        ExportStatement(
            root,
            str(body["id"]),
            str(signer),
            str(body["worker"]),
            body["destination"],
            min(max(int(body.get("days", 7)), 1), 255),
            statement_parameters(
                str(parameters["id"]),
                int(parameters["epoch"]),
                base64.b64decode(parameters["ciphertext"]),
            ),
        ),
    )
    return {"statement": b64(data), "signature": b64(signature)}
