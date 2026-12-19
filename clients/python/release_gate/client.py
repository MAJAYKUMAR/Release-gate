from __future__ import annotations

import json
import urllib.error
import urllib.request
from typing import Any

class ReleaseGateError(RuntimeError):
    pass

class ReleaseGateClient:
    """HTTP client for a running Release Gate API (stdlib urllib)."""

    def __init__(self, base_url: str = "http://localhost:8787", timeout: float = 30.0):
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout

    def _request(self, method: str, path: str, payload: dict[str, Any] | None = None) -> Any:
        data = None if payload is None else json.dumps(payload).encode("utf-8")
        request = urllib.request.Request(
            f"{self.base_url}{path}", data=data, method=method,
            headers={"Content-Type": "application/json", "Accept": "application/json, text/markdown"},
        )
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                body = response.read().decode("utf-8")
                content_type = response.headers.get("Content-Type", "")
                return json.loads(body) if "application/json" in content_type else body
        except urllib.error.HTTPError as exc:
            raise ReleaseGateError(f"{method} {path} failed {exc.code}: {exc.read().decode('utf-8', 'replace')}") from exc
        except urllib.error.URLError as exc:
            raise ReleaseGateError(f"{method} {path} failed: {exc.reason}") from exc

    def health(self) -> Any:
        return self._request("GET", "/api/health")

    def evaluate(self, payload: dict[str, Any]) -> Any:
        return self._request("POST", "/api/evaluate", payload)

    def save(self, payload: dict[str, Any], draft: bool = False) -> Any:
        body = dict(payload)
        if draft:
            body["draft"] = True
        return self._request("POST", "/api/evaluations", body)

    def list_evaluations(self) -> Any:
        return self._request("GET", "/api/evaluations")

    def report(self, payload: dict[str, Any]) -> str:
        return self._request("POST", "/api/report", payload)
