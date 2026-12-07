"""The stderr lines that tell a user what went wrong: misconfiguration, auto-capture ownership, redirects, rejections."""
import contextlib, io
import pytest
from cloudbyte_tracer import Tracer
from test_preview import FakeServer

KEY = "cbagt_" + "T" * 32


@pytest.fixture
def server():
    server = FakeServer()
    yield server
    server.stop()


def make(server, err, **options):
    settings = dict(flush_interval=30, retry_delays=(0, 0))
    settings.update(options)
    with contextlib.redirect_stderr(err):
        return Tracer(KEY, server.url, **settings)


def test_unknown_option_is_named_with_a_suggestion(server):
    err = io.StringIO()
    t = make(server, err, flush_intervall=2)
    try:
        assert t._disabled
        out = err.getvalue()
        assert "tracing disabled: unknown option 'flush_intervall' (did you mean 'flush_interval'?)" in out
        assert "missing key" not in out
        with t.span("ignored"):
            pass
        t.flush()
        assert server.requests == []
    finally:
        t.shutdown()


def test_several_unknown_options_are_all_named(server):
    err = io.StringIO()
    t = make(server, err, flush_intervall=2, zzz=1)
    try:
        assert "unknown options 'flush_intervall' (did you mean 'flush_interval'?), 'zzz'" in err.getvalue()
    finally:
        t.shutdown()


def test_invalid_option_value_is_named(server):
    err = io.StringIO()
    t = make(server, err, flush_interval="soon")
    try:
        assert t._disabled
        assert "tracing disabled: invalid configuration: flush_interval must be a number" in err.getvalue()
    finally:
        t.shutdown()


def test_invalid_base_url_is_named_without_echoing_it():
    err = io.StringIO()
    with contextlib.redirect_stderr(err):
        t = Tracer(KEY, "user:hunter2@example.com")
    try:
        assert t._disabled
        assert "invalid configuration: base_url must be an http:// or https:// URL" in err.getvalue()
        assert "hunter2" not in err.getvalue()
    finally:
        t.shutdown()


def test_second_auto_capture_tracer_says_it_is_already_owned(server):
    pytest.importorskip("openinference.instrumentation.openai")
    err = io.StringIO()
    first = make(server, err, auto_capture=["openai"])
    second = make(server, err, auto_capture=["openai"])
    try:
        assert first._bridge is not None and second._bridge is None
        out = err.getvalue()
        assert ("auto-capture unavailable: another tracer in this process already owns it; "
                "this tracer traces manually only") in out
        assert "check optional dependencies" not in out
    finally:
        second.shutdown()
        first.shutdown()


def test_redirect_is_refused_once_with_a_hint(server):
    server.script = [(301, {}, {"Location": server.url + "/elsewhere"})]
    err = io.StringIO()
    t = make(server, err)
    with contextlib.redirect_stderr(err):
        with t.span("root"):
            pass
        t.flush()
        t.shutdown()
    assert len(server.requests) == 1
    assert ("server refused 2 span(s) (HTTP 301, not retried): "  # the root's start and end copies
            "redirects are not followed; set the base URL to the final address") in err.getvalue()


def test_rejections_are_summarised_once_per_batch_without_debug(server):
    server.reply = {"accepted": 1, "rejected": [{"index": 0, "error": "name must be 1 to 200 characters"},
                                                {"index": 2, "error": "ended_at is before started_at"}]}
    err = io.StringIO()
    t = make(server, err)
    with contextlib.redirect_stderr(err):
        with t.span("root"):
            with t.span("child"):
                pass
        t.flush()
        t.shutdown()
    lines = [line for line in err.getvalue().splitlines() if "server rejected" in line]
    assert lines == ["cloudbyte_tracer: server rejected 2 of 3 span(s) in a batch "
                     "(first: name must be 1 to 200 characters); turn on debug to list each"]


def test_rejections_are_listed_with_debug(server):
    server.reply = {"accepted": 0, "rejected": [{"index": 0, "error": "name must be 1 to 200 characters"}]}
    err = io.StringIO()
    t = make(server, err, debug=True)
    with contextlib.redirect_stderr(err):
        with t.span("root"):
            pass
        t.flush()
        t.shutdown()
    lines = [line for line in err.getvalue().splitlines() if "server rejected" in line]
    assert lines == [
        "cloudbyte_tracer: server rejected 1 of 2 span(s) in a batch (first: name must be 1 to 200 characters)",
        "cloudbyte_tracer: server rejected span at batch index 0: name must be 1 to 200 characters",
    ]


def test_no_rejection_line_when_everything_is_accepted(server):
    err = io.StringIO()
    t = make(server, err)
    with contextlib.redirect_stderr(err):
        with t.span("root"):
            pass
        t.flush()
        t.shutdown()
    assert err.getvalue() == ""
