"""Sherlock Tiers Module

Splits the site list into a fixed, ordered "priority" list (Tier 1, from
resources/priority.json) and everything else (Tier 2), runs them, and prints
the PRIORITY / SECONDARY sections.
"""

from __future__ import annotations

import json
import os
import time
import webbrowser

from colorama import Fore, Style

from sherlock_project.notify import QueryNotify
from sherlock_project.result import QueryResult, QueryStatus
from sherlock_project.sites import BUNDLED_MANIFEST_PATH, _load_manifest_file

PRIORITY_PATH = os.path.join(os.path.dirname(__file__), "resources", "priority.json")
MANUAL_NOTE = "manual check needed"


def load_priority(path=PRIORITY_PATH):
    """Return (platforms in fixed order, delay in seconds between Tier 1 requests)."""
    with open(path, encoding="utf-8") as file:
        config = json.load(file)
    return config["platforms"], float(config.get("delay_seconds", 0))


def manual_check(platform, username):
    """Fixed row for a platform that cannot be checked by username."""
    return QueryResult(
        username, platform["key"], "", QueryStatus.MANUAL, context=platform.get("note")
    )


# Checks for priority.json entries with a "check" field instead of a manifest
# entry. To add a real check later, map its name to fn(platform, username) -> QueryResult.
CHECKS = {"manual": manual_check}


def _probed(platforms):
    return [p for p in platforms if "check" not in p]


def prepare(site_data):
    """Return True if site_data uses tiers, filling missing Tier 1 sites in place.

    A manifest without any Tier 1 site (for example a custom --json file) is
    run exactly as before, without tiers. Tier 1 sites missing from an
    otherwise normal manifest (Facebook is not in the remote one) are taken
    from the manifest bundled with this release.
    """
    platforms, _ = load_priority()
    probed = _probed(platforms)
    if not any(p["key"] in site_data for p in probed):
        return False
    missing = [p["key"] for p in probed if p["key"] not in site_data]
    if missing:
        # shortcut: this also re-adds a site the upstream exclusion list removed; the guard below still applies.
        bundled = _load_manifest_file(BUNDLED_MANIFEST_PATH)
        for key in missing:
            if key in bundled:
                site_data[key] = bundled[key]
    return True


def _body_text(body):
    if isinstance(body, bytes):
        return body.decode("utf-8", "replace")
    return body or ""


def guard(platform, site):
    """Turn a Tier 1 verdict the response cannot support into UNKNOWN.

    A rate limit, server error, login wall or CAPTCHA page says nothing about
    the username, so it must never count as CLAIMED or AVAILABLE.
    """
    result = site["status"]
    code = site.get("http_status")
    if result.status not in (QueryStatus.CLAIMED, QueryStatus.AVAILABLE):
        if (
            result.status is QueryStatus.UNKNOWN
            and platform.get("downNote")
            and code == "?"
        ):
            result.context = f"{platform['downNote']} ({result.context})"
        return
    reason = None
    if isinstance(code, int) and (
        code == 429 or code >= 500 or code in platform.get("unreliableCode", [])
    ):
        reason = f"HTTP {code}"
    elif any(
        marker in _body_text(site.get("response_text"))
        for marker in platform.get("unreliableMsg", [])
    ):
        reason = "login wall, rate limit or CAPTCHA page"
    if reason:
        result.status = QueryStatus.UNKNOWN
        result.context = f"{reason}; {MANUAL_NOTE}: {site.get('url_user', '')}"


def _row(username, key, status, context=None):
    return {
        "url_main": "",
        "url_user": "",
        "http_status": "",
        "response_text": "",
        "status": QueryResult(username, key, "", status, context=context),
    }


def _print_header(title):
    print(Style.BRIGHT + Fore.GREEN + f"\n{title}")


def _print_row(rank, display, site, query_notify):
    result = site["status"]
    status = result.status
    if status is QueryStatus.CLAIMED:
        detail = site["url_user"]
        color = Fore.GREEN
        if hasattr(query_notify, "countResults"):
            query_notify.countResults()
        if getattr(query_notify, "browse", False):
            webbrowser.open(site["url_user"], 2)
    elif status is QueryStatus.AVAILABLE:
        detail, color = "Not Found!", Fore.YELLOW
    elif status is QueryStatus.ILLEGAL:
        detail, color = "Illegal Username Format For This Site!", Fore.YELLOW
    elif status is QueryStatus.WAF:
        detail, color = "Blocked by bot detection (proxy may help)", Fore.RED
    elif status is QueryStatus.MANUAL:
        detail, color = result.context, Fore.CYAN
    else:
        detail, color = result.context, Fore.RED
    print(
        Style.BRIGHT
        + Fore.WHITE
        + f"[{rank}] "
        + Fore.GREEN
        + f"{display:<12} "
        + color
        + f"{status!s:<10}"
        + Style.RESET_ALL
        + f"{detail}"
    )


class _NoStart(QueryNotify):
    """Forward results to query_notify, but not the start banner run() already printed."""

    def __init__(self, inner):
        super().__init__()
        self.inner = inner

    def update(self, result):
        self.inner.update(result)


def run(username, site_data, query_notify, engine, mode="priority", **engine_kwargs):
    """Run Tier 1 ("priority"), Tier 1 then Tier 2 ("all") or Tier 2 only ("secondary").

    engine is sherlock.sherlock(); engine_kwargs go to it unchanged. Tier 1
    sites are queried one at a time with a short delay, in the fixed order,
    and all of them get a row whatever their status.
    """
    platforms, delay = load_priority()
    results = {}
    query_notify.start(username)

    if mode != "secondary":
        _print_header("PRIORITY")
        queried = False
        for rank, platform in enumerate(platforms, 1):
            key = platform["key"]
            if "check" in platform:
                site = _row(username, key, QueryStatus.MANUAL)
                site["status"] = CHECKS[platform["check"]](platform, username)
            elif key not in site_data:
                site = _row(
                    username, key, QueryStatus.UNKNOWN, "not in the loaded site list"
                )
            else:
                if queried:
                    time.sleep(delay)
                queried = True
                site = engine(
                    username, {key: site_data[key]}, QueryNotify(), **engine_kwargs
                ).get(key)
                if site is None:
                    site = _row(username, key, QueryStatus.UNKNOWN, "no result")
                else:
                    guard(platform, site)
            site["tier"] = 1
            results[key] = site
            _print_row(rank, platform["display"], site, query_notify)

    if mode != "priority":
        _print_header("SECONDARY")
        tier1 = {p["key"] for p in platforms}
        rest = {k: v for k, v in site_data.items() if k not in tier1}
        if rest:
            for key, site in engine(
                username, rest, _NoStart(query_notify), **engine_kwargs
            ).items():
                site["tier"] = 2
                results[key] = site

    return results


def tag(results):
    """Set each result's tier (1 or 2) and return the results with Tier 1 first.

    Results that did not come from run() (e.g. --site) get the Tier 1 guard here.
    """
    tier1 = {p["key"]: p for p in load_priority()[0]}
    for key, site in results.items():
        if "tier" in site:
            continue
        site["tier"] = 1 if key in tier1 else 2
        if key in tier1 and "status" in site:
            guard(tier1[key], site)
    return dict(sorted(results.items(), key=lambda item: item[1]["tier"]))
