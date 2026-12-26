import { Spinner } from "../../components/Spinner";
import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { api, ApiError } from "../../api/client";
import { fetchAllPages } from "../../api/fetchAll";
import { buildInviteLink } from "../../api/inviteLink";
import { AppShell } from "../../components/AppShell";
import { ErrorBanner, Modal, StatusBadge } from "../../components/Common";
import { SuccessPopup } from "../../components/SuccessPopup";

interface PublisherRow {
  user_id: string;
  publisher_id: string;
  manager_id: string | null;
  display_name: string;
  email: string;
  account_status: string;
  mobile?: string | null;
  company?: string | null;
  created_at?: string | null;
}

interface InviteResult {
  invite_token: string;
  target_email: string | null;
  expires_at: string;
}

export function ManagerPublishersPage() {
  const [publishers, setPublishers] = useState<PublisherRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [resetFor, setResetFor] = useState<PublisherRow | null>(null);
  const [resetResult, setResetResult] = useState<string | null>(null);
  const [resetBusy, setResetBusy] = useState(false);

  function load() {
    // Read every page: a single request returns at most the first 50 publishers.
    fetchAllPages<PublisherRow>("/publishers", (p) => p.user_id, {}, 200)
      .then(setPublishers)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Failed to load publishers"));
  }

  async function resetPassword(row: PublisherRow) {
    setResetBusy(true);
    setError(null);
    try {
      const r = await api.post<{ new_password: string }>(`/publishers/${row.user_id}/reset-password`, {});
      setResetFor(null);
      setResetResult(r.data.new_password);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not reset password");
      setResetFor(null);
    } finally {
      setResetBusy(false);
    }
  }

  const needle = query.trim().toLowerCase();
  const visible = (publishers ?? []).filter(
    (p) =>
      (!statusFilter || p.account_status === statusFilter) &&
      (!needle ||
        p.display_name.toLowerCase().includes(needle) ||
        p.publisher_id.toLowerCase().includes(needle) ||
        p.email.toLowerCase().includes(needle)),
  );

  useEffect(load, []);

  async function act(userId: string, action: "approve" | "reject") {
    setBusyId(userId);
    setError(null);
    try {
      await api.post(`/publishers/${userId}/${action}`, action === "reject" ? { reason: "Rejected by manager" } : {});
      load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : `Failed to ${action} publisher`);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <AppShell title="My Publishers">
      <div className="qx-page-header">
        <div>
          <div className="qx-page-title">My Publishers</div>
          <div className="qx-page-subtitle">Publishers assigned to you. You can invite, approve, or reject within your scope only.</div>
        </div>
        <button className="qx-btn qx-btn-primary" onClick={() => setInviteOpen(true)} data-testid="manager-invite-publisher-button">
          + Invite Publisher
        </button>
      </div>

      <ErrorBanner message={error} />

      {publishers && publishers.length > 0 && (
        <div className="qx-card" style={{ marginBottom: 16 }}>
          <div className="qx-row" style={{ marginBottom: 0 }}>
            <div className="qx-field" style={{ marginBottom: 0, flex: 1, minWidth: 220 }}>
              <label htmlFor="mp-search">Search</label>
              <input id="mp-search" className="qx-input" placeholder="Name, publisher ID or email" value={query}
                onChange={(e) => setQuery(e.target.value)} data-testid="manager-publishers-search" />
            </div>
            <div className="qx-field" style={{ marginBottom: 0 }}>
              <label htmlFor="mp-status">Status</label>
              <select id="mp-status" className="qx-select" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                <option value="">All</option>
                <option value="active">Active</option>
                <option value="pending">Pending</option>
                <option value="rejected">Rejected</option>
                <option value="suspended">Suspended</option>
              </select>
            </div>
          </div>
          <div className="qx-hint" style={{ marginTop: 8 }}>{visible.length} of {publishers.length} publishers</div>
        </div>
      )}

      {!publishers ? (
        <Spinner />
      ) : publishers.length === 0 ? (
        <div className="qx-empty-state" data-testid="manager-publishers-empty">
          No publishers yet. Invite your first publisher to get started.
        </div>
      ) : (
        <div className="qx-table-wrap" data-testid="manager-publishers-table">
          <table className="qx-table">
            <thead>
              <tr>
                <th>Publisher ID</th>
                <th>Name</th>
                <th>Email</th>
                <th>Mobile</th>
                <th>Company</th>
                <th>Status</th>
                <th>Submitted</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((p) => (
                <tr key={p.user_id}>
                  <td>{p.publisher_id}</td>
                  <td>{p.display_name}</td>
                  <td>{p.email}</td>
                  <td>{p.mobile ?? "—"}</td>
                  <td>{p.company ?? "—"}</td>
                  <td><StatusBadge status={p.account_status} /></td>
                  <td>{p.created_at ? new Date(p.created_at).toLocaleDateString() : "—"}</td>
                  <td>
                    {p.account_status === "pending" && (
                      <div className="qx-table-actions">
                        <button className="qx-btn qx-btn-sm qx-btn-primary" disabled={busyId === p.user_id} onClick={() => act(p.user_id, "approve")} data-testid={`approve-${p.publisher_id}`}>
                          Approve
                        </button>
                        <button className="qx-btn qx-btn-sm qx-btn-danger" disabled={busyId === p.user_id} onClick={() => act(p.user_id, "reject")} data-testid={`reject-${p.publisher_id}`}>
                          Reject
                        </button>
                      </div>
                    )}
                    {p.account_status !== "pending" && p.account_status !== "rejected" && (
                      <div className="qx-table-actions">
                        <Link className="qx-btn qx-btn-sm" to={`/manager/detailed-reports?publisher_id=${encodeURIComponent(p.publisher_id)}`}
                          data-testid={`report-${p.publisher_id}`}>
                          Report
                        </Link>
                        <button className="qx-btn qx-btn-sm" onClick={() => setResetFor(p)} data-testid={`reset-password-${p.publisher_id}`}>
                          Reset Password
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
              {visible.length === 0 && (
                <tr><td colSpan={8} style={{ color: "var(--text-muted)" }}>No publishers match your search.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {inviteOpen && <InvitePublisherModal onClose={() => setInviteOpen(false)} />}
      {resetFor && (
        <Modal title="Reset password" onClose={() => setResetFor(null)}>
          <p className="qx-assign-hint">
            Set a brand-new password for <b>{resetFor.display_name}</b> ({resetFor.email})? Their current password stops
            working immediately and they are logged out everywhere. You will see the new password once. Share it with
            them yourself; it cannot be shown again after you close this.
          </p>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <button className="qx-btn qx-btn-sm" disabled={resetBusy} onClick={() => setResetFor(null)}>Cancel</button>
            <button className="qx-btn qx-btn-sm qx-btn-danger" disabled={resetBusy} onClick={() => resetPassword(resetFor)}>
              {resetBusy ? "Resetting…" : "Reset password"}
            </button>
          </div>
        </Modal>
      )}
      {resetResult && (
        <Modal title="New password — copy it now" onClose={() => setResetResult(null)}>
          <p className="qx-assign-hint">This is shown only once. Ask the publisher to change it after they log in.</p>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <code className="qx-mono" style={{ flex: 1, padding: "8px 12px", borderRadius: 8, fontSize: 15 }}>{resetResult}</code>
            <button className="qx-btn qx-btn-sm" onClick={() => { navigator.clipboard?.writeText(resetResult).catch(() => {}); }}>Copy</button>
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 16 }}>
            <button className="qx-btn qx-btn-sm qx-btn-primary" onClick={() => setResetResult(null)}>Done</button>
          </div>
        </Modal>
      )}
    </AppShell>
  );
}

function InvitePublisherModal({ onClose }: { onClose: () => void }) {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [invite, setInvite] = useState<InviteResult | null>(null);
  const [noticeOpen, setNoticeOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<InviteResult>("/invites/publisher", { target_email: email || null });
      setInvite(r.data); setNoticeOpen(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to create invite");
    } finally {
      setBusy(false);
    }
  }

  const inviteUrl = invite ? buildInviteLink(invite.invite_token) : null;

  return (
    <Modal title="Invite Publisher" onClose={onClose}>
      <ErrorBanner message={error} />
      {!invite ? (
        <form onSubmit={submit}>
          <p style={{ fontSize: 13, color: "var(--text-secondary)", margin: "6px 0 14px" }}>
            Creates a single-use link that expires automatically. Publishers who register through it are assigned to you.
          </p>
          <div className="qx-field">
            <label htmlFor="invite-email">Publisher email</label>
            <input
              id="invite-email"
              className="qx-input"
              type="email"
              placeholder="publisher@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              data-testid="invite-email-input"
            />
            <div className="qx-hint">Only this email can claim the invite.</div>
          </div>
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
            <button className="qx-btn" onClick={onClose} type="button">Cancel</button>
            <button className="qx-btn qx-btn-primary" disabled={busy || !email.trim()} type="submit" data-testid="invite-create-button">
              {busy ? "Creating…" : "Create Invite"}
            </button>
          </div>
        </form>
      ) : (
        <div data-testid="invite-created">
          <SuccessPopup open={noticeOpen} onClose={() => setNoticeOpen(false)} title="Invite created">
            Invite created for {invite.target_email}.
          </SuccessPopup>
          <div className="qx-field">
            <label>Invite link (share with the publisher)</label>
            <code className="qx-code" data-testid="invite-link">{inviteUrl}</code>
          </div>
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
            <button
              className="qx-btn qx-btn-primary"
              data-testid="invite-copy-button"
              onClick={async () => {
                if (inviteUrl) {
                  await navigator.clipboard.writeText(inviteUrl);
                  setCopied(true);
                }
              }}
            >
              {copied ? "Copied ✓" : "Copy Link"}
            </button>
            <button className="qx-btn" onClick={onClose}>Done</button>
          </div>
        </div>
      )}
    </Modal>
  );
}
