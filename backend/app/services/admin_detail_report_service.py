"""
Super Admin detailed reports: full click-level and conversion-level records
across ALL publishers, with every field the offline / partner reconciliation
needs (click id, advertiser ids, p1..p10, geo, IP, event/goal, campaign name,
publisher, payout, revenue, approval state, times).

Read-only. Filters are applied server-side. Bounded: list endpoints page, and
CSV export is capped at MAX_EXPORT_ROWS with a `truncated` flag so an export
never silently stops short.
"""
import csv
import io
from datetime import datetime, timedelta, timezone

from app.core.concurrency import gather_limited
from app.core.exceptions import ValidationAppError
from app.db import publisher_repository
from app.db.mongodb import get_database

P_KEYS = [f"p{i}" for i in range(1, 11)]
MAX_EXPORT_ROWS = 20000
MAX_PAGE_SIZE = 200
PLATFORM_CURRENCY = "INR"


def _parse_day(value: str | None, end: bool = False) -> datetime | None:
    """Accepts YYYY-MM-DD. The UI sends IST calendar days; the day is converted
    to an explicit IST window (+05:30) so a day never bleeds into its neighbour."""
    if not value:
        return None
    try:
        d = datetime.strptime(value[:10], "%Y-%m-%d")
    except ValueError:
        raise ValidationAppError("Dates must be YYYY-MM-DD")
    ist = timezone(timedelta(hours=5, minutes=30))
    d = d.replace(tzinfo=ist)
    return d + timedelta(days=1) - timedelta(microseconds=1) if end else d


def _filters(*, date_from, date_to, publisher_id, campaign_id, search, event, approval_status):
    if approval_status and approval_status not in ("confirmed", "pending_report", "rejected"):
        raise ValidationAppError("Invalid approval status")
    d_from, d_to = _parse_day(date_from), _parse_day(date_to, end=True)
    if d_from and d_to and d_to < d_from:
        raise ValidationAppError("'To' must be on or after 'From'")
    if d_from and d_to and (d_to - d_from).days > 366:
        raise ValidationAppError("Date range is limited to 366 days per request")
    return d_from, d_to


def _click_query(d_from, d_to, publisher_id, campaign_id, search, manager_id=None) -> dict:
    q: dict = {}
    if manager_id:
        q["manager_id"] = manager_id  # server-pinned scope for Manager callers
    if publisher_id:
        q["publisher_id"] = publisher_id
    if campaign_id:
        q["campaign_id"] = campaign_id
    if search:
        q["$or"] = [{"digisnr_click_id": search}, {"external_click_id": search}]
    if d_from or d_to:
        q["click_created_at"] = {k: v for k, v in (("$gte", d_from), ("$lte", d_to)) if v}
    return q


def _conv_query(d_from, d_to, publisher_id, campaign_id, search, event, approval_status, manager_id=None) -> dict:
    q: dict = {}
    if manager_id:
        q["manager_id"] = manager_id  # server-pinned scope for Manager callers
    if publisher_id:
        q["publisher_id"] = publisher_id
    if campaign_id:
        q["campaign_id"] = campaign_id
    if event:
        q["event"] = {"$regex": f"^{event}$", "$options": "i"}
    if approval_status:
        q["approval_status"] = approval_status
    if search:
        q["$or"] = [{"digisnr_click_id": search}, {"conversion_id": search}, {"external_conversion_id": search}]
    if d_from or d_to:
        q["conversion_created_at"] = {k: v for k, v in (("$gte", d_from), ("$lte", d_to)) if v}
    return q


async def _name_maps(publisher_ids, campaign_ids) -> tuple[dict, dict]:
    pids = [p for p in set(publisher_ids) if p]
    cids = [c for c in set(campaign_ids) if c]
    db = get_database()
    found_p = await gather_limited([publisher_repository.get_publisher_by_publisher_id(p) for p in pids])
    found_c = await gather_limited([db["campaigns"].find_one({"campaign_id": c}) for c in cids])
    pubs = {pid: (p or {}).get("display_name") or pid for pid, p in zip(pids, found_p)}
    camps = {cid: ((c or {}).get("summary") or {}).get("name") or cid for cid, c in zip(cids, found_c)}
    return pubs, camps


def _p(doc: dict) -> dict:
    original = doc.get("original_params") or {}
    return {k: original.get(k) for k in P_KEYS}


def _click_out(c: dict, pubs: dict, camps: dict) -> dict:
    return {
        "click_time": c.get("click_created_at"),
        "digisnr_click_id": c.get("digisnr_click_id"),
        "external_click_id": c.get("external_click_id"),
        "publisher_id": c.get("publisher_id"),
        "publisher_name": pubs.get(c.get("publisher_id")),
        "campaign_id": c.get("campaign_id"),
        "campaign_name": camps.get(c.get("campaign_id")),
        "country": c.get("country"), "state": c.get("state"), "city": c.get("city"), "ip": c.get("ip"),
        **_p(c),
    }


def _conv_out(v: dict, click: dict | None, pubs: dict, camps: dict, hide_financials: bool = False) -> dict:
    payout = v.get("payout")
    revenue = v.get("advertiser_revenue")
    margin = None
    if revenue is not None and payout is not None:
        try:
            margin = round(float(revenue) - float(payout), 2)
        except (TypeError, ValueError):
            margin = None
    cl = click or {}
    return {
        "conversion_time": v.get("conversion_created_at"),
        "postback_received_at": v.get("postback_received_at"),
        "conversion_id": v.get("conversion_id"),
        "digisnr_click_id": v.get("digisnr_click_id"),
        "external_click_id": v.get("external_click_id") or cl.get("external_click_id"),
        "external_conversion_id": v.get("external_conversion_id"),
        "click_time": cl.get("click_created_at"),
        "publisher_id": v.get("publisher_id"),
        "publisher_name": pubs.get(v.get("publisher_id")),
        "campaign_id": v.get("campaign_id"),
        "campaign_name": camps.get(v.get("campaign_id")),
        "event": v.get("event"), "goal": v.get("goal"),
        "advertiser_status": v.get("status"),
        "approval_status": v.get("approval_status") or "confirmed",
        "payout": payout,
        "advertiser_revenue": None if hide_financials else revenue,
        "margin": None if hide_financials else margin,
        "currency": PLATFORM_CURRENCY if payout is not None else None,
        "country": cl.get("country"), "state": cl.get("state"), "city": cl.get("city"), "ip": cl.get("ip"),
        **_p(cl),
    }


async def _clicks_with_names(q: dict, skip: int, limit: int):
    db = get_database()
    total = await db["clicks"].count_documents(q)
    docs = await db["clicks"].find(q).sort("click_created_at", -1).skip(skip).limit(limit).to_list(length=limit)
    pubs, camps = await _name_maps([d.get("publisher_id") for d in docs], [d.get("campaign_id") for d in docs])
    return total, [_click_out(d, pubs, camps) for d in docs]


async def _convs_with_names(q: dict, skip: int, limit: int, hide_financials: bool = False):
    db = get_database()
    total = await db["conversions"].count_documents(q)
    docs = await db["conversions"].find(q).sort("conversion_created_at", -1).skip(skip).limit(limit).to_list(length=limit)
    clicks = {}
    ids = [d.get("digisnr_click_id") for d in docs if d.get("digisnr_click_id")]
    if ids:
        for c in await db["clicks"].find({"digisnr_click_id": {"$in": list(set(ids))}}).to_list(length=len(ids)):
            clicks[c["digisnr_click_id"]] = c
    pubs, camps = await _name_maps([d.get("publisher_id") for d in docs], [d.get("campaign_id") for d in docs])
    return total, [_conv_out(d, clicks.get(d.get("digisnr_click_id")), pubs, camps, hide_financials) for d in docs]


async def list_clicks(*, page, page_size, date_from, date_to, publisher_id, campaign_id, search, manager_id=None) -> dict:
    d_from, d_to = _filters(date_from=date_from, date_to=date_to, publisher_id=publisher_id,
                            campaign_id=campaign_id, search=search, event=None, approval_status=None)
    q = _click_query(d_from, d_to, publisher_id, campaign_id, search, manager_id)
    total, items = await _clicks_with_names(q, (page - 1) * page_size, min(page_size, MAX_PAGE_SIZE))
    return {"items": items, "total": total, "page": page, "page_size": page_size}


async def list_conversions(*, page, page_size, date_from, date_to, publisher_id, campaign_id, search,
                           event, approval_status, manager_id=None, hide_financials=False) -> dict:
    d_from, d_to = _filters(date_from=date_from, date_to=date_to, publisher_id=publisher_id,
                            campaign_id=campaign_id, search=search, event=event, approval_status=approval_status)
    q = _conv_query(d_from, d_to, publisher_id, campaign_id, search, event, approval_status, manager_id)
    total, items = await _convs_with_names(q, (page - 1) * page_size, min(page_size, MAX_PAGE_SIZE), hide_financials)
    return {"items": items, "total": total, "page": page, "page_size": page_size}


def _csv_cell(v) -> str:
    if v is None:
        return ""
    text = v.isoformat() if isinstance(v, datetime) else str(v)
    return "'" + text if text[:1] in ("=", "+", "-", "@", "\t", "\r") else text


CLICK_COLS = ["click_time", "digisnr_click_id", "external_click_id", "publisher_id", "publisher_name",
              "campaign_id", "campaign_name", "country", "state", "city", "ip"] + P_KEYS
CONV_COLS = ["conversion_time", "postback_received_at", "conversion_id", "digisnr_click_id", "external_click_id",
             "external_conversion_id", "click_time", "publisher_id", "publisher_name", "campaign_id", "campaign_name",
             "event", "goal", "advertiser_status", "approval_status", "payout", "currency", "advertiser_revenue",
             "margin", "country", "state", "city", "ip"] + P_KEYS


async def export_csv(kind: str, *, date_from, date_to, publisher_id, campaign_id, search, event,
                     approval_status, manager_id=None, hide_financials=False) -> tuple[str, int, bool]:
    d_from, d_to = _filters(date_from=date_from, date_to=date_to, publisher_id=publisher_id,
                            campaign_id=campaign_id, search=search, event=event, approval_status=approval_status)
    db = get_database()
    if kind == "clicks":
        q = _click_query(d_from, d_to, publisher_id, campaign_id, search, manager_id)
        docs = await db["clicks"].find(q).sort("click_created_at", -1).limit(MAX_EXPORT_ROWS + 1).to_list(length=MAX_EXPORT_ROWS + 1)
        truncated = len(docs) > MAX_EXPORT_ROWS
        docs = docs[:MAX_EXPORT_ROWS]
        pubs, camps = await _name_maps([d.get("publisher_id") for d in docs], [d.get("campaign_id") for d in docs])
        rows = [_click_out(d, pubs, camps) for d in docs]
        cols = CLICK_COLS
    else:
        q = _conv_query(d_from, d_to, publisher_id, campaign_id, search, event, approval_status, manager_id)
        docs = await db["conversions"].find(q).sort("conversion_created_at", -1).limit(MAX_EXPORT_ROWS + 1).to_list(length=MAX_EXPORT_ROWS + 1)
        truncated = len(docs) > MAX_EXPORT_ROWS
        docs = docs[:MAX_EXPORT_ROWS]
        clicks = {}
        ids = [d.get("digisnr_click_id") for d in docs if d.get("digisnr_click_id")]
        if ids:
            for c in await db["clicks"].find({"digisnr_click_id": {"$in": list(set(ids))}}).to_list(length=len(ids)):
                clicks[c["digisnr_click_id"]] = c
        pubs, camps = await _name_maps([d.get("publisher_id") for d in docs], [d.get("campaign_id") for d in docs])
        rows = [_conv_out(d, clicks.get(d.get("digisnr_click_id")), pubs, camps, hide_financials) for d in docs]
        cols = [c for c in CONV_COLS if not (hide_financials and c in ("advertiser_revenue", "margin"))]

    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\n")
    w.writerow([c.replace("_", " ").title() if not c.startswith("p") or c not in P_KEYS else c.upper() for c in cols])
    for r in rows:
        w.writerow([_csv_cell(r.get(c)) for c in cols])
    if truncated:
        w.writerow([f"NOTE: export capped at {MAX_EXPORT_ROWS} rows; narrow the date range to get the rest"])
    return buf.getvalue(), len(rows), truncated
