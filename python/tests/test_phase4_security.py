import json
from pathlib import Path
import time

import pytest

from cloudbyte_tracer import RuntimeGuard, RuntimeGuardError, Tracer, security_run_attributes
from cloudbyte_tracer.guard import DEFAULT

FIXTURE = json.loads((Path(__file__).resolve().parents[2] / "contract" / "phase4-security-cases.json").read_text(encoding="utf-8"))
ATTR = "cloudbyte.security.v1"


def test_phase4_shared_hmac_metadata():
    value = FIXTURE["value"]
    attributes = security_run_attributes(secret=FIXTURE["secret"], end_user_id=value, session_id=value,
                                         system_prompt=value, model="demo-model", tools=["b", "a", "b"])
    row = json.loads(attributes[ATTR])
    assert row["end_user"] == FIXTURE["end_user"]
    assert row["session"] == FIXTURE["session"]
    assert row["config"] == {"model": "demo-model", "tools": ["a", "b"], "system_prompt": FIXTURE["system_prompt"]}
    assert value not in attributes[ATTR]


def test_phase4_shared_destination_dispatch():
    tracer = Tracer(api_key="", capture_content=False)
    guard = RuntimeGuard(tracer, enforce=True, approved_destinations=["example.com"])
    guard._policy = ({**DEFAULT, "mode": "enforce", "egress": "deny"}, time.monotonic() + 30)
    sent = []
    tracer._enqueue = lambda span: sent.append(span["attributes"][ATTR]) if ATTR in span.get("attributes", {}) else None
    try:
        for entry in FIXTURE["destinations"]:
            before = len(sent)
            with tracer.span("demo", kind="agent"):
                source = guard.source("trusted fixture", "local")
                calls = []

                def invoke():
                    target = {"url": entry["url"]} if "url" in entry else None
                    return guard.run("fixture", entry["action"], {}, calls.append, parents=[source], destination=target)

                if entry["decision"] == "allow":
                    invoke()
                else:
                    with pytest.raises(RuntimeGuardError, match="blocked"):
                        invoke()
                assert len(calls) == (1 if entry["decision"] == "allow" else 0)
            if "url" not in entry:
                assert len(sent) == before, f"{entry['action']} without a destination records none"
                continue
            destination = json.loads(sent[-1])["destination"]
            assert destination.get("host") == entry.get("host")
            assert destination["state"] == ("dispatched" if entry["decision"] == "allow" else "attempted")
            assert "/" not in sent[-1]
    finally:
        guard.close()
        tracer.shutdown()


def test_phase4_exports_the_security_helpers():
    import cloudbyte_tracer

    assert {"security_run_attributes", "security_tool_attributes"} <= set(cloudbyte_tracer.__all__)


def test_phase4_shared_allowlist_parsing_never_raises_and_warns(capsys):
    tracer = Tracer(api_key="", capture_content=False)
    try:
        for entry in FIXTURE["allowlists"]:
            capsys.readouterr()
            guard = RuntimeGuard(tracer, approved_destinations=entry["input"])
            try:
                assert sorted(guard._approved_destinations) == entry["hosts"], entry["name"]
                assert ("approved destination" in capsys.readouterr().err) == entry["warns"], entry["name"]
            finally:
                guard.close()
    finally:
        tracer.shutdown()


def test_phase4_fingerprints_skip_a_short_secret_and_hash_lone_surrogates_as_replacement(capsys):
    cases = FIXTURE["fingerprint_errors"]
    capsys.readouterr()
    row = json.loads(security_run_attributes(secret=cases["short_secret"], end_user_id=FIXTURE["value"], session_id=FIXTURE["value"],
                                             system_prompt=FIXTURE["value"], model="demo-model")[ATTR])
    assert "end_user" not in row and "session" not in row and "system_prompt" not in row["config"]
    assert row["config"]["model"] == "demo-model"
    assert "secret of at least 32 bytes" in capsys.readouterr().err
    surrogate = json.loads(security_run_attributes(secret=FIXTURE["secret"], end_user_id=cases["lone_surrogate_value"])[ATTR])
    assert surrogate["end_user"] == cases["lone_surrogate_end_user"]
