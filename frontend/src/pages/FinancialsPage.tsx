import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { AppShell } from "../components/AppShell";
import { EmptyState, ErrorBanner, KpiCard, Pagination } from "../components/Common";
import { IconFinancial, IconReports } from "../components/Icons";
import { api, ApiError } from "../api/client";
import { useAutoRefresh } from "../lib/useAutoRefresh";


interface Overview {
  total_publisher_liability: string;
  total_earned: string;
  total_reversed: string;
  held_amount: string;
  currency: string;
  withdrawals_pending_count: number;
  withdrawals_approved_count: number;
  withdrawals_paid_count: number;
  withdrawals_rejected_count: number;
}

interface LedgerEntry {
  ledger_id: string;
  transaction_type: string;
  direction: string;
  publisher_id: string;
  amount: string;
  campaign_id: string | null;
  conversion_id: string | null;
  withdrawal_id: string | null;
  reference: string | null;
  created_at: string;
}

const PAGE_SIZE = 20;

const inr = (v: number) => `₹${v.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

export function FinancialsPage() {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ledger, setLedger] = useState<LedgerEntry[]>([]);
  const [ledgerTotal, setLedgerTotal] = useState(0);
  const [ledgerPage, setLedgerPage] = useState(1);

  function load() {
    api
      .get<Overview>("/admin/financials/overview")
      .then((r) => setOverview(r.data))
      .catch((e) => setError(e instanceof ApiError ? e.message : "Failed to load overview"));
  }

  function loadLedger() {
    api
      .get<{ items: LedgerEntry[]; total: number }>("/admin/financials/ledger", {
        page: ledgerPage, page_size: PAGE_SIZE,
      })
      .then((r) => {
        setLedger(r.data.items);
        setLedgerTotal(r.data.total);
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : "Failed to load ledger"));
  }

  useEffect(loadLedger, [ledgerPage]);

  useEffect(load, []);
  useAutoRefresh(() => { load(); loadLedger(); });

  return (
    <AppShell title="Financials">
      <div className="qx-page-header">
        <div>
          <div className="qx-page-title">Financials</div>
          <div className="qx-page-subtitle">
            Network-wide financial overview. The ledger is the single source of truth for all balances.
          </div>
        </div>
      </div>

      <ErrorBanner message={error} />

      {overview && (
        <div className="qx-kpi-grid">
          <KpiCard icon={IconFinancial} label="Total Publisher Liability" metric={{ available: true, value: Number(overview.total_publisher_liability), reason: null }} format={inr} />
          <KpiCard icon={IconFinancial} label="Total Earned (all-time)" metric={{ available: true, value: Number(overview.total_earned), reason: null }} format={inr} />
          <KpiCard icon={IconReports} label="Pending Withdrawals" metric={{ available: true, value: overview.withdrawals_pending_count, reason: null }} />
          <KpiCard icon={IconReports} label="Approved (awaiting payment)" metric={{ available: true, value: overview.withdrawals_approved_count, reason: null }} />
          <KpiCard icon={IconReports} label="Paid" metric={{ available: true, value: overview.withdrawals_paid_count, reason: null }} />
          <KpiCard icon={IconReports} label="Rejected" metric={{ available: true, value: overview.withdrawals_rejected_count, reason: null }} />
          <KpiCard icon={IconFinancial} label="Held (pending withdrawals)" metric={{ available: true, value: Number(overview.held_amount), reason: null }} format={inr} />
          {parseFloat(overview.total_reversed) > 0 && (
            <KpiCard icon={IconFinancial} label="Reversed (chargebacks)" metric={{ available: true, value: Number(overview.total_reversed), reason: null }} format={inr} />
          )}
        </div>
      )}

      <Link className="qx-btn qx-btn-primary" to="/withdrawals" style={{ marginBottom: 20, textDecoration: "none" }}>
        Manage withdrawals →
      </Link>

      <div className="qx-section-title">Network Ledger (immutable, append-only)</div>
      {ledger.length === 0 ? (
        <EmptyState message="No ledger activity yet." />
      ) : (
        <div className="qx-table-wrap">
          <table className="qx-table">
            <thead>
              <tr><th>Type</th><th>Publisher</th><th>Amount</th><th>Campaign</th><th>Reference</th><th>Date</th></tr>
            </thead>
            <tbody>
              {ledger.map((l) => (
                <tr key={l.ledger_id}>
                  <td style={{ textTransform: "capitalize" }}>{l.transaction_type.replace(/_/g, " ")}</td>
                  <td>{l.publisher_id}</td>
                  <td className={`qx-amount ${l.direction === "credit" ? "positive" : ""}`}>
                    {l.direction === "credit" ? "+" : "-"}₹{l.amount}
                  </td>
                  <td>{l.campaign_id ?? "—"}</td>
                  <td>{l.reference ?? "—"}</td>
                  <td>{new Date(l.created_at).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pagination page={ledgerPage} pageSize={PAGE_SIZE} total={ledgerTotal} onChange={setLedgerPage} />

    </AppShell>
  );
}
