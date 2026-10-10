"""The signed statements of YGG1 1.3 (specs/ygg1 §6.3), from the shared vectors
``statements.json``: what an export worker and a processor verify before they open any key."""

from __future__ import annotations

import dataclasses
from typing import Any

import pytest
from ygg1_vectors import by_name, load

from yggdrasil_processor import crypto

V = load("statements.json")
LOG = load("keys-log.json")
STATE = crypto.replay_log(
    LOG["projectId"],
    [(bytes.fromhex(e["record"]), bytes.fromhex(e["signature"])) for e in LOG["entries"]],
)
ROOT = bytes.fromhex(V["root"])


def _ids(vectors: list[dict[str, Any]]) -> list[str]:
    return [v["name"] for v in vectors]


def _error(run: Any) -> str:
    try:
        run()
    except crypto.Ygg1Error as error:
        return error.code
    return "no error"


def _parameters(raw: dict[str, Any] | None) -> crypto.StatementParameters | None:
    if raw is None:
        return None
    return crypto.StatementParameters(raw["id"], raw["epoch"], bytes.fromhex(raw["sha256"]))


def _digest(raw: dict[str, Any] | None) -> crypto.GrantsDigest | None:
    return None if raw is None else crypto.GrantsDigest(raw["count"], bytes.fromhex(raw["sha256"]))


def _targets(raw: list[dict[str, str]]) -> list[crypto.StatementTarget]:
    return [crypto.StatementTarget(t["kind"], t["id"]) for t in raw]


def _export(f: dict[str, Any]) -> crypto.ExportStatement:
    parameters = _parameters(f["parameters"])
    assert parameters is not None
    return crypto.ExportStatement(
        ROOT, f["exportId"], f["signer"], f["workerId"], f["destination"], f["days"], parameters
    )


def _job(f: dict[str, Any]) -> crypto.JobStatement:
    return crypto.JobStatement(
        ROOT,
        f["jobId"],
        f["signer"],
        f["processorId"],
        tuple(_targets(f["targets"])),
        _parameters(f["parameters"]),
        _digest(f["grantsDigest"]),
    )


def _verify_export(
    state: crypto.LogState, f: dict[str, Any], statement: str, signature: str
) -> Any:
    parameters = _parameters(f["parameters"])
    assert parameters is not None
    return crypto.verify_export_statement(
        state,
        bytes.fromhex(statement),
        bytes.fromhex(signature),
        export_id=f["exportId"],
        worker_id=f["workerId"],
        destination=f["destination"],
        days=f["days"],
        parameters=parameters,
    )


def _verify_job(state: crypto.LogState, f: dict[str, Any], statement: str, signature: str) -> Any:
    return crypto.verify_job_statement(
        state,
        bytes.fromhex(statement),
        bytes.fromhex(signature),
        job_id=f["jobId"],
        processor_id=f["processorId"],
        targets=reversed(_targets(f["targets"])),
        parameters=_parameters(f["parameters"]),
        grants=_digest(f["grantsDigest"]),
    )


def test_export_parameters_are_the_ciphertexts() -> None:
    p = V["export"]["positive"][0]["fields"]["parameters"]
    computed = crypto.statement_parameters(
        p["id"], p["epoch"], bytes.fromhex(V["exportParametersCiphertext"])
    )
    assert computed == _parameters(p)


@pytest.mark.parametrize("p", V["export"]["positive"], ids=_ids(V["export"]["positive"]))
def test_export_statement(p: dict[str, Any]) -> None:
    fields = _export(p["fields"])
    assert crypto.encode_export_statement(fields).hex() == p["statement"]
    data, signature = crypto.sign_export_statement(bytes.fromhex(p["seed"]), fields)
    assert (data.hex(), signature.hex()) == (p["statement"], p["signature"])
    assert crypto.decode_export_statement(data) == fields
    verified = _verify_export(STATE, p["fields"], p["statement"], p["signature"])
    assert verified.signer == p["fields"]["signer"]


@pytest.mark.parametrize("n", V["export"]["negative"], ids=_ids(V["export"]["negative"]))
def test_export_statement_negative(n: dict[str, Any]) -> None:
    base = by_name(V["export"]["positive"], n["base"])
    fields = {**base["fields"], **n.get("expected", {})}
    state = dataclasses.replace(STATE, root=bytes.fromhex(n["root"])) if "root" in n else STATE
    statement = n.get("statement", base["statement"])
    signature = n.get("signature", base["signature"])
    code = _error(lambda: _verify_export(state, fields, statement, signature))
    assert code == n["error"]


@pytest.mark.parametrize("n", V["invalid"]["export"], ids=_ids(V["invalid"]["export"]))
def test_export_encoder_refuses(n: dict[str, Any]) -> None:
    base = V["export"]["positive"][0]["fields"]
    fields = {**base, **n["fields"]}
    assert _error(lambda: crypto.encode_export_statement(_export(fields))) == "invalid-argument"


@pytest.mark.parametrize("p", V["job"]["positive"], ids=_ids(V["job"]["positive"]))
def test_job_statement(p: dict[str, Any]) -> None:
    f = p["fields"]
    if f["grants"] is not None:
        grants = [
            crypto.StatementGrant(g["objectId"], g["epoch"], bytes.fromhex(g["key"]))
            for g in reversed(f["grants"])
        ]
        assert crypto.grants_digest(grants) == _digest(f["grantsDigest"])
    fields = _job(f)
    assert crypto.encode_job_statement(fields).hex() == p["statement"]
    data, signature = crypto.sign_job_statement(bytes.fromhex(p["seed"]), fields)
    assert (data.hex(), signature.hex()) == (p["statement"], p["signature"])
    decoded = crypto.decode_job_statement(data)
    assert crypto.encode_job_statement(decoded) == data
    verified = _verify_job(STATE, f, p["statement"], p["signature"])
    assert verified.signer == f["signer"]


@pytest.mark.parametrize("n", V["job"]["negative"], ids=_ids(V["job"]["negative"]))
def test_job_statement_negative(n: dict[str, Any]) -> None:
    base = by_name(V["job"]["positive"], n["base"])
    fields = {**base["fields"], **n.get("expected", {})}
    state = dataclasses.replace(STATE, root=bytes.fromhex(n["root"])) if "root" in n else STATE
    statement = n.get("statement", base["statement"])
    signature = n.get("signature", base["signature"])
    assert _error(lambda: _verify_job(state, fields, statement, signature)) == n["error"]


@pytest.mark.parametrize("n", V["invalid"]["job"], ids=_ids(V["invalid"]["job"]))
def test_job_encoder_refuses(n: dict[str, Any]) -> None:
    fields = {**V["job"]["positive"][0]["fields"], **n["fields"]}
    assert _error(lambda: crypto.encode_job_statement(_job(fields))) == "invalid-argument"


@pytest.mark.parametrize("n", V["invalid"]["grants"], ids=_ids(V["invalid"]["grants"]))
def test_grants_digest_refuses(n: dict[str, Any]) -> None:
    grants = [
        crypto.StatementGrant(g["objectId"], g["epoch"], bytes.fromhex(g["key"]))
        for g in n["grants"]
    ]
    assert _error(lambda: crypto.grants_digest(grants)) == "invalid-argument"
