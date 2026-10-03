"""RFC 9457 problem details (``application/problem+json``) for every error response.

``type`` is a stable URN, ``urn:ygg:problem:<slug>``; clients branch on it, never on ``title``
or ``detail``. Validation failures add ``errors``, one entry per invalid input.
"""

import logging
from collections.abc import Callable, Coroutine, Mapping, Sequence
from http import HTTPStatus
from typing import Any, cast

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from pydantic.config import JsonDict
from pydantic.json_schema import SkipJsonSchema
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.types import HTTPExceptionHandler

from ygg_api.logs import REQUEST_ID_HEADER

PROBLEM_JSON = "application/problem+json"

logger = logging.getLogger(__name__)


def problem_type(slug: str) -> str:
    return f"urn:ygg:problem:{slug}"


def _drop_default(schema: JsonDict) -> None:
    schema.pop("default", None)


def _absent_when_none() -> Any:
    """An optional member that responses omit (never ``null``), documented as such."""
    return Field(default=None, json_schema_extra=_drop_default)


class InvalidParam(BaseModel):
    model_config = ConfigDict(
        use_attribute_docstrings=True, validate_by_name=True, serialize_by_alias=True
    )

    pointer: str
    """JSON Pointer to the invalid input, rooted at its location: `/body/title`."""
    detail: str
    """Human-readable explanation."""
    code: str
    """Machine-readable reason: the Pydantic error type (`missing`), the failing JSON Schema
    keyword (`required`), or the name of a rule (`duplicate-id`)."""
    schema_path: str | SkipJsonSchema[None] = Field(
        default=None, alias="schemaPath", json_schema_extra=_drop_default
    )
    """Where the failing keyword sits in the contract schema, when one failed: its evaluation
    path from the schema root (`$ref` steps omitted, as `jsonschema` reports it)."""


class Problem(BaseModel):
    """The body of every error response (RFC 9457)."""

    model_config = ConfigDict(use_attribute_docstrings=True)

    type: str
    """Stable error identifier: `urn:ygg:problem:<slug>`."""
    title: str
    """Short summary of the error type."""
    status: int
    """HTTP status code."""
    detail: str | SkipJsonSchema[None] = _absent_when_none()
    """Explanation of this occurrence."""
    errors: list[InvalidParam] | SkipJsonSchema[None] = _absent_when_none()
    """Validation failures, one per invalid input."""


class ProblemError(Exception):
    """Raise to answer with a problem. ``slug`` names a stable error type."""

    def __init__(
        self,
        status: int,
        slug: str,
        detail: str | None = None,
        *,
        title: str | None = None,
        headers: dict[str, str] | None = None,
        errors: list[InvalidParam] | None = None,
    ) -> None:
        super().__init__(detail or slug)
        self.status = status
        self.slug = slug
        self.title = title or _phrase(status)
        self.detail = detail
        self.headers = headers
        self.errors = errors


def _phrase(status: int) -> str:
    try:
        return HTTPStatus(status).phrase
    except ValueError:
        return "Error"


def _slug_for(status: int) -> str:
    """``404`` → ``not-found``: the slug of a plain HTTP error is its status phrase."""
    return _phrase(status).lower().replace(" ", "-").replace("'", "")


def problem_response(
    status: int,
    slug: str,
    *,
    title: str | None = None,
    detail: str | None = None,
    errors: list[InvalidParam] | None = None,
    headers: Mapping[str, str] | None = None,
) -> JSONResponse:
    body = Problem(
        type=problem_type(slug),
        title=title or _phrase(status),
        status=status,
        detail=detail,
        errors=errors,
    )
    return JSONResponse(
        body.model_dump(exclude_none=True),
        status_code=status,
        headers=headers,
        media_type=PROBLEM_JSON,
    )


def _pointer(loc: Sequence[Any]) -> str:
    return "".join("/" + str(part).replace("~", "~0").replace("/", "~1") for part in loc)


async def _on_problem(_: Request, exc: ProblemError) -> JSONResponse:
    return problem_response(
        exc.status,
        exc.slug,
        title=exc.title,
        detail=exc.detail,
        errors=exc.errors,
        headers=exc.headers,
    )


async def _on_http_exception(_: Request, exc: StarletteHTTPException) -> JSONResponse:
    # Starlette's default detail is the status phrase, which `title` already carries.
    detail = exc.detail if exc.detail != _phrase(exc.status_code) else None
    return problem_response(
        exc.status_code, _slug_for(exc.status_code), detail=detail, headers=exc.headers
    )


async def _on_validation_error(_: Request, exc: RequestValidationError) -> JSONResponse:
    errors = [
        InvalidParam(pointer=_pointer(e["loc"]), detail=e["msg"], code=e["type"])
        for e in exc.errors()
    ]
    return problem_response(
        422,
        "validation",
        title="Invalid request",
        detail="The request did not pass validation.",
        errors=errors,
    )


async def _on_unexpected(request: Request, exc: Exception) -> JSONResponse:
    # Runs in Starlette's outermost middleware, after the request-ID middleware has returned,
    # so the request ID is taken from the request state rather than the logging context.
    request_id: str | None = getattr(request.state, "request_id", None)
    logger.error("Unhandled exception", exc_info=exc, extra={"request_id": request_id})
    return problem_response(
        500,
        "internal",
        detail="An unexpected error occurred. Quote the request ID when reporting it.",
        headers={REQUEST_ID_HEADER: request_id} if request_id else None,
    )


def _handler[E: Exception](
    handler: Callable[[Request, E], Coroutine[Any, Any, JSONResponse]],
) -> HTTPExceptionHandler:
    # Starlette types every handler as taking `Exception`; it calls each one only with the
    # class it was registered for.
    return cast(HTTPExceptionHandler, handler)


def install_error_handlers(app: FastAPI) -> None:
    app.add_exception_handler(ProblemError, _handler(_on_problem))
    app.add_exception_handler(StarletteHTTPException, _handler(_on_http_exception))
    app.add_exception_handler(RequestValidationError, _handler(_on_validation_error))
    app.add_exception_handler(Exception, _on_unexpected)
