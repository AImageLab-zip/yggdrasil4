"""The LLM gateway's routes (architecture §40, spec §11).

`GET /v1/llm` tells the web app whether the assistant is on and where its text goes.
`POST /v1/projects/{id}/llm/describe` runs one turn of "Describe your project" for an admin of
the project being set up: the browser sends the conversation, the server adds its own system
prompt and tools, calls the provider and returns the model's answer. Nothing of the
conversation is stored or logged; only a per-account daily turn counter is kept (as a keyed
hash, like the other rate limits).
"""

import json
from itertools import pairwise
from typing import Annotated, Literal

from fastapi import APIRouter
from pydantic import Field

from ygg_api.auth import ratelimit
from ygg_api.auth.sessions import AppSettings, CurrentAuth
from ygg_api.db import Session
from ygg_api.errors import ProblemError
from ygg_api.i18n import Locale
from ygg_api.llm import describe, providers
from ygg_api.llm.turns import (
    AssistantTurn,
    ConversationMessage,
    TextBlock,
    ToolResultBlock,
    ToolUseBlock,
)
from ygg_api.projects.authz import Permission, ProjectAccess, allowed
from ygg_api.schema import ApiModel
from ygg_api.settings import Settings

router = APIRouter(tags=["llm"])

DAY = 86_400
MAX_CONVERSATION_BYTES = 2_000_000


class AssistantInfo(ApiModel):
    enabled: bool
    """Whether the assistant is on (`YGG_LLM_PROVIDER`)."""
    provider: Literal["anthropic", "openai"] | None
    """`openai`: any OpenAI-compatible service."""
    host: str | None
    """Where the text goes: the provider's host."""
    model: str | None


@router.get("/llm")
async def get_assistant(auth: CurrentAuth, settings: AppSettings) -> AssistantInfo:
    """Whether this instance has an LLM assistant, and which."""
    if settings.llm_provider is None:
        return AssistantInfo(enabled=False, provider=None, host=None, model=None)
    host = providers.base_url(settings).split("://", 1)[1].split("/", 1)[0]
    return AssistantInfo(
        enabled=True, provider=settings.llm_provider, host=host, model=settings.llm_model
    )


class DescribeTurn(ApiModel):
    """The conversation so far, ending with the admin's message or the tools' results."""

    messages: Annotated[list[ConversationMessage], Field(min_length=1, max_length=130)]
    locale: Locale = "en"
    """The language the model writes names and its summary in."""


def check_conversation(settings: Settings, body: DescribeTurn) -> None:
    """Refuse a conversation the providers would refuse, or one past the turn cap."""
    messages = body.messages
    if len(json.dumps(body.model_dump(mode="json"))) > MAX_CONVERSATION_BYTES:
        raise ProblemError(413, "conversation-too-long", "The conversation is too long.")
    if sum(message.role == "assistant" for message in messages) >= settings.llm_max_turns:
        raise ProblemError(409, "too-many-turns", "This conversation reached its turn limit.")
    for index, message in enumerate(messages):
        expected = "user" if index % 2 == 0 else "assistant"
        if message.role != expected:
            raise ProblemError(
                422, "conversation-invalid", "Messages alternate, from the user first and last."
            )
        if message.role == "user":
            if not message.content or any(isinstance(b, ToolUseBlock) for b in message.content):
                raise ProblemError(422, "conversation-invalid", "Unexpected user content.")
        elif message.content and any(isinstance(b, ToolResultBlock) for b in message.content):
            raise ProblemError(422, "conversation-invalid", "Unexpected assistant content.")
        if message.role == "user" and message.provider_state is not None:
            raise ProblemError(422, "conversation-invalid", "Only assistant turns carry state.")
    # Every tool call is answered in the next message, and only those.
    for previous, message in pairwise(messages):
        if previous.role != "assistant":
            continue
        called = {b.id for b in previous.content if isinstance(b, ToolUseBlock)}
        answered = {b.tool_use_id for b in message.content if isinstance(b, ToolResultBlock)}
        if called != answered:
            raise ProblemError(
                422, "conversation-invalid", "Answer every tool call in the next message."
            )
    if messages[-1].role != "user" or (
        len(messages) == 1 and not any(isinstance(b, TextBlock) for b in messages[0].content)
    ):
        raise ProblemError(422, "conversation-invalid", "Start with the description.")


@router.post("/projects/{project_id}/llm/describe")
async def describe_turn(
    body: DescribeTurn,
    access: Annotated[ProjectAccess, allowed(Permission.MANIFEST_EDIT)],
    auth: CurrentAuth,
    db: Session,
    settings: AppSettings,
) -> AssistantTurn:
    """One turn of "Describe your project": the model's answer to the conversation so far.
    Never send patient data: the text goes to the provider `GET /v1/llm` names."""
    if settings.llm_provider is None:
        raise ProblemError(404, "assistant-off", "This instance has no LLM assistant.")
    check_conversation(settings, body)
    await ratelimit.hit(
        db, settings, "llm-turn", str(auth.user.id), settings.llm_turns_per_day, window_seconds=DAY
    )
    # Counted before the call, and the transaction ends here: none is held while the model works.
    await db.commit()
    return await providers.complete(
        settings, describe.system_prompt(body.locale), describe.TOOLS, body.messages
    )
