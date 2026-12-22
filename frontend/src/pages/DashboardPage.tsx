import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api, ApiError } from "../api/client";
import { AppShell } from "../components/AppShell";
import { useAutoRefresh } from "../lib/useAutoRefresh";
import { ErrorBanner, LoadingState } from "../components/Common";
import {
  IconCampaign, IconFinancial, IconLink, IconManager, IconReports, IconUsers,
} from "../components/Icons";

interface Metric {
  available: boolean;
  value: number | null;
  reason: string | null;
}

interface DashboardData {
  kpis: Record<string, Metric>;
  pending_approvals: { managers: number; publishers: number };
}

function StatCard({ icon, label, value, hint, format }: { icon: ReactNode; label: string; value: number | null; hint?: ReactNode; format?: (v: number) => string }) {
  const display = value === null ? "—" : format ? format(value) : value.toLocaleString("en-US");
  return (
    <div className="qx-stat-card">
      <div className="qx-stat-watermark">{icon}</div>
      <div className="qx-stat-icon">{icon}</div>
      <div className="qx-stat-label">{label}</div>
      <div className="qx-stat-value">{display}</div>
      {hint && <div className="qx-stat-hint">{hint}</div>}
    </div>
  );
}

const inr = (v: number) => `${v < 0 ? "-" : ""}₹${Math.abs(v).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

export function DashboardPage() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () => {
    api
      .get<DashboardData>("/admin/dashboard")
      .then((r) => { setData(r.data); setError(null); })
      .catch((e) => setError(e instanceof ApiError ? e.message : "Failed to load dashboard"));
  };
  useEffect(load, []);
  useAutoRefresh(load);

  return (
    <AppShell title="Dashboard">
      <div className="qx-page-header">
        <div>
          <div className="qx-page-title">Network Overview</div>
          <div className="qx-page-subtitle">Live counts from Managers, Publishers, and Campaigns.</div>
        </div>
      </div>

      <ErrorBanner message={error} />
      {!data && !error && <LoadingState variant="kpis" rows={8} />}

      {data && (
        <>
          <div className="qx-section-title" style={{ marginBottom: 10 }}>Network Stats</div>
          <div className="qx-stat-grid qx-stat-grid-hiq" style={{ marginBottom: 20 }}>
            <StatCard icon={<IconManager width={22} height={22} />} label="Total Managers" value={data.kpis.total_managers?.value ?? null} />
            <StatCard icon={<IconManager width={22} height={22} />} label="Active Managers" value={data.kpis.active_managers?.value ?? null} />
            <StatCard icon={<IconUsers width={22} height={22} />} label="Total Publishers" value={data.kpis.total_publishers?.value ?? null} />
            <StatCard icon={<IconUsers width={22} height={22} />} label="Active Publishers" value={data.kpis.active_publishers?.value ?? null} />
            <StatCard icon={<IconCampaign width={22} height={22} />} label="Active Campaigns" value={data.kpis.active_campaigns?.value ?? null} />
            <StatCard icon={<IconCampaign width={22} height={22} />} label="Total Campaigns" value={data.kpis.total_campaigns?.value ?? null} />
            <StatCard icon={<IconLink width={22} height={22} />} label="Total Clicks" value={data.kpis.total_clicks?.value ?? null} />
            <StatCard icon={<IconReports width={22} height={22} />} label="Successful Events" value={data.kpis.successful_events?.value ?? null} />
          </div>

          <div className="qx-section-title" style={{ marginBottom: 10 }}>Financials</div>
          <div className="qx-stat-grid qx-stat-grid-hiq" style={{ marginBottom: 20 }}>
            <StatCard icon={<IconFinancial width={22} height={22} />} label="Network Revenue" value={data.kpis.network_revenue?.value ?? null} format={inr} />
            <StatCard icon={<IconFinancial width={22} height={22} />} label="Publisher Payout" value={data.kpis.publisher_payout?.value ?? null} format={inr} />
            <StatCard icon={<IconFinancial width={22} height={22} />} label="Network Margin" value={data.kpis.network_margin?.value ?? null} format={inr} />
          </div>

          <div className="qx-section-title" style={{ marginBottom: 10 }}>Pending Approvals</div>
          <div className="qx-stat-grid" style={{ marginBottom: 20 }}>
            <Link to="/managers?status=pending" className="qx-stat-card" style={{ textDecoration: "none" }}>
              <div className="qx-stat-watermark"><IconManager width={22} height={22} /></div>
              <div className="qx-stat-icon"><IconManager width={22} height={22} /></div>
              <div className="qx-stat-label">Manager Applications</div>
              <div className="qx-stat-value">{data.pending_approvals.managers}</div>
              {data.pending_approvals.managers > 0 && <div className="qx-stat-hint" style={{ color: "var(--accent)" }}>Review now →</div>}
            </Link>
            <Link to="/publishers?status=pending" className="qx-stat-card" style={{ textDecoration: "none" }}>
              <div className="qx-stat-watermark"><IconUsers width={22} height={22} /></div>
              <div className="qx-stat-icon"><IconUsers width={22} height={22} /></div>
              <div className="qx-stat-label">Publisher Applications</div>
              <div className="qx-stat-value">{data.pending_approvals.publishers}</div>
              {data.pending_approvals.publishers > 0 && <div className="qx-stat-hint" style={{ color: "var(--accent)" }}>Review now →</div>}
            </Link>
          </div>

          <div className="qx-section-title" style={{ marginBottom: 10 }}>Quick Actions</div>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <Link to="/managers" className="qx-btn">Add Manager</Link>
            <Link to="/publishers" className="qx-btn">Review Publishers</Link>
            <Link to="/campaigns/new" className="qx-btn qx-btn-primary">Create Campaign</Link>
            <Link to="/reports" className="qx-btn">View Reports</Link>
          </div>
        </>
      )}
    </AppShell>
  );
}
