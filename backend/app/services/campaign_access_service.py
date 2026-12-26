"""Campaign access (approval workflow).

Super Admin decides per campaign whether publishers may promote immediately
or must be approved first (campaign config `approval_mode`). Publishers
self-serve here; managers approve only their own publishers, Super Admin
approves any. Server-authoritative: publisher identity always comes from
the authenticated user, never the request body.
"""
import asyncio
import math

from app.core import audit_actions
from app.core.concurrency import gather_limited
from app.core.enums import CampaignApplicationStatus, CampaignApprovalMode, CampaignStatus, Role
from app.core.exceptions import ConflictError, ForbiddenError, NotFoundError, ValidationAppError
from app.core.rbac import CurrentUser
from app.db import campaign_access_repository as repo
from app.db import campaign_repository, manager_repository, publisher_repository, tracking_repository
from app.db.audit_repository import record as audit_record
from app.services import email_service, tracking_service


async def _publisher_profile(user: CurrentUser) -> dict:
    p = await publisher_repository.get_publisher_by_user_id(user.user_id)
    if p is None:
        raise NotFoundError("Publisher profile not found for current user")
    return p


def _mode(config: dict | None) -> str:
    return (config or {}).get("approval_mode") or CampaignApprovalMode.PROMOTE_IMMEDIATELY.value


def _normalize_custom_payouts(cfg: dict | None, custom_payouts: dict[str, float] | None) -> dict[str, float] | None:
    """Every publisher on a campaign can reach differently, so a Manager/
    Admin may set a different payout per publisher per event. Keys must
    match one of the campaign's own configured events — an override cannot
    invent a brand-new event name — and values must be finite, >= 0, exactly
    like the campaign's own event payouts (app/schemas/campaign.py)."""
    if not custom_payouts:
        return None
    valid_events = {e["event_name"].lower(): e["event_name"] for e in (cfg or {}).get("events", [])}
    if not valid_events:
        raise ValidationAppError("This campaign has no events configured yet")
    out: dict[str, float] = {}
    for raw_name, raw_value in custom_payouts.items():
        name = (raw_name or "").strip().lower()
        if name not in valid_events:
            raise ValidationAppError(f"Unknown event for this campaign: {raw_name!r}")
        try:
            value = float(raw_value)
        except (TypeError, ValueError):
            raise ValidationAppError(f"Payout for {raw_name!r} must be a number") from None
        if not math.isfinite(value) or value < 0:
            raise ValidationAppError(f"Payout for {raw_name!r} must be a number >= 0")
        out[name] = value
    return out or None


def publisher_events(cfg: dict | None, access: dict | None) -> list[dict]:
    """Campaign events with THIS publisher's payout: the amount allotted on
    their access record wins, else the campaign default. Every publisher-facing
    payout display must go through here."""
    overrides = (access or {}).get("custom_payouts") or {}
    return [
        {**e, "payout": overrides.get(e["event_name"].lower(), e["payout"])}
        for e in (cfg or {}).get("events", [])
    ]


async def list_available(user: CurrentUser, skip: int, limit: int, search: str | None, category: str | None = None,
                         kind: str | None = None, country: str | None = None, mode: str | None = None,
                         sort: str = "newest") -> dict:
    """Active campaigns visible to a publisher, with their own access state.
    Projection is a whitelist — no advertiser URL, no postback config, no
    upstream revenue (Part 7 §52)."""
    profile = await _publisher_profile(user)
    campaigns, _ = await campaign_repository.list_campaigns(CampaignStatus.ACTIVE, None, search, 0, 500)
    access = {a["campaign_id"]: a for a in await repo.list_for_publisher(profile["publisher_id"])}
    configs = await gather_limited([campaign_repository.get_current_config(c) for c in campaigns])
    my_links: dict[str, str] = {}
    for link in await tracking_repository.list_links(publisher_id=profile["publisher_id"], limit=1000):
        if my_links.get(link["campaign_id"]) != "active":
            my_links[link["campaign_id"]] = link["status"]
    items = []
    for c, cfg in zip(campaigns, configs):
        cfg = cfg or {}
        if category and (cfg.get("category") or "") != category:
            continue
        if kind and (cfg.get("kind") or "standard") != kind:
            continue
        if country and country not in (cfg.get("countries") or []):
            continue
        if mode and _mode(cfg) != mode:
            continue
        acc = access.get(c["campaign_id"])
        events = publisher_events(cfg, access.get(c["campaign_id"]))
        items.append({
            "campaign_id": c["campaign_id"],
            "name": c["summary"]["name"],
            "logo_url": cfg.get("logo_url"),
            "description": cfg.get("description"),
            "platform": c["summary"].get("platform"),
            "status": c["status"],
            "approval_mode": _mode(cfg),
            "tracking_only": bool(cfg.get("tracking_only")),
            "category": cfg.get("category"),
            "kind": cfg.get("kind") or "standard",
            "countries": cfg.get("countries") or [],
            "created_at": c.get("created_at"),
            "tracking_window_hours": cfg.get("tracking_window_hours"),
            "events": events,
            "total_payout": round(sum(e["payout"] for e in events), 2) if events else None,
            "access_status": acc["status"] if acc else None,
            "has_link": my_links.get(c["campaign_id"]) == "active",
            "link_status": my_links.get(c["campaign_id"]),
        })
    if sort == "payout":
        items.sort(key=lambda i: i["total_payout"] or 0, reverse=True)
    elif sort == "oldest":
        items.sort(key=lambda i: str(i["created_at"] or ""))
    else:
        items.sort(key=lambda i: str(i["created_at"] or ""), reverse=True)
    facets = {
        "categories": sorted({i["category"] for i in items if i["category"]}),
        "countries": sorted({c for i in items for c in i["countries"]}),
    }
    total = len(items)
    return {"items": items[skip:skip + limit], "total": total, "facets": facets}


async def request_access(user: CurrentUser, campaign_id: str) -> dict:
    profile = await _publisher_profile(user)
    campaign = await campaign_repository.get_campaign(campaign_id)
    if campaign is None or campaign["status"] != CampaignStatus.ACTIVE.value:
        raise NotFoundError("Campaign not available")
    cfg = await campaign_repository.get_current_config(campaign)
    publisher_id = profile["publisher_id"]

    existing = await repo.get(campaign_id, publisher_id)
    if existing and existing["status"] == CampaignApplicationStatus.REJECTED.value:
        raise ConflictError("Your access request for this campaign was rejected")

    if _mode(cfg) == CampaignApprovalMode.PROMOTE_IMMEDIATELY.value:
        doc, created = await repo.create(campaign_id, publisher_id, profile.get("manager_id"),
                                         CampaignApplicationStatus.APPROVED, decided_by="system")
        link = await tracking_service.generate_link_for_access(campaign_id, publisher_id, user.user_id)
        if created:
            await audit_record(audit_actions.CAMPAIGN_ACCESS_APPROVED, actor_user_id=user.user_id,
                               metadata={"campaign_id": campaign_id, "publisher_id": publisher_id, "auto": True})
        return {"access_status": doc["status"], "link": link}

    doc, created = await repo.create(campaign_id, publisher_id, profile.get("manager_id"),
                                     CampaignApplicationStatus.PENDING)
    if created:
        await audit_record(audit_actions.CAMPAIGN_ACCESS_REQUESTED, actor_user_id=user.user_id,
                           metadata={"campaign_id": campaign_id, "publisher_id": publisher_id})
    link = None
    if doc["status"] == CampaignApplicationStatus.APPROVED.value:
        link = await tracking_service.generate_link_for_access(campaign_id, publisher_id, user.user_id)
    return {"access_status": doc["status"], "link": link}


async def list_applications(user: CurrentUser, status: str | None, skip: int, limit: int) -> dict:
    manager_id = None
    if user.role == Role.MANAGER:
        m = await manager_repository.get_manager_by_user_id(user.user_id)
        if m is None:
            raise ForbiddenError("Manager profile not found")
        manager_id = m["manager_id"]
    items, total = await repo.list_filtered(manager_id, status, skip, limit)
    async def enrich(it: dict) -> None:
        c, p = await asyncio.gather(campaign_repository.get_campaign(it["campaign_id"]),
                                    publisher_repository.get_publisher_by_publisher_id(it["publisher_id"]))
        it["campaign_name"] = c["summary"]["name"] if c else None
        it["publisher_name"] = p["display_name"] if p else None
        cfg = await campaign_repository.get_current_config(c) if c else None
        # So a reviewer can set this publisher's payout, per event, at the
        # same time they approve — publishers don't all have the same reach.
        it["events"] = [{"event_name": e["event_name"], "default_payout": e["payout"]} for e in (cfg or {}).get("events", [])]
        it["custom_payouts"] = it.get("custom_payouts") or None
        link = (await tracking_repository.find_current_link(it["campaign_id"], it["publisher_id"])
                if it["status"] == CampaignApplicationStatus.APPROVED.value else None)
        it["link_id"] = link["link_id"] if link else None
        it["link_status"] = link["status"] if link else None

    await gather_limited([enrich(it) for it in items])
    return {"items": items, "total": total}


async def _notify_publisher_access_approved(campaign_id: str, publisher_id: str) -> None:
    """Best-effort email to the publisher that their campaign access is live.
    Never raises — the approval itself has already been committed."""
    try:
        from app.db import user_repository
        pub = await publisher_repository.get_publisher_by_publisher_id(publisher_id)
        if not pub or not pub.get("user_id"):
            return
        u = await user_repository.get_user_by_id(pub["user_id"])
        email = getattr(u, "email", None) or (u.get("email") if isinstance(u, dict) else None)
        if not email:
            return
        campaign = await campaign_repository.get_campaign(campaign_id) or {}
        cname = (campaign.get("summary") or {}).get("name") or campaign_id
        await email_service.send_campaign_access_approved(
            email, pub.get("display_name") or "there", cname, campaign_id)
    except Exception:  # noqa: BLE001
        import logging
        logging.getLogger("app.campaign_access").exception("campaign access email failed")


async def decide(user: CurrentUser, access_id: str, approve: bool, note: str | None,
                 custom_payouts: dict[str, float] | None = None) -> dict:
    rec = await repo.get_by_id(access_id)
    if rec is None:
        raise NotFoundError("Access request not found")
    if user.role == Role.MANAGER:
        m = await manager_repository.get_manager_by_user_id(user.user_id)
        if m is None or rec.get("manager_id") != m["manager_id"]:
            raise NotFoundError("Access request not found")  # no existence leak across managers
    normalized_payouts = None
    if approve and custom_payouts is not None:
        campaign = await campaign_repository.get_campaign(rec["campaign_id"])
        cfg = await campaign_repository.get_current_config(campaign) if campaign else None
        normalized_payouts = _normalize_custom_payouts(cfg, custom_payouts)
    new = CampaignApplicationStatus.APPROVED if approve else CampaignApplicationStatus.REJECTED
    updated = await repo.decide(access_id, new, user.user_id, note)
    if updated is None:
        raise ConflictError("This request has already been decided")
    if normalized_payouts is not None:
        updated = await repo.set_custom_payouts(rec["campaign_id"], rec["publisher_id"], normalized_payouts) or updated
    link = None
    if approve:
        link = await tracking_service.generate_link_for_access(rec["campaign_id"], rec["publisher_id"], user.user_id)
        await _notify_publisher_access_approved(rec["campaign_id"], rec["publisher_id"])
    await audit_record(
        audit_actions.CAMPAIGN_ACCESS_APPROVED if approve else audit_actions.CAMPAIGN_ACCESS_REJECTED,
        actor_user_id=user.user_id,
        metadata={"access_id": access_id, "campaign_id": rec["campaign_id"], "publisher_id": rec["publisher_id"],
                  "custom_payouts": normalized_payouts},
    )
    return {"access": updated, "link": link}


async def assign(user: CurrentUser, campaign_id: str, publisher_id: str,
                 custom_payouts: dict[str, float] | None = None) -> dict:
    """Admin/Manager proactively grants a specific publisher access to a
    campaign (instead of waiting for the publisher to self-request), with an
    optional per-publisher payout override set at the same time — this is
    the main path for 'different reach, different payout' per publisher."""
    campaign = await campaign_repository.get_campaign(campaign_id)
    if campaign is None or campaign["status"] != CampaignStatus.ACTIVE.value:
        raise NotFoundError("Campaign not available")
    publisher = await publisher_repository.get_publisher_by_publisher_id(publisher_id)
    if publisher is None:
        raise NotFoundError("We could not find this publisher. It may have been removed.")
    if user.role == Role.MANAGER:
        m = await manager_repository.get_manager_by_user_id(user.user_id)
        if m is None or publisher.get("manager_id") != m["manager_id"]:
            raise NotFoundError("We could not find this publisher. It may have been removed.")

    cfg = await campaign_repository.get_current_config(campaign)
    normalized_payouts = _normalize_custom_payouts(cfg, custom_payouts)

    existing = await repo.get(campaign_id, publisher_id)
    if existing and existing["status"] == CampaignApplicationStatus.REJECTED.value:
        raise ConflictError("This publisher's access to this campaign was rejected; reverse that first")

    doc, created = await repo.create(campaign_id, publisher_id, publisher.get("manager_id"),
                                     CampaignApplicationStatus.APPROVED, decided_by=user.user_id)
    if not created and doc["status"] != CampaignApplicationStatus.APPROVED.value:
        doc = await repo.decide(doc["access_id"], CampaignApplicationStatus.APPROVED, user.user_id, None) or doc
    if normalized_payouts is not None:
        doc = await repo.set_custom_payouts(campaign_id, publisher_id, normalized_payouts) or doc

    link = await tracking_service.generate_link_for_access(campaign_id, publisher_id, user.user_id)
    await _notify_publisher_access_approved(campaign_id, publisher_id)
    await audit_record(
        audit_actions.CAMPAIGN_ACCESS_APPROVED, actor_user_id=user.user_id,
        metadata={"campaign_id": campaign_id, "publisher_id": publisher_id, "assigned": True,
                  "custom_payouts": normalized_payouts},
    )
    return {"access": doc, "link": link}


async def set_payout(user: CurrentUser, access_id: str, custom_payouts: dict[str, float] | None) -> dict:
    """Set or clear (None/{}) a publisher's payout override on an existing
    (already-approved) access record — used to adjust payout after the
    fact, e.g. once a publisher's real reach/quality is known."""
    rec = await repo.get_by_id(access_id)
    if rec is None:
        raise NotFoundError("Access record not found")
    if user.role == Role.MANAGER:
        m = await manager_repository.get_manager_by_user_id(user.user_id)
        if m is None or rec.get("manager_id") != m["manager_id"]:
            raise NotFoundError("Access record not found")
    if rec["status"] != CampaignApplicationStatus.APPROVED.value:
        raise ConflictError("Only an approved publisher can have a payout override")
    campaign = await campaign_repository.get_campaign(rec["campaign_id"])
    cfg = await campaign_repository.get_current_config(campaign) if campaign else None
    normalized_payouts = _normalize_custom_payouts(cfg, custom_payouts)
    updated = await repo.set_custom_payouts(rec["campaign_id"], rec["publisher_id"], normalized_payouts)
    if updated is None:
        raise NotFoundError("Access record not found")
    await audit_record(
        audit_actions.CAMPAIGN_ACCESS_APPROVED, actor_user_id=user.user_id,
        metadata={"access_id": access_id, "campaign_id": rec["campaign_id"], "publisher_id": rec["publisher_id"],
                  "custom_payouts": normalized_payouts, "payout_update": True},
    )
    return updated


async def list_campaign_publishers(user: CurrentUser, campaign_id: str, skip: int, limit: int) -> dict:
    """Approved publishers on this campaign with their effective payout per
    event (override if set, else the campaign default) — what the Manager/
    Admin sees when deciding whether to adjust someone's payout."""
    campaign = await campaign_repository.get_campaign(campaign_id)
    if campaign is None:
        raise NotFoundError("Campaign not found")
    cfg = await campaign_repository.get_current_config(campaign) or {}
    manager_id = None
    if user.role == Role.MANAGER:
        m = await manager_repository.get_manager_by_user_id(user.user_id)
        if m is None:
            raise ForbiddenError("Manager profile not found")
        manager_id = m["manager_id"]
    items, total = await repo.list_approved_for_campaign(campaign_id, skip, limit)
    out = []
    for it in items:
        if manager_id and it.get("manager_id") != manager_id:
            continue
        p = await publisher_repository.get_publisher_by_publisher_id(it["publisher_id"])
        overrides = it.get("custom_payouts") or {}
        events = [{
            "event_name": e["event_name"],
            "default_payout": e["payout"],
            "payout": overrides.get(e["event_name"].lower(), e["payout"]),
            "is_custom": e["event_name"].lower() in overrides,
        } for e in cfg.get("events", [])]
        out.append({
            "access_id": it["access_id"],
            "publisher_id": it["publisher_id"],
            "publisher_name": p["display_name"] if p else None,
            "publisher_email": p.get("email") if p else None,
            "decided_at": it.get("decided_at"),
            "events": events,
        })
    return {"items": out, "total": total}
