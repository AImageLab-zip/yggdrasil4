"""The export worker HTTP API (specs/export/api-v1.md §4), over the processor API's client.

Export workers authenticate like processors and share ``GET /context`` and ``GET /log``; every
call here retries transient failures as :class:`~yggdrasil_processor.client.ProcessorApi` does.
"""

from __future__ import annotations

from typing import Any

from ..client import ApiError, ProcessorApi

__all__ = ["ExportApi"]


class ExportApi(ProcessorApi):
    """One export worker's endpoints, authenticated with its token."""

    def _export(self, export: str, suffix: str) -> str:
        return f"/exports/{export}{suffix}"

    async def claim_export(self, wait: int) -> dict[str, Any] | None:
        response = await self._call(
            "POST",
            "/exports:claim",
            "claiming an export",
            json={"wait": wait},
            timeout=wait + 30.0,
            ok=(200, 204),
        )
        if response.status_code == 204:
            return None
        body = response.json()
        if not isinstance(body, dict):
            raise ApiError(response.status_code, None, "claiming an export: not a lease")
        return body

    async def inputs(
        self, export: str, lease: str, kind: str, after: str | None, limit: int = 1000
    ) -> dict[str, Any]:
        params: dict[str, Any] = {"lease": lease, "kind": kind, "limit": limit}
        if after is not None:
            params["after"] = after
        return await self._json(
            "GET", self._export(export, "/inputs"), "reading the inputs", params=params
        )

    async def manifest_version(self, export: str, lease: str, version: int) -> dict[str, Any]:
        return await self._json(
            "GET",
            self._export(export, f"/manifests/{version}"),
            f"reading manifest version {version}",
            params={"lease": lease},
        )

    async def beat(
        self,
        export: str,
        lease: str,
        *,
        status: str | None = None,
        progress: dict[str, int] | None = None,
    ) -> dict[str, Any]:
        body: dict[str, Any] = {"lease": lease}
        if status is not None:
            body["status"] = status
        if progress is not None:
            body["progress"] = progress
        return await self._json("POST", self._export(export, ":heartbeat"), "heartbeat", json=body)

    async def part_url(
        self, export: str, lease: str, part: int, chunk: int, size: int, sha256: str
    ) -> dict[str, Any]:
        return await self._json(
            "POST",
            self._export(export, "/parts"),
            f"requesting a URL for chunk {chunk} of part {part}",
            json={"lease": lease, "part": part, "chunk": chunk, "size": size, "sha256": sha256},
        )

    async def complete_part(
        self,
        export: str,
        lease: str,
        part: int,
        size: int,
        sha256: str,
        chunks: list[dict[str, Any]],
    ) -> None:
        await self._call(
            "POST",
            self._export(export, f"/parts/{part}:complete"),
            f"completing part {part}",
            json={"lease": lease, "size": size, "sha256": sha256, "chunks": chunks},
            ok=(204,),
        )

    async def abort_part(self, export: str, lease: str, part: int) -> None:
        await self._call(
            "POST",
            self._export(export, f"/parts/{part}:abort"),
            f"aborting part {part}",
            json={"lease": lease},
            ok=(204,),
        )

    async def complete_export(
        self,
        export: str,
        lease: str,
        parts: list[dict[str, Any]],
        location: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        body: dict[str, Any] = {"lease": lease, "parts": parts}
        if location is not None:
            body["location"] = location
        return await self._json(
            "POST", self._export(export, ":complete"), "completing the export", json=body
        )

    async def fail_export(
        self, export: str, lease: str, error: dict[str, Any] | None = None
    ) -> dict[str, Any]:
        body: dict[str, Any] = {"lease": lease}
        if error is not None:
            body["error"] = error
        return await self._json(
            "POST", self._export(export, ":fail"), "failing the export", json=body
        )

    async def purges(self) -> list[dict[str, Any]]:
        body = await self._json("GET", "/exports/purges", "listing purges")
        found = body.get("exports", [])
        return found if isinstance(found, list) else []

    async def purged(self, export: str) -> None:
        await self._call("POST", self._export(export, ":purged"), "confirming a purge", ok=(204,))
