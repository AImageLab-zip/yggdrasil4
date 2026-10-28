"""A conversation with the model, provider-neutral: what the browser sends and gets back.

The browser runs the tool loop (the tools read the plugin registry and the manifest checks,
which live there) and sends the whole conversation each turn; the server keeps nothing between
turns. An assistant message may carry `providerState`, the provider's own content blocks as the
previous turn returned them (Anthropic's thinking blocks must come back unchanged), which the
adapter that made them sends back as they are.
"""

from typing import Annotated, Any, Literal

from pydantic import Field

from ygg_api.schema import ApiModel

ToolName = Annotated[str, Field(pattern=r"^[a-z][a-z0-9_]{0,63}$")]
ToolUseId = Annotated[str, Field(min_length=1, max_length=200, pattern=r"^[A-Za-z0-9_\-:.]+$")]


class TextBlock(ApiModel):
    type: Literal["text"]
    text: Annotated[str, Field(max_length=200_000)]


class ToolUseBlock(ApiModel):
    """The model calls a tool."""

    type: Literal["tool-use"]
    id: ToolUseId
    name: ToolName
    input: dict[str, Any] | None
    """The arguments; null when the provider's were not a JSON object (answer with an error)."""


class ToolResultBlock(ApiModel):
    """The browser's answer to a `tool-use` block."""

    type: Literal["tool-result"]
    tool_use_id: ToolUseId
    content: Annotated[str, Field(max_length=500_000)]
    is_error: bool = False


Block = Annotated[TextBlock | ToolUseBlock | ToolResultBlock, Field(discriminator="type")]


class ConversationMessage(ApiModel):
    role: Literal["user", "assistant"]
    content: Annotated[list[Block], Field(max_length=64)]
    """Empty only for an assistant turn that wrote nothing the browser shows."""
    provider_state: Annotated[list[dict[str, Any]], Field(max_length=128)] | None = None
    """Assistant messages: the provider's content blocks of that turn, sent back unchanged."""


Stop = Literal["end", "tool-use", "max-tokens", "refusal"]


class Usage(ApiModel):
    input_tokens: int
    """Every input token of the turn, cached ones included."""
    output_tokens: int
    cache_read_tokens: int = 0
    """Of `inputTokens`, those read from the provider's prompt cache (Anthropic only)."""
    cache_write_tokens: int = 0
    """Of `inputTokens`, those written to the provider's prompt cache (Anthropic only)."""


class AssistantTurn(ApiModel):
    """One answer of the model."""

    content: list[Block]
    """Text and tool calls, in order (no tool results)."""
    stop: Stop
    """`end`: the model is done; `tool-use`: answer every tool call in the next user message;
    `max-tokens`: cut off at YGG_LLM_MAX_TOKENS; `refusal`: the provider declined."""
    provider_state: list[dict[str, Any]] | None = None
    """Send back with this message in the next turn."""
    usage: Usage
