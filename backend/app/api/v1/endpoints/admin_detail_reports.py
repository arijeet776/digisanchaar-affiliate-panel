"""Super Admin detailed click / conversion reports (full columns, all publishers)."""
from fastapi import APIRouter, Depends, Query, Response

from app.core.enums import Role
from app.core.rbac import CurrentUser, require_role
from app.services import admin_detail_report_service as svc

router = APIRouter()
_super_admin_only = require_role(Role.SUPER_ADMIN)


@router.get("/clicks")
async def detailed_clicks(
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=200),
    date_from: str | None = None,
    date_to: str | None = None,
    publisher_id: str | None = None,
    campaign_id: str | None = None,
    search: str | None = Query(default=None, max_length=120),
    user: CurrentUser = Depends(_super_admin_only),
):
    return await svc.list_clicks(page=page, page_size=page_size, date_from=date_from, date_to=date_to,
                                 publisher_id=publisher_id, campaign_id=campaign_id, search=search)


@router.get("/conversions")
async def detailed_conversions(
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=200),
    date_from: str | None = None,
    date_to: str | None = None,
    publisher_id: str | None = None,
    campaign_id: str | None = None,
    search: str | None = Query(default=None, max_length=120),
    event: str | None = Query(default=None, max_length=120),
    approval_status: str | None = None,
    user: CurrentUser = Depends(_super_admin_only),
):
    return await svc.list_conversions(page=page, page_size=page_size, date_from=date_from, date_to=date_to,
                                      publisher_id=publisher_id, campaign_id=campaign_id, search=search,
                                      event=event, approval_status=approval_status)


@router.get("/{kind}/export.csv")
async def detailed_export(
    kind: str,
    date_from: str | None = None,
    date_to: str | None = None,
    publisher_id: str | None = None,
    campaign_id: str | None = None,
    search: str | None = Query(default=None, max_length=120),
    event: str | None = Query(default=None, max_length=120),
    approval_status: str | None = None,
    user: CurrentUser = Depends(_super_admin_only),
):
    if kind not in ("clicks", "conversions"):
        from app.core.exceptions import NotFoundError
        raise NotFoundError("Unknown report")
    body, _n, truncated = await svc.export_csv(kind, date_from=date_from, date_to=date_to, publisher_id=publisher_id,
                                               campaign_id=campaign_id, search=search, event=event,
                                               approval_status=approval_status)
    return Response(body, media_type="text/csv", headers={
        "Content-Disposition": f'attachment; filename="digisanchaar-detailed-{kind}.csv"',
        "X-Report-Truncated": "true" if truncated else "false",
    })
