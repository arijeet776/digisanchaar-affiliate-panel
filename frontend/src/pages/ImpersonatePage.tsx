import { useEffect } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { setAccessToken, setRefreshToken } from "../api/tokenStore";

export function ImpersonatePage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();

  useEffect(() => {
    const token = params.get("token");
    const refresh = params.get("refresh");
    if (token && refresh) {
      setAccessToken(token);
      setRefreshToken(refresh);
      navigate("/", { replace: true });
    } else {
      navigate("/login", { replace: true });
    }
  }, []);

  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "100vh", flexDirection: "column", gap: 12 }}>
      <div style={{ fontSize: 16, fontWeight: 600 }}>Logging in as publisher…</div>
      <div style={{ fontSize: 13, color: "var(--text-muted)" }}>Please wait while we set up your session.</div>
    </div>
  );
}
