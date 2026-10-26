"""The LLM gateway (architecture §40): off by default, one provider call per turn, the
conversation checked and never logged. The providers are stand-ins on a local port: tests never
reach a real service."""

import json
import logging
import threading
from collections.abc import AsyncIterator, Iterator
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import pytest
from conftest import NewProject, ProjectSetup
from fastapi import FastAPI
from pydantic import SecretStr, ValidationError
from test_projects import problem_type
from test_settings import REQUIRED

from ygg_api.auth.sessions import get_app_settings
from ygg_api.settings import Settings

DESCRIPTION = "Glioma MRI study: segment necrotic core, edema and enhancing tumour."


@dataclass
class Stub:
    """A provider on a local port: answers the queued responses in order, records requests."""

    url: str
    replies: list[tuple[int, dict[str, Any]]] = field(default_factory=list)
    requests: list[tuple[str, dict[str, str], dict[str, Any]]] = field(default_factory=list)


@pytest.fixture
def stub() -> Iterator[Stub]:
    holder: list[Stub] = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            length = int(self.headers.get("content-length", "0"))
            body = json.loads(self.rfile.read(length) or b"{}")
            server = holder[0]
            headers = {k.lower(): v for k, v in self.headers.items()}
            server.requests.append((self.path, headers, body))
            status, reply = server.replies.pop(0) if server.replies else (500, {})
            data = json.dumps(reply).encode()
            self.send_response(status)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, format: str, *args: Any) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    holder.append(Stub(url=f"http://127.0.0.1:{server.server_port}"))
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield holder[0]
    finally:
        server.shutdown()
        server.server_close()


@pytest.fixture
def configure(app: FastAPI, settings: Settings) -> Iterator[Any]:
    def run(**changes: Any) -> Settings:
        changed = settings.model_copy(update=changes)
        app.dependency_overrides[get_app_settings] = lambda: changed
        return changed

    yield run
    app.dependency_overrides.pop(get_app_settings, None)


@pytest.fixture
async def project(new_project: NewProject) -> AsyncIterator[ProjectSetup]:
    yield await new_project()


def anthropic_settings(stub: Stub) -> dict[str, Any]:
    return {
        "llm_provider": "anthropic",
        "llm_base_url": stub.url,
        "llm_model": "claude-opus-5-5",
        "llm_api_key": SecretStr("sk-test-not-a-key"),
    }


def openai_settings(stub: Stub) -> dict[str, Any]:
    return {
        "llm_provider": "openai",
        "llm_base_url": f"{stub.url}/v1",
        "llm_model": "local-model",
        "llm_api_key": SecretStr("test-token"),
    }


def anthropic_message(content: list[dict[str, Any]], stop: str) -> dict[str, Any]:
    return {
        "id": "msg_01",
        "type": "message",
        "role": "assistant",
        "model": "claude-opus-5-5",
        "content": content,
        "stop_reason": stop,
        "stop_sequence": None,
        "usage": {"input_tokens": 120, "output_tokens": 30},
    }


FIRST = {"role": "user", "content": [{"type": "text", "text": DESCRIPTION}]}


async def test_the_assistant_is_off_by_default(project: ProjectSetup) -> None:
    info = await project.admin.get("/v1/llm")
    assert info.status_code == 200
    assert info.json() == {"enabled": False, "provider": None, "host": None, "model": None}
    refused = await project.admin.post(f"{project.url}/llm/describe", json={"messages": [FIRST]})
    assert refused.status_code == 404 and problem_type(refused) == "assistant-off"


async def test_an_anthropic_turn_and_its_tool_loop(
    project: ProjectSetup, stub: Stub, configure: Any, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    configure(**anthropic_settings(stub))
    info = (await project.admin.get("/v1/llm")).json()
    assert info == {
        "enabled": True,
        "provider": "anthropic",
        "host": stub.url.removeprefix("http://"),
        "model": "claude-opus-5-5",
    }
    thinking = {"type": "thinking", "thinking": "", "signature": "sig-1"}
    call = {"type": "tool_use", "id": "toolu_1", "name": "list_modalities", "input": {}}
    stub.replies.append(
        (200, anthropic_message([thinking, {"type": "text", "text": "Looking."}, call], "tool_use"))
    )
    turn = await project.admin.post(
        f"{project.url}/llm/describe", json={"messages": [FIRST], "locale": "it"}
    )
    assert turn.status_code == 200, turn.text
    answer = turn.json()
    assert answer["stop"] == "tool-use"
    assert answer["content"] == [
        {"type": "text", "text": "Looking."},
        {"type": "tool-use", "id": "toolu_1", "name": "list_modalities", "input": {}},
    ]
    assert [block["type"] for block in answer["providerState"]] == ["thinking", "text", "tool_use"]
    assert answer["usage"] == {"inputTokens": 120, "outputTokens": 30}

    path, headers, body = stub.requests[0]
    assert path == "/v1/messages"
    assert "sk-test-not-a-key" in (headers.get("x-api-key") or headers["authorization"])
    assert body["model"] == "claude-opus-5-5"
    assert "Italian" in body["system"]
    assert {tool["name"] for tool in body["tools"]} == {
        "get_manifest_schema",
        "list_modalities",
        "list_annotation_types",
        "get_template",
        "validate_manifest",
    }
    assert body["messages"] == [
        {"role": "user", "content": [{"type": "text", "text": DESCRIPTION}]}
    ]

    # The browser answers the call; the thinking block goes back unchanged.
    stub.replies.append((200, anthropic_message([{"type": "text", "text": "Done."}], "end_turn")))
    second = await project.admin.post(
        f"{project.url}/llm/describe",
        json={
            "messages": [
                FIRST,
                {
                    "role": "assistant",
                    "content": answer["content"],
                    "providerState": answer["providerState"],
                },
                {
                    "role": "user",
                    "content": [{"type": "tool-result", "toolUseId": "toolu_1", "content": "[]"}],
                },
            ]
        },
    )
    assert second.status_code == 200, second.text
    assert second.json()["stop"] == "end"
    sent = stub.requests[1][2]["messages"]
    assert sent[1] == {"role": "assistant", "content": answer["providerState"]}
    assert sent[2]["content"] == [
        {"type": "tool_result", "tool_use_id": "toolu_1", "content": "[]", "is_error": False}
    ]
    # Prompts are never logged.
    assert DESCRIPTION not in caplog.text and "Looking." not in caplog.text


async def test_an_openai_compatible_turn(project: ProjectSetup, stub: Stub, configure: Any) -> None:
    configure(**openai_settings(stub), llm_token_limit_field="max_completion_tokens")  # noqa: S106
    stub.replies.append(
        (
            200,
            {
                "choices": [
                    {
                        "finish_reason": "tool_calls",
                        "message": {
                            "role": "assistant",
                            "content": None,
                            "tool_calls": [
                                {
                                    "id": "call_1",
                                    "type": "function",
                                    "function": {
                                        "name": "list_annotation_types",
                                        "arguments": '{"refs": ["ygg.segmentation.labelmap@1"]}',
                                    },
                                },
                                {
                                    "id": "call_2",
                                    "type": "function",
                                    "function": {"name": "get_template", "arguments": "{oops"},
                                },
                            ],
                        },
                    }
                ],
                "usage": {"prompt_tokens": 50, "completion_tokens": 9},
            },
        )
    )
    turn = await project.admin.post(f"{project.url}/llm/describe", json={"messages": [FIRST]})
    assert turn.status_code == 200, turn.text
    answer = turn.json()
    assert answer["stop"] == "tool-use"
    assert "providerState" not in answer or answer["providerState"] is None
    assert answer["content"] == [
        {
            "type": "tool-use",
            "id": "call_1",
            "name": "list_annotation_types",
            "input": {"refs": ["ygg.segmentation.labelmap@1"]},
        },
        # Arguments that are not a JSON object: the browser answers with an error.
        {"type": "tool-use", "id": "call_2", "name": "get_template", "input": None},
    ]
    path, headers, body = stub.requests[0]
    assert path == "/v1/chat/completions"
    assert headers["authorization"] == "Bearer test-token"
    assert body["max_completion_tokens"] == 16000 and "max_tokens" not in body
    assert body["messages"][0]["role"] == "system"
    assert body["tools"][0]["type"] == "function"

    stub.replies.append(
        (200, {"choices": [{"finish_reason": "stop", "message": {"content": "Summary."}}]})
    )
    second = await project.admin.post(
        f"{project.url}/llm/describe",
        json={
            "messages": [
                FIRST,
                {"role": "assistant", "content": answer["content"]},
                {
                    "role": "user",
                    "content": [
                        {"type": "tool-result", "toolUseId": "call_1", "content": "{}"},
                        {
                            "type": "tool-result",
                            "toolUseId": "call_2",
                            "content": "not JSON",
                            "isError": True,
                        },
                    ],
                },
            ]
        },
    )
    assert second.status_code == 200, second.text
    assert second.json()["content"] == [{"type": "text", "text": "Summary."}]
    sent = stub.requests[1][2]["messages"]
    assert [m["role"] for m in sent] == ["system", "user", "assistant", "tool", "tool"]
    assert sent[2]["tool_calls"][1]["function"]["arguments"] == "{}"
    assert sent[4] == {"role": "tool", "tool_call_id": "call_2", "content": "Error: not JSON"}


@pytest.mark.parametrize(
    ("status", "code", "kind"),
    [(401, 502, "llm-misconfigured"), (429, 503, "llm-busy"), (400, 502, "llm-failed")],
)
async def test_provider_failures_name_the_kind_only(
    project: ProjectSetup, stub: Stub, configure: Any, status: int, code: int, kind: str
) -> None:
    configure(**openai_settings(stub))
    stub.replies.append((status, {"error": {"message": f"echo: {DESCRIPTION}"}}))
    failed = await project.admin.post(f"{project.url}/llm/describe", json={"messages": [FIRST]})
    assert failed.status_code == code and problem_type(failed) == kind
    assert DESCRIPTION not in failed.text


async def test_anthropic_failures_too(project: ProjectSetup, stub: Stub, configure: Any) -> None:
    configure(**anthropic_settings(stub))
    stub.replies.append((401, {"type": "error", "error": {"type": "authentication_error"}}))
    failed = await project.admin.post(f"{project.url}/llm/describe", json={"messages": [FIRST]})
    assert failed.status_code == 502 and problem_type(failed) == "llm-misconfigured"


async def test_turns_per_day_are_limited(project: ProjectSetup, stub: Stub, configure: Any) -> None:
    configure(**openai_settings(stub), llm_turns_per_day=1)
    reply = {"choices": [{"finish_reason": "stop", "message": {"content": "Hi."}}]}
    stub.replies.extend([(200, reply), (200, reply)])
    first = await project.admin.post(f"{project.url}/llm/describe", json={"messages": [FIRST]})
    assert first.status_code == 200
    second = await project.admin.post(f"{project.url}/llm/describe", json={"messages": [FIRST]})
    assert second.status_code == 429 and problem_type(second) == "rate-limited"
    assert len(stub.requests) == 1


async def test_conversations_are_checked(project: ProjectSetup, stub: Stub, configure: Any) -> None:
    configure(**openai_settings(stub), llm_max_turns=2)
    url = f"{project.url}/llm/describe"
    call = {"type": "tool-use", "id": "c1", "name": "get_template", "input": {}}
    result = {"type": "tool-result", "toolUseId": "c1", "content": "[]"}
    assistant_first = await project.admin.post(
        url, json={"messages": [{"role": "assistant", "content": [{"type": "text", "text": "x"}]}]}
    )
    assert problem_type(assistant_first) == "conversation-invalid"
    unanswered = await project.admin.post(
        url,
        json={
            "messages": [
                FIRST,
                {"role": "assistant", "content": [call]},
                {"role": "user", "content": [{"type": "text", "text": "and?"}]},
            ]
        },
    )
    assert problem_type(unanswered) == "conversation-invalid"
    too_long = await project.admin.post(
        url,
        json={
            "messages": [
                FIRST,
                {"role": "assistant", "content": [call]},
                {"role": "user", "content": [result]},
                {"role": "assistant", "content": [{**call, "id": "c2"}]},
                {"role": "user", "content": [{**result, "toolUseId": "c2"}]},
            ]
        },
    )
    assert too_long.status_code == 409 and problem_type(too_long) == "too-many-turns"
    assert stub.requests == []


async def test_anthropic_state_holds_its_own_blocks_only(
    project: ProjectSetup, stub: Stub, configure: Any
) -> None:
    configure(**anthropic_settings(stub))
    refused = await project.admin.post(
        f"{project.url}/llm/describe",
        json={
            "messages": [
                FIRST,
                {"role": "assistant", "content": [], "providerState": [{"type": "image"}]},
                {"role": "user", "content": [{"type": "text", "text": "more"}]},
            ]
        },
    )
    assert refused.status_code == 422 and problem_type(refused) == "invalid-provider-state"
    assert stub.requests == []


async def test_other_projects_are_not_found(
    project: ProjectSetup, stub: Stub, configure: Any
) -> None:
    configure(**openai_settings(stub))
    stranger = await project.admin.post(
        "/v1/projects/00000000-0000-7000-8000-000000000000/llm/describe",
        json={"messages": [FIRST]},
    )
    assert stranger.status_code == 404
    assert stub.requests == []


def test_settings_need_a_model_and_an_anthropic_key() -> None:
    with pytest.raises(ValidationError, match="YGG_LLM_MODEL"):
        Settings(llm_provider="openai", **REQUIRED)
    with pytest.raises(ValidationError, match="YGG_LLM_API_KEY"):
        Settings(llm_provider="anthropic", llm_model="claude-opus-5-5", **REQUIRED)
    # A local OpenAI-compatible server may need no key.
    assert Settings(llm_provider="openai", llm_model="m", **REQUIRED).llm_api_key is None
