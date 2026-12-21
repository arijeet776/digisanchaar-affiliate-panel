import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api, ApiError } from "../../api/client";
import { AppShell } from "../../components/AppShell";
import { ErrorBanner, LoadingState } from "../../components/Common";
import { IconCampaign, IconFinancial, IconLink, IconReports, IconUsers } from "../../components/Icons";
import { useAutoRefresh } from "../../lib/useAutoRefresh";

function StatCard({ icon, label, value }: { icon: ReactNode; label: string; value: string }) {
  return (
    <div className="qx-stat-card">
      <div className="qx-stat-watermark">{icon}</div>
      <div className="qx-stat-icon">{icon}</div>
      <div className="qx-stat-label">{label}</div>
      <div className="qx-stat-value">{value}</div>
    </div>
  );
}

interface ManagerDashboard {
  manager_id: string;
  display_name: string;
  publishers: { total: number; active: number; pending: number; rejected: number };
  available_campaigns: number;
  clicks: { available: boolean; value: number | null; reason: string };
  conversions: { available: boolean; value: number | null; reason: string };
  earnings: { available: boolean; value: number | null; reason: string };
}

export function ManagerDashboardPage() {
  const [data, setData] = useState<ManagerDashboard | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () => {
    api
      .get<ManagerDashboard>("/manager/dashboard")
      .then((r) => setData(r.data))
      .catch((e) => setError(e instanceof ApiError ? e.message : "Failed to load dashboard"));
  };
  useEffect(load, []);
  useAutoRefresh(load);

  return (
    <AppShell title="Dashboard">
      <div className="qx-page-header">
        <div>
          <div className="qx-page-title" data-testid="manager-dashboard-title">
            {data ? `Welcome, ${data.display_name}` : "Manager Dashboard"}
          </div>
          <div className="qx-page-subtitle">
            {data && (
              <>
                Manager ID: <strong data-testid="manager-id">{data.manager_id}</strong> — scoped to your assigned publishers only
              </>
            )}
          </div>
        </div>
      </div>

      <ErrorBanner message={error} />
      {!data && !error && <LoadingState variant="kpis" rows={8} />}

      {data && (
        <>
          <div className="qx-stat-grid qx-stat-grid-hiq">
            <StatCard icon={<IconUsers width={22} height={22} />} label="My Publishers" value={data.publishers.total.toLocaleString("en-US")} />
            <StatCard icon={<IconUsers width={22} height={22} />} label="Active Publishers" value={data.publishers.active.toLocaleString("en-US")} />
            <StatCard icon={<IconUsers width={22} height={22} />} label="Pending Approval" value={data.publishers.pending.toLocaleString("en-US")} />
            <StatCard icon={<IconCampaign width={22} height={22} />} label="Available Campaigns" value={data.available_campaigns.toLocaleString("en-US")} />
            <StatCard icon={<IconLink width={22} height={22} />} label="Clicks" value={data.clicks.available && data.clicks.value != null ? data.clicks.value.toLocaleString("en-US") : "—"} />
            <StatCard icon={<IconReports width={22} height={22} />} label="Conversions" value={data.conversions.available && data.conversions.value != null ? data.conversions.value.toLocaleString("en-US") : "—"} />
            <StatCard icon={<IconFinancial width={22} height={22} />} label="Earnings" value={data.earnings.available && data.earnings.value != null ? `₹${Math.abs(data.earnings.value).toLocaleString("en-IN", { maximumFractionDigits: 2 })}` : "—"} />
          </div>

          <div className="qx-section-title">Quick actions</div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Link to="/manager/publishers" className="qx-btn qx-btn-primary" data-testid="manager-qa-invite">Manage Publishers</Link>
            <Link to="/manager/campaigns" className="qx-btn" data-testid="manager-qa-campaigns">View Campaigns</Link>
          </div>
        </>
      )}
    </AppShell>
  );
}
