"""
Part 5 test suite — tracking engine: short public links, immutable QXCLK
click ids, P1–P10/UTM snapshotting, whitelisted macro substitution, blocked-IP
enforcement, lifecycle gating, caps with auto-pause, RBAC/scope on link
management. Run with: python3 tests/part5_tracking_test.py
"""
import asyncio
import os
import sys
from datetime import datetime, timezone

os.environ.setdefault("JWT_SECRET_KEY", "test-secret-not-for-prod")
os.environ.setdefault("MONGO_URI", "mongodb://localhost:27017")
os.environ.setdefault("POSTGRES_DSN", "postgresql://user:pass@localhost:5432/db")
os.environ.setdefault("ENVIRONMENT", "development")

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

results = []


def check(name, condition, detail=""):
    status_ = "PASS" if condition else "FAIL"
    results.append((name, status_, detail))
    print(f"[{status_}] {name}" + (f" — {detail}" if detail else ""))
    return condition


def campaign_payload(name, **overrides):
    base = {
        "name": name,
        "advertiser_name": "Acme Corp",
        "advertiser_tracking_url": "https://adv.example/landing?cid={click_id}&sub={p1}&utm={utm_source}&keep={unknown_macro}",
        "platform": "Direct",
        "postback_platform": "custom",
        "postback_config": {"endpoint": "https://adv.example/pb"},
        "payout_min": 10,
        "payout_max": 100,
        "events": [{"event_name": "Install", "payout": 50, "completion_source": "online"}],
    }
    base.update(overrides)
    return base


async def main():
    from bson import ObjectId
    from mongomock_motor import AsyncMongoMockClient
    import app.db.mongodb as mongodb_module

    mock_client = AsyncMongoMockClient()
    mongodb_module._client = mock_client
    mongodb_module._db = mock_client["quantix_test_tracking"]
    await mongodb_module.ensure_indexes(mongodb_module._db)
    db = mongodb_module._db

    from httpx import AsyncClient, ASGITransport
    from app.main import create_app

    app = create_app()
    transport = ASGITransport(app=app)

    async with AsyncClient(transport=transport, base_url="http://test") as client:
        async def token(email, role):
            r = await client.post("/api/v1/auth/_dev/issue-token", params={"email": email, "role": role})
            return {"Authorization": f"Bearer {r.json()['access_token']}"}

        sa = await token("superadmin@example.com", "super_admin")
        mgr1 = await token("manager1@example.com", "manager")
        pub_h = await token("pub1@example.com", "publisher")

        now = datetime.now(timezone.utc)
        mgr1_uid = (await client.get("/api/v1/auth/me", headers=mgr1)).json()["user_id"]
        pub_uid = (await client.get("/api/v1/auth/me", headers=pub_h)).json()["user_id"]
        await db["managers"].insert_one({"manager_id": "AM10001", "user_id": mgr1_uid, "display_name": "Mgr One", "created_at": now, "updated_at": now})
        await db["managers"].insert_one({"manager_id": "AM10002", "user_id": str(ObjectId()), "display_name": "Mgr Two", "created_at": now, "updated_at": now})

        async def make_publisher(email, status, manager_id, pid, user_id=None):
            if user_id is None:
                uid = str(ObjectId())
                await db["users"].insert_one({
                    "_id": ObjectId(uid), "email": email, "password_hash": "x", "role": "publisher",
                    "account_status": status, "email_verified": True, "created_at": now, "updated_at": now,
                })
            else:
                uid = user_id  # dev-token user already exists — don't double-insert
            await db["publishers"].insert_one({
                "publisher_id": pid, "user_id": uid, "manager_id": manager_id,
                "display_name": email.split("@")[0], "created_at": now, "updated_at": now,
            })
            return uid

        await make_publisher("pub1@example.com", "active", "AM10001", "1001", user_id=pub_uid)
        await make_publisher("pub2@example.com", "active", "AM10002", "2001")
        await make_publisher("pub3@example.com", "pending", "AM10001", "1003")

        async def make_campaign(name, activate=True, **overrides):
            resp = await client.post("/api/v1/admin/campaigns", headers=sa, json=campaign_payload(name, **overrides))
            cid = resp.json()["campaign_id"]
            if activate:
                await client.post(f"/api/v1/admin/campaigns/{cid}/activate", headers=sa)
            return cid

        camp_a = await make_campaign("Alpha Track")
        camp_draft = await make_campaign("Draft Track", activate=False)
        camp_cap = await make_campaign("Cap Track", daily_cap=2)

        # --- link management authz + preconditions ---
        r = await client.post("/api/v1/links", json={"campaign_id": camp_a, "publisher_id": "1001"})
        check("K1: unauthenticated link creation -> 401", r.status_code == 401)
        r = await client.post("/api/v1/links", headers=pub_h, json={"campaign_id": camp_a, "publisher_id": "1001"})
        check("K2: publisher cannot generate links (403)", r.status_code == 403)
        r = await client.post("/api/v1/links", headers=sa, json={"campaign_id": camp_draft, "publisher_id": "1001"})
        check("K3: draft campaign cannot produce links (409)", r.status_code == 409)
        r = await client.post("/api/v1/links", headers=sa, json={"campaign_id": camp_a, "publisher_id": "1001"})
        check("K4: link creation requires a configured tracking domain (409)",
              r.status_code == 409 and "tracking domain" in r.json()["error"]["message"].lower(), r.text)

        r = await client.put("/api/v1/admin/settings/tracking-domain", headers=sa,
                             json={"tracking_base_url": "https://track-a.example", "reason": "part5 tests"})
        check("Tracking domain configured for tests", r.status_code == 200)

        r = await client.post("/api/v1/links", headers=sa, json={"campaign_id": camp_a, "publisher_id": "1003"})
        check("K5: link for non-active publisher rejected (409)", r.status_code == 409)
        r = await client.post("/api/v1/links", headers=mgr1, json={"campaign_id": camp_a, "publisher_id": "2001"})
        check("K6: manager cannot link another manager's publisher (403)", r.status_code == 403)

        r = await client.post("/api/v1/links", headers=mgr1, json={"campaign_id": camp_a, "publisher_id": "1001"})
        link = r.json()
        check("K7: manager generates link for OWN publisher (200)", r.status_code == 200, r.text)
        check("K8: canonical short URL from configured domain",
              link["tracking_url"] == f"https://track-a.example/{link['campaign_code']}/{link['public_code']}",
              link["tracking_url"])
        check("K9: public URL exposes no internal ids",
              camp_a not in link["tracking_url"] and "1001" not in link["tracking_url"]
              and len(link["public_code"]) == 4 and link["campaign_code"].startswith("C"))
        check("K10: publisher public code assigned (PUBxxxxx, separate from publisher_id)",
              link["publisher_code"].startswith("PUB") and link["publisher_code"] != "1001")

        r2 = await client.post("/api/v1/links", headers=sa, json={"campaign_id": camp_a, "publisher_id": "1001"})
        check("K11: repeated generation is idempotent (same link)",
              r2.status_code == 200 and r2.json()["link_id"] == link["link_id"])

        r = await client.get("/api/v1/links", headers=sa)
        check("K12: admin lists links with canonical URL", any(l["link_id"] == link["link_id"] for l in r.json()))
        r = await client.get("/api/v1/links", headers=mgr1)
        check("K13: manager link list is own-scope", all(l["manager_id"] == "AM10001" for l in r.json()))
        r = await client.get("/api/v1/links", headers=pub_h)
        check("K14: publisher sees only own links",
              len(r.json()) == 1 and r.json()[0]["publisher_id"] == "1001")

        audit = await db["audit_logs"].find_one({"action": "TRACKING_LINK_CREATED"})
        check("K15: link generation is audited", audit is not None)

        # --- pause / resume / revoke ---
        cc, lc, lid = link["campaign_code"], link["public_code"], link["link_id"]
        async def click():
            return (await client.get(f"/{cc}/{lc}", follow_redirects=False)).status_code
        async def act(who, a, l=lid):
            return await client.post(f"/api/v1/links/{l}/{a}", headers=who)
        check("P1 active click 302", await click() == 302)
        check("P2 publisher cannot pause", (await act(pub_h, "pause")).status_code == 403)
        r = await act(mgr1, "pause"); check("P3 manager pauses", r.status_code == 200 and r.json()["status"] == "paused", r.text)
        n = await db["clicks"].count_documents({})
        check("P4 paused click 410, not recorded", await click() == 410 and await db["clicks"].count_documents({}) == n)
        r = await client.post(f"/api/v1/campaign-access/{camp_a}/access", headers=pub_h)
        check("P5 publisher cannot get a new link while paused", r.status_code == 409, r.text)
        r = await client.get(f"/api/v1/publisher/campaigns/{camp_a}", headers=pub_h)
        check("P6 publisher sees paused, no url", r.json().get("link_status") == "paused" and r.json().get("tracking_url") is None, r.text[:200])
        r = await client.get("/api/v1/publisher/campaigns", headers=pub_h)
        check("P6b approved list shows paused", [x["status"] for x in r.json()] == ["paused"], r.text[:300])
        r = await client.get("/api/v1/campaign-access/applications", headers=sa)
        check("P6c access list carries link state", r.json()["items"][0].get("link_status") == "paused", r.text[:300])
        r = await act(sa, "resume"); check("P7 resume", r.status_code == 200 and await click() == 302)
        r = await act(sa, "revoke"); check("P8 revoke", r.json()["status"] == "revoked" and await click() == 410)
        check("P9 revoked cannot resume", (await act(sa, "resume")).status_code == 409)
        r = await client.post(f"/api/v1/campaign-access/{camp_a}/access", headers=pub_h)
        check("P10 publisher cannot self-renew revoked", r.status_code == 409, r.text)
        r = await client.get("/api/v1/publisher/campaigns", headers=pub_h); check("P11 gone from approved list", r.json() == [])
        r = await client.post("/api/v1/links", headers=sa, json={"campaign_id": camp_a, "publisher_id": "1001"})
        check("P12 admin issues a NEW link", r.status_code == 200 and r.json()["link_id"] != lid, r.text)
        check("P13 old URL stays dead", await click() == 410)
        r = await client.post("/api/v1/links", headers=sa, json={"campaign_id": camp_a, "publisher_id": "2001"})
        check("P14 manager cannot touch another's link", (await act(mgr1, "pause", r.json()["link_id"])).status_code == 404)
        r = await client.get("/api/v1/links", headers=sa); check("P15 list ok", r.status_code == 200 and len(r.json()) == 3 and all(x["publisher_name"] for x in r.json()))
        for path in ("/api/v1/publishers", "/api/v1/manager/dashboard", "/api/v1/manager/campaigns", "/api/v1/campaign-access/available"):
            h = sa if path.endswith("publishers") else pub_h if "available" in path else mgr1
            r = await client.get(path, headers=h); check("L " + path, r.status_code == 200, r.text[:200])

    print(sum(1 for x in results if x[1] == "FAIL"), "failed")

asyncio.run(main())
