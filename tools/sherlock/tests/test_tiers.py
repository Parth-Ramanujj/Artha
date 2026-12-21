"""Offline tests for the two-tier (priority / secondary) site selection."""

import csv
import json
import re
import sys
from pathlib import Path

import pandas as pd
import pytest

from sherlock_project import sherlock as sherlock_module
from sherlock_project import tiers
from sherlock_project.notify import QueryNotify
from sherlock_project.result import QueryResult, QueryStatus
from test_engine_offline import FakeSite

TIER1 = [
    "Instagram",
    "Facebook",
    "WhatsApp",
    "Telegram",
    "LinkedIn",
    "YouTube",
    "Twitter",
]
PROBED = [key for key in TIER1 if key != "WhatsApp"]


def site_entry(name):
    return {
        "url": f"https://{name.lower()}.example/{{}}",
        "urlMain": f"https://{name.lower()}.example",
        "errorType": "status_code",
        "username_claimed": "x",
    }


def fake_engine(calls, status=QueryStatus.CLAIMED):
    """Stand-in for sherlock(): records the sites of each call, answers `status` for each."""

    def engine(username, site_data, query_notify, **kwargs):
        calls.append(list(site_data))
        results = {}
        for key in site_data:
            url = f"https://{key.lower()}.example/{username}"
            result = QueryResult(username, key, url, status)
            query_notify.update(result)
            results[key] = {
                "url_main": "",
                "url_user": url,
                "http_status": 200,
                "response_text": b"",
                "status": result,
            }
        return results

    return engine


@pytest.fixture(autouse=True)
def no_delay(monkeypatch):
    monkeypatch.setattr(tiers.time, "sleep", lambda seconds: None)


@pytest.fixture()
def manifest():
    return {key: site_entry(key) for key in PROBED + ["GitHub", "GitLab"]}


# --- config -------------------------------------------------------------------


def test_priority_config_has_the_seven_platforms_in_fixed_order():
    platforms, delay = tiers.load_priority()
    assert [p["key"] for p in platforms] == TIER1
    assert [p["display"] for p in platforms][-1] == "X (Twitter)"
    assert delay > 0


def test_every_probed_tier1_site_is_in_the_bundled_manifest(sites_info):
    assert [key for key in PROBED if key not in sites_info] == []


def test_prepare_fills_missing_tier1_sites_from_the_bundled_manifest():
    site_data = {"Instagram": site_entry("Instagram"), "GitHub": site_entry("GitHub")}
    assert tiers.prepare(site_data) is True
    assert site_data["Facebook"]["url"] == "https://www.facebook.com/{}"
    assert "WhatsApp" not in site_data


def test_manifest_without_tier1_sites_does_not_use_tiers():
    site_data = {"GitHub": site_entry("GitHub")}
    assert tiers.prepare(site_data) is False
    assert list(site_data) == ["GitHub"]


# --- run() ----------------------------------------------------------------------


def test_default_runs_tier1_only_one_site_per_request_in_order(manifest, capsys):
    calls = []
    results = tiers.run("alice", manifest, QueryNotify(), fake_engine(calls))
    assert calls == [[key] for key in PROBED]
    assert list(results) == TIER1
    assert {r["tier"] for r in results.values()} == {1}
    out = capsys.readouterr().out
    assert "PRIORITY" in out and "SECONDARY" not in out
    assert (
        out.index("Instagram")
        < out.index("Facebook")
        < out.index("WhatsApp")
        < out.index("X (Twitter)")
    )


def test_all_runs_tier1_then_tier2(manifest, capsys):
    calls = []
    results = tiers.run("alice", manifest, QueryNotify(), fake_engine(calls), "all")
    assert calls[-1] == ["GitHub", "GitLab"]
    assert list(results) == TIER1 + ["GitHub", "GitLab"]
    assert [r["tier"] for r in results.values()] == [1] * 7 + [2, 2]
    out = capsys.readouterr().out
    assert out.index("PRIORITY") < out.index("SECONDARY")


def test_secondary_only_skips_tier1(manifest, capsys):
    calls = []
    results = tiers.run(
        "alice", manifest, QueryNotify(), fake_engine(calls), "secondary"
    )
    assert calls == [["GitHub", "GitLab"]]
    assert list(results) == ["GitHub", "GitLab"]
    assert "PRIORITY" not in capsys.readouterr().out


def test_tier1_rows_are_printed_whatever_their_status(manifest, capsys):
    tiers.run("alice", manifest, QueryNotify(), fake_engine([], QueryStatus.AVAILABLE))
    out = re.sub(r"\x1b\[[0-9;]*m", "", capsys.readouterr().out)
    for rank, display in enumerate(
        [
            "Instagram",
            "Facebook",
            "WhatsApp",
            "Telegram",
            "LinkedIn",
            "YouTube",
            "X (Twitter)",
        ],
        1,
    ):
        assert f"[{rank}] {display}" in out
    assert out.count("Not Found!") == 6


def test_whatsapp_is_a_fixed_manual_row_without_any_request(manifest, capsys):
    calls = []
    results = tiers.run("alice", manifest, QueryNotify(), fake_engine(calls))
    assert ["WhatsApp"] not in calls
    row = results["WhatsApp"]["status"]
    assert row.status is QueryStatus.MANUAL
    assert str(row.status) == "Manual"
    assert (
        row.context == "WhatsApp is phone-number based; cannot be checked by username"
    )
    assert "cannot be checked by username" in capsys.readouterr().out


def test_tier1_site_missing_from_manifest_still_gets_a_row(capsys):
    results = tiers.run(
        "alice", {"Instagram": site_entry("Instagram")}, QueryNotify(), fake_engine([])
    )
    assert list(results) == TIER1
    assert results["Facebook"]["status"].status is QueryStatus.UNKNOWN


def test_delay_between_tier1_requests(manifest, monkeypatch):
    sleeps = []
    monkeypatch.setattr(tiers.time, "sleep", sleeps.append)
    tiers.run("alice", manifest, QueryNotify(), fake_engine([]))
    assert len(sleeps) == len(PROBED) - 1
    assert all(s > 0 for s in sleeps)


# --- guard: never CLAIMED/AVAILABLE on a block page ---------------------------


def platform(key):
    return next(p for p in tiers.load_priority()[0] if p["key"] == key)


def site_result(status, code=200, body=b"", url="https://x.example/alice"):
    return {
        "url_user": url,
        "http_status": code,
        "response_text": body,
        "status": QueryResult("alice", "X", url, status),
    }


@pytest.mark.parametrize("status", [QueryStatus.CLAIMED, QueryStatus.AVAILABLE])
@pytest.mark.parametrize(
    "key,code,body",
    [
        ("Instagram", 429, b""),
        ("YouTube", 503, b""),
        ("LinkedIn", 999, b""),
        ("Instagram", 200, "<title>Login • Instagram</title>".encode()),
        ("Facebook", 200, b'<form id="login_form">'),
        ("Facebook", 400, b"<title>Error</title>"),
        ("Twitter", 200, b"<title>429 Too Many Requests</title>"),
    ],
)
def test_guard_turns_block_pages_into_unknown(status, key, code, body):
    site = site_result(status, code, body)
    tiers.guard(platform(key), site)
    assert site["status"].status is QueryStatus.UNKNOWN
    assert "manual check needed: https://x.example/alice" in site["status"].context


def test_guard_keeps_a_normal_verdict():
    site = site_result(QueryStatus.CLAIMED, 200, b"<title>Mark Zuckerberg</title>")
    tiers.guard(platform("Facebook"), site)
    assert site["status"].status is QueryStatus.CLAIMED


def test_unreachable_nitter_is_unknown_with_a_clear_message():
    site = site_result(QueryStatus.UNKNOWN, "?")
    site["status"].context = "Error Connecting"
    tiers.guard(platform("Twitter"), site)
    assert site["status"].status is QueryStatus.UNKNOWN
    assert (
        "Nitter" in site["status"].context
        and "Error Connecting" in site["status"].context
    )


@pytest.fixture()
def fake_site():
    site = FakeSite()
    yield site
    site.close()


def test_nitter_rate_limit_page_is_not_available(fake_site, sites_info):
    """The upstream Twitter entry lists the 429 page title as a "not found" message."""
    twitter = dict(
        sites_info["Twitter"], urlProbe=fake_site.base + "/{}", regexCheck="^[a-z]+$"
    )
    fake_site.route(
        "/alice", 429, body="<html><title>429 Too Many Requests</title></html>"
    )
    engine_only = sherlock_module.sherlock(
        "alice", {"Twitter": dict(twitter)}, QueryNotify(), timeout=5
    )
    assert (
        engine_only["Twitter"]["status"].status is QueryStatus.AVAILABLE
    )  # the upstream bug this guards against

    results = tiers.run(
        "alice",
        {"Twitter": twitter},
        QueryNotify(),
        sherlock_module.sherlock,
        timeout=5,
    )
    assert results["Twitter"]["status"].status is QueryStatus.UNKNOWN


# --- CLI ------------------------------------------------------------------------


@pytest.fixture()
def cli(monkeypatch, tmp_path):
    """Run main() offline on the bundled manifest; returns the sites of each engine call."""
    monkeypatch.chdir(tmp_path)
    calls = []

    class Release:
        text = json.dumps({"tag_name": f"v{sherlock_module.__version__}"})

    monkeypatch.setattr(sherlock_module.requests, "get", lambda *a, **k: Release())
    monkeypatch.setattr(sherlock_module, "sherlock", fake_engine(calls))
    monkeypatch.setattr(sherlock_module.signal, "signal", lambda *a: None)

    def run(*argv):
        calls.clear()
        monkeypatch.setattr(sys, "argv", ["sherlock", "--local", "--no-color", *argv])
        sherlock_module.main()
        return calls

    return run


def test_cli_default_is_tier1_only(cli):
    assert cli("alice") == [[key] for key in PROBED]


def test_cli_all(cli):
    calls = cli("--all", "alice")
    assert calls[: len(PROBED)] == [[key] for key in PROBED]
    assert len(calls) == len(PROBED) + 1 and "GitHub" in calls[-1]
    assert not set(calls[-1]) & set(TIER1)


def test_cli_secondary_only(cli):
    calls = cli("--secondary-only", "alice")
    assert len(calls) == 1 and "GitHub" in calls[0]
    assert not set(calls[0]) & set(TIER1)


def test_cli_site_overrides_tiers(cli, capsys):
    assert cli("--site", "GitHub", "--site", "Instagram", "alice") == [
        ["GitHub", "Instagram"]
    ]
    assert "PRIORITY" not in capsys.readouterr().out


def test_cli_all_and_secondary_only_are_exclusive(cli):
    with pytest.raises(SystemExit):
        cli("--all", "--secondary-only", "alice")


def test_csv_has_tier_column_with_tier1_rows_first(cli):
    cli("--all", "--csv", "alice")
    with open("alice.csv", newline="", encoding="utf-8") as report:
        rows = list(csv.DictReader(report))
    assert [r["name"] for r in rows[:7]] == TIER1
    assert [r["tier"] for r in rows[:7]] == ["1"] * 7
    assert {r["tier"] for r in rows[7:]} == {"2"}
    assert rows[2]["exists"] == "Manual"
    assert rows[2]["note"] == "WhatsApp is phone-number based; cannot be checked by username"


def test_xlsx_has_tier_column(cli):
    cli("--xlsx", "alice")
    report = pd.read_excel("alice.xlsx")
    assert list(report["name"]) == TIER1
    assert list(report["tier"]) == [1] * 7


def test_tier1_rows_are_reported_even_when_not_claimed(cli, monkeypatch):
    monkeypatch.setattr(
        sherlock_module, "sherlock", fake_engine([], QueryStatus.AVAILABLE)
    )
    cli("--csv", "alice")
    with open("alice.csv", newline="", encoding="utf-8") as report:
        rows = list(csv.DictReader(report))
    assert [r["name"] for r in rows] == TIER1
    assert [r["exists"] for r in rows] == ["Available", "Available", "Manual"] + [
        "Available"
    ] * 4


def test_txt_has_tier_column(cli):
    cli("--txt", "alice")
    lines = Path("alice.txt").read_text(encoding="utf-8").splitlines()
    assert lines[0] == "1\tInstagram\tClaimed\thttps://instagram.example/alice"
    assert lines[2].startswith("1\tWhatsApp\tManual (WhatsApp is phone-number based")
    assert lines[-1] == "Total Websites Username Detected On : 6"


def test_site_override_still_guards_tier1_results():
    url = "https://www.instagram.com/alice/"
    results = {
        "GitHub": {"url_user": "g", "http_status": 429, "response_text": b"", "status": QueryResult("alice", "GitHub", "g", QueryStatus.CLAIMED)},
        "Instagram": {"url_user": url, "http_status": 429, "response_text": b"", "status": QueryResult("alice", "Instagram", url, QueryStatus.CLAIMED)},
    }
    tagged = tiers.tag(results)
    assert list(tagged) == ["Instagram", "GitHub"]
    assert tagged["Instagram"]["status"].status is QueryStatus.UNKNOWN
    assert tagged["GitHub"]["status"].status is QueryStatus.CLAIMED  # Tier 2 detection is unchanged
