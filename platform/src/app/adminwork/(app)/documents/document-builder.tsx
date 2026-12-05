"use client";
import { useActionState, useRef, useState, type ReactNode } from "react";
import { Plane, Hotel, ReceiptText, Printer, Plus, Trash2, Clock, Undo2, Bus, Paperclip, FileText } from "lucide-react";
import { useT } from "@/lib/i18n/client";
import { AIRLINES } from "@/lib/travel-data";
import { createDocument, updateDocument, importTicketPdf, importAirlinePdf, importAirlineOcr, extractTicketQr } from "./actions";
import { DocumentSheet } from "./document-sheet";
import {
  type DocType, type ItineraryData, type TransportData, type VoucherData, type ReceiptData, type Pax, type LineItem,
  type ItItem, type FlightItem,
  blankData, blankFlight, blankLayover, returnDivider, AIRLINE_BY_NAME, layoverMinutes, fmtDuration, TRANSPORT_MODES,
} from "./types";

const PAX_KINDS = ["Adult", "Child", "Infant"];
const CABINS = ["Economy", "Premium economy", "Business", "First"];
const BOARDS = ["Room only", "Bed & breakfast", "Half board", "Full board", "All inclusive"];
const METHODS = ["Cash", "mada", "Credit card", "Bank transfer"];

export function DocumentBuilder({ today, edit }: { today: string; edit?: { id: string; type: DocType; date: string; data: ItineraryData | TransportData | VoucherData | ReceiptData } }) {
  const t = useT();
  const [state, action, pending] = useActionState(edit ? updateDocument : createDocument, {} as { error?: string });
  const dataHidden = useRef<HTMLInputElement>(null);

  const [type, setType] = useState<DocType>(edit?.type ?? "itinerary");
  const [date, setDate] = useState(edit?.date ?? today);
  const [itin, setItin] = useState(() => (edit?.type === "itinerary" ? edit.data : blankData("itinerary")) as ItineraryData);
  const [trans, setTrans] = useState(() => (edit?.type === "transport" ? edit.data : blankData("transport")) as TransportData);
  const [vouch, setVouch] = useState(() => (edit?.type === "voucher" ? edit.data : blankData("voucher")) as VoucherData);
  const [rcpt, setRcpt] = useState(() => (edit?.type === "receipt" ? edit.data : blankData("receipt")) as ReceiptData);
  const data = type === "itinerary" ? itin : type === "transport" ? trans : type === "voucher" ? vouch : rcpt;

  function onSave() { if (dataHidden.current) dataHidden.current.value = JSON.stringify(data); }

  const TABS: { key: DocType; label: string; icon: ReactNode }[] = [
    { key: "itinerary", label: t("Flight ticket"), icon: <Plane className="size-4" /> },
    { key: "transport", label: t("Transport ticket"), icon: <Bus className="size-4" /> },
    { key: "voucher", label: t("Hotel voucher"), icon: <Hotel className="size-4" /> },
    { key: "receipt", label: t("Receipt / invoice"), icon: <ReceiptText className="size-4" /> },
  ];

  return (
    <div className="mx-auto max-w-[1500px]">
      {/* Toolbar — never printed */}
      <div className="no-print sticky top-2 z-20 mb-4 flex flex-wrap items-center gap-2 rounded-2xl border border-line bg-surface/90 p-2 backdrop-blur">
        <div className="flex items-center gap-1">
          {edit ? (
            (() => { const tb = TABS.find((x) => x.key === type)!; return (
              <span className="inline-flex items-center gap-1.5 rounded-lg bg-sunken px-3 py-2 text-[13px] font-medium text-ink">{tb.icon}{tb.label} · {t("editing")}</span>
            ); })()
          ) : TABS.map((tb) => (
            <button key={tb.key} type="button" onClick={() => setType(tb.key)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-[13px] font-medium ${type === tb.key ? "bg-ink text-bg" : "text-ink-2 hover:bg-sunken"}`}>
              {tb.icon}{tb.label}
            </button>
          ))}
        </div>
        <label className="ms-2 flex items-center gap-2 text-[12.5px] text-ink-3">
          {t("Date")}
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="field h-9" />
        </label>
        <button type="button" onClick={() => window.print()} className="ms-auto inline-flex items-center gap-1.5 rounded-full border border-line-strong px-3.5 py-2 text-[13px] font-medium text-ink-2 hover:border-ink/40"><Printer className="size-4" />{t("Print / PDF")}</button>
        <button type="submit" form="doc-form" onClick={onSave} disabled={pending} className="inline-flex items-center gap-1.5 rounded-full bg-ink px-4 py-2 text-[13px] font-medium text-bg hover:opacity-85 disabled:opacity-50">{pending ? t("Saving…") : edit ? t("Save changes") : t("Issue & save")}</button>
      </div>
      {state?.error && <div className="no-print mb-3 rounded-xl border border-bad/30 bg-bad-soft px-4 py-2.5 text-[13px] text-bad">{state.error}</div>}

      <form id="doc-form" action={action} className="hidden">
        {edit && <input name="id" value={edit.id} readOnly />}
        <input name="type" value={type} readOnly />
        <input name="date" value={date} readOnly />
        <input ref={dataHidden} name="data" type="hidden" />
      </form>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,420px)_1fr]">
        {/* The form */}
        <div className="no-print space-y-5">
          {type === "itinerary" && <ItineraryForm d={itin} set={setItin} />}
          {type === "transport" && <TransportForm d={trans} set={setTrans} />}
          {type === "voucher" && <VoucherForm d={vouch} set={setVouch} />}
          {type === "receipt" && <ReceiptForm d={rcpt} set={setRcpt} />}
          {!edit && <AttachOriginal />}
        </div>

        {/* Live preview — this is what prints */}
        <div className="print-area overflow-auto pb-10">
          <div className="origin-top scale-[0.62] sm:scale-75 md:scale-90 xl:scale-100 preview-scale">
            <DocumentSheet type={type} refNo={t("Draft")} date={date} data={data} locale={t.locale} />
          </div>
        </div>
      </div>

      <style>{`
        .sheet { width: 210mm; min-height: 297mm; }
        .field { border: 1px solid var(--line, #d7ddd7); background: var(--surface-2, #fff); border-radius: 10px; padding: 0 10px; font-size: 13px; width: 100%; }
        @media print {
          @page { size: A4; margin: 0; }
          body * { visibility: hidden !important; }
          .print-area, .print-area * { visibility: visible !important; }
          .print-area { position: absolute; inset: 0; overflow: visible !important; padding: 0 !important; }
          .preview-scale { transform: none !important; }
          /* Only as tall as the content when printing, so a one-page ticket never bleeds onto a 2nd page. */
          .sheet { box-shadow: none !important; margin: 0 !important; min-height: auto !important; }
          .no-print { display: none !important; }
        }
      `}</style>
    </div>
  );
}

/* ─────────── small form primitives ─────────── */
function Lab({ children }: { children: ReactNode }) { return <span className="mb-1 block text-[12px] font-medium text-ink-3">{children}</span>; }
function Txt({ label, value, onChange, placeholder }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string }) {
  return <label className="block"><Lab>{label}</Lab><input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className="field h-10" /></label>;
}
function Area({ label, value, onChange, placeholder }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string }) {
  return <label className="block"><Lab>{label}</Lab><textarea value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} rows={3} className="field py-2 leading-relaxed" /></label>;
}
function Sel({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: string[] }) {
  return <label className="block"><Lab>{label}</Lab><select value={value} onChange={(e) => onChange(e.target.value)} className="field h-10">{options.map((o) => <option key={o} value={o}>{o}</option>)}</select></label>;
}
function Card({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="rounded-2xl border border-line bg-surface p-4">
      <div className="mb-3 flex items-center justify-between"><h3 className="text-[13px] font-semibold text-ink">{title}</h3>{action}</div>
      <div className="space-y-3">{children}</div>
    </div>
  );
}
// Attach the carrier's original ticket / e-voucher PDF (or image) to the document being issued. It submits
// with the main form (form="doc-form"), so the file is stored on the record the moment the document is saved.
function AttachOriginal() {
  const t = useT();
  const [name, setName] = useState("");
  return (
    <Card title={t("Original ticket / document (optional)")}>
      <p className="-mt-1 text-[12px] text-ink-3">{t("Attach the carrier's own ticket or e-voucher PDF (e.g. the airline e-ticket or hotel confirmation). It's kept on this record and stays intact.")}</p>
      <div className="flex flex-wrap items-center gap-3">
        <label className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-line-strong px-3.5 py-2 text-[13px] font-medium text-ink-2 hover:border-ink/40 hover:text-ink">
          <Paperclip className="size-4" />{t("Choose a PDF or image")}
          <input type="file" form="doc-form" name="file" accept="application/pdf,image/*" className="sr-only" onChange={(e) => setName(e.target.files?.[0]?.name ?? "")} />
        </label>
        {name && <span className="inline-flex min-w-0 items-center gap-1.5 text-[12.5px] text-ink-2"><FileText className="size-3.5 shrink-0 text-ink-3" /><span className="truncate">{name}</span></span>}
      </div>
      <label className="flex items-center gap-2 text-[12.5px] text-ink-2">
        <input type="checkbox" form="doc-form" name="hasQr" className="size-4 accent-[var(--gold)]" />
        {t("The original has a QR code (flag it on this document)")}
      </label>
    </Card>
  );
}
// Add a QR code to a ticket by uploading an image of it (e.g. the one on the airline's e-ticket). The image
// is downscaled to a small PNG data URL so it stays light on the record, then placed on the document.
function QrField({ value, onChange }: { value?: string; onChange: (v: string | undefined) => void }) {
  const t = useT();
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const fromImage = (file: File) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const max = 320, scale = Math.min(1, max / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * scale)), h = Math.max(1, Math.round(img.height * scale));
      const c = document.createElement("canvas"); c.width = w; c.height = h;
      const ctx = c.getContext("2d");
      URL.revokeObjectURL(url);
      if (!ctx) { setErr(t("Couldn't read that image")); return; }
      ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h); ctx.drawImage(img, 0, 0, w, h);
      onChange(c.toDataURL("image/png"));
    };
    img.onerror = () => { URL.revokeObjectURL(url); setErr(t("Couldn't read that image")); };
    img.src = url;
  };
  const onFile = async (file: File) => {
    setErr("");
    const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
    if (isPdf) {
      // A carrier PDF (e.g. an airline e-ticket): pull the QR out of it on the server.
      setBusy(true);
      try { const fd = new FormData(); fd.append("file", file); const r = await extractTicketQr(fd); if (r.ok) onChange(r.qrImage); else setErr(r.error); }
      catch { setErr(t("Couldn't read that PDF")); }
      finally { setBusy(false); }
      return;
    }
    if (!file.type.startsWith("image/")) { setErr(t("Upload a QR image (PNG/JPG) or a ticket PDF.")); return; }
    fromImage(file);
  };
  return (
    <div>
      <Lab>{t("QR code (optional)")}</Lab>
      {value ? (
        <div className="flex items-center gap-3">
          <img src={value} alt="QR" className="size-14 rounded-lg border border-line bg-white object-contain p-1" />
          <span className="text-[12.5px] text-ink-3">{t("Shown on the ticket header.")}</span>
          <button type="button" onClick={() => onChange(undefined)} className="ms-auto text-[12.5px] font-medium text-ink-3 hover:text-bad">{t("Remove")}</button>
        </div>
      ) : (
        <>
          <label className={`inline-flex items-center gap-2 rounded-full border border-line-strong px-3.5 py-2 text-[13px] font-medium ${busy ? "opacity-60" : "cursor-pointer text-ink-2 hover:border-ink/40 hover:text-ink"}`}>
            <Plus className="size-4" />{busy ? t("Reading…") : t("Add QR code")}
            <input type="file" accept="image/*,application/pdf" disabled={busy} className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; if (f) onFile(f); e.target.value = ""; }} />
          </label>
          <p className="mt-1.5 text-[12px] text-ink-3">{t("Upload the QR as an image, or a ticket PDF (e.g. an airline e-ticket) and we'll pull the QR out.")}</p>
        </>
      )}
      {err && <p className="mt-1.5 text-[12px] text-bad">{t(err)}</p>}
    </div>
  );
}
// Add a destination photo shown behind the document header (airline-app style). Downscaled and JPEG-compressed
// so it stays light on the record.
function HeroField({ value, onChange }: { value?: string; onChange: (v: string | undefined) => void }) {
  const t = useT();
  const [err, setErr] = useState("");
  const onFile = (file: File) => {
    setErr("");
    if (!file.type.startsWith("image/")) { setErr(t("Upload a photo (PNG/JPG).")); return; }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const max = 1100, scale = Math.min(1, max / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * scale)), h = Math.max(1, Math.round(img.height * scale));
      const c = document.createElement("canvas"); c.width = w; c.height = h;
      const ctx = c.getContext("2d");
      URL.revokeObjectURL(url);
      if (!ctx) { setErr(t("Couldn't read that image")); return; }
      ctx.drawImage(img, 0, 0, w, h);
      onChange(c.toDataURL("image/jpeg", 0.82));
    };
    img.onerror = () => { URL.revokeObjectURL(url); setErr(t("Couldn't read that image")); };
    img.src = url;
  };
  return (
    <div>
      <Lab>{t("Destination photo (optional)")}</Lab>
      {value ? (
        <div className="flex items-center gap-3">
          <img src={value} alt="" className="h-12 w-20 rounded-lg border border-line object-cover" />
          <span className="text-[12.5px] text-ink-3">{t("Shown behind the header.")}</span>
          <button type="button" onClick={() => onChange(undefined)} className="ms-auto text-[12.5px] font-medium text-ink-3 hover:text-bad">{t("Remove")}</button>
        </div>
      ) : (
        <>
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-line-strong px-3.5 py-2 text-[13px] font-medium text-ink-2 hover:border-ink/40 hover:text-ink">
            <Plus className="size-4" />{t("Add destination photo")}
            <input type="file" accept="image/*" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; if (f) onFile(f); e.target.value = ""; }} />
          </label>
          <p className="mt-1.5 text-[12px] text-ink-3">{t("A landscape photo of the destination — it sits behind the header under a brand tint.")}</p>
        </>
      )}
      {err && <p className="mt-1.5 text-[12px] text-bad">{t(err)}</p>}
    </div>
  );
}
const AddBtn = ({ onClick, label }: { onClick: () => void; label: string }) => (
  <button type="button" onClick={onClick} className="inline-flex items-center gap-1 text-[12.5px] font-medium text-ink-2 hover:text-ink"><Plus className="size-3.5" />{label}</button>
);
const DelBtn = ({ onClick }: { onClick: () => void }) => (
  <button type="button" onClick={onClick} className="grid size-8 place-items-center rounded-lg text-ink-4 hover:bg-sunken hover:text-bad"><Trash2 className="size-4" /></button>
);
const AddPill = ({ onClick, label, icon }: { onClick: () => void; label: string; icon: ReactNode }) => (
  <button type="button" onClick={onClick} className="inline-flex items-center gap-1.5 rounded-full border border-line-strong px-3.5 py-2 text-[12.5px] font-medium text-ink-2 hover:border-ink/40 hover:text-ink">{icon}{label}</button>
);

/* ─────────── Itinerary form ─────────── */
// Suggested layover duration for the layover at index i, computed from the flights either side of it.
function suggestDuration(items: ItItem[], i: number): string | null {
  const prev = [...items.slice(0, i)].reverse().find((x) => x.kind === "flight") as FlightItem | undefined;
  const next = items.slice(i + 1).find((x) => x.kind === "flight") as FlightItem | undefined;
  if (!prev || !next) return null;
  const m = layoverMinutes(prev, next);
  return m != null ? fmtDuration(m) : null;
}

function ItineraryForm({ d, set }: { d: ItineraryData; set: (f: (p: ItineraryData) => ItineraryData) => void }) {
  const t = useT();
  const patchPax = (i: number, k: keyof Pax, v: string) => set((p) => ({ ...p, passengers: p.passengers.map((x, j) => j === i ? { ...x, [k]: v } : x) }));
  const setItems = (f: (arr: ItItem[]) => ItItem[]) => set((p) => ({ ...p, items: f(p.items) }));
  const patchItem = (i: number, obj: Record<string, string>) => setItems((arr) => arr.map((x, j) => (j === i ? ({ ...x, ...obj } as ItItem) : x)));
  const removeItem = (i: number) => setItems((arr) => arr.filter((_, j) => j !== i));
  const pickAirline = (i: number, name: string) => patchItem(i, { airline: name, airlineCode: AIRLINE_BY_NAME.get(name.toLowerCase().trim()) ?? "" });
  const addFlight = () => setItems((arr) => [...arr, blankFlight()]);
  const addLayover = () => setItems((arr) => {
    const last = [...arr].reverse().find((x) => x.kind === "flight") as FlightItem | undefined;
    return [...arr, blankLayover(last ? (last.toCity || last.toCode) : "")];
  });
  const addReturn = () => setItems((arr) => [...arr, returnDivider()]);
  const flightCount = d.items.filter((x) => x.kind === "flight").length;

  const [importing, setImporting] = useState(false);
  const [importErr, setImportErr] = useState("");
  const [ocrNote, setOcrNote] = useState("");
  const applyImport = (data: { bookingRef?: string; ticketNumbers?: string; passengers?: { name: string; kind: string }[]; items?: ItItem[] }) =>
    set((p) => ({
      ...p,
      bookingRef: data.bookingRef || p.bookingRef,
      ticketNumbers: data.ticketNumbers || p.ticketNumbers,
      passengers: data.passengers?.length ? data.passengers : p.passengers,
      items: data.items?.length ? data.items : p.items,
    }));
  const onImport = async (file: File) => {
    setImporting(true); setImportErr(""); setOcrNote("");
    try {
      const fd = new FormData(); fd.append("file", file);
      const r = await importAirlinePdf(fd);
      if (r.ok) applyImport(r.data);
      else setImportErr(r.error);
    } catch { setImportErr(t("Couldn't read this e-ticket. Fill it in manually.")); }
    finally { setImporting(false); }
  };
  const onOcr = async (file: File) => {
    setImporting(true); setImportErr(""); setOcrNote("");
    try {
      const fd = new FormData(); fd.append("file", file);
      const r = await importAirlineOcr(fd);
      if (r.ok) { applyImport(r.data); setOcrNote(t("Read by OCR — please check every field, especially the ticket number(s).")); }
      else setImportErr(r.error);
    } catch { setImportErr(t("OCR couldn't read this ticket. Fill it in manually.")); }
    finally { setImporting(false); }
  };

  return (
    <>
      <div className="rounded-2xl border border-dashed border-line-strong bg-sunken/40 p-3.5">
        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-full bg-ink px-4 py-2 text-[13px] font-medium text-bg hover:opacity-85">
            {importing ? t("Reading…") : t("Import e-ticket PDF")}
            <input type="file" accept="application/pdf" className="sr-only" disabled={importing} onChange={(e) => { const f = e.target.files?.[0]; if (f) onImport(f); e.target.value = ""; }} />
          </label>
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-full px-4 py-2 text-[13px] font-medium text-ink-2 ring-1 ring-line-strong hover:text-ink hover:ring-ink/40">
            {importing ? t("Reading…") : t("Read image ticket (OCR)")}
            <input type="file" accept="application/pdf" className="sr-only" disabled={importing} onChange={(e) => { const f = e.target.files?.[0]; if (f) onOcr(f); e.target.value = ""; }} />
          </label>
          <span className="text-[12px] text-ink-3">{t("Upload an airline e-ticket PDF to auto-fill passengers, flights, PNR and tickets. If a normal import says the PDF has no text (Akbar “Print to PDF”), use “Read image ticket (OCR)”. Review before saving.")}</span>
        </div>
        {importErr && <p className="mt-2 text-[12px] text-bad">{t(importErr)}</p>}
        {ocrNote && <p className="mt-2 text-[12px] text-warn">{ocrNote}</p>}
      </div>
      <Card title={t("Booking")}>
        <Txt label={t("Booking reference (PNR)")} value={d.bookingRef} onChange={(v) => set((p) => ({ ...p, bookingRef: v }))} placeholder="e.g. QX7F2P" />
        <Area label={t("Ticket number(s) — one per line")} value={d.ticketNumbers} onChange={(v) => set((p) => ({ ...p, ticketNumbers: v }))} placeholder="065-1234567890" />
      </Card>
      <Card title={t("Passengers")} action={<AddBtn onClick={() => set((p) => ({ ...p, passengers: [...p.passengers, { name: "", kind: "Adult" }] }))} label={t("Add")} />}>
        {d.passengers.map((p, i) => (
          <div key={i} className="flex items-end gap-2">
            <div className="flex-1"><Txt label={i === 0 ? t("Full name") : ""} value={p.name} onChange={(v) => patchPax(i, "name", v)} placeholder={t("As in passport")} /></div>
            <div className="w-28"><Sel label={i === 0 ? t("Type") : ""} value={p.kind} onChange={(v) => patchPax(i, "kind", v)} options={PAX_KINDS} /></div>
            {d.passengers.length > 1 && <DelBtn onClick={() => set((q) => ({ ...q, passengers: q.passengers.filter((_, j) => j !== i) }))} />}
          </div>
        ))}
      </Card>
      <Card title={t("Itinerary")}>
        <datalist id="mada-airlines">{AIRLINES.map((a) => <option key={a.code} value={a.name} />)}</datalist>
        <div className="space-y-2">
          {d.items.map((it, i) => {
            if (it.kind === "layover") {
              const sug = suggestDuration(d.items, i);
              return (
                <div key={i} className="rounded-xl border border-dashed border-line-strong bg-sunken/40 p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold uppercase tracking-wider text-ink-3"><Clock className="size-3.5" />{t("Layover")}</span>
                    <DelBtn onClick={() => removeItem(i)} />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <Txt label={t("Where")} value={it.place} onChange={(v) => patchItem(i, { place: v })} placeholder="Istanbul (IST)" />
                    <div>
                      <Txt label={t("How long")} value={it.duration} onChange={(v) => patchItem(i, { duration: v })} placeholder="2h 10m" />
                      {sug && sug !== it.duration && <button type="button" onClick={() => patchItem(i, { duration: sug })} className="mt-1 text-[11px] font-medium text-gold hover:underline">{t("Use")} {sug}</button>}
                    </div>
                  </div>
                  <Txt label={t("Note (optional)")} value={it.note} onChange={(v) => patchItem(i, { note: v })} placeholder={t("e.g. terminal change, visa needed")} />
                </div>
              );
            }
            if (it.kind === "divider") {
              return (
                <div key={i} className="flex items-center gap-2 rounded-xl border border-line bg-surface-2 px-3 py-2.5">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-3"><Undo2 className="size-3.5" />{t("New journey")}</span>
                  <input value={it.label} onChange={(e) => patchItem(i, { label: e.target.value })} placeholder="Return" className="field h-9 flex-1" />
                  <DelBtn onClick={() => removeItem(i)} />
                </div>
              );
            }
            const fn = d.items.slice(0, i + 1).filter((x) => x.kind === "flight").length;
            return (
              <div key={i} className="rounded-xl border border-line bg-surface-2 p-3 space-y-2">
                <div className="flex items-center justify-between"><span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-ink-3"><Plane className="size-3.5" />{t("Flight")} {fn}</span>{flightCount > 1 && <DelBtn onClick={() => removeItem(i)} />}</div>
                <div className="grid grid-cols-2 gap-2">
                  <label className="block"><Lab>{t("Airline")}</Lab><input list="mada-airlines" value={it.airline} onChange={(e) => pickAirline(i, e.target.value)} placeholder="Saudia" className="field h-10" /></label>
                  <Txt label={t("Flight no.")} value={it.flightNo} onChange={(v) => patchItem(i, { flightNo: v })} placeholder="SV1020" />
                  <Txt label={t("From (code)")} value={it.fromCode} onChange={(v) => patchItem(i, { fromCode: v.toUpperCase() })} placeholder="RUH" />
                  <Txt label={t("To (code)")} value={it.toCode} onChange={(v) => patchItem(i, { toCode: v.toUpperCase() })} placeholder="JED" />
                  <Txt label={t("From city")} value={it.fromCity} onChange={(v) => patchItem(i, { fromCity: v })} placeholder="Riyadh" />
                  <Txt label={t("To city")} value={it.toCity} onChange={(v) => patchItem(i, { toCity: v })} placeholder="Jeddah" />
                  <Txt label={t("From terminal (optional)")} value={it.fromTerminal} onChange={(v) => patchItem(i, { fromTerminal: v })} placeholder="e.g. 3" />
                  <Txt label={t("To terminal (optional)")} value={it.toTerminal} onChange={(v) => patchItem(i, { toTerminal: v })} placeholder="e.g. 1" />
                  <Txt label={t("Departs — date")} value={it.departDate} onChange={(v) => patchItem(i, { departDate: v })} placeholder="2026-11-20" />
                  <Txt label={t("Departs — time")} value={it.departTime} onChange={(v) => patchItem(i, { departTime: v })} placeholder="08:30" />
                  <Txt label={t("Arrives — date")} value={it.arriveDate} onChange={(v) => patchItem(i, { arriveDate: v })} placeholder="2026-11-20" />
                  <Txt label={t("Arrives — time")} value={it.arriveTime} onChange={(v) => patchItem(i, { arriveTime: v })} placeholder="10:15" />
                  <Sel label={t("Cabin")} value={it.cabin} onChange={(v) => patchItem(i, { cabin: v })} options={CABINS} />
                  <Txt label={t("Checked baggage")} value={it.baggage} onChange={(v) => patchItem(i, { baggage: v })} placeholder="2 × 23kg" />
                  <Txt label={t("Carry-on baggage")} value={it.cabinBaggage ?? ""} onChange={(v) => patchItem(i, { cabinBaggage: v })} placeholder="7kg" />
                </div>
              </div>
            );
          })}
        </div>
        <div className="flex flex-wrap gap-2 pt-3">
          <AddPill onClick={addFlight} icon={<Plane className="size-3.5" />} label={t("Add flight")} />
          <AddPill onClick={addLayover} icon={<Clock className="size-3.5" />} label={t("Add layover")} />
          <AddPill onClick={addReturn} icon={<Undo2 className="size-3.5" />} label={t("Add return")} />
        </div>
        <p className="pt-2 text-[11.5px] text-ink-4">{t("Build the trip top to bottom — add each flight, add a layover between connections, and add a return divider for round trips.")}</p>
      </Card>
      <Card title={t("More")}>
        <Area label={t("Notes (optional)")} value={d.notes} onChange={(v) => set((p) => ({ ...p, notes: v }))} />
        <HeroField value={d.heroImage} onChange={(v) => set((p) => ({ ...p, heroImage: v }))} />
        <QrField value={d.qrImage} onChange={(v) => set((p) => ({ ...p, qrImage: v }))} />
        <StampToggle on={d.stamp} set={(v) => set((p) => ({ ...p, stamp: v }))} />
      </Card>
    </>
  );
}

/* ─────────── Voucher form ─────────── */
/* ─────────── Transport form (bus / train / ferry / car) ─────────── */
function TransportForm({ d, set }: { d: TransportData; set: (f: (p: TransportData) => TransportData) => void }) {
  const t = useT();
  const on = <K extends keyof TransportData>(k: K) => (v: string) => set((p) => ({ ...p, [k]: v }));
  const patchPax = (i: number, k: keyof Pax, v: string) => set((p) => ({ ...p, passengers: p.passengers.map((x, j) => j === i ? { ...x, [k]: v } : x) }));
  const [importing, setImporting] = useState(false);
  const [importErr, setImportErr] = useState("");
  const onImport = async (file: File) => {
    setImporting(true); setImportErr("");
    try { const fd = new FormData(); fd.append("file", file); const r = await importTicketPdf(fd); if (r.ok) set(() => r.data); else setImportErr(r.error); }
    catch { setImportErr(t("Couldn't read this ticket PDF. Fill it in manually.")); }
    finally { setImporting(false); }
  };
  return (
    <>
      <div className="rounded-2xl border border-dashed border-line-strong bg-sunken/40 p-3.5">
        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-full bg-ink px-4 py-2 text-[13px] font-medium text-bg hover:opacity-85">
            {importing ? t("Reading…") : t("Import ticket PDF")}
            <input type="file" accept="application/pdf" className="sr-only" disabled={importing} onChange={(e) => { const f = e.target.files?.[0]; if (f) onImport(f); e.target.value = ""; }} />
          </label>
          <span className="text-[12px] text-ink-3">{t("Upload a SAPTCO/SAT bus PDF to auto-fill this ticket and carry its QR over. Review before saving.")}</span>
        </div>
        {importErr && <p className="mt-2 text-[12px] text-bad">{t(importErr)}</p>}
        {d.qrImage && <p className="mt-2 inline-flex items-center gap-1.5 text-[12px] text-ok">{t("QR code imported and placed on the ticket.")}</p>}
      </div>
      <Card title={t("Journey")}>
        <div>
          <span className="mb-1.5 block text-[12.5px] text-ink-3">{t("Mode")}</span>
          <div className="flex flex-wrap gap-1.5">
            {TRANSPORT_MODES.map((m) => (
              <button key={m.key} type="button" onClick={() => set((p) => ({ ...p, mode: m.key }))}
                className={`h-9 rounded-full px-4 text-[13px] font-medium ${d.mode === m.key ? "bg-ink text-bg" : "bg-sunken text-ink-2 ring-1 ring-line hover:text-ink"}`}>{t(m.label)}</button>
            ))}
          </div>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2">
          <Txt label={t("Operator / company")} value={d.operator} onChange={on("operator")} placeholder="e.g. SAR, SAPTCO" />
          <Txt label={t("Service / train no.")} value={d.serviceNo} onChange={on("serviceNo")} placeholder="e.g. 711" />
          <Txt label={t("From (station / stop)")} value={d.fromPlace} onChange={on("fromPlace")} placeholder="Riyadh" />
          <Txt label={t("To (station / stop)")} value={d.toPlace} onChange={on("toPlace")} placeholder="Dammam" />
          <Txt label={t("Date")} value={d.date} onChange={on("date")} placeholder="2026-12-01" />
          <Txt label={t("Class")} value={d.travelClass} onChange={on("travelClass")} placeholder="Economy" />
          <Txt label={t("Departs (time)")} value={d.departTime} onChange={on("departTime")} placeholder="08:30" />
          <Txt label={t("Arrives (time)")} value={d.arriveTime} onChange={on("arriveTime")} placeholder="12:05" />
          <Txt label={t("Seat")} value={d.seat} onChange={on("seat")} placeholder="24A" />
          <Txt label={t("Coach / platform")} value={d.coach} onChange={on("coach")} placeholder="Coach 3" />
          <Txt label={t("Booking ref")} value={d.bookingRef} onChange={on("bookingRef")} />
        </div>
      </Card>
      <Card title={t("Passengers")} action={<AddBtn onClick={() => set((p) => ({ ...p, passengers: [...p.passengers, { name: "", kind: "Adult" }] }))} label={t("Add")} />}>
        {d.passengers.map((p, i) => (
          <div key={i} className="flex items-end gap-2">
            <div className="flex-1"><Txt label={i === 0 ? t("Full name") : ""} value={p.name} onChange={(v) => patchPax(i, "name", v)} placeholder={t("As on ID")} /></div>
            <div className="w-28"><Sel label={i === 0 ? t("Type") : ""} value={p.kind} onChange={(v) => patchPax(i, "kind", v)} options={PAX_KINDS} /></div>
            {d.passengers.length > 1 && <DelBtn onClick={() => set((q) => ({ ...q, passengers: q.passengers.filter((_, j) => j !== i) }))} />}
          </div>
        ))}
      </Card>
      <Card title={t("More")}>
        <Area label={t("Notes (optional)")} value={d.notes} onChange={on("notes")} />
        <HeroField value={d.heroImage} onChange={(v) => set((p) => ({ ...p, heroImage: v }))} />
        <QrField value={d.qrImage} onChange={(v) => set((p) => ({ ...p, qrImage: v }))} />
        <StampToggle on={d.stamp} set={(v) => set((p) => ({ ...p, stamp: v }))} />
      </Card>
    </>
  );
}

function VoucherForm({ d, set }: { d: VoucherData; set: (f: (p: VoucherData) => VoucherData) => void }) {
  const t = useT();
  const on = <K extends keyof VoucherData>(k: K) => (v: string) => set((p) => ({ ...p, [k]: v }));
  return (
    <>
      <Card title={t("Hotel")}>
        <Txt label={t("Hotel name")} value={d.hotel} onChange={on("hotel")} placeholder="Hilton Riyadh" />
        <div className="grid grid-cols-2 gap-2">
          <Txt label={t("City")} value={d.city} onChange={on("city")} placeholder="Riyadh" />
          <Txt label={t("Confirmation no.")} value={d.confirmationNo} onChange={on("confirmationNo")} />
        </div>
        <Txt label={t("Address (optional)")} value={d.address} onChange={on("address")} />
      </Card>
      <Card title={t("Stay")}>
        <div className="grid grid-cols-2 gap-2">
          <Txt label={t("Guest name")} value={d.guest} onChange={on("guest")} />
          <Txt label={t("Rooms")} value={d.rooms} onChange={on("rooms")} placeholder="1" />
          <Txt label={t("Check-in")} value={d.checkIn} onChange={on("checkIn")} placeholder="2026-11-20" />
          <Txt label={t("Check-out")} value={d.checkOut} onChange={on("checkOut")} placeholder="2026-11-23" />
          <Txt label={t("Room type")} value={d.roomType} onChange={on("roomType")} placeholder="Deluxe King" />
          <Sel label={t("Board")} value={d.board} onChange={on("board")} options={BOARDS} />
          <Txt label={t("Occupancy")} value={d.occupancy} onChange={on("occupancy")} placeholder="2 adults" />
        </div>
      </Card>
      <Card title={t("More")}>
        <Area label={t("Notes (optional)")} value={d.notes} onChange={on("notes")} />
        <HeroField value={d.heroImage} onChange={(v) => set((p) => ({ ...p, heroImage: v }))} />
        <StampToggle on={d.stamp} set={(v) => set((p) => ({ ...p, stamp: v }))} />
      </Card>
    </>
  );
}

/* ─────────── Receipt form ─────────── */
function ReceiptForm({ d, set }: { d: ReceiptData; set: (f: (p: ReceiptData) => ReceiptData) => void }) {
  const t = useT();
  const patchItem = (i: number, k: keyof LineItem, v: string) => set((p) => ({ ...p, items: p.items.map((x, j) => j === i ? { ...x, [k]: v } : x) }));
  const patchCo = (k: keyof ReceiptData["company"], v: string) => set((p) => ({ ...p, company: { ...p.company, [k]: v } }));
  return (
    <>
      <Card title={t("Document")}>
        <div className="flex gap-2">
          <button type="button" onClick={() => set((p) => ({ ...p, invoice: false }))} className={`flex-1 rounded-lg border px-3 py-2 text-[13px] font-medium ${!d.invoice ? "border-gold bg-sunken text-ink" : "border-line text-ink-3"}`}>{t("Receipt")}</button>
          <button type="button" onClick={() => set((p) => ({ ...p, invoice: true }))} className={`flex-1 rounded-lg border px-3 py-2 text-[13px] font-medium ${d.invoice ? "border-gold bg-sunken text-ink" : "border-line text-ink-3"}`}>{t("Tax invoice")}</button>
        </div>
        <Txt label={t("Billed to")} value={d.billTo} onChange={(v) => set((p) => ({ ...p, billTo: v }))} placeholder={t("Client name")} />
        {d.invoice && <Txt label={t("Client VAT no. (optional)")} value={d.billToVat} onChange={(v) => set((p) => ({ ...p, billToVat: v }))} />}
      </Card>
      <Card title={t("Items")} action={<AddBtn onClick={() => set((p) => ({ ...p, items: [...p.items, { description: "", amount: "" }] }))} label={t("Add item")} />}>
        {d.items.map((it, i) => (
          <div key={i} className="flex items-end gap-2">
            <div className="flex-1"><Txt label={i === 0 ? t("Description") : ""} value={it.description} onChange={(v) => patchItem(i, "description", v)} placeholder={t("e.g. Flight RUH–JED")} /></div>
            <div className="w-28"><Txt label={i === 0 ? t("Amount (SAR)") : ""} value={it.amount} onChange={(v) => patchItem(i, "amount", v)} placeholder="0.00" /></div>
            {d.items.length > 1 && <DelBtn onClick={() => set((q) => ({ ...q, items: q.items.filter((_, j) => j !== i) }))} />}
          </div>
        ))}
        <label className="flex items-center gap-2 pt-1 text-[12.5px] text-ink-2">
          <input type="checkbox" checked={d.vatEnabled} onChange={(e) => set((p) => ({ ...p, vatEnabled: e.target.checked }))} />
          {t("Add 15% VAT")}
        </label>
      </Card>
      <Card title={t("Payment")}>
        <div className="grid grid-cols-2 gap-2">
          <Sel label={t("Method")} value={d.method} onChange={(v) => set((p) => ({ ...p, method: v }))} options={METHODS} />
          <Txt label={t("Reference (optional)")} value={d.reference} onChange={(v) => set((p) => ({ ...p, reference: v }))} />
        </div>
      </Card>
      <Card title={t("Company details (shown in the footer)")}>
        <div className="grid grid-cols-2 gap-2">
          <Txt label={t("Company name")} value={d.company.name} onChange={(v) => patchCo("name", v)} />
          <Txt label={t("C.R. number")} value={d.company.cr} onChange={(v) => patchCo("cr", v)} />
          <Txt label={t("VAT number")} value={d.company.vat} onChange={(v) => patchCo("vat", v)} />
          <Txt label={t("Phone")} value={d.company.phone} onChange={(v) => patchCo("phone", v)} />
        </div>
        <Txt label={t("Address")} value={d.company.address} onChange={(v) => patchCo("address", v)} />
        <Txt label={t("Email")} value={d.company.email} onChange={(v) => patchCo("email", v)} />
      </Card>
      <Card title={t("More")}>
        <Area label={t("Notes (optional)")} value={d.notes} onChange={(v) => set((p) => ({ ...p, notes: v }))} />
        <StampToggle on={d.stamp} set={(v) => set((p) => ({ ...p, stamp: v }))} />
      </Card>
    </>
  );
}

function StampToggle({ on, set }: { on: boolean; set: (v: boolean) => void }) {
  const t = useT();
  return (
    <label className="flex items-center gap-2 text-[12.5px] text-ink-2">
      <input type="checkbox" checked={on} onChange={(e) => set(e.target.checked)} />
      {t("Place the company stamp")}
    </label>
  );
}
