import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api, ApiError } from "../api/client";
import { fetchAllPages } from "../api/fetchAll";
import { getAccessToken } from "../api/tokenStore";
import { AppShell } from "../components/AppShell";
import { ErrorBanner, Pagination } from "../components/Common";
import { formatIST } from "../lib/ist";

type Kind = "clicks" | "conversions";
const PAGE_SIZE = 50;
const P_KEYS = Array.from({ length: 10 }, (_, i) => `p${i + 1}`);

interface ClickRow {
  click_time: string | null;
  digisnr_click_id: string;
  external_click_id: string | null;
  publisher_id: string;
  publisher_name: string | null;
  campaign_id: string;
  campaign_name: string | null;
  country: string | null;
  state: string | null;
  city: string | null;
  ip: string | null;
  [k: string]: unknown;
}

interface ConvRow {
  conversion_time: string | null;
  postback_received_at: string | null;
  conversion_id: string;
  digisnr_click_id: string;
  external_click_id: string | null;
  external_conversion_id: string | null;
  click_time: string | null;
  publisher_id: string;
  publisher_name: string | null;
  campaign_id: string;
  campaign_name: string | null;
  event: string | null;
  goal: string | null;
  advertiser_status: string | null;
  approval_status: string;
  payout: number | null;
  advertiser_revenue: number | null;
  margin: number | null;
  country: string | null;
  state: string | null;
  city: string | null;
  ip: string | null;
  [k: string]: unknown;
}

interface Page<T> {
  items: T[];
  total: number;
}

interface Option {
  id: string;
  name: string;
}

const dash = (v: unknown) => (v === null || v === undefined || v === "" ? "—" : String(v));
const money = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `₹${Number(v).toFixed(2)}`);

const APPROVAL_LABEL: Record<string, string> = {
  confirmed: "Confirmed",
  pending_report: "Pending review",
  rejected: "Rejected",
};

type Scope = "admin" | "manager";

/** Super Admin: all publishers. */
export function DetailedReportsPage() {
  return <DetailedReports scope="admin" />;
}

/** Manager: only their own publishers (scope pinned by the server). */
export function ManagerDetailedReportsPage() {
  return <DetailedReports scope="manager" />;
}

function DetailedReports({ scope }: { scope: Scope }) {
  const isManager = scope === "manager";
  const base = isManager ? "/manager/detail-reports" : "/admin/detail-reports";
  const campaignsPath = isManager ? "/manager/campaigns" : "/admin/campaigns";
  const [searchParams] = useSearchParams();
  const [kind, setKind] = useState<Kind>("conversions");
  const [page, setPage] = useState(1);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [publisherId, setPublisherId] = useState(searchParams.get("publisher_id") ?? "");
  const [campaignId, setCampaignId] = useState("");
  const [search, setSearch] = useState("");
  const [event, setEvent] = useState("");
  const [approval, setApproval] = useState("");
  const [publishers, setPublishers] = useState<Option[]>([]);
  const [campaigns, setCampaigns] = useState<Option[]>([]);
  const [clicks, setClicks] = useState<Page<ClickRow> | null>(null);
  const [convs, setConvs] = useState<Page<ConvRow> | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  // Filter options
  useEffect(() => {
    fetchAllPages<{ publisher_id: string; display_name?: string }>("/publishers", (p) => p.publisher_id, {}, 200)
      .then((list) =>
        setPublishers(list.map((p) => ({ id: p.publisher_id, name: p.display_name ? `${p.display_name} (${p.publisher_id})` : p.publisher_id }))),
      )
      .catch(() => setError("Could not load the publisher list. Please refresh."));
    fetchAllPages<{ campaign_id: string; name: string }>(campaignsPath, (c) => c.campaign_id, {}, 100)
      .then((list) => setCampaigns(list.map((c) => ({ id: c.campaign_id, name: `${c.name} (${c.campaign_id})` }))))
      .catch(() => setError("Could not load the campaign list. Please refresh."));
  }, []);

  // Any filter change goes back to page 1.
  useEffect(() => {
    setPage(1);
  }, [kind, dateFrom, dateTo, publisherId, campaignId, search, event, approval]);

  function filterParams(): Record<string, string | number> {
    // IST calendar days: send explicit +05:30 bounds (backend also treats dates as IST).
    const p: Record<string, string | number> = {};
    if (dateFrom) p.date_from = dateFrom;
    if (dateTo) p.date_to = dateTo;
    if (publisherId) p.publisher_id = publisherId;
    if (campaignId) p.campaign_id = campaignId;
    if (search.trim()) p.search = search.trim();
    if (kind === "conversions") {
      if (event.trim()) p.event = event.trim();
      if (approval) p.approval_status = approval;
    }
    return p;
  }

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const params = { ...filterParams(), page, page_size: PAGE_SIZE };
    const req = kind === "clicks"
      ? api.get<Page<ClickRow>>(`${base}/clicks`, params)
      : api.get<Page<ConvRow>>(`${base}/conversions`, params);
    req
      .then((r) => {
        if (cancelled) return;
        if (kind === "clicks") setClicks(r.data as Page<ClickRow>);
        else setConvs(r.data as Page<ConvRow>);
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof ApiError ? e.message : "Failed to load report");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, page, dateFrom, dateTo, publisherId, campaignId, search, event, approval]);

  async function exportCsv() {
    setExporting(true);
    setError(null);
    const q = new URLSearchParams();
    Object.entries(filterParams()).forEach(([k, v]) => q.set(k, String(v)));
    const apiBase = import.meta.env.VITE_API_BASE_URL || "/api/v1";
    try {
      const resp = await fetch(`${apiBase}${base}/${kind}/export.csv?${q}`, {
        headers: { Authorization: `Bearer ${getAccessToken() ?? ""}` },
      });
      if (!resp.ok) {
        throw new Error(resp.status === 401 ? "Session expired — please log in again." : "Export failed. Please try again.");
      }
      const truncated = resp.headers.get("X-Report-Truncated") === "true";
      const blob = await resp.blob();
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = `digisanchaar-${kind}-${dateFrom || "all"}-to-${dateTo || "today"}.csv`;
      link.click();
      URL.revokeObjectURL(link.href);
      if (truncated) setError("Export was capped at 20,000 rows. Narrow the date range to download the rest.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Export failed. Please try again.");
    } finally {
      setExporting(false);
    }
  }

  const data = kind === "clicks" ? clicks : convs;
  const total = data?.total ?? 0;

  return (
    <AppShell title={isManager ? "My Detailed Reports" : "Detailed Reports"}>
      <div className="qx-page-header">
        <div>
          <div className="qx-page-title">Detailed Reports</div>
          <div className="qx-page-subtitle">
            Every click and conversion, across {isManager ? "your publishers" : "all publishers"}, with the full data for offline reconciliation:
            click ID, advertiser IDs, p1–p10, event, payout, campaign and time (IST).
          </div>
        </div>
        <button className="qx-btn qx-btn-primary" onClick={exportCsv} disabled={exporting || loading} data-testid="detail-export-csv">
          {exporting ? "Exporting…" : "Export CSV"}
        </button>
      </div>

      <div style={{ display: "flex", gap: 8, marginBottom: 14 }}>
        <button type="button" className={`qx-tab${kind === "conversions" ? " active" : ""}`} onClick={() => setKind("conversions")} data-testid="detail-tab-conversions">
          Conversions
        </button>
        <button type="button" className={`qx-tab${kind === "clicks" ? " active" : ""}`} onClick={() => setKind("clicks")} data-testid="detail-tab-clicks">
          Clicks
        </button>
      </div>

      <div className="qx-card" style={{ marginBottom: 16 }}>
        <div className="qx-row" style={{ marginBottom: 0 }}>
          <div className="qx-field" style={{ marginBottom: 0 }}>
            <label>From (IST)</label>
            <input type="date" className="qx-input" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} data-testid="detail-date-from" />
          </div>
          <div className="qx-field" style={{ marginBottom: 0 }}>
            <label>To (IST)</label>
            <input type="date" className="qx-input" value={dateTo} onChange={(e) => setDateTo(e.target.value)} data-testid="detail-date-to" />
          </div>
          <div className="qx-field" style={{ marginBottom: 0 }}>
            <label>Publisher</label>
            <select className="qx-select" value={publisherId} onChange={(e) => setPublisherId(e.target.value)} data-testid="detail-publisher-filter">
              <option value="">All publishers</option>
              {publishers.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </div>
          <div className="qx-field" style={{ marginBottom: 0 }}>
            <label>Campaign</label>
            <select className="qx-select" value={campaignId} onChange={(e) => setCampaignId(e.target.value)} data-testid="detail-campaign-filter">
              <option value="">All campaigns</option>
              {campaigns.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </div>
          {kind === "conversions" && (
            <>
              <div className="qx-field" style={{ marginBottom: 0 }}>
                <label>Event / goal</label>
                <input className="qx-input" placeholder="e.g. Install" value={event} onChange={(e) => setEvent(e.target.value)} data-testid="detail-event-filter" />
              </div>
              <div className="qx-field" style={{ marginBottom: 0 }}>
                <label>Approval</label>
                <select className="qx-select" value={approval} onChange={(e) => setApproval(e.target.value)} data-testid="detail-approval-filter">
                  <option value="">All</option>
                  <option value="confirmed">Confirmed</option>
                  <option value="pending_report">Pending review</option>
                  <option value="rejected">Rejected</option>
                </select>
              </div>
            </>
          )}
          <div className="qx-field" style={{ marginBottom: 0, flex: 1, minWidth: 200 }}>
            <label>Click ID / conversion ID</label>
            <input className="qx-input" placeholder="Exact ID" value={search} onChange={(e) => setSearch(e.target.value)} data-testid="detail-search" />
          </div>
        </div>
        <div className="qx-hint" style={{ marginTop: 10 }}>
          {total.toLocaleString("en-IN")} {kind} match these filters. Export downloads all matching rows (up to 20,000).
        </div>
      </div>

      <ErrorBanner message={error} />

      {kind === "conversions" ? (
        <div className="qx-table-wrap" data-testid="detail-conversions-table">
          <table className="qx-table">
            <thead>
              <tr>
                <th>Conversion time (IST)</th><th>Conversion ID</th><th>Click ID</th><th>Ext. click ID</th>
                <th>Click time (IST)</th><th>Publisher</th><th>Campaign</th><th>Event / goal</th>
                <th>Advertiser status</th><th>Approval</th><th>Payout</th>{!isManager && <><th>Revenue</th><th>Margin</th></>}
                <th>Country</th><th>State</th><th>City</th><th>IP</th>
                {P_KEYS.map((k) => <th key={k}>{k}</th>)}
              </tr>
            </thead>
            <tbody>
              {loading && !convs && <tr><td colSpan={isManager ? 32 : 34} style={{ color: "var(--text-muted)" }}>Loading…</td></tr>}
              {convs?.items.length === 0 && <tr><td colSpan={isManager ? 32 : 34} style={{ color: "var(--text-muted)" }}>No conversions match these filters.</td></tr>}
              {convs?.items.map((r) => (
                <tr key={r.conversion_id}>
                  <td>{formatIST(r.conversion_time)}</td>
                  <td className="qx-mono">{r.conversion_id}</td>
                  <td className="qx-mono">{r.digisnr_click_id}</td>
                  <td className="qx-mono">{dash(r.external_click_id)}</td>
                  <td>{formatIST(r.click_time)}</td>
                  <td>{dash(r.publisher_name)} <span className="qx-mono" style={{ opacity: 0.7 }}>{r.publisher_id}</span></td>
                  <td>{dash(r.campaign_name)}</td>
                  <td>{dash(r.event ?? r.goal)}</td>
                  <td>{dash(r.advertiser_status)}</td>
                  <td>{APPROVAL_LABEL[r.approval_status] ?? r.approval_status}</td>
                  <td className="qx-amount positive">{money(r.payout)}</td>
                  {!isManager && <td className="qx-amount">{money(r.advertiser_revenue)}</td>}
                  {!isManager && <td className="qx-amount">{money(r.margin)}</td>}
                  <td>{dash(r.country)}</td><td>{dash(r.state)}</td><td>{dash(r.city)}</td><td className="qx-mono">{dash(r.ip)}</td>
                  {P_KEYS.map((k) => <td key={k} className="qx-mono">{dash(r[k])}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="qx-table-wrap" data-testid="detail-clicks-table">
          <table className="qx-table">
            <thead>
              <tr>
                <th>Click time (IST)</th><th>Click ID</th><th>Ext. click ID</th><th>Publisher</th>
                <th>Campaign</th><th>Country</th><th>State</th><th>City</th><th>IP</th>
                {P_KEYS.map((k) => <th key={k}>{k}</th>)}
              </tr>
            </thead>
            <tbody>
              {loading && !clicks && <tr><td colSpan={19} style={{ color: "var(--text-muted)" }}>Loading…</td></tr>}
              {clicks?.items.length === 0 && <tr><td colSpan={19} style={{ color: "var(--text-muted)" }}>No clicks match these filters.</td></tr>}
              {clicks?.items.map((r) => (
                <tr key={r.digisnr_click_id}>
                  <td>{formatIST(r.click_time)}</td>
                  <td className="qx-mono">{r.digisnr_click_id}</td>
                  <td className="qx-mono">{dash(r.external_click_id)}</td>
                  <td>{dash(r.publisher_name)} <span className="qx-mono" style={{ opacity: 0.7 }}>{r.publisher_id}</span></td>
                  <td>{dash(r.campaign_name)}</td>
                  <td>{dash(r.country)}</td><td>{dash(r.state)}</td><td>{dash(r.city)}</td><td className="qx-mono">{dash(r.ip)}</td>
                  {P_KEYS.map((k) => <td key={k} className="qx-mono">{dash(r[k])}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Pagination page={page} pageSize={PAGE_SIZE} total={total} onChange={setPage} />
    </AppShell>
  );
}
