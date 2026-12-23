import re
from datetime import date
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, Field, field_validator, model_validator


class PayoutDetails(BaseModel):
    """Where the publisher wants the money: a UPI ID or a bank account."""
    method: Literal["upi", "bank"]
    holder_name: str = Field(min_length=2, max_length=80)
    upi_id: str | None = None
    account_number: str | None = None
    ifsc: str | None = None
    bank_name: str | None = Field(default=None, max_length=80)

    @model_validator(mode="after")
    def _check(self):
        self.holder_name = self.holder_name.strip()
        if len(self.holder_name) < 2:
            raise ValueError("Enter the account holder name")
        if self.method == "upi":
            self.upi_id = (self.upi_id or "").strip()
            if not re.fullmatch(r"[A-Za-z0-9._-]{2,256}@[A-Za-z][A-Za-z0-9.-]{1,63}", self.upi_id):
                raise ValueError("Enter a valid UPI ID, for example name@bank")
            self.account_number = self.ifsc = self.bank_name = None
        else:
            self.account_number = (self.account_number or "").strip()
            self.ifsc = (self.ifsc or "").strip().upper()
            if not re.fullmatch(r"[0-9]{9,18}", self.account_number):
                raise ValueError("Account number must be 9 to 18 digits")
            if not re.fullmatch(r"[A-Z]{4}0[A-Z0-9]{6}", self.ifsc):
                raise ValueError("Enter a valid 11-character IFSC code")
            self.bank_name = (self.bank_name or "").strip()
            if len(self.bank_name) < 2:
                raise ValueError("Enter the bank name")
            self.upi_id = None
        return self


class WithdrawalRequestBody(BaseModel):
    # Decimal (not float) at the JSON boundary — pydantic v2 parses a JSON
    # number straight into Decimal without going through a binary float,
    # so `100.10` in the request body can never become `100.09999...`
    # before it reaches financial_service.to_money's precision check.
    amount: Decimal = Field(gt=0, allow_inf_nan=False)
    idempotency_key: str | None = None
    payout: PayoutDetails


class RejectWithdrawalBody(BaseModel):
    reason: str

    @field_validator("reason")
    @classmethod
    def _non_empty(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("A rejection reason is required")
        return v


class MarkPaidBody(BaseModel):
    reference: str = Field(min_length=4, max_length=64)  # UTR / transaction ID
    payment_mode: Literal["UPI", "IMPS", "NEFT", "RTGS", "Other"] = "Other"
    payment_date: date | None = None
    invoice_number: str | None = Field(default=None, max_length=64)
    note: str | None = Field(default=None, max_length=500)

    @field_validator("reference")
    @classmethod
    def _reference(cls, v: str) -> str:
        v = v.strip()
        if len(v) < 4:
            raise ValueError("Enter the UTR / transaction ID")
        return v


class InvoiceUploadBody(BaseModel):
    filename: str = Field(min_length=1, max_length=200)
    data_base64: str = Field(min_length=1, max_length=2_900_000)


class ReverseEarningBody(BaseModel):
    reason: str

    @field_validator("reason")
    @classmethod
    def _non_empty(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("A reason is required")
        return v


class AdjustmentBody(BaseModel):
    publisher_id: str
    amount: Decimal = Field(gt=0, allow_inf_nan=False)
    direction: str  # 'credit' | 'debit'
    reason: str

    @field_validator("reason")
    @classmethod
    def _non_empty(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("A reason is required")
        return v
