"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { X, ChevronDown } from "lucide-react";
import { useT } from "@/lib/i18n/client";
import { cx } from "@/components/ui";

type Client = { id: string; name: string; type: string };

/**
 * Searchable client filter. Keeps a hidden `clientId` in the surrounding form and, on pick/clear, submits that
 * form so the sales list reloads for the chosen client. Zero dependencies beyond the clients list it's given.
 */
export function ClientPicker({ clients, value }: { clients: Client[]; value: string }) {
  const t = useT();
  const selected = clients.find((c) => c.id === value) ?? null;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [clientId, setClientId] = useState(value);
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { setClientId(value); }, [value]);

  // Close on outside click.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q ? clients.filter((c) => c.name.toLowerCase().includes(q)) : clients;
    return list.slice(0, 40);
  }, [clients, query]);

  const submitForm = () => { requestAnimationFrame(() => inputRef.current?.form?.requestSubmit()); };
  const pick = (c: Client | null) => {
    setClientId(c?.id ?? "");
    setOpen(false);
    setQuery("");
    submitForm();
  };

  const typeLabel = (ty: string) => (ty === "retail" ? t("Retail") : t("Corporate"));

  return (
    <div ref={wrapRef} className="relative min-w-[220px]">
      <input type="hidden" name="clientId" value={clientId} />
      <button type="button" onClick={() => { setOpen((o) => !o); setTimeout(() => inputRef.current?.focus(), 0); }}
        className="field flex w-full items-center justify-between gap-2 text-start">
        <span className={cx("truncate", selected ? "text-ink" : "text-ink-3")}>{selected ? selected.name : t("Any client")}</span>
        <span className="flex items-center gap-1">
          {selected && <X className="size-3.5 text-ink-3 hover:text-ink" onClick={(e) => { e.stopPropagation(); pick(null); }} />}
          <ChevronDown className="size-4 text-ink-3" />
        </span>
      </button>
      {open && (
        <div className="absolute z-30 mt-1 w-[280px] overflow-hidden rounded-2xl border border-line bg-surface shadow-lg">
          <div className="p-2">
            <input ref={inputRef} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("Search clients…")}
              className="field h-9 text-[13px]" autoComplete="off" />
          </div>
          <div className="max-h-64 overflow-auto pb-1">
            <button type="button" onClick={() => pick(null)} className="flex w-full items-center px-3 py-2 text-start text-[13px] text-ink-2 hover:bg-surface-2">{t("Any client")}</button>
            {matches.map((c) => (
              <button key={c.id} type="button" onClick={() => pick(c)}
                className={cx("flex w-full items-center justify-between gap-2 px-3 py-2 text-start text-[13px] hover:bg-surface-2", c.id === clientId ? "bg-surface-2 text-ink" : "text-ink-2")}>
                <span className="truncate">{c.name}</span>
                <span className="shrink-0 text-[11px] text-ink-3">{typeLabel(c.type)}</span>
              </button>
            ))}
            {matches.length === 0 && <p className="px-3 py-3 text-[12.5px] text-ink-3">{t("No clients match")}</p>}
          </div>
        </div>
      )}
    </div>
  );
}
