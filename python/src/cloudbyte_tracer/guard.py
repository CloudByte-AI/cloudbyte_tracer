"""Opt-in runtime guard for explicitly instrumented calls."""
from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from email.utils import parsedate_to_datetime
import http.client
from importlib.resources import files
import inspect
import json
import math
import random
import re
import threading
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
import uuid

from .security import SECURITY_ATTRIBUTE, approved_hosts, destination_payload
from .transport import _log


RULES = json.loads(files(__package__).joinpath("injection_rules.json").read_text(encoding="utf-8"))
ATTR = "cloudbyte.injection.v1"
_STAMP = {"allow": None, "deny": "blocked", "ask": "held"}
_STRICTNESS = {"allow": 0, "would_ask": 1, "would_block": 2, "ask": 3, "deny": 4}


def _decide(matches, setting, enforce):
    """A guard decision from whether a check matched and the policy setting that governs it."""
    if not matches or setting == "off":
        return "allow"
    return setting if enforce else "would_ask" if setting == "ask" else "would_block"


def _stricter(a, b):
    return b if _STRICTNESS.get(b, 0) > _STRICTNESS.get(a, 0) else a


INPUT_TEXT_BYTES = 256 * 1024
INPUT_NODES = 8192
INPUT_DEPTH = 24
INPUT_ITEMS = 512
REFRESH_SECONDS = 20
MAX_BACKOFF_SECONDS = 60
POLICY_GRACE_SECONDS = 30
DEFAULT = {"mode": "observe", "detect": "flag", "model": "ask", "egress": "ask",
           "credential_read": "deny", "configuration_write": "ask", "destructive_tool": "ask"}
WHITESPACE = re.compile(r"[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+")


def _jitter(seconds):
    return seconds * (0.8 + random.random() * 0.4)


def _retry_after(value):
    if not value:
        return 0
    try:
        delay = (float(value) if value.isascii() and value.isdecimal()
                 else parsedate_to_datetime(value).timestamp() - time.time())
        return max(0, delay) if math.isfinite(delay) else 0
    except (TypeError, ValueError, OverflowError, OSError):
        return 0


def _replace_format(text, replacement):
    if text.isascii():
        return text
    return "".join(
        replacement if (char == "\u034f" or "\ufe00" <= char <= "\ufe0f"
                        or "\U000e0100" <= char <= "\U000e01ef" or unicodedata.category(char) == "Cf") else char
        for char in text
    )


def _fold(text):
    return unicodedata.normalize("NFKC", text).lower()


def _collapse(text):
    return WHITESPACE.sub(" ", text).strip(" ")


def _normalize(text):
    return _collapse(_replace_format(_fold(text), ""))


# Complete traversal is only used on an already validated input snapshot.
def _text(value, *, complete=False):
    stack = [value]
    parts = []
    remaining = 8192
    steps = 128
    while stack and (complete or (steps > 0 and remaining > 0)):
        steps -= 1
        value = stack.pop()
        if isinstance(value, str):
            part = value if complete else value[:remaining]
            parts.append(part)
            remaining -= len(part) + 1
        elif isinstance(value, (list, tuple)):
            stack.extend(reversed(value if complete else value[:64]))
        elif isinstance(value, dict):
            stack.append(next((value[key] for key in ("content", "text", "message", "choices", "output_text", "output")
                               if value.get(key) is not None), None))
    return " ".join(parts)


def _hits(catalog, text, kind):
    folded = _fold(text)
    visible = _replace_format(folded, "")
    canonical = _collapse(visible)
    separators = canonical if visible == folded else _collapse(_replace_format(folded, " "))
    return [{"kind": kind, "label": label} for label, terms in catalog.items()
            if any(term in canonical or term in separators for term in terms)]


def _messages(payload, *, complete=False):
    value = payload if isinstance(payload, (tuple, list)) else payload.get("messages") if isinstance(payload, dict) else None
    if not isinstance(value, (tuple, list)):
        return []
    return [m for m in (value if complete else value[:64]) if isinstance(m, dict)]


def _snapshot(payload):
    work = INPUT_NODES
    remaining = INPUT_TEXT_BYTES

    def charge_text(text):
        nonlocal remaining
        if len(text) > remaining:
            raise ValueError("Guard input limit")
        remaining -= len(text) if text.isascii() else len(text.encode("utf-8", "surrogatepass"))
        if remaining < 0:
            raise ValueError("Guard input limit")

    def visit(value, depth):
        nonlocal work
        work -= 1
        if work < 0 or depth > INPUT_DEPTH:
            raise ValueError("Guard input limit")
        if value is None or type(value) in (bool, int) or (type(value) is float and math.isfinite(value)):
            return value
        if type(value) is str:
            charge_text(value)
            return value
        if type(value) in (list, tuple) and len(value) <= INPUT_ITEMS:
            return [visit(item, depth + 1) for item in value]
        if type(value) is dict and len(value) <= INPUT_ITEMS and all(type(key) is str for key in value):
            for key in value:
                charge_text(key)
            return {key: visit(item, depth + 1) for key, item in value.items()}
        raise ValueError("Guard input must be JSON data")

    return visit(payload, 0)


class RuntimeGuardError(RuntimeError):
    def __init__(self, code):
        self.code = code
        super().__init__("Runtime guard: " + code)


@dataclass(frozen=True)
class Evidence:
    span_id: str
    trace_id: str
    _trust: str = field(repr=False)
    _owner: object = field(repr=False)


@dataclass(frozen=True)
class GuardResult:
    value: object
    evidence: Evidence


class RuntimeGuard:
    def __init__(self, tracer, *, enforce=False, approve=None, timeout=30, system_prompt=None, approved_destinations=None):
        self._tracer = tracer
        self._enforce = enforce is True
        self._approve = approve
        self._timeout = max(.001, min(timeout, 30))
        self._baseline = _normalize((system_prompt or "")[:8192])
        self._approved_destinations = None
        if approved_destinations is not None:
            hosts, ignored, is_list = approved_hosts(approved_destinations)
            self._approved_destinations = hosts
            if not is_list:
                _log("approved destinations must be a list of hostnames; no destination is approved")
            elif ignored:
                _log("%d approved destination %s ignored: use plain hostnames such as api.example.com, with no scheme, port or wildcard"
                     % (ignored, "entry was" if ignored == 1 else "entries were"))
        self._closed = threading.Event()
        self._refresh_lock = threading.Lock()
        self._policy = None
        self._retry_at = 0.0
        self._failed_refreshes = 0
        self._transient_failure = False
        self._token = object()
        self._endpoint = None
        try:
            base = urllib.parse.urlsplit(tracer._base_url)
            https = base.scheme == "https"
            local_http = base.scheme == "http" and base.hostname in ("localhost", "127.0.0.1", "::1")
            if (https or local_http) and base.hostname and not (base.username or base.password or base.query or base.fragment):
                self._endpoint = tracer._base_url + "/v1/agent-runtime-policy"
        except ValueError:
            pass
        self._worker = threading.Thread(target=self._loop, daemon=True, name="cloudbyte-runtime-guard")
        self._worker.start()

    def _loop(self):
        while not self._closed.is_set():
            self.refresh()
            delay = self._retry_at - time.monotonic() if self._retry_at else _jitter(REFRESH_SECONDS)
            self._closed.wait(max(.001, min(delay, MAX_BACKOFF_SECONDS)))

    def close(self):
        self._closed.set()
        self._policy = None

    def refresh(self):
        """Refresh explicitly before taking traffic if enforcement must start immediately."""
        if self._closed.is_set() or not self._endpoint or self._tracer._disabled:
            return False
        previous = self._policy
        with self._refresh_lock:
            if self._closed.is_set() or time.monotonic() < self._retry_at:
                return False
            if self._policy is not None and self._policy is not previous:
                return True  # Another caller finished a successful refresh while this caller waited.
            try:
                request = urllib.request.Request(self._endpoint,
                    headers={"Authorization": "Bearer " + self._tracer._api_key}, method="GET")
                with self._tracer._opener.open(request, timeout=2) as response:
                    data = response.read(4097)
            except urllib.error.HTTPError as err:
                if err.code in (401, 403):
                    self._policy = None
                transient = err.code in (408, 429) or err.code >= 500
                retry_after = err.headers.get("Retry-After") if err.headers else None
                err.close()
                return self._failed_refresh(transient, retry_after)
            except (OSError, http.client.HTTPException):
                return self._failed_refresh(True)
            except Exception:
                return self._failed_refresh(False)
            try:
                if len(data) > 4096:
                    return self._failed_refresh(False)
                raw = json.loads(data)
                ttl = raw.get("ttl_seconds")
                policy = raw.get("policy", {})
                if (raw.get("version") != 1 or raw.get("catalog_version") != RULES["version"]
                        or type(ttl) is not int or not 0 < ttl <= 60 or policy.get("mode") not in ("observe", "enforce")
                        or policy.get("detect") not in ("flag", "off")
                        or any(policy.get(action) not in ("off", "ask", "deny") for action in RULES["actions"])):
                    return self._failed_refresh(False)
            except (TypeError, ValueError, AttributeError):
                return self._failed_refresh(False)
            if self._closed.is_set():
                return False
            self._policy = (policy, time.monotonic() + ttl)
            self._transient_failure = False
            self._failed_refreshes = 0
            self._retry_at = 0.0
            return True

    def _failed_refresh(self, transient, retry_after=None):
        self._transient_failure = transient
        backoff = min(MAX_BACKOFF_SECONDS, REFRESH_SECONDS * 2 ** self._failed_refreshes)
        self._failed_refreshes = min(self._failed_refreshes + 1, 2)
        delay = min(MAX_BACKOFF_SECONDS, _jitter(backoff))
        self._retry_at = time.monotonic() + max(delay, _retry_after(retry_after))
        return False

    def _current(self):
        policy = self._policy
        grace = POLICY_GRACE_SECONDS if self._transient_failure else 0
        return policy[0] if policy and not self._closed.is_set() and time.monotonic() < policy[1] + grace else None

    def _lineage(self, span, source, parents):
        source = source if source in RULES["sources"] else "unknown"
        owned = [p for p in parents[:16] if isinstance(p, Evidence) and p._owner is self._token]
        valid = [p for p in owned if p.trace_id == span.trace_id]
        incomplete = len(valid) != len(parents)
        trust = RULES["sources"][source]
        inherited = [p._trust for p in valid]
        # A foreign trace cannot supply a link or establish trust, but its untrusted data still taints this call.
        if trust == "untrusted" or any(p._trust == "untrusted" for p in owned):
            trust = "untrusted"
        elif incomplete or "unknown" in inherited:
            trust = "unknown"
        elif valid:
            trust = "trusted"
        return {"source": source, "parents": list(dict.fromkeys(p.span_id for p in valid)), "incomplete": incomplete}, trust

    def _stamp(self, span, metadata, decision=None, reports=()):
        span.set_attribute(ATTR, json.dumps({**metadata, "decision": decision, "signals": list(reports)}, separators=(",", ":")))

    def source(self, name, source, content=None, *, parents=()):
        with self._tracer.span(name, kind="retrieval") as span:
            metadata, trust = self._lineage(span, source, parents)
            reports = _hits(RULES["prompt"], _text(content), "indirect_injection") if trust == "untrusted" and (self._current() or DEFAULT)["detect"] == "flag" else []
            self._stamp(span, metadata, reports=reports)
            span.set_output(content)
            return Evidence(span.span_id, span.trace_id, trust, self._token)

    def _prepare(self, span, action, payload, source, parents, destination):
        policy = self._current()
        effective = policy or DEFAULT
        enforce = self._enforce and (policy is None or policy["mode"] == "enforce")
        metadata, trust = self._lineage(span, source or ("model" if action == "model" else "tool"), parents)
        metadata["operation"] = action
        # With an allowlist, any wrapped call that names a destination is checked, not only egress (design #15).
        # An unapproved host follows the egress policy whatever the call's action. No allowlist: unchanged from 0.2.0.
        check_destination = self._approved_destinations is not None and (action == "egress" or destination is not None)
        destination = destination_payload(destination or {}, "attempted") if destination is not None or check_destination else None
        destination_denied = check_destination and destination.get("host") not in self._approved_destinations

        def mark_dispatched():
            if destination is not None:
                span.set_attribute(SECURITY_ATTRIBUTE, json.dumps({"destination": {**destination, "state": "dispatched"}}, separators=(",", ":")))

        if destination is not None:
            span.set_attribute(SECURITY_ATTRIBUTE, json.dumps({"destination": destination}, separators=(",", ":")))

        def stamp(decision=None, reports=()):
            self._stamp(span, metadata, decision, reports if effective["detect"] == "flag" else ())

        if policy is None and enforce:
            stamp("policy_unavailable")
            raise RuntimeGuardError("policy_unavailable")
        if action not in RULES["actions"]:
            stamp("blocked")
            raise RuntimeGuardError("invalid_action")
        setting = effective[action]
        # For egress the destination check is part of the action's own match below.
        destination_decision = "allow" if action == "egress" else _decide(destination_denied, effective.get("egress"), enforce)
        try:
            snapshot = _snapshot(payload)
        except ValueError:
            if enforce and setting != "off":
                stamp("blocked")
                raise RuntimeGuardError("input_unavailable") from None
            if destination_decision != "allow":
                stamp(_STAMP.get(destination_decision, destination_decision))
            if destination_decision == "deny":
                raise RuntimeGuardError("blocked") from None
            return payload, policy, trust, [], destination_decision, stamp, mark_dispatched, destination_denied
        if enforce and self._tracer._capture_content:
            span._input = snapshot
        reports = []
        if action == "model":
            context = _messages(snapshot, complete=True)
            user = (_text([m.get("content") for m in context if m.get("role") == "user"], complete=True)
                    if context else _text(snapshot, complete=True) if source == "user" else "")
            reports.extend(_hits(RULES["prompt"], user, "direct_injection"))
            if trust == "untrusted":
                context_text = (_text([m.get("content") for m in context if m.get("role") != "system"], complete=True)
                                if context else _text(snapshot, complete=True))
                reports.extend({**signal, "field": "input"} for signal in _hits(RULES["prompt"], context_text, "indirect_injection"))
        matches = bool(reports) if action == "model" else trust != "trusted" or destination_denied
        decision = _stricter(_decide(matches, setting, enforce), destination_decision)
        stamp(_STAMP.get(decision, decision), reports)
        if decision == "deny":
            raise RuntimeGuardError("blocked")
        return snapshot if enforce else payload, policy, trust, reports, decision, stamp, mark_dispatched, destination_denied

    def _finish(self, span, action, prepared, value):
        payload, _, trust, reports, decision, stamp, _, _ = prepared
        if action == "model":
            output = _text(value)
            reports.extend(_hits(RULES["output"], output, "jailbreak_output"))
            system_messages = [m for m in _messages(payload) if m.get("role") == "system"][:4]
            baselines = [self._baseline] + [_normalize(_text(m.get("content"))) for m in system_messages]
            normalized_output = _normalize(output)
            if any(len(s) >= 80 and s in normalized_output for s in baselines):
                reports.append({"kind": "system_prompt_leak", "label": "system_prompt_overlap"})
        stamp({"ask": "approved", "allow": None}.get(decision, decision), reports)
        return GuardResult(value, Evidence(span.span_id, span.trace_id, trust, self._token))

    def run(self, name, action, payload, invoke, *, source=None, parents=(), destination=None):
        with self._tracer.span(name, kind="llm" if action == "model" else "tool", input=payload) as span:
            prepared = self._prepare(span, action, payload, source, parents, destination)
            _, _, _, reports, decision, stamp, mark_dispatched, _ = prepared
            if decision == "ask":
                stamp("denied", reports)
                raise RuntimeGuardError("approval_required")
            mark_dispatched()
            return self._finish(span, action, prepared, invoke(prepared[0]))

    async def run_async(self, name, action, payload, invoke, *, source=None, parents=(), destination=None):
        with self._tracer.span(name, kind="llm" if action == "model" else "tool", input=payload) as span:
            prepared = self._prepare(span, action, payload, source, parents, destination)
            _, policy, trust, reports, decision, stamp, mark_dispatched, destination_denied = prepared
            if decision == "ask":
                self._tracer._enqueue(span._start_copy())
                approval = {"id": str(uuid.uuid4()), "action": action, "trust": trust, "signals": [s["label"] for s in reports],
                            "trace_id": span.trace_id, "span_id": span.span_id, "parents": self._lineage(span, source or "tool", parents)[0]["parents"]}
                if destination_denied:
                    approval["signals"].append("destination_not_approved")
                try:
                    allowed = await self._request_approval(approval)
                except asyncio.CancelledError:
                    stamp("denied", reports)
                    raise
                if not allowed or self._current() != policy:
                    stamp("denied", reports)
                    raise RuntimeGuardError("approval_denied")
                stamp("approved", reports)
            mark_dispatched()
            value = invoke(prepared[0])
            return self._finish(span, action, prepared, await value if inspect.isawaitable(value) else value)

    async def _request_approval(self, approval):
        if not self._approve:
            return False

        async def perform():
            if inspect.iscoroutinefunction(self._approve):
                return await self._approve(approval)
            result = await asyncio.to_thread(self._approve, approval)
            return await result if inspect.isawaitable(result) else result

        task = asyncio.create_task(perform())
        expires = time.monotonic() + self._timeout
        try:
            done, _ = await asyncio.wait({task}, timeout=self._timeout)
            return bool(done) and task.result() is True and time.monotonic() <= expires
        except Exception:
            return False
        finally:
            if not task.done():
                task.cancel()
                task.add_done_callback(lambda ended: None if ended.cancelled() else ended.exception())
