"""
Reporting service (Part 8, spec §38/§53).

Money rules (fixed):
  * Only CONFIRMED conversions earn. `approval_status` of `pending_report`
    (waiting for the company's report) and `rejected` never contribute to
    payout / revenue / margin. Legacy rows without the field count as confirmed.
  * Pending and rejected conversions are still COUNTED separately so the
    publisher can see what is waiting or was dropped.
  * Dates are interpreted by the caller in IST (the UI sends +05:30 offsets).

Scans are bounded (MAX_REPORT_SCAN). If a scan hits the bound the response
carries `truncated: true` so the UI/CSV can say so instead of silently
under-reporting.
"""
import csv
import io
import logging
from datetime import datetime, timezone

from app.db import publisher_repository
from app.db.mongodb import get_database

logger = logging.getLogger(__name__)

MAX_REPORT_SCAN = 20000  # hard bound per report query (spec §68: safe limits)
_NOT_EARNING = {"pending_report", "rejected"}


def _to_float(value) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return 0.0


def _parse_dt(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except ValueError:
        return None


_GROUP_KEYS = {"campaign": "campaign_id", "manager": "manager_id", "publisher": "publisher_id", "event": "event"}


async def _publisher_label(publisher_id: str, cache: dict[str, str]) -> str:
    if publisher_id not in cache:
        pub = await publisher_repository.get_publisher_by_publisher_id(publisher_id)
        cache[publisher_id] = (pub or {}).get("display_name") or publisher_id
    return cache[publisher_id]


async def build_report(
    *,
    date_from: str | None,
    date_to: str | None,
    campaign_id: str | None = None,
    manager_id: str | None = None,
    publisher_id: str | None = None,
    event: str | None = None,
    platform: str | None = None,
    status: str | None = None,
    group_by: str = "campaign",
) -> dict:
    """Totals + rows grouped by campaign|manager|publisher|event. Manager and
    publisher scoping is enforced by the CALLER passing the fixed scope value —
    the service never trusts a client to widen it."""
    db = get_database()
    dt_from, dt_to = _parse_dt(date_from), _parse_dt(date_to)

    click_q: dict = {}
    conv_q: dict = {}
    if campaign_id:
        click_q["campaign_id"] = conv_q["campaign_id"] = campaign_id
    if manager_id:
        click_q["manager_id"] = conv_q["manager_id"] = manager_id
    if publisher_id:
        click_q["publisher_id"] = conv_q["publisher_id"] = publisher_id
    if dt_from or dt_to:
        window = {}
        if dt_from:
            window["$gte"] = dt_from
        if dt_to:
            window["$lte"] = dt_to
        click_q["click_created_at"] = window
        conv_q["conversion_created_at"] = window
    if platform:
        conv_q["platform"] = platform
    if status:
        conv_q["status"] = status
    if event:
        conv_q["event"] = {"$regex": f"^{event}$", "$options": "i"}

    gk = _GROUP_KEYS.get(group_by, "campaign_id")
    truncated = False

    # Clicks (per group + total). Bounded scan.
    click_totals = await db["clicks"].count_documents(click_q)
    group_clicks: dict[str, int] = {}
    if gk != "event":
        click_docs = await db["clicks"].find(click_q, {gk: 1}).limit(MAX_REPORT_SCAN).to_list(length=MAX_REPORT_SCAN)
        if len(click_docs) >= MAX_REPORT_SCAN:
            truncated = True
        for doc in click_docs:
            key = str(doc.get(gk) or "—")
            group_clicks[key] = group_clicks.get(key, 0) + 1

    # Conversions. Classified in Python so legacy rows (no approval_status) behave.
    conversions = await db["conversions"].find(conv_q).limit(MAX_REPORT_SCAN).to_list(length=MAX_REPORT_SCAN)
    if len(conversions) >= MAX_REPORT_SCAN:
        truncated = True

    zero_row = lambda key: {"key": key, "clicks": 0, "conversions": 0, "pending": 0, "rejected": 0,
                            "revenue": 0.0, "payout": 0.0}
    totals = {"clicks": click_totals, "conversions": 0, "pending": 0, "rejected": 0,
              "revenue": 0.0, "payout": 0.0}
    groups: dict[str, dict] = {}
    for conv in conversions:
        key = str(conv.get(gk) or "—")
        row = groups.setdefault(key, zero_row(key))
        approval = conv.get("approval_status") or "confirmed"
        if approval == "rejected":
            row["rejected"] += 1
            totals["rejected"] += 1
            continue
        if approval == "pending_report":
            row["pending"] += 1
            totals["pending"] += 1
            continue
        payout = _to_float(conv.get("payout"))
        revenue = _to_float(conv.get("advertiser_revenue"))
        row["conversions"] += 1
        row["payout"] += payout
        row["revenue"] += revenue
        totals["conversions"] += 1
        totals["payout"] += payout
        totals["revenue"] += revenue

    # Make sure groups that only have clicks still appear.
    for key in group_clicks:
        groups.setdefault(key, zero_row(key))

    label_cache: dict[str, str] = {}
    rows = []
    for key, row in groups.items():
        clicks = group_clicks.get(key, 0) if gk != "event" else 0
        row["clicks"] = clicks
        row["label"] = await _publisher_label(key, label_cache) if gk == "publisher_id" and key != "—" else key
        row["conversion_rate"] = round(row["conversions"] / clicks * 100, 2) if clicks else None
        row["revenue"] = round(row["revenue"], 2)
        row["payout"] = round(row["payout"], 2)
        row["margin"] = round(row["revenue"] - row["payout"], 2)
        rows.append(row)
    rows.sort(key=lambda r: r["payout"], reverse=True)

    totals["revenue"] = round(totals["revenue"], 2)
    totals["payout"] = round(totals["payout"], 2)
    totals["margin"] = round(totals["revenue"] - totals["payout"], 2)
    totals["conversion_rate"] = round(totals["conversions"] / click_totals * 100, 2) if click_totals else None
    return {"totals": totals, "rows": rows, "group_by": group_by, "truncated": truncated}


def _csv_cell(value) -> str:
    """Spreadsheet-safe cell: formula-injection neutralised (group keys come from
    publisher-controlled p1..p10 / sub-ids). Quoting is left to the csv module."""
    if value is None:
        return ""
    text = str(value)
    return "'" + text if text[:1] in ("=", "+", "-", "@", "\t", "\r") else text


def report_to_csv(report: dict, *, include_financials: bool = True) -> str:
    """CSV for admin / manager / publisher. Publisher exports pass
    include_financials=False and the revenue/margin columns are omitted
    entirely (they were popped from the rows, so reading them would crash)."""
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\n")

    group_label = {"campaign": "campaign", "publisher": "publisher", "manager": "manager", "event": "event"}.get(
        report.get("group_by", ""), "group")
    header = [group_label, "clicks", "conversions", "pending_conversions", "rejected_conversions", "payout"]
    if include_financials:
        header += ["revenue", "margin"]
    header.append("conversion_rate_pct")
    w.writerow(header)

    def pct(v):
        return "" if v is None else v

    def line(name, src):
        cells = [name, src.get("clicks", 0), src.get("conversions", 0), src.get("pending", 0),
                 src.get("rejected", 0), src.get("payout", 0)]
        if include_financials:
            cells += [src.get("revenue", 0), src.get("margin", 0)]
        cells.append(pct(src.get("conversion_rate")))
        w.writerow(cells)

    for r in report["rows"]:
        name = r.get("label") or r["key"]
        if r["key"] != name:
            name = f'{name} ({r["key"]})'
        line(_csv_cell(name), r)
    t = report["totals"]
    line("TOTAL", t)
    if report.get("truncated"):
        w.writerow([f"NOTE: report hit the {MAX_REPORT_SCAN}-row scan limit; narrow the date range for complete figures"])
    return buf.getvalue()
