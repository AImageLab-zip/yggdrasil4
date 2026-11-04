"""The processor claims of YGG1 1.12 (specs/ygg1 §6.6), from the shared vectors
``processor-claims.json``: what a processor signs to collect its registrations' tokens."""

from __future__ import annotations

import dataclasses
from typing import Any

import pytest
from ygg1_vectors import load

from yggdrasil_processor import crypto

V = load("processor-claims.json")


def _claim(fields: dict[str, Any]) -> crypto.ProcessorClaim:
    return crypto.ProcessorClaim(
        fields["origin"],
        bytes.fromhex(fields["x25519"]),
        bytes.fromhex(fields["ed25519"]),
        fields["time"],
    )


def _error(run: Any) -> str:
    try:
        run()
    except crypto.Ygg1Error as error:
        return error.code
    return "no error"


@pytest.mark.parametrize("v", V["positive"], ids=[v["name"] for v in V["positive"]])
def test_positive(v: dict[str, Any]) -> None:
    claim = _claim(v["fields"])
    assert crypto.encode_processor_claim(claim).hex() == v["claim"]
    data, signature = crypto.sign_processor_claim(bytes.fromhex(v["seed"]), claim)
    assert (data.hex(), signature.hex()) == (v["claim"], v["signature"])
    decoded = crypto.verify_processor_claim(
        bytes.fromhex(v["claim"]), bytes.fromhex(v["signature"])
    )
    assert decoded == claim


@pytest.mark.parametrize("v", V["negative"], ids=[v["name"] for v in V["negative"]])
def test_negative(v: dict[str, Any]) -> None:
    claim, signature = bytes.fromhex(v["claim"]), bytes.fromhex(v["signature"])
    assert _error(lambda: crypto.verify_processor_claim(claim, signature)) == v["error"]


@pytest.mark.parametrize("v", V["invalid"], ids=[v["name"] for v in V["invalid"]])
def test_invalid(v: dict[str, Any]) -> None:
    base = _claim(V["positive"][0]["fields"])
    claim = dataclasses.replace(base, **v["fields"])
    assert _error(lambda: crypto.encode_processor_claim(claim)) == "invalid-argument"
