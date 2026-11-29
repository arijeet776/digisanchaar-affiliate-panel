"""
Login / refresh / logout / password reset orchestration.

Refresh (spec §10, and Part 1 review point 4 "carried forward" into Part 2):
decode -> look up the session by jti -> confirm it's not revoked/expired ->
re-check the user's CURRENT status in the DB -> only then rotate (revoke old
session, issue a new session + token pair). A deactivated user's refresh
token is rejected even though the JWT itself is still cryptographically
valid — the session lookup and the fresh DB status check are what make
that true, not anything about the token's signature or expiry.
"""
from app.core import audit_actions
from app.core.email_utils import normalize_email
from app.core.enums import AccountStatus, OTPPurpose
from app.core.exceptions import NotFoundError, UnauthorizedError
from app.core.security import (
    create_access_token,
    create_refresh_token,
    decode_token,
    hash_password,
    verify_password,
)
from app.db import session_repository, user_repository
from app.db.audit_repository import record as audit_record
from app.db.mongodb import get_database
from app.services import email_service, otp_service


_STATUS_MESSAGES = {
    AccountStatus.PENDING: "Your account is awaiting approval. You will be able to sign in as soon as it has been approved.",
    AccountStatus.REJECTED: "Your registration was not approved. Please contact support if you would like more information.",
    AccountStatus.SUSPENDED: "Your account has been suspended. Please contact support to restore access.",
    AccountStatus.DEACTIVATED: "This account has been closed. Please contact support if you believe this is a mistake.",
}

NO_ACCOUNT_MESSAGE = "We could not find an account with this email address. Please check the address or register for a new account."
WRONG_PASSWORD_MESSAGE = "The password you entered is incorrect. Please try again, or use \"Forgot password\" to reset it."


class LoginResult:
    def __init__(self, access_token: str, refresh_token: str, user):
        self.access_token = access_token
        self.refresh_token = refresh_token
        self.user = user


async def _issue_session(user_id: str, role: str) -> tuple[str, str]:
    refresh, jti = create_refresh_token(user_id, role)
    await session_repository.create_session(user_id, jti)
    # Access token is bound to this session (sid == refresh jti).
    access = create_access_token(user_id, role, sid=jti)
    return access, refresh


async def login(email: str, password: str) -> LoginResult:
    email = normalize_email(email)
    user = await user_repository.get_user_by_email(email)

    # Product decision: the sign-in screen tells people exactly what went wrong
    # (no account vs. wrong password) instead of one generic line. Brute-force
    # protection stays in the login rate limit, not in vague wording.
    if user is None:
        await audit_record(audit_actions.LOGIN_FAILED, actor_user_id=None, metadata={"email": email, "reason": "no_account"})
        raise UnauthorizedError(NO_ACCOUNT_MESSAGE)
    if not verify_password(password, user.password_hash):
        await audit_record(audit_actions.LOGIN_FAILED, actor_user_id=user.id, target_user_id=user.id,
                           metadata={"email": email, "reason": "wrong_password"})
        raise UnauthorizedError(WRONG_PASSWORD_MESSAGE)

    if user.account_status != AccountStatus.ACTIVE:
        # Safe to be specific here (spec §7 draws the enumeration line at
        # *unauthenticated* lookups) — the caller has already proven they
        # know the password, so confirming status isn't an enumeration leak.
        await audit_record(audit_actions.LOGIN_FAILED, actor_user_id=user.id, target_user_id=user.id,
                            metadata={"reason": user.account_status.value})
        raise UnauthorizedError(_STATUS_MESSAGES.get(user.account_status, "Your account is currently unavailable. Please contact support."))

    access, refresh = await _issue_session(user.id, user.role.value)
    await audit_record(audit_actions.LOGIN_SUCCESS, actor_user_id=user.id, target_user_id=user.id)
    return LoginResult(access, refresh, user)


async def refresh(refresh_token: str) -> tuple[str, str]:
    payload = decode_token(refresh_token, expected_type="refresh")
    user_id, jti = payload.get("sub"), payload.get("jti")
    if not user_id or not jti:
        raise UnauthorizedError("Your session has expired. Please sign in again.")

    session = await session_repository.get_session(jti)
    if not session_repository.is_session_live(session):
        raise UnauthorizedError("Your session has expired. Please sign in again.")

    user = await user_repository.get_user_by_id(user_id)
    if user is None or user.account_status != AccountStatus.ACTIVE:
        await session_repository.revoke_session(jti)
        await audit_record(audit_actions.REFRESH_DENIED_INACTIVE_USER, actor_user_id=user_id, target_user_id=user_id)
        raise UnauthorizedError("Your account is not active. Please contact support.")

    # Rotation: the old session is spent the moment it's used to refresh.
    await session_repository.revoke_session(jti)
    return await _issue_session(user.id, user.role.value)


async def logout(refresh_token: str) -> None:
    try:
        payload = decode_token(refresh_token, expected_type="refresh")
    except UnauthorizedError:
        # An already-invalid/expired token has nothing live to revoke —
        # logging out is still a success from the caller's point of view.
        return
    jti = payload.get("jti")
    user_id = payload.get("sub")
    if jti:
        revoked = await session_repository.revoke_session(jti)
        if revoked:
            await audit_record(audit_actions.LOGOUT, actor_user_id=user_id, target_user_id=user_id)


async def request_password_reset(email: str) -> None:
    """
    Always returns None / no exception, regardless of whether the account
    exists — the generic response is constructed by the endpoint, not here
    (spec §16/§51: never reveal account existence from this flow).
    """
    email = normalize_email(email)
    user = await user_repository.get_user_by_email(email)
    if user is None:
        return

    await otp_service.send_otp(user.id, email, OTPPurpose.PASSWORD_RESET)
    await audit_record(audit_actions.PASSWORD_RESET_REQUESTED, actor_user_id=user.id, target_user_id=user.id)


async def reset_password(email: str, otp_code: str, new_password: str) -> None:
    email = normalize_email(email)
    user = await user_repository.get_user_by_email(email)
    if user is None:
        raise UnauthorizedError("That code is incorrect or has expired. Please request a new one.")

    result = await otp_service.verify_otp(user.id, OTPPurpose.PASSWORD_RESET, otp_code)
    if not result.success:
        raise UnauthorizedError("That code is incorrect or has expired. Please request a new one.")

    db = get_database()
    from bson import ObjectId
    from datetime import datetime, timezone

    await db["users"].update_one(
        {"_id": ObjectId(user.id)},
        {"$set": {"password_hash": hash_password(new_password), "updated_at": datetime.now(timezone.utc)}},
    )
    # Security policy: a password change invalidates existing sessions (spec §16/§43).
    await session_repository.revoke_all_sessions_for_user(user.id)
    await audit_record(audit_actions.PASSWORD_CHANGED, actor_user_id=user.id, target_user_id=user.id)


async def admin_reset_password(target_user_id: str, actor_user_id: str) -> str:
    """A Super Admin / that Publisher's Manager sets a brand-new password
    for a user who cannot complete the self-service OTP email flow (e.g.
    SMTP not yet configured, or they lost access to that inbox).

    Generates a fresh random password, stores only its hash, and returns
    the plaintext exactly once so the caller can relay it to the user
    through a channel of their choosing (phone call, WhatsApp, etc.) — it
    is never logged, audited in plaintext, or retrievable again afterwards.
    Existing sessions are revoked, same as the self-service reset."""
    import secrets
    from bson import ObjectId
    from datetime import datetime, timezone

    user = await user_repository.get_user_by_id(target_user_id)
    if user is None:
        raise NotFoundError("User not found")

    new_password = secrets.token_urlsafe(9)  # ~12 chars, meets the signup password policy (length + mixed charset odds are effectively certain at this length, but see note below)
    # token_urlsafe can occasionally omit a digit/uppercase/special char that
    # the signup policy requires; pad deterministically so the generated
    # password always satisfies it regardless of what the account type needs.
    new_password = f"{new_password}A1!"

    db = get_database()
    await db["users"].update_one(
        {"_id": ObjectId(target_user_id)},
        {"$set": {"password_hash": hash_password(new_password), "updated_at": datetime.now(timezone.utc)}},
    )
    await session_repository.revoke_all_sessions_for_user(target_user_id)
    await audit_record(
        audit_actions.PASSWORD_CHANGED, actor_user_id=actor_user_id, target_user_id=target_user_id,
        metadata={"admin_reset": True},
    )
    return new_password
