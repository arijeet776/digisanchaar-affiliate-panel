import { refreshSession } from "./client";
import { getAccessToken } from "./tokenStore";

/** Authenticated file download (the Export Center file lives behind the API). */
export async function downloadAuthed(path: string, fallbackName: string): Promise<void> {
  const base = (import.meta.env.VITE_API_BASE_URL || "/api/v1").replace(/\/+$/, "");
  const get = () => {
    const token = getAccessToken();
    return fetch(`${base}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  };
  let res = await get();
  // Access tokens expire mid-session; refresh once and retry, as apiRequest does.
  if (res.status === 401 && (await refreshSession())) res = await get();
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  const cd = res.headers.get("Content-Disposition") ?? "";
  const name = /filename="?([^";]+)"?/.exec(cd)?.[1] ?? fallbackName;
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
