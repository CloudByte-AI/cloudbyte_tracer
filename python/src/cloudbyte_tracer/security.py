"""Opt-in security metadata for agent roots and tool or model calls."""

import hashlib
import hmac
from importlib.metadata import PackageNotFoundError, version
import json
import re

from .transport import _log

SECURITY_ATTRIBUTE = "cloudbyte.security.v1"
PACKAGES = ("openai", "anthropic", "langchain", "langchain-core", "langgraph", "google-genai", "boto3")
TOKEN = re.compile(r"[a-z0-9][a-z0-9_.:/-]{0,95}", re.ASCII | re.IGNORECASE)
VERSION = re.compile(r"[0-9][a-z0-9.!+_-]{0,48}", re.ASCII | re.IGNORECASE)


def dns_host(value):
    if not isinstance(value, str) or len(value) > 254:
        return None
    host = value.lower().removesuffix(".")
    if not re.search(r"\.[a-z][a-z0-9-]*$", host):
        return None
    return host if all(re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label) for label in host.split(".")) else None


def approved_hosts(value):
    """The allowlist as exact hostnames: (hosts, ignored, is_list). A string is one host. Entries that are not plain
    hostnames (a scheme, port, wildcard or IP) are counted as ignored; a value that is not a list approves nothing.
    Never raises."""
    if isinstance(value, str):
        entries = [value]
    elif isinstance(value, (bytes, bytearray, dict)):
        return set(), 0, False
    else:
        try:
            entries = list(value)
        except Exception:
            return set(), 0, False
    hosts = set()
    ignored = 0
    for entry in entries:
        host = dns_host(entry)
        if host:
            hosts.add(host)
        else:
            ignored += 1
    return hosts, ignored, True


def _utf8(value):
    # Lone surrogates become U+FFFD, as Node does when it encodes a string, so both SDKs hash the same bytes.
    return re.sub("[\ud800-\udfff]", "\ufffd", value).encode("utf-8")


_warned_secret = False


def destination_payload(destination, state):
    out = {"state": state}
    url = destination.get("url")
    if isinstance(url, str) and len(url) <= 8192:
        parsed = re.match(r"https?://([^/?#]+)", url, re.IGNORECASE | re.ASCII)
        if parsed and re.fullmatch(r"[!-~]+", parsed[1]) and "\\" not in parsed[1]:
            address = re.fullmatch(r"([a-z0-9.-]+)(?::([0-9]{1,5}))?", parsed[1].rsplit("@", 1)[-1], re.IGNORECASE | re.ASCII)
            host = dns_host(address[1]) if address and (not address[2] or int(address[2]) <= 65535) else None
            if host:
                out["host"] = host
    for key, pattern in (("provider", r"[a-z][a-z0-9_-]{0,31}"), ("region", r"[a-z][a-z0-9]{1,14}(?:-[a-z0-9]{1,12}){0,3}")):
        value = destination.get(key)
        if isinstance(value, str) and re.fullmatch(pattern, value):
            out[key] = value
    return out


def security_tool_attributes(*, destination=None, dispatched=True, denied=False):
    metadata = {}
    if destination is not None:
        metadata["destination"] = destination_payload(destination, "dispatched" if dispatched else "attempted")
    if denied is True:
        metadata["denied"] = True
    return {SECURITY_ATTRIBUTE: json.dumps(metadata, separators=(",", ":"))}


def _local_framework_versions():
    packages = []
    for name in PACKAGES:
        try:
            installed = version(name)
        except PackageNotFoundError:
            continue
        if VERSION.fullmatch(installed):
            packages.append({"ecosystem": "PyPI", "name": name, "version": installed})
    return packages


def security_run_attributes(*, secret=None, end_user_id=None, session_id=None, system_prompt=None, model=None, tools=None, frameworks=False):
    # A missing or short secret leaves the fingerprints out (with one warning per process); it never raises.
    def digest(kind, value):
        global _warned_secret
        if not isinstance(value, str) or len(_utf8(value)) > 262144:
            return None
        if not isinstance(secret, str) or len(_utf8(secret)) < 32:
            if not _warned_secret:
                _log("agent security fingerprints need a secret of at least 32 bytes; "
                     "end-user, session and system-prompt fingerprints were left out")
            _warned_secret = True
            return None
        return hmac.new(_utf8(secret), _utf8(f"cloudbyte-security:v1:{kind}\0{value}"), hashlib.sha256).hexdigest()

    config = {}
    if isinstance(model, str) and TOKEN.fullmatch(model):
        config["model"] = model
    if isinstance(tools, (list, tuple)) and len(tools) <= 64 and all(isinstance(tool, str) and TOKEN.fullmatch(tool) for tool in tools):
        config["tools"] = sorted(set(tools))
    prompt = digest("system_prompt", system_prompt)
    if prompt:
        config["system_prompt"] = prompt
    metadata = {"config": config}
    for key, value in (("end_user", end_user_id), ("session", session_id)):
        fingerprint = digest(key, value)
        if fingerprint:
            metadata[key] = fingerprint
    if frameworks:
        metadata["frameworks"] = _local_framework_versions()
    return {SECURITY_ATTRIBUTE: json.dumps(metadata, separators=(",", ":"))}
