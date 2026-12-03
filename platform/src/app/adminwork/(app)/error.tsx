"use client";
import Link from "next/link";
import { useEffect } from "react";
import { useT } from "@/lib/i18n/client";
import { btn } from "@/components/ui";
import { isChunkError } from "@/app/global-error";

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = useT();
  // A stale chunk after a redeploy self-heals: reload once to fetch the current build.
  useEffect(() => {
    if (isChunkError(error)) {
      try {
        const last = Number(sessionStorage.getItem("mada_chunk_reload") || 0);
        if (Date.now() - last > 10_000) { sessionStorage.setItem("mada_chunk_reload", String(Date.now())); location.reload(); }
      } catch { /* storage blocked */ }
    }
  }, [error]);
  return (
    <div className="mx-auto max-w-md py-24 text-center">
      <div className="figure text-[64px] text-ink-4">!</div>
      <h1 className="mt-4 text-[24px] font-[400] tracking-[-0.02em]">{t("Something went wrong on this page")}</h1>
      <p className="mt-2 text-[14px] text-ink-3">{t("Nothing was saved. Try again, or go back to the dashboard.")}</p>
      {error.digest && <p className="mt-2 font-mono text-[11px] text-ink-4">{error.digest}</p>}
      <div className="mt-6 flex justify-center gap-2">
        <button onClick={reset} className={btn("primary")}>{t("Try again")}</button>
        <Link href="/adminwork" className={btn("outline")}>{t("Dashboard")}</Link>
      </div>
    </div>
  );
}
