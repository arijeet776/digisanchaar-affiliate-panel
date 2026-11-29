"""
Email delivery, service-based per spec §45 — business endpoints call
`email_service.send(...)`, never a provider SDK directly, so a real
provider (SES/SendGrid/Postmark/a plain SMTP mailbox/etc.) can be dropped
in later by implementing the same interface without touching any endpoint
code.

Without SMTP_HOST configured (see app/config.py), the backend only LOGS
the email instead of sending it — this was the real cause of OTP codes
never reaching a user's inbox. Once SMTP_HOST/SMTP_USERNAME/SMTP_PASSWORD/
SMTP_FROM_EMAIL are set (any ordinary SMTP mailbox — no provider SDK, no
Resend/SendGrid account required), this module sends real email over
plain SMTP via Python's standard library.

Per spec §46, only these lifecycle emails exist. There is no generic
"send any email" business-endpoint entry point, and this module makes it a
one-line change per email type rather than sprinkling send calls everywhere.
"""
import asyncio
import logging
import smtplib
import ssl
from dataclasses import dataclass
from email.message import EmailMessage as MimeEmailMessage

from app.config import get_settings

logger = logging.getLogger("app.email")


@dataclass
class EmailMessage:
    to: str
    subject: str
    body: str


class EmailBackend:
    async def send(self, message: EmailMessage) -> None:  # pragma: no cover - interface
        raise NotImplementedError


class ConsoleEmailBackend(EmailBackend):
    """Logs instead of sending. Only used when no SMTP_HOST is configured."""

    async def send(self, message: EmailMessage) -> None:
        logger.warning(
            "SMTP_HOST not configured — email NOT sent, only logged: to=%s subject=%r. "
            "Set SMTP_HOST/SMTP_USERNAME/SMTP_PASSWORD/SMTP_FROM_EMAIL to actually deliver mail.",
            message.to, message.subject,
        )


class SMTPEmailBackend(EmailBackend):
    """Plain SMTP over STARTTLS (587) or implicit SSL (465). Works with any
    ordinary mailbox or SMTP relay — Hostinger mail, Gmail (app password),
    Zoho, Brevo, SendGrid's SMTP endpoint, your own mail server, etc."""

    def __init__(self, host: str, port: int, username: str | None, password: str | None,
                 use_tls: bool, use_ssl: bool, from_email: str, from_name: str) -> None:
        self._host = host
        self._port = port
        self._username = username
        self._password = password
        self._use_tls = use_tls
        self._use_ssl = use_ssl
        self._from_email = from_email
        self._from_name = from_name

    def _send_sync(self, message: EmailMessage) -> None:
        mime = MimeEmailMessage()
        mime["Subject"] = message.subject
        mime["From"] = f"{self._from_name} <{self._from_email}>"
        mime["To"] = message.to
        mime.set_content(message.body)

        context = ssl.create_default_context()
        if self._use_ssl:
            with smtplib.SMTP_SSL(self._host, self._port, context=context, timeout=20) as smtp:
                if self._username:
                    smtp.login(self._username, self._password or "")
                smtp.send_message(mime)
        else:
            with smtplib.SMTP(self._host, self._port, timeout=20) as smtp:
                if self._use_tls:
                    smtp.starttls(context=context)
                if self._username:
                    smtp.login(self._username, self._password or "")
                smtp.send_message(mime)

    async def send(self, message: EmailMessage) -> None:
        # smtplib is blocking; run it off the event loop so one slow mail
        # server never stalls a request handler.
        await asyncio.to_thread(self._send_sync, message)


def _build_backend() -> EmailBackend:
    settings = get_settings()
    if not settings.smtp_host:
        return ConsoleEmailBackend()
    return SMTPEmailBackend(
        host=settings.smtp_host,
        port=settings.smtp_port,
        username=settings.smtp_username,
        password=settings.smtp_password,
        use_tls=settings.smtp_use_tls,
        use_ssl=settings.smtp_use_ssl,
        from_email=settings.smtp_from_email or "",
        from_name=settings.smtp_from_name,
    )


_backend: EmailBackend = _build_backend()


async def _send(to: str, subject: str, body: str) -> None:
    try:
        await _backend.send(EmailMessage(to=to, subject=subject, body=body))
    except Exception as exc:  # noqa: BLE001 — email failure must never break the caller's business op
        logger.error("Email delivery failed to=%s subject=%r: %s", to, subject, exc)


async def send_manager_invite(to: str, invite_link: str) -> None:
    await _send(to, "You're invited to DigiSanchaar", f"Complete your manager signup: {invite_link}")


async def send_publisher_invite(to: str, invite_link: str) -> None:
    await _send(to, "You're invited to DigiSanchaar", f"Complete your publisher signup: {invite_link}")


async def send_otp(to: str, code: str, purpose_label: str) -> None:
    # Never log the raw code outside this ConsoleEmailBackend dev stand-in —
    # a real provider adapter must not log message bodies in production.
    await _send(to, "Your DigiSanchaar verification code", f"Your {purpose_label} code is {code}.\n\nIt expires in 10 minutes. If you did not request this code, you can safely ignore this email.\n\nDigiSanchaar")


async def send_manager_approved(to: str, manager_id: str) -> None:
    await _send(
        to,
        "Your DigiSanchaar manager account is approved",
        f"Welcome to DigiSanchaar,\n\nYour manager account has been approved. Your Manager ID is {manager_id}.\nYou can now sign in to your panel.\n\nThanks,\nDigiSanchaar",
    )


async def send_publisher_approved(to: str, publisher_id: str) -> None:
    await _send(
        to,
        "Your DigiSanchaar publisher account is approved",
        f"Welcome to DigiSanchaar,\n\nYour publisher account has been approved. Your Publisher ID is {publisher_id}.\nYou can now sign in to your panel and start browsing campaigns.\n\nThanks,\nDigiSanchaar",
    )


async def send_publisher_application_received(to: str, applicant_name: str, publisher_id: str, needs_manager: bool) -> None:
    """Lifecycle notice to the assigned Manager / Super Admin (Part 16.2.1). No secrets."""
    action = "Review it in Publisher Applications and assign a Manager when approving." if needs_manager else "Review it in your Publishers list."
    await _send(
        to,
        "New publisher application on DigiSanchaar",
        f"{applicant_name} (Publisher ID {publisher_id}) submitted a publisher application. {action}",
    )


async def send_publisher_assigned(to: str, publisher_name: str, publisher_id: str) -> None:
    await _send(
        to,
        "A publisher was assigned to you on DigiSanchaar",
        f"{publisher_name} (Publisher ID {publisher_id}) is now assigned to you.",
    )


async def send_password_reset_otp(to: str, code: str) -> None:
    await _send(to, "Reset your DigiSanchaar password", f"Your password reset code is {code}.\n\nIt expires in 10 minutes. If you did not request a password reset, please ignore this email; your password has not been changed.\n\nDigiSanchaar")


async def send_campaign_access_approved(to: str, publisher_name: str, campaign_name: str, campaign_id: str) -> None:
    """Publisher is cleared to promote a campaign (access approved or assigned by Admin/Manager)."""
    await _send(
        to,
        f"Access approved: {campaign_name}",
        f"Hi {publisher_name},\n\n"
        f"Your access to the campaign \"{campaign_name}\" (ID {campaign_id}) has been approved.\n"
        f"Log in to your DigiSanchaar panel to get your tracking link and start promoting.\n\n"
        f"Thanks,\nDigiSanchaar",
    )


async def send_withdrawal_approved(to: str, publisher_name: str, amount: str, withdrawal_id: str) -> None:
    """Withdrawal request approved; payment is being processed (not yet marked paid)."""
    await _send(
        to,
        f"Withdrawal approved: ₹{amount}",
        f"Hi {publisher_name},\n\n"
        f"Your withdrawal request {withdrawal_id} for ₹{amount} has been approved and is being processed.\n"
        f"You will get another email once the payment is sent.\n\n"
        f"Thanks,\nDigiSanchaar",
    )


async def send_withdrawal_paid(to: str, publisher_name: str, amount: str, withdrawal_id: str, reference: str | None) -> None:
    """Money has left the building — Super Admin marked the withdrawal paid."""
    ref_line = f"Payment reference: {reference}\n" if reference else ""
    await _send(
        to,
        f"Payment sent: ₹{amount}",
        f"Hi {publisher_name},\n\n"
        f"We have sent ₹{amount} for withdrawal {withdrawal_id}.\n"
        f"{ref_line}\nThanks,\nDigiSanchaar",
    )


async def send_withdrawal_rejected(to: str, publisher_name: str, amount: str, withdrawal_id: str, reason: str) -> None:
    """Withdrawal rejected; the held amount is returned to the wallet."""
    await _send(
        to,
        f"Withdrawal not approved: ₹{amount}",
        f"Hi {publisher_name},\n\n"
        f"Your withdrawal request {withdrawal_id} for ₹{amount} was not approved.\n"
        f"Reason: {reason}\n"
        f"The amount has been returned to your available balance.\n\n"
        f"Thanks,\nDigiSanchaar",
    )
