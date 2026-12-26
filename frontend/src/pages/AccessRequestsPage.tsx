import { Spinner } from "../components/Spinner";
import { useEffect, useState } from "react";
import { api, ApiError } from "../api/client";
import { fetchAllPages } from "../api/fetchAll";
import { LinkControls } from "../components/LinkControls";
import { useAuth } from "../auth/AuthContext";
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
  link_id?: string | null;
  link_status?: string | null;
}
const PAGE_SIZE = 20;

interface Option { id: string; label: string }

export function AccessRequestsPage() {
  const [items, setItems] = useState<Row[] | null>(null);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("pending");
  const [error, setError] = useState<string | null>(null);
  const [payoutFor, setPayoutFor] = useState<Row | null>(null);
  const [payoutValues, setPayoutValues] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const { user } = useAuth();
  const [assignOpen, setAssignOpen] = useState(false);
  const [assignCampaigns, setAssignCampaigns] = useState<Option[]>([]);
  const [assignPublishers, setAssignPublishers] = useState<Option[]>([]);
  const [assignCampaign, setAssignCampaign] = useState("");
  const [assignPublisher, setAssignPublisher] = useState("");
  const [assignError, setAssignError] = useState<string | null>(null);
  const [assignBusy, setAssignBusy] = useState(false);

  function openAssign() {
    setAssignOpen(true);
    setAssignError(null);
    setAssignCampaign("");
    setAssignPublisher("");
    const campaignsPath = user?.role === "manager" ? "/manager/campaigns" : "/admin/campaigns";
    fetchAllPages<{ campaign_id: string; name: string }>(campaignsPath, (c) => c.campaign_id, { status: "active" }, 100)
      .then((list) => setAssignCampaigns(list.map((c) => ({ id: c.campaign_id, label: `${c.name} (${c.campaign_id})` }))))
      .catch(() => setAssignError("Could not load the campaign list. Please close this window and try again."));
    fetchAllPages<{ publisher_id: string; display_name: string }>("/publishers", (p) => p.publisher_id, { status: "active" }, 200)
      .then((list) => setAssignPublishers(list.map((p) => ({ id: p.publisher_id, label: `${p.display_name} (${p.publisher_id})` }))))
      .catch(() => setAssignError("Could not load the publisher list. Please close this window and try again."));
  }

  async function submitAssign() {
    setAssignBusy(true);
    setAssignError(null);
    try {
      await api.post(`/campaign-access/${assignCampaign}/assign`, { publisher_id: assignPublisher });
      setAssignOpen(false);
      setPage(1);
      setStatus("approved"); // show the new grant so its payout can be adjusted right away
      load();
    } catch (e) {
      setAssignError(e instanceof ApiError ? e.message : "Could not give this publisher access. Please try again.");
    } finally {
      setAssignBusy(false);
    }
  }

  function load() {
    setError(null);
    api
      .get<{ items: Row[]; total: number }>("/campaign-access/applications", { status: status || undefined, page, page_size: PAGE_SIZE })
      .then((r) => { setItems(r.data.items); setTotal(r.data.total); })
      .catch((e) => setError(e instanceof ApiError ? e.message : "Failed to load requests"));
  }
  useEffect(load, [page, status]);

  async function decide(id: string, action: "approve" | "reject", customPayouts?: Record<string, number>): Promise<boolean> {
    setError(null);
    try {
      await api.post(`/campaign-access/applications/${id}/${action}`, customPayouts ? { custom_payouts: customPayouts } : {});
      load();
      return true;
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Action failed");
      return false;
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
        const ok = await decide(payoutFor.access_id, "approve", Object.keys(customPayouts).length ? customPayouts : undefined);
        if (!ok) return; // keep the window open so nothing is lost; the error banner explains why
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
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button className="qx-btn qx-btn-primary" onClick={openAssign} data-testid="assign-publisher-button">
            + Give publisher access
          </button>
          <select className="qx-select" value={status} onChange={(e) => { setPage(1); setStatus(e.target.value); }} aria-label="Filter status">
            <option value="pending">Pending</option>
            <option value="approved">Approved</option>
            <option value="rejected">Rejected</option>
            <option value="">All</option>
          </select>
        </div>
      </div>
      <ErrorBanner message={error} />
      {items === null ? <Spinner /> : items.length === 0 ? <EmptyState message="No requests." /> : (
        <div className="qx-table-wrap">
          <table className="qx-table">
            <thead><tr><th>Publisher</th><th>Campaign</th><th>Requested</th><th>Payout</th><th>Status</th><th>Link</th><th /></tr></thead>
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
                  <td style={{ whiteSpace: "nowrap" }}>
                    {r.link_id && r.link_status ? (
                      <>
                        <StatusBadge status={r.link_status} />{" "}
                        <LinkControls linkId={r.link_id} status={r.link_status} who={r.publisher_name ?? r.publisher_id} onDone={load} onError={setError} />
                        {r.link_status === "revoked" && (
                          <button className="qx-btn qx-btn-sm" onClick={async () => {
                            try { await api.post("/links", { campaign_id: r.campaign_id, publisher_id: r.publisher_id }); load(); }
                            catch (e) { setError(e instanceof ApiError ? e.message : "Could not issue a new link"); }
                          }}>New link</button>
                        )}
                      </>
                    ) : "—"}
                  </td>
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

      {assignOpen && (
        <Modal title="Give publisher access" onClose={() => setAssignOpen(false)}>
          <p className="qx-hint">
            Grant a publisher access to a campaign directly, without waiting for them to request it. You can set their
            own payout afterwards from the Approved tab using "Edit payout".
          </p>
          <ErrorBanner message={assignError} />
          <div className="qx-field">
            <label htmlFor="assign-campaign">Campaign</label>
            <select id="assign-campaign" className="qx-select" value={assignCampaign} onChange={(e) => setAssignCampaign(e.target.value)}>
              <option value="">Select a campaign…</option>
              {assignCampaigns.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </select>
          </div>
          <div className="qx-field">
            <label htmlFor="assign-publisher">Publisher</label>
            <select id="assign-publisher" className="qx-select" value={assignPublisher} onChange={(e) => setAssignPublisher(e.target.value)}>
              <option value="">Select a publisher…</option>
              {assignPublishers.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 8 }}>
            <button className="qx-btn qx-btn-sm" onClick={() => setAssignOpen(false)} disabled={assignBusy}>Cancel</button>
            <button className="qx-btn qx-btn-primary qx-btn-sm" onClick={submitAssign}
              disabled={assignBusy || !assignCampaign || !assignPublisher} data-testid="assign-confirm">
              {assignBusy ? "Granting…" : "Grant access"}
            </button>
          </div>
        </Modal>
      )}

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
