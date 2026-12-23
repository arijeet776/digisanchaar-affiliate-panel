import { useState } from "react";
import type { Withdrawal } from "../api/withdrawals";
import { downloadAuthed } from "../api/download";
import { Modal, StatusBadge } from "./Common";

/** Full record of one withdrawal: destination, payment proof and invoice. */
export function WithdrawalDetails({ withdrawal: w, invoicePath, onClose }: {
  withdrawal: Withdrawal; invoicePath: string; onClose: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const rows: [string, string | null | undefined][] = [
    ["Request ID", w.withdrawal_id],
    ["Amount", `₹${w.amount}`],
    ["Requested on", new Date(w.requested_at).toLocaleString("en-IN")],
    ["Method", w.payout ? (w.payout.method === "upi" ? "UPI" : "Bank transfer") : "Not provided"],
    ["Account holder", w.payout?.holder_name],
    ["UPI ID", w.payout?.upi_id],
    ["Account number", w.payout?.account_number],
    ["IFSC", w.payout?.ifsc],
    ["Bank", w.payout?.bank_name],
    ["Payment mode", w.payment?.payment_mode],
    ["UTR / Transaction ID", w.reference],
    ["Payment date", w.payment?.payment_date],
    ["Invoice number", w.payment?.invoice_number],
    ["Note", w.payment?.note],
    ["Rejection reason", w.rejection_reason],
  ];
  return (
    <Modal title="Withdrawal details" onClose={onClose}>
      <div style={{ marginBottom: 12 }}><StatusBadge status={w.status} /></div>
      {rows.filter(([, v]) => v).map(([label, value]) => (
        <div className="qx-detail-row" key={label}>
          <span>{label}</span>
          <strong>{value}</strong>
        </div>
      ))}
      {error && <div className="qx-hint">{error}</div>}
      {w.invoice_name && (
        <button type="button" className="qx-btn qx-btn-primary" style={{ marginTop: 14 }}
          onClick={() => downloadAuthed(invoicePath, w.invoice_name!).catch((e) => setError(e.message))}>
          Download invoice
        </button>
      )}
    </Modal>
  );
}
