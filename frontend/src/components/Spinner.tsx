import { useEffect, useState } from "react";
import { subscribeBusy } from "../api/busy";

/** DigiSanchaar loader: brand logo inside an orbiting ring, with growing bars (like the logo). */
function Bars() {
  return <span className="qx-bars" aria-hidden="true"><i /><i /><i /><i /></span>;
}

/** Circular loader for a page or panel that is still fetching its data. */
export function Spinner({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="qx-spinner-wrap" role="status">
      <span className="qx-orbit" aria-hidden="true">
        <span className="qx-orbit-ring" />
        <img src="/quantix-logo-mark.png" alt="" />
      </span>
      <Bars />
      <span className="qx-loader-label">{label}</span>
    </div>
  );
}

/** Floating loader shown after a click whenever the server takes a moment to answer. */
export function BusyOverlay() {
  const [busy, setBusy] = useState(false);
  useEffect(() => subscribeBusy(setBusy), []);
  return busy ? <div className="qx-busy" role="status" aria-label="Loading"><span className="qx-busy-card"><span className="qx-orbit-ring" /><Bars /></span></div> : null;
}
