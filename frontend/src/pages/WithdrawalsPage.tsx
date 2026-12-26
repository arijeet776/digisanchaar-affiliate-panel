import { Spinner } from "../components/Spinner";
import { useEffect, useState, type FormEvent } from "react";
import { AppShell } from "../components/AppShell";
import { EmptyState, ErrorBanner, Modal, Pagination, StatusBadge } from "../components/Common";
import { WithdrawalDetails } from "../components/WithdrawalDetails";
import { api, ApiError } from "../api/client";
import { formatPayoutTarget, type Withdrawal } from "../api/withdrawals";
import { useAutoRefresh } from "../lib/useAutoRefresh";

const PAGE_SIZE = 20;
const BASE = "/admin/financials/withdrawals";
const STATUSES = [
  ["", "All"], ["requested", "Requested"], ["approved", "Approved"], ["paid", "Paid"],
  ["rejected", "Rejected"], ["cancelled", "Cancelled"],
];

const fail = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

async function uploadInvoice(id: string, file: File) {
  if (file.size > 2 * 1024 * 1024) throw new ApiError(422, "VALIDATION_ERROR", "Invoice must be 2 MB or smaller");
  await api.post(`${BASE}/${id}/invoice`, { filename: file.name, data_base64: await readBase64(file) });
}

export function WithdrawalsPage() {
  const [items, setItems] = useState<Withdrawal[] | null>(null);
  const [total, setTotal] = useState(0);
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<Withdrawal | null>(null);
  const [payTarget, setPayTarget] = useState<Withdrawal | null>(null);
  const [rejectTarget, setRejectTarget] = useState<Withdrawal | null>(null);
  const [reason, setReason] = useState("");

  function load() {
    api.get<{ items: Withdrawal[]; total: number }>(BASE, { status: status || undefined, page, page_size: PAGE_SIZE })
      .then((r) => { setItems(r.data.items); setTotal(r.data.total); })
      .catch((e) => setError(fail(e, "Failed to load withdrawals")));
  }
  useEffect(load, [status, page]);
  useAutoRefresh(load);

  async function approve(w: Withdrawal) {
    setError(null);
    try {
      const r = await api.post<Withdrawal>(`${BASE}/${w.withdrawal_id}/approve`);
      load();
      setPayTarget(r.data); // go straight to the payment form; it can be closed and filled later
    } catch (e) {
      setError(fail(e, "Approve failed"));
    }
  }

  async function reject() {
    if (!rejectTarget) return;
    try {
      await api.post(`${BASE}/${rejectTarget.withdrawal_id}/reject`, { reason });
      setRejectTarget(null);
      setReason("");
      load();
    } catch (e) {
      setError(fail(e, "Reject failed"));
    }
  }

  async function attach(w: Withdrawal, file: File | undefined) {
    if (!file) return;
    setError(null);
    try {
      await uploadInvoice(w.withdrawal_id, file);
      load();
    } catch (e) {
      setError(fail(e, "Invoice upload failed"));
    }
  }

  return (
    <AppShell title="Withdrawals">
      <div className="qx-page-header">
        <div>
          <div className="qx-page-title">Withdrawals</div>
          <div className="qx-page-subtitle">Review payout requests, record payments and attach invoices.</div>
        </div>
      </div>
      <ErrorBanner message={error} />

      <div className="qx-range-pills" style={{ marginBottom: 14, flexWrap: "wrap" }}>
        {STATUSES.map(([key, label]) => (
          <button key={key} type="button" className={status === key ? "active" : ""}
            onClick={() => { setStatus(key); setPage(1); }}>{label}</button>
        ))}
      </div>

      {items === null ? <Spinner /> : items.length === 0 ? (
        <EmptyState message="No withdrawal requests here." />
      ) : (
        <div className="qx-table-wrap">
          <table className="qx-table">
            <thead><tr><th>Publisher</th><th>Amount</th><th>Pay to</th><th>Status</th><th>Requested</th><th>Actions</th></tr></thead>
            <tbody>
              {items.map((w) => (
                <tr key={w.withdrawal_id}>
                  <td>{w.publisher_id}</td>
                  <td className="qx-amount">₹{w.amount}</td>
                  <td>
                    <div>{w.payout?.holder_name ?? "—"}</div>
                    <div className="qx-hint">{formatPayoutTarget(w.payout)}</div>
                  </td>
                  <td><StatusBadge status={w.status} /></td>
                  <td>{new Date(w.requested_at).toLocaleString("en-IN")}</td>
                  <td>
                    <div className="qx-table-actions">
                      <button className="qx-btn qx-btn-sm" onClick={() => setView(w)}>View</button>
                      {(w.status === "requested" || w.status === "under_review") && (
                        <>
                          <button className="qx-btn qx-btn-sm qx-btn-primary" onClick={() => approve(w)}>Approve</button>
                          <button className="qx-btn qx-btn-sm qx-btn-danger" onClick={() => setRejectTarget(w)}>Reject</button>
                        </>
                      )}
                      {w.status === "approved" && (
                        <button className="qx-btn qx-btn-sm qx-btn-primary" onClick={() => setPayTarget(w)}>Record payment</button>
                      )}
                      {(w.status === "approved" || w.status === "paid") && (
                        <label className="qx-btn qx-btn-sm">
                          {w.invoice_name ? "Replace invoice" : "Upload invoice"}
                          <input type="file" accept=".pdf,.png,.jpg,.jpeg" hidden
                            onChange={(e) => { void attach(w, e.target.files?.[0]); e.target.value = ""; }} />
                        </label>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pagination page={page} pageSize={PAGE_SIZE} total={total} onChange={setPage} />

      {view && (
        <WithdrawalDetails withdrawal={view} invoicePath={`${BASE}/${view.withdrawal_id}/invoice`} onClose={() => setView(null)} />
      )}
      {payTarget && (
        <PaymentModal withdrawal={payTarget} onClose={() => setPayTarget(null)}
          onDone={(warning) => { setPayTarget(null); setError(warning); load(); }} />
      )}
      {rejectTarget && (
        <Modal title="Reject withdrawal" onClose={() => setRejectTarget(null)}>
          <div className="qx-field">
            <label htmlFor="reject-reason">Reason (shown to the publisher)</label>
            <textarea id="reject-reason" className="qx-textarea" value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
          <button className="qx-btn qx-btn-danger" disabled={!reason.trim()} onClick={reject}>Reject request</button>
        </Modal>
      )}
    </AppShell>
  );
}

function PaymentModal({ withdrawal: w, onClose, onDone }: {
  withdrawal: Withdrawal; onClose: () => void; onDone: (warning: string | null) => void;
}) {
  const [mode, setMode] = useState(w.payout?.method === "bank" ? "IMPS" : "UPI");
  const [reference, setReference] = useState("");
  const [date, setDate] = useState(() => new Date().toLocaleDateString("en-CA"));
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [note, setNote] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post(`${BASE}/${w.withdrawal_id}/mark-paid`, {
        reference: reference.trim(), payment_mode: mode, payment_date: date || null,
        invoice_number: invoiceNumber.trim() || null, note: note.trim() || null,
      });
    } catch (err) {
      setError(fail(err, "Could not record the payment"));
      setBusy(false);
      return;
    }
    let warning: string | null = null;
    if (file) {
      try {
        await uploadInvoice(w.withdrawal_id, file);
      } catch (err) {
        warning = `Payment saved, but the invoice was not uploaded: ${fail(err, "upload failed")}`;
      }
    }
    onDone(warning);
  }

  return (
    <Modal title={`Record payment · ₹${w.amount}`} onClose={onClose}>
      <ErrorBanner message={error} />
      <div className="qx-detail-row"><span>{w.payout?.holder_name ?? w.publisher_id}</span><strong>{formatPayoutTarget(w.payout)}</strong></div>
      <form onSubmit={submit}>
        <div className="qx-field">
          <label htmlFor="pay-mode">Payment mode</label>
          <select id="pay-mode" className="qx-select" value={mode} onChange={(e) => setMode(e.target.value)}>
            {["UPI", "IMPS", "NEFT", "RTGS", "Other"].map((m) => <option key={m}>{m}</option>)}
          </select>
        </div>
        <div className="qx-field">
          <label htmlFor="pay-ref">UTR / Transaction ID *</label>
          <input id="pay-ref" className="qx-input" required minLength={4} maxLength={64} value={reference} onChange={(e) => setReference(e.target.value)} />
        </div>
        <div className="qx-field">
          <label htmlFor="pay-date">Payment date</label>
          <input id="pay-date" className="qx-input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
        <div className="qx-field">
          <label htmlFor="pay-invoice-no">Invoice number</label>
          <input id="pay-invoice-no" className="qx-input" maxLength={64} value={invoiceNumber} onChange={(e) => setInvoiceNumber(e.target.value)} />
        </div>
        <div className="qx-field">
          <label htmlFor="pay-file">Invoice file (PDF, PNG, JPG · max 2 MB)</label>
          <input id="pay-file" className="qx-input" type="file" accept=".pdf,.png,.jpg,.jpeg" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </div>
        <div className="qx-field">
          <label htmlFor="pay-note">Note (visible to the publisher)</label>
          <textarea id="pay-note" className="qx-textarea" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <button className="qx-btn qx-btn-primary" type="submit" disabled={busy || reference.trim().length < 4}>
          {busy ? "Saving…" : "Mark as paid"}
        </button>
      </form>
    </Modal>
  );
}
