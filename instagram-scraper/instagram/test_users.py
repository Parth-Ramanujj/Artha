"""Offline tests for users/posts (the logged-out profile grid, each post
filled in with its full item), numeric-id lookups, and how a GraphQL
"Rate limit exceeded" is handled — no network.

    python -m pytest instagram/test_users.py -q
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pytest  # noqa: E402

import config  # noqa: E402
from instagram import fetch as F  # noqa: E402

FIXTURES = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures")


def _grid_fixture():
    with open(os.path.join(FIXTURES, "posts_grid_nike.json"), encoding="utf-8") as handle:
        return json.load(handle)["data"]


def _raise(err):
    def fn(*args, **kwargs):
        raise err
    return fn


# ---- users/posts: which surface serves a page ---------------------------------

def test_posts_come_from_the_grid_first_and_the_app_feed_only_stands_in_for_page_one(monkeypatch):
    from instagram import users as U
    raw = {"pk": "1", "username": "nike", "is_private": False}
    monkeypatch.setattr(U, "lookup", lambda user: raw)
    calls = []

    def web(raw_user, cursor):
        calls.append(("web", cursor))
        return [{"id": "w"}], "AQnext", True

    def app(raw_user, cursor):
        calls.append(("app", cursor))
        return [{"id": "a"}], "9_1", True

    monkeypatch.setattr(U, "_web_posts", web)
    monkeypatch.setattr(U, "_app_posts", app)
    out = U.get_posts({"username": "nike"})
    assert out["posts"] == [{"id": "w"}] and out["next_cursor"] == "AQnext" and calls == [("web", None)]

    # the grid failing on page 1: the app feed stands in; when the stand-in
    # fails too (refused, 404 or 400), the grid's own error surfaces
    for err in (F.InstagramBlocked("403"), F.InstagramGated("401"), F.InstagramUpstreamError("SSL")):
        monkeypatch.setattr(U, "_web_posts", _raise(err))
        monkeypatch.setattr(U, "_app_posts", app)
        assert U.get_posts({"username": "nike"})["posts"] == [{"id": "a"}]
        for app_err in (F.InstagramBlocked("app 403"), F.InstagramNotFound("app 404"), F.InstagramBadRequest("app 400")):
            monkeypatch.setattr(U, "_app_posts", _raise(app_err))
            with pytest.raises(type(err)) as info:
                U.get_posts({"username": "nike"})
            assert info.value is err


def test_a_grid_cursor_never_falls_back_to_the_app_feed(monkeypatch):
    # the app feed answers page 1 again for a max_id it cannot decode
    from instagram import users as U
    monkeypatch.setattr(U, "lookup", lambda user: {"pk": "1", "username": "nike"})
    monkeypatch.setattr(U, "_web_posts", _raise(F.InstagramBlocked("x")))
    monkeypatch.setattr(U, "_app_posts", lambda raw_user, cursor: pytest.fail("app feed asked with a grid cursor"))
    with pytest.raises(F.InstagramBlocked):
        U.get_posts({"username": "nike"}, cursor="AQHTEV_lmxEgvDx9KS")


def test_an_app_cursor_pages_the_app_feed_or_asks_for_a_restart(monkeypatch):
    from instagram import users as U
    monkeypatch.setattr(U, "lookup", lambda user: {"pk": "1", "username": "nike"})
    monkeypatch.setattr(U, "_web_posts", lambda raw_user, cursor: pytest.fail("grid asked with an app cursor"))
    monkeypatch.setattr(U, "_app_posts", lambda raw_user, cursor: ([{"id": "a"}], None, False))
    assert U.get_posts({"username": "nike"}, cursor="4016750272540708224_13460080")["posts"] == [{"id": "a"}]
    monkeypatch.setattr(U, "_app_posts", _raise(F.InstagramBlocked("403")))
    with pytest.raises(F.InstagramBadRequest, match="first page again"):
        U.get_posts({"username": "nike"}, cursor="4016750272540708224_13460080")


# ---- users/posts: the logged-out grid, each post filled in ---------------------

def test_grid_page_is_filled_in_and_keeps_the_grid_play_count(monkeypatch):
    from instagram import users as U, queries as Q
    asked = {}

    def gql(name, retry_execution_errors=True, **variables):
        asked[name] = variables
        return _grid_fixture()

    full = {"De-XRdaPg2A": {"pk": "4016750272540708224", "code": "De-XRdaPg2A", "media_type": 2,
                            "product_type": "clips", "taken_at": 1793053465, "like_count": 51600,
                            "comment_count": 333, "video_versions": [{"url": "https://v/1.mp4", "width": 720, "height": 1280}]},
            "DeySgo5Bn_M": {"pk": "4013351625707388876", "code": "DeySgo5Bn_M", "media_type": 1,
                            "taken_at": 1792700000, "like_count": 289300, "comment_count": 1200}}

    def full_item(media_id, code):
        if code not in full:
            raise F.InstagramGated("401 on both post queries")
        assert full[code]["pk"] == media_id
        return full[code]

    monkeypatch.setattr(U, "graphql", gql)
    monkeypatch.setattr(U.posts_api, "full_item", full_item)
    posts, cursor, more = U._web_posts({"pk": "13460080", "username": "nike"}, None)
    assert asked[U.POSTS_GRID_QUERY] == {"first": 12, "username": "nike"}
    assert Q.variables_for(U.POSTS_GRID_QUERY)["__relay_internal__pv__PolarisSEOIsCrawlerrelayprovider"] is True
    assert [p["code"] for p in posts] == ["De-XRdaPg2A", "DeySgo5Bn_M", "Dek_RAKjMDJ"]
    reel, image, carousel = posts
    # filled in: date, comments, video from the full item; play count from the grid
    assert reel["published_at"] and reel["stats"]["comment_count"] == 333 and reel["video"]["link"] == "https://v/1.mp4"
    assert reel["stats"]["play_count"] == 3636501 and reel["product_type"] == "reel"
    assert image["stats"]["like_count"] == 289300 and image["stats"]["play_count"] is None
    # a post the full queries refused keeps its grid fields
    assert carousel["type"] == "carousel" and carousel["stats"]["like_count"] == 42505
    assert carousel["published_at"] is None and carousel["image"]
    assert cursor and cursor.startswith("AQ") and more is True


def test_grid_cursor_errors_private_accounts_and_missing_users(monkeypatch):
    from instagram import users as U
    dead = {"xig_user_by_username": {"pk": "1", "id": "2", "polaris_ordered_timeline_connection": None}}
    monkeypatch.setattr(U, "graphql", lambda name, retry_execution_errors=True, **v: dead)
    with pytest.raises(F.InstagramBadRequest, match="invalid cursor"):
        U._grid_page({"pk": "1", "username": "nike"}, "garbage")
    assert U._grid_page({"pk": "1", "username": "x", "is_private": True}, None) == ([], None, False)
    with pytest.raises(F.InstagramUpstreamError):
        U._grid_page({"pk": "1", "username": "nike", "is_private": False}, None)
    monkeypatch.setattr(U, "graphql", lambda name, retry_execution_errors=True, **v: {"xig_user_by_username": None})
    with pytest.raises(F.InstagramNotFound):
        U._grid_page({"pk": "1", "username": "gone"}, None)


def test_post_details_fall_back_to_the_logged_out_root_when_the_full_query_refuses(monkeypatch):
    from instagram import posts as PO
    asked = []

    def gql(name, **v):
        asked.append(name)
        if name == "PolarisPostRootQuery":
            raise F.InstagramGated("PolarisPostRootQuery is login-gated (HTTP 401)")
        return {"xig_polaris_media": {"if_not_gated_logged_out": {"pk": "5", "code": "C"}}}

    monkeypatch.setattr(PO, "graphql", gql)
    assert PO.full_item("5", "C") == {"pk": "5", "code": "C"}
    assert asked == ["PolarisPostRootQuery", "PolarisLoggedOutDesktopWWWPostRootContentQuery"]


# ---- numeric user ids ------------------------------------------------------------

def test_id_lookup_asks_the_web_profile_query_first(monkeypatch):
    from instagram import users as U
    U._lookups.clear()
    asked, app_calls = {}, []

    def web(name, **variables):
        asked[name] = variables
        return {"user": {"username": "instagram", "pk": "25025320"}}

    monkeypatch.setattr(U, "mobile", lambda path, **kw: app_calls.append(path))
    monkeypatch.setattr(U, "graphql", web)
    monkeypatch.setattr(U, "_root_by_username", lambda name: {"pk": "25025320", "username": name})
    raw = U.lookup({"id": "25025320"})
    assert raw["username"] == "instagram"
    assert asked["PolarisProfilePageContentQuery"]["id"] == "25025320"
    assert app_calls == []                       # the app's users/<id>/info is not tried
    U._lookups.clear()


def test_id_lookup_missing_id_is_not_found(monkeypatch):
    from instagram import users as U
    U._lookups.clear()
    monkeypatch.setattr(U, "graphql", _raise(F.InstagramFieldException("field_exception")))
    with pytest.raises(F.InstagramNotFound):
        U.lookup({"id": "99999999999999"})


def test_id_lookup_uses_the_app_api_only_when_the_web_query_fails(monkeypatch):
    from instagram import users as U
    U._lookups.clear()
    monkeypatch.setattr(U, "graphql", _raise(F.InstagramRateLimited("Rate limit exceeded")))
    monkeypatch.setattr(U, "mobile", lambda path, **kw: {"user": {"username": "Nike"}})
    monkeypatch.setattr(U, "_root_by_username", lambda name: {"pk": "13460080", "username": name})
    assert U.lookup({"id": "13460080"})["username"] == "nike"
    U._lookups.clear()


# ---- "Rate limit exceeded" ---------------------------------------------------------

class _Resp:
    def __init__(self, text, status=200):
        self.text, self.status_code = text, status


def _fake_session(monkeypatch, bodies):
    sent = []

    class Sess:
        _ig_lsd, _ig_csrf = "AVtoken", "csrf"

        def post(self, url, data=None, headers=None, timeout=None):
            sent.append(data["fb_api_req_friendly_name"])
            return _Resp(bodies[min(len(sent), len(bodies)) - 1])

    monkeypatch.setattr(F, "_session", lambda: Sess())
    monkeypatch.setattr(F, "_escalate", lambda: None)
    monkeypatch.setattr(F.time, "sleep", lambda s: None)
    return sent


RATE_LIMITED = json.dumps({"errors": [{"message": "Rate limit exceeded", "severity": "CRITICAL", "code": 1675004}]})


def test_rate_limit_is_retried_like_a_block(monkeypatch):
    sent = _fake_session(monkeypatch, [RATE_LIMITED, json.dumps({"data": {"ok": True}})])
    escalated = []
    monkeypatch.setattr(F, "_escalate", lambda: escalated.append(1))
    assert F.graphql("PolarisLoggedOutDesktopWWWProfileRootContentQuery", username="nike") == {"ok": True}
    assert len(sent) == 2 and escalated == [1]


def test_rate_limit_fails_fast_where_it_is_a_standing_wall(monkeypatch):
    sent = _fake_session(monkeypatch, [RATE_LIMITED])
    with pytest.raises(F.InstagramRateLimited):
        F.graphql("PolarisLocationPageTabContentQuery", retry_rate_limit=False, location_id="1", tab="ranked")
    assert len(sent) == 1
    monkeypatch.setattr(config, "MAX_RETRIES", 3)
    sent.clear()
    with pytest.raises(F.InstagramRateLimited):
        F.graphql("PolarisLoggedOutDesktopWWWProfileRootContentQuery", username="nike")
    assert len(sent) == 3                          # retried, then given up


def test_location_posts_use_the_pages_top_posts_or_say_they_are_login_only(monkeypatch):
    from instagram import discovery as D
    monkeypatch.setattr(D, "graphql", _raise(F.InstagramRateLimited("Rate limit exceeded")))
    monkeypatch.setattr(D, "location_details", lambda location: {"top_posts": [{"id": "1"}]})
    page = D.location_posts("212988663")
    assert page["posts"] == [{"id": "1"}] and page["has_more"] is False
    with pytest.raises(F.InstagramGated, match="logged-in users"):
        D.location_posts("212988663", tab="recent")      # the page only carries top posts
    monkeypatch.setattr(D, "location_details", lambda location: {"top_posts": []})
    with pytest.raises(F.InstagramGated, match="logged-in users"):
        D.location_posts("212988663")


# ---- users/reels without the app API ------------------------------------------

def _reel(pk, product="clips"):
    return {"pk": str(pk), "code": f"c{pk}", "media_type": 2, "product_type": product, "play_count": pk}


def test_reels_page_through_the_web_reels_tab(monkeypatch):
    from instagram import users as U
    monkeypatch.setattr(U, "lookup", lambda user: {"pk": "1", "id": "17", "username": "nike"})
    monkeypatch.setattr(U, "mobile", _raise(F.InstagramGated("login")))
    monkeypatch.setattr(U.posts_api, "full_item", lambda media_id, code: {"pk": media_id, "code": code, "like_count": 7})

    def tab(*pks, after=None):
        return {"polaris_clips_connection": {"edges": [{"node": _reel(pk)} for pk in pks],
                                             "page_info": {"has_next_page": bool(after), "end_cursor": after}}}

    def gql(name, **v):
        if name == U.REELS_TAB_QUERY:
            return {"xig_user_by_username": tab(90, 80, after="AQ:2")}
        assert (name, v["id"]) == (U.REELS_TAB_QUERY + "_connection", "17")
        return {"node": tab(70) if v["after"] == "AQ:2" else {"polaris_clips_connection": None}}

    monkeypatch.setattr(U, "graphql", gql)
    first = U.get_reels({"username": "nike"})
    assert [r["id"] for r in first["reels"]] == ["90", "80"] and first["reels"][1]["stats"]["like_count"] == 7
    assert first["next_cursor"] == "tab:AQ:2" and first["has_more"] is True
    second = U.get_reels({"username": "nike"}, cursor=first["next_cursor"])
    assert [r["id"] for r in second["reels"]] == ["70"] and second["next_cursor"] is None and second["has_more"] is False
    with pytest.raises(F.InstagramBadRequest, match="invalid cursor"):
        U.get_reels({"username": "nike"}, cursor="tab:junk")


def test_a_place_or_song_can_be_asked_by_name(monkeypatch):
    from instagram import discovery as D
    places = [{"id": "1", "name": "India"}, {"id": "1", "name": "India"}, {"id": "2", "name": "Surat, Gujarat"},
              {"id": "3", "name": "Ring Road Surat"}, {"id": "3", "name": "Ring Road Surat"}, None, {"id": None, "name": "Surat"}]
    songs = [{"id": "8", "title": "Kesariya", "artist": "Pritam"}, {"id": "9", "title": None}]
    monkeypatch.setattr(D, "search_keyword", lambda q, cursor=None: {
        "posts": [] if q == "zzz" else [{"location": x} for x in places] + [{"audio": x} for x in songs]})
    monkeypatch.setattr(D, "location_posts", lambda i, tab: _raise(F.InstagramGated("login"))() if i == "3" else {"location_id": i})
    monkeypatch.setattr(D, "audio_reels", lambda i, cursor=None: {"audio_id": i, "cursor": cursor})
    out = D.place_posts("surat")
    assert [m["id"] for m in out["matches"]] == ["3", "2", "1"]              # the name in the title, then the most used
    assert out["location_id"] == out["searched_for"] == "2"                  # the first one shows nothing logged out
    assert D.place_posts("https://www.instagram.com/explore/locations/5/x/") == {"location_id": "5"}
    assert D.song_reels("kesariya")["matches"] == [{"id": "8", "title": "Kesariya · Pritam"}]
    assert D.song_reels("8", cursor="C") == {"audio_id": "8", "cursor": "C"}
    with pytest.raises(F.InstagramNotFound):
        D.place_posts("zzz")
    with pytest.raises(ValueError):
        D.place_posts("https://www.instagram.com/nike/")


def test_similar_falls_back_to_accounts_posting_about_the_same_thing(monkeypatch):
    from instagram import discovery as D, users as U
    monkeypatch.setattr(U, "lookup", lambda user: {"pk": "1", "id": "17", "username": "me"})
    monkeypatch.setattr(U, "graphql", lambda name, **v: {})
    monkeypatch.setattr(U, "get_profile", lambda user: {"category": "Shop", "full_name": "Me"})
    captions = ["#Insurance #me hi", None, "#insurance #me", "#rare"]
    monkeypatch.setattr(U, "get_posts", lambda user: {"posts": [{"caption": c} for c in captions]})
    owners = {"insurance": ["me", "b", "c", "b"], "Shop": ["d"]}
    monkeypatch.setattr(D, "search_keyword", lambda q, cursor=None: {
        "searched_for": q, "posts": [{"owner": {"username": n}} for n in owners[q]] + [{"owner": None}]})
    out = U.get_similar({"username": "me"})
    assert [u["username"] for u in out["similar_users"]] == ["b", "c"] and out["searched_for"] == "insurance"
    del captions[:]
    assert U.get_similar({"username": "me"})["searched_for"] == "Shop"


@pytest.mark.parametrize("typed, asked", [
    ("#Travel", "travel"), ("Term  Insurance", "term insurance"), ("#term #insurance", "term insurance"), ("#", "#"),
    ("https://www.instagram.com/explore/tags/travel/?hl=en", "travel"),
    ("instagram.com/popular/term%20insurance/", "term insurance"),
])
def test_a_search_reads_hashtags_and_search_links(typed, asked, monkeypatch):
    from instagram import discovery as D
    monkeypatch.setattr(D, "_popular", lambda text, cursor: {"posts": ["p"]})
    assert D.search_keyword(typed)["searched_for"] == asked


def test_a_search_with_no_page_tries_broader_words(monkeypatch):
    from instagram import discovery as D
    asked = []

    def popular(text, cursor):
        asked.append((text, cursor))
        return {"posts": ["p"] if text == "term insurance" else [], "next_cursor": None}

    monkeypatch.setattr(D, "_popular", popular)
    out = D.search_keyword("term insurance india")
    assert out["searched_for"] == "term insurance" and out["posts"] == ["p"]
    assert [a[0] for a in asked] == ["term insurance india", "terminsuranceindia", "term insurance"]
    assert D.search_keyword("zzz")["searched_for"] == "zzz"
    del asked[:]
    D.search_keyword("term insurance", cursor="AQ")      # a cursor stays with its own text
    assert asked == [("term insurance", "AQ")]


def test_the_full_post_query_is_not_asked_again_right_after_a_login_wall(monkeypatch):
    from instagram import posts as PO
    asked = []

    def gql(name, **variables):
        asked.append(name)
        if name == "PolarisPostRootQuery":
            raise F.InstagramGated("401")
        return {"xig_polaris_media": {"if_not_gated_logged_out": {"pk": "5", "code": "C"}}}

    monkeypatch.setattr(PO, "graphql", gql)
    monkeypatch.setattr(PO, "_root_gated_until", 0.0)
    assert PO.full_item("5", "C") == PO.full_item("5", "C") == {"pk": "5", "code": "C"}
    assert asked.count("PolarisPostRootQuery") == 1
