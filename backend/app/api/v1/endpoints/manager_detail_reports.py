"""Manager detailed click / conversion reports — scoped to the Manager's OWN
publishers. The scope (manager_id) is pinned server-side from the session and
is never read from the request, so a Manager cannot widen it. Advertiser
revenue and margin are not exposed to Managers here."""
from fastapi import APIRouter, Depends, Query, Response

from app.core.enums import Role
from app.core.exceptions import ForbiddenError, NotFoundError
from app.core.rbac import CurrentUser, require_role
from app.db import manager_repository
from app.services import admin_detail_report_service as svc

router = APIRouter()
_manager_only = require_role(Role.MANAGER)


async def _scope(user: CurrentUser) -> str:
    profile = await manager_repository.get_manager_by_user_id(user.user_id)
    if profile is None:
        raise ForbiddenError("Manager profile not found for current user")
    return profile["manager_id"]


@router.get("/clicks")
async def clicks(
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=200),
    date_from: str | None = None,
    date_to: str | None = None,
    publisher_id: str | None = None,
    campaign_id: str | None = None,
    search: str | None = Query(default=None, max_length=120),
    user: CurrentUser = Depends(_manager_only),
):
    return await svc.list_clicks(
        page=page, page_size=page_size, date_from=date_from, date_to=date_to, publisher_id=publisher_id,
        campaign_id=campaign_id, search=search, manager_id=await _scope(user),
    )


@router.get("/conversions")
async def conversions(
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=200),
    date_from: str | None = None,
    date_to: str | None = None,
    publisher_id: str | None = None,
    campaign_id: str | None = None,
    search: str | None = Query(default=None, max_length=120),
    event: str | None = Query(default=None, max_length=120),
    approval_status: str | None = None,
    user: CurrentUser = Depends(_manager_only),
):
    return await svc.list_conversions(
        page=page, page_size=page_size, date_from=date_from, date_to=date_to, publisher_id=publisher_id,
        campaign_id=campaign_id, search=search, event=event, approval_status=approval_status,
        manager_id=await _scope(user), hide_financials=True,
    )


@router.get("/{kind}/export.csv")
async def export(
    kind: str,
    date_from: str | None = None,
    date_to: str | None = None,
    publisher_id: str | None = None,
    campaign_id: str | None = None,
    search: str | None = Query(default=None, max_length=120),
    event: str | None = Query(default=None, max_length=120),
    approval_status: str | None = None,
    user: CurrentUser = Depends(_manager_only),
):
    if kind not in ("clicks", "conversions"):
        raise NotFoundError("Unknown report")
    body, _n, truncated = await svc.export_csv(
        kind, date_from=date_from, date_to=date_to, publisher_id=publisher_id, campaign_id=campaign_id,
        search=search, event=event, approval_status=approval_status,
        manager_id=await _scope(user), hide_financials=True,
    )
    return Response(body, media_type="text/csv", headers={
        "Content-Disposition": f'attachment; filename="digisanchaar-manager-detailed-{kind}.csv"',
        "X-Report-Truncated": "true" if truncated else "false",
    })
