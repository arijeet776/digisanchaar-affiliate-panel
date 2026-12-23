export interface PayoutDetails {
  method: "upi" | "bank";
  holder_name: string;
  upi_id?: string;
  account_number?: string;
  ifsc?: string;
  bank_name?: string;
}

export interface PaymentDetails {
  payment_mode?: string;
  payment_date?: string;
  invoice_number?: string;
  note?: string;
}

export interface Withdrawal {
  withdrawal_id: string;
  publisher_id: string;
  manager_id?: string | null;
  amount: string;
  status: string;
  reference: string | null;
  rejection_reason: string | null;
  payout: PayoutDetails | null;
  payment: PaymentDetails | null;
  invoice_name: string | null;
  requested_at: string;
  updated_at: string;
}

export const formatPayoutTarget = (p: PayoutDetails | null) =>
  !p ? "Not provided" : p.method === "upi" ? `UPI · ${p.upi_id}` : `Bank · ${p.account_number} · ${p.ifsc}`;
