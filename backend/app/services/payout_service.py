"""Payout destination masking and withdrawal invoice files.

Invoices are kept in the existing `export_jobs` table/collection (it already
stores file content) so no new table is needed in either storage backend. The
reserved publisher_id keeps them out of every publisher's Export Center.
"""
import base64
import binascii
import re
from datetime import datetime, timezone

from pymongo.errors import PyMongoError

from app.core.exceptions import NotFoundError, ServiceUnavailableError, ValidationAppError
from app.db.mongodb import get_database

_COLLECTION = "export_jobs"
_OWNER = "__withdrawal_invoice__"
MAX_INVOICE_BYTES = 2 * 1024 * 1024
_TYPES = {
    "pdf": (b"%PDF", "application/pdf"),
    "png": (b"\x89PNG", "image/png"),
    "jpg": (b"\xff\xd8\xff", "image/jpeg"),
    "jpeg": (b"\xff\xd8\xff", "image/jpeg"),
}


def mask_payout(details: dict | None) -> dict | None:
    if not details:
        return None
    out = dict(details)
    number = out.get("account_number")
    if number:
        out["account_number"] = "XXXX" + number[-4:]
    upi = out.get("upi_id")
    if upi and "@" in upi:
        name, _, handle = upi.partition("@")
        out["upi_id"] = f"{name[:2]}***@{handle}"
    return out


def _job_id(withdrawal_id: str) -> str:
    return f"WDINV-{withdrawal_id}"


async def save_invoice(withdrawal_id: str, filename: str, data_base64: str) -> str:
    safe = re.sub(r"[^A-Za-z0-9._ -]", "_", filename or "").strip()[-80:]
    ext = safe.rsplit(".", 1)[-1].lower() if "." in safe else ""
    if ext not in _TYPES:
        raise ValidationAppError("Invoice must be a PDF, PNG or JPG file")
    try:
        raw = base64.b64decode(data_base64, validate=True)
    except (binascii.Error, ValueError):
        raise ValidationAppError("The invoice file could not be read")
    if not raw or len(raw) > MAX_INVOICE_BYTES:
        raise ValidationAppError("Invoice must be 2 MB or smaller")
    if not raw.startswith(_TYPES[ext][0]):
        raise ValidationAppError("The file content does not match its extension")
    now = datetime.now(timezone.utc)
    doc = {
        "job_id": _job_id(withdrawal_id), "publisher_id": _OWNER, "kind": "withdrawal_invoice",
        "format": ext, "filters": {"filename": safe}, "status": "COMPLETED", "records": 0,
        "truncated": False, "error": None, "content": data_base64, "created_at": now, "completed_at": now,
    }
    try:
        col = get_database()[_COLLECTION]
        await col.delete_one({"job_id": doc["job_id"]})
        await col.insert_one(dict(doc))
    except PyMongoError as exc:
        raise ServiceUnavailableError("Invoice store unavailable") from exc
    return safe


async def load_invoice(withdrawal_id: str) -> tuple[bytes, str, str]:
    try:
        doc = await get_database()[_COLLECTION].find_one({"job_id": _job_id(withdrawal_id), "publisher_id": _OWNER})
    except PyMongoError as exc:
        raise ServiceUnavailableError("Invoice store unavailable") from exc
    if doc is None:
        raise NotFoundError("No invoice has been uploaded for this withdrawal")
    return base64.b64decode(doc["content"]), doc["filters"]["filename"], _TYPES[doc["format"]][1]
