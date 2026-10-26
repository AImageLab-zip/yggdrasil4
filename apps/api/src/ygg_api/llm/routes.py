"""The LLM gateway's routes (architecture §40, spec §11, §13, §20).

`GET /v1/llm` tells the web app whether the assistant is on and where its text goes. Each other
route runs one turn of one purpose: the browser sends the conversation, the server adds that
purpose's own system prompt and tools, calls the provider and returns the model's answer.

- `POST /v1/projects/{id}/llm/describe`: "Describe your project" (manifest editors);
- `POST /v1/projects/{id}/llm/edit`: change the manifest draft by instruction (manifest editors);
- `POST /v1/projects/{id}/llm/texts`: draft missing guidelines or translate the manifest's texts
  (manifest editors);
- `POST /v1/projects/{id}/llm/polish`: polish the statistics page's methods paragraph (members
  who read the data, so who see that page);
- `POST /v1/llm/help`: answer a question from the documentation (any standard account);
- `POST /v1/admin/project-requests/{id}/llm/summary`: summarize a project request (superadmins;
  the server builds the message, without the requester's identity).

Nothing of a conversation is stored or logged; only a per-account daily turn counter is kept (as
a keyed hash, like the other rate limits), shared by every purpose.
"""

import json
import uuid
from itertools import pairwise
from typing import Annotated, Literal

from fastapi import APIRouter
from pydantic import Field

from ygg_api.auth import ratelimit
from ygg_api.auth.models import AccountTier
from ygg_api.auth.sessions import AppSettings, Auth, CurrentAuth, Superadmin
from ygg_api.db import Session
from ygg_api.errors import ProblemError
from ygg_api.i18n import Locale
from ygg_api.instance.models import ProjectRequest, Support
from ygg_api.llm import describe, providers, purposes
from ygg_api.llm.providers import Tool
from ygg_api.llm.turns import (
    AssistantTurn,
    ConversationMessage,
    TextBlock,
    ToolResultBlock,
    ToolUseBlock,
    Usage,
)
from ygg_api.projects.authz import Permission, ProjectAccess, allowed
from ygg_api.schema import ApiModel
from ygg_api.settings import Settings

router = APIRouter(tags=["llm"])
admin_router = APIRouter(prefix="/admin/project-requests", tags=["admin"])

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


class Conversation(ApiModel):
    """The conversation so far, ending with the user's message or the tools' results."""

    messages: Annotated[list[ConversationMessage], Field(min_length=1, max_length=130)]
    locale: Locale = "en"
    """The language the model writes in (names, summaries, answers)."""


class TextsConversation(Conversation):
    kind: purposes.TextsKind
    """`guidelines`: draft the guidelines the fields lack; `translate`: translate the fields'
    texts into `locale`."""


def check_conversation(settings: Settings, body: Conversation) -> None:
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


def require_assistant(settings: Settings) -> None:
    if settings.llm_provider is None:
        raise ProblemError(404, "assistant-off", "This instance has no LLM assistant.")


async def count_turn(db: Session, settings: Settings, auth: Auth) -> None:
    """Counts the turn against the account's daily limit and ends the transaction: none is
    held while the model works."""
    await ratelimit.hit(
        db, settings, "llm-turn", str(auth.user.id), settings.llm_turns_per_day, window_seconds=DAY
    )
    await db.commit()


async def run_turn(
    db: Session,
    settings: Settings,
    auth: Auth,
    body: Conversation,
    system: str,
    tools: list[Tool],
) -> AssistantTurn:
    require_assistant(settings)
    check_conversation(settings, body)
    await count_turn(db, settings, auth)
    return await providers.complete(settings, system, tools, body.messages)


@router.post("/projects/{project_id}/llm/describe")
async def describe_turn(
    body: Conversation,
    access: Annotated[ProjectAccess, allowed(Permission.MANIFEST_EDIT)],
    auth: CurrentAuth,
    db: Session,
    settings: AppSettings,
) -> AssistantTurn:
    """One turn of "Describe your project": the model's answer to the conversation so far.
    Never send patient data: the text goes to the provider `GET /v1/llm` names."""
    return await run_turn(
        db, settings, auth, body, describe.system_prompt(body.locale), describe.TOOLS
    )


@router.post("/projects/{project_id}/llm/edit")
async def edit_turn(
    body: Conversation,
    access: Annotated[ProjectAccess, allowed(Permission.MANIFEST_EDIT)],
    auth: CurrentAuth,
    db: Session,
    settings: AppSettings,
) -> AssistantTurn:
    """One turn of "Change by instruction": the model changes the manifest draft as the admin
    asks, with the same tools as "Describe your project". Never send patient data."""
    return await run_turn(
        db, settings, auth, body, describe.edit_prompt(body.locale), describe.TOOLS
    )


@router.post("/projects/{project_id}/llm/texts")
async def texts_turn(
    body: TextsConversation,
    access: Annotated[ProjectAccess, allowed(Permission.MANIFEST_EDIT)],
    auth: CurrentAuth,
    db: Session,
    settings: AppSettings,
) -> AssistantTurn:
    """One turn of drafting missing guidelines or translating the manifest's texts: the model
    answers with a `write_texts` call. Never send patient data."""
    return await run_turn(
        db,
        settings,
        auth,
        body,
        purposes.texts_prompt(body.kind, body.locale),
        [purposes.WRITE_TEXTS],
    )


@router.post("/projects/{project_id}/llm/polish")
async def polish_turn(
    body: Conversation,
    access: Annotated[ProjectAccess, allowed(Permission.DATA_READ)],
    auth: CurrentAuth,
    db: Session,
    settings: AppSettings,
) -> AssistantTurn:
    """One turn of polishing the statistics page's methods paragraph (aggregates only): the
    model answers with the paragraph."""
    return await run_turn(db, settings, auth, body, purposes.polish_prompt(body.locale), [])


@router.post("/llm/help")
async def help_turn(
    body: Conversation, auth: CurrentAuth, db: Session, settings: AppSettings
) -> AssistantTurn:
    """One turn of in-app help: the model answers from the documentation, which the browser
    reads for it. Not for demo accounts, which anyone can create. Never send patient data."""
    if auth.user.tier is AccountTier.DEMO:
        raise ProblemError(403, "not-for-demo-accounts", "Demo accounts have no assistant.")
    return await run_turn(
        db, settings, auth, body, purposes.help_prompt(body.locale), purposes.HELP_TOOLS
    )


class RequestSummary(ApiModel):
    text: str
    """The model's summary; empty when it wrote none."""
    stop: Literal["end", "max-tokens", "refusal"]
    usage: Usage


MAX_REQUEST_FIELD = 4000


def request_message(row: ProjectRequest) -> str:
    """What the model reads of a request: the project, never who asked."""
    fields = {
        "Project title": row.project_title,
        "Summary": row.summary[:MAX_REQUEST_FIELD],
        "Imaging modalities and formats": ", ".join(row.modalities) or "none (forms only)",
        "Estimated data volume": row.data_volume,
        "Expected annotators": str(row.annotators),
        "Ethics approval": row.ethics.value,
        "Expected duration": row.duration,
        "Support": "a project hosted by the operator"
        if row.support is Support.HOSTED
        else "support for an on-premises installation",
    }
    return "\n\n".join(f"{name}:\n{value}" for name, value in fields.items())


@admin_router.post("/{request_id}/llm/summary")
async def summarize_request(
    request_id: uuid.UUID,
    auth: Superadmin,
    db: Session,
    settings: AppSettings,
    locale: Locale = "en",
) -> RequestSummary:
    """A summary of a project request by the LLM assistant, for the superadmin deciding on it.
    The provider gets the request's project fields, never the requester's name, address or
    institution; the summary is not stored."""
    require_assistant(settings)
    row = await db.get(ProjectRequest, request_id)
    if row is None:
        raise ProblemError(404, "not-found", "No such project request.")
    message = request_message(row)
    await count_turn(db, settings, auth)
    turn = await providers.complete(
        settings,
        purposes.request_summary_prompt(locale),
        [],
        [ConversationMessage(role="user", content=[TextBlock(type="text", text=message)])],
    )
    text = "\n\n".join(b.text for b in turn.content if isinstance(b, TextBlock)).strip()
    return RequestSummary(
        text=text, stop="end" if turn.stop == "tool-use" else turn.stop, usage=turn.usage
    )
