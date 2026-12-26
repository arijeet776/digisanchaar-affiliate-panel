import { useState } from "react";
import { api, ApiError } from "../api/client";
import { ConfirmDialog } from "./Common";

/** Pause / Resume / Revoke buttons for one tracking link (admin and manager). */
export function LinkControls({ linkId, status, who, onDone, onError }: {
  linkId: string; status: string; who: string; onDone: () => void; onError: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);

  async function run(action: "pause" | "resume" | "revoke") {
    setBusy(true);
    try {
      await api.post(`/links/${linkId}/${action}`);
      onDone();
    } catch (e) {
      onError(e instanceof ApiError ? e.message : "Could not change the link. Please try again.");
    } finally {
      setBusy(false);
      setConfirm(false);
    }
  }

  if (status !== "active" && status !== "paused") return null;
  return (
    <span style={{ display: "inline-flex", gap: 6, flexWrap: "nowrap" }}>
      {status === "active"
        ? <button className="qx-btn qx-btn-sm" disabled={busy} onClick={() => run("pause")} data-testid={`pause-link-${linkId}`}>Pause</button>
        : <button className="qx-btn qx-btn-primary qx-btn-sm" disabled={busy} onClick={() => run("resume")} data-testid={`resume-link-${linkId}`}>Resume</button>}
      <button className="qx-btn qx-btn-danger qx-btn-sm" disabled={busy} onClick={() => setConfirm(true)} data-testid={`revoke-link-${linkId}`}>Revoke</button>
      {confirm && (
        <ConfirmDialog
          title="Revoke this link?"
          message={`${who}'s link will stop working permanently. You can issue a new link later; this one cannot be restored. Past clicks and earnings are not affected.`}
          confirmLabel="Revoke link" danger busy={busy}
          onConfirm={() => run("revoke")} onCancel={() => setConfirm(false)}
        />
      )}
    </span>
  );
}
