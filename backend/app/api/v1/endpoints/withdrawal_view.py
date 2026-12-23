"""One JSON shape for a withdrawal row, shared by publisher and admin endpoints."""
import json

from app.services.payout_service import mask_payout


def _obj(value):
    # Postgres returns JSONB as text; the REST storage adapter returns objects.
    return json.loads(value) if isinstance(value, str) else value


def _iso(value):
    return value.isoformat() if hasattr(value, "isoformat") else value


def serialize_withdrawal(w: dict, *, full: bool) -> dict:
    """`full` (Super Admin only) includes the unmasked account number / UPI ID."""
    payout = _obj(w.get("payout_details"))
    return {
        "withdrawal_id": w["withdrawal_id"],
        "publisher_id": w["publisher_id"],
        "manager_id": w.get("manager_id"),
        "amount": str(w["amount"]),
        "currency": w["currency"],
        "status": w["status"],
        "reference": w.get("reference"),
        "rejection_reason": w.get("rejection_reason"),
        "payout": payout if full else mask_payout(payout),
        "payment": _obj(w.get("payment_details")),
        "invoice_name": w.get("invoice_name"),
        "requested_at": _iso(w["requested_at"]),
        "updated_at": _iso(w["updated_at"]),
    }
