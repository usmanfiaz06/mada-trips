"use client";
import { useEffect } from "react";

// A root-level error boundary. Next's per-segment error.tsx can't catch failures that happen at the router
// level — most commonly a ChunkLoadError, when a new deploy replaces the JS chunks a still-open tab is
// holding. Here we catch those, reload once to fetch the fresh build, and otherwise show a calm reload
// screen instead of the raw "a client-side exception has occurred" message.
export const isChunkError = (e?: { name?: string; message?: string }) =>
  !!e && (e.name === "ChunkLoadError" || /loading (css )?chunk|dynamically imported module|importing a module script failed|failed to fetch/i.test(e.message || ""));

export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    if (isChunkError(error)) {
      try {
        const last = Number(sessionStorage.getItem("mada_chunk_reload") || 0);
        if (Date.now() - last > 10_000) { sessionStorage.setItem("mada_chunk_reload", String(Date.now())); location.reload(); }
      } catch { /* storage blocked — leave the reload button for the user */ }
    }
  }, [error]);

  return (
    <html lang="en">
      <body style={{ fontFamily: "system-ui, -apple-system, sans-serif", background: "#e9e8e2", color: "#1a1a17", margin: 0 }}>
        <div style={{ maxWidth: 440, margin: "0 auto", padding: "96px 24px", textAlign: "center" }}>
          <div style={{ fontSize: 56, color: "#9a988f", lineHeight: 1 }}>!</div>
          <h1 style={{ fontWeight: 400, fontSize: 22, margin: "16px 0 0" }}>Something went wrong</h1>
          <p style={{ fontSize: 14, color: "#55534c", marginTop: 8 }}>
            A new version may have just been deployed. Reloading the page usually fixes it.
          </p>
          {error.digest && <p style={{ fontFamily: "ui-monospace, monospace", fontSize: 11, color: "#9a988f", marginTop: 8 }}>{error.digest}</p>}
          <div style={{ marginTop: 24, display: "flex", gap: 8, justifyContent: "center" }}>
            <button onClick={() => location.reload()} style={{ padding: "10px 18px", borderRadius: 999, border: "none", background: "#1a1a17", color: "#fff", cursor: "pointer", fontSize: 14 }}>Reload</button>
            <button onClick={() => reset()} style={{ padding: "10px 18px", borderRadius: 999, border: "1px solid #c9c7bf", background: "transparent", color: "#1a1a17", cursor: "pointer", fontSize: 14 }}>Try again</button>
          </div>
        </div>
      </body>
    </html>
  );
}
