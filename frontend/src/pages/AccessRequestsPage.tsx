import { useEffect, useState } from "react";
import { api, ApiError } from "../api/client";
import { AppShell } from "../components/AppShell";
import { EmptyState, ErrorBanner, Modal, Pagination, StatusBadge } from "../components/Common";

interface EventPayout { event_name: string; default_payout: number }
interface Row {
  access_id: string;
  campaign_id: string;
  campaign_name: string | null;
  publisher_id: string;
  publisher_name: string | null;
  status: string;
  requested_at: string;
  events: EventPayout[];
  custom_payouts: Record<string, number> | null;
}
const PAGE_SIZE = 20;

export function AccessRequestsPage() {
  const [items, setItems] = useState<Row[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("pending");
  const [error, setError] = useState<string | null>(null);
  const [payoutFor, setPayoutFor] = useState<Row | null>(null);
  const [payoutValues, setPayoutValues] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  function load() {
    api
      .get<{ items: Row[]; total: number }>("/campaign-access/applications", { status: status || undefined, page, page_size: PAGE_SIZE })
      .then((r) => { setItems(r.data.items); setTotal(r.data.total); })
      .catch((e) => setError(e instanceof ApiError ? e.message : "Failed to load requests"));
  }
  useEffect(load, [page, status]);

  async function decide(id: string, action: "approve" | "reject", customPayouts?: Record<string, number>) {
    setError(null);
    try {
      await api.post(`/campaign-access/applications/${id}/${action}`, customPayouts ? { custom_payouts: customPayouts } : {});
      load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Action failed");
    }
  }

  function openPayoutModal(row: Row) {
    const initial: Record<string, string> = {};
    for (const ev of row.events) {
      const existing = row.custom_payouts?.[ev.event_name.toLowerCase()];
      initial[ev.event_name] = existing != null ? String(existing) : String(ev.default_payout);
    }
    setPayoutValues(initial);
    setPayoutFor(row);
  }

  async function confirmApproveWithPayout() {
    if (!payoutFor) return;
    setSaving(true);
    setError(null);
    const customPayouts: Record<string, number> = {};
    for (const ev of payoutFor.events) {
      const raw = payoutValues[ev.event_name];
      const num = Number(raw);
      // Only send an override when it differs from the campaign's own default —
      // an unchanged value just falls through to that default on the backend.
      if (raw !== "" && !Number.isNaN(num) && num !== ev.default_payout) {
        customPayouts[ev.event_name] = num;
      }
    }
    try {
      if (payoutFor.status === "approved") {
        // Already approved: adjust the payout override in place, no re-approval.
        await api.patch(`/campaign-access/applications/${payoutFor.access_id}/payout`, { custom_payouts: customPayouts });
        load();
      } else {
        await decide(payoutFor.access_id, "approve", Object.keys(customPayouts).length ? customPayouts : undefined);
      }
      setPayoutFor(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not save payout");
    } finally {
      setSaving(false);
    }
  }

  return (
    <AppShell title="Access Requests">
      <div className="qx-page-header">
        <div>
          <div className="qx-page-title">Access Requests</div>
          <div className="qx-page-subtitle">Publishers requesting to promote campaigns that require approval.</div>
        </div>
        <select className="qx-select" value={status} onChange={(e) => { setPage(1); setStatus(e.target.value); }} aria-label="Filter status">
          <option value="pending">Pending</option>
          <option value="approved">Approved</option>
          <option value="rejected">Rejected</option>
          <option value="">All</option>
        </select>
      </div>
      <ErrorBanner message={error} />
      {items.length === 0 ? <EmptyState message="No requests." /> : (
        <div className="qx-table-wrap">
          <table className="qx-table">
            <thead><tr><th>Publisher</th><th>Campaign</th><th>Requested</th><th>Payout</th><th>Status</th><th /></tr></thead>
            <tbody>
              {items.map((r) => (
                <tr key={r.access_id}>
                  <td>{r.publisher_name ?? r.publisher_id}</td>
                  <td>{r.campaign_name ?? r.campaign_id} <span style={{ color: "var(--text-muted)" }}>#{r.campaign_id}</span></td>
                  <td>{new Date(r.requested_at).toLocaleString()}</td>
                  <td>
                    {r.custom_payouts && Object.keys(r.custom_payouts).length > 0 ? (
                      <span className="qx-tag ok" title="This publisher has a custom payout for this campaign">Custom</span>
                    ) : (
                      <span style={{ color: "var(--text-muted)" }}>Default</span>
                    )}
                  </td>
                  <td><StatusBadge status={r.status} /></td>
                  <td style={{ textAlign: "right" }}>
                    {r.status !== "approved" && (
                      <>
                        <button className="qx-btn qx-btn-primary qx-btn-sm" onClick={() => openPayoutModal(r)}>Approve</button>{" "}
                        {r.status === "pending" && <button className="qx-btn qx-btn-sm" onClick={() => decide(r.access_id, "reject")}>Reject</button>}
                      </>
                    )}
                    {r.status === "approved" && (
                      <button className="qx-btn qx-btn-sm" onClick={() => openPayoutModal(r)}>Edit payout</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pagination page={page} pageSize={PAGE_SIZE} total={total} onChange={setPage} />

      {payoutFor && (
        <Modal
          title={`${payoutFor.status === "approved" ? "Edit payout for" : "Approve"} ${payoutFor.publisher_name ?? payoutFor.publisher_id}`}
          onClose={() => setPayoutFor(null)}
        >
          <p className="qx-hint">
            Every publisher's reach is different — set this publisher's own payout per event for
            <strong> {payoutFor.campaign_name ?? payoutFor.campaign_id}</strong>, or leave a field as-is to use the campaign's default.
          </p>
          {payoutFor.events.length === 0 ? (
            <EmptyState message="This campaign has no events configured yet." />
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 10, margin: "16px 0" }}>
              {payoutFor.events.map((ev) => (
                <label key={ev.event_name} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                  <span>{ev.event_name} <span className="qx-hint">(default ₹{ev.default_payout})</span></span>
                  <input
                    className="qx-input" type="number" min={0} step="0.01" style={{ maxWidth: 140 }}
                    value={payoutValues[ev.event_name] ?? ""}
                    onChange={(e) => setPayoutValues((v) => ({ ...v, [ev.event_name]: e.target.value }))}
                  />
                </label>
              ))}
            </div>
          )}
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <button className="qx-btn qx-btn-sm" onClick={() => setPayoutFor(null)} disabled={saving}>Cancel</button>
            <button className="qx-btn qx-btn-primary qx-btn-sm" onClick={confirmApproveWithPayout} disabled={saving}>
              {saving ? "Saving…" : payoutFor.status === "approved" ? "Save payout" : "Approve"}
            </button>
          </div>
        </Modal>
      )}
    </AppShell>
  );
}
