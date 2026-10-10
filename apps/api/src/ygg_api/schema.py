"""Shared building blocks of request and response bodies."""

import base64
import binascii
import uuid
from typing import Annotated, Any

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    PlainSerializer,
    PlainValidator,
    WithJsonSchema,
)
from pydantic.alias_generators import to_camel


class ApiModel(BaseModel):
    """A JSON body: camelCase members, unknown members rejected."""

    model_config = ConfigDict(
        alias_generator=to_camel,
        validate_by_name=True,
        validate_by_alias=True,
        serialize_by_alias=True,
        extra="forbid",
        use_attribute_docstrings=True,
    )


def _b64decode(value: Any) -> bytes:
    if isinstance(value, bytes):
        return value
    if not isinstance(value, str):
        raise ValueError("Expected a base64 string")
    try:
        return base64.b64decode(value, validate=True)
    except binascii.Error as exc:
        raise ValueError("Invalid base64") from exc


Base64Bytes = Annotated[
    bytes,
    PlainValidator(_b64decode),
    PlainSerializer(lambda b: base64.b64encode(b).decode("ascii"), return_type=str),
    WithJsonSchema({"type": "string", "contentEncoding": "base64"}),
]
"""Bytes as standard base64 with padding (RFC 4648 §4), as in `specs/common`."""


def _uuid7(value: uuid.UUID) -> uuid.UUID:
    if value.version != 7:
        raise ValueError("Expected a UUIDv7")
    return value


UUID7 = Annotated[uuid.UUID, AfterValidator(_uuid7)]
"""A UUIDv7, as clients generate for the objects they encrypt."""


def byte_length(low: int, high: int) -> AfterValidator:
    def check(value: bytes) -> bytes:
        if not low <= len(value) <= high:
            raise ValueError(f"Expected {low} to {high} bytes, got {len(value)}")
        return value

    return AfterValidator(check)


OutputSignature = Annotated[Base64Bytes, byte_length(64, 64)]
"""A processor's Ed25519 output signature (`Ed25519Signature` in specs/common; specs/ygg1 §6.2).
The server checks only its length: members' clients verify it against the signed log."""


MAX_STATEMENT_BYTES = 4096


class SignedStatement(ApiModel):
    """A statement a member signed (`SignedStatement` in specs/common; YGG1 1.3 §6.3): what an
    export or a job is to do, with the signer's Ed25519 signature. Plaintext (spec §4): workers
    and processors verify it against the signed log before they open any key."""

    statement: Annotated[Base64Bytes, byte_length(1, MAX_STATEMENT_BYTES)]
    """The statement's exact bytes."""
    signature: Annotated[Base64Bytes, byte_length(64, 64)]
    """The signer's Ed25519 signature over `statement`."""


class EncryptedText(ApiModel):
    """Text a member encrypted (`EncryptedText` in specs/common): a YGG1 small object under the
    key derived from the epoch secret and `id`. The server stores it and never opens it."""

    enc: Annotated[Base64Bytes, byte_length(1, 45000)]
    """YGG1 small-object ciphertext."""
    id: UUID7
    epoch: Annotated[int, Field(ge=1)]
    """The project key epoch it was encrypted under."""
