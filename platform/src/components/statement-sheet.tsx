import { type ReactNode } from "react";
import type { StatementLine } from "@/lib/statements";

const GREEN = "#1e352d", GOLD = "#c99c52", INK = "#14211c", SUB = "#6b7a71", HAIR = "#e6e9e6", TINT = "#eef2ef", TINTLINE = "#dde6e0";

const fmtD = (iso: string, locale: string): string => {
  if (!iso) return "—";
  const d = new Date(iso + (iso.length === 10 ? "T00:00:00" : ""));
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(locale === "ar" ? "ar-SA" : "en-GB", { day: "2-digit", month: "short", year: "numeric" });
};
const money = (h: number) => (h / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const HLabel = ({ children }: { children: ReactNode }) => (
  <div style={{ color: "rgba(255,255,255,0.55)", fontSize: 8.5, fontWeight: 600, letterSpacing: "0.1em", textTransform: "uppercase" }}>{children}</div>
);
const Label = ({ children }: { children: ReactNode }) => (
  <div style={{ color: SUB, fontSize: 9, fontWeight: 600, letterSpacing: "0.09em", textTransform: "uppercase" }}>{children}</div>
);

const SERVICE_LABEL: Record<string, string> = { flight: "Flight", hotel: "Hotel", visa: "Visa", package: "Package", transport: "Transport", event: "Event", other: "Other" };

export type StatementInfo = {
  ref: string; title: string; date: string; periodStart: string | null; periodEnd: string | null;
  note: string | null; showCost: boolean; ticketCount: number; status?: string;
};

export function StatementSheet({ statement, clientName, clientContact, lines, locale = "en" }: {
  statement: StatementInfo; clientName: string; clientContact?: string | null; lines: StatementLine[]; locale?: string;
}) {
  const showCost = statement.showCost;
  const subtotal = lines.reduce((s, l) => s + l.sell, 0);
  const costTotal = lines.reduce((s, l) => s + l.cost, 0);
  const margin = subtotal - costTotal;
  const period = statement.periodStart || statement.periodEnd
    ? `${statement.periodStart ? fmtD(statement.periodStart, locale) : "…"} – ${statement.periodEnd ? fmtD(statement.periodEnd, locale) : fmtD(statement.date, locale)}`
    : null;
  const cols = showCost ? "30px 74px 1fr 92px 92px" : "34px 90px 1fr 110px";

  return (
    <div className="sheet relative mx-auto flex flex-col bg-white shadow-card" style={{ color: INK, overflow: "clip", WebkitPrintColorAdjust: "exact", printColorAdjust: "exact" }}>
      {/* Header */}
      <div style={{ position: "relative", overflow: "hidden", color: "#fff", background: "linear-gradient(130deg, #16281f 0%, #1e352d 52%, #2a473c 100%)" }}>
        <img src="/adminwork/symbol-sand.svg" alt="" style={{ position: "absolute", top: -58, insetInlineEnd: -52, height: 230, opacity: 0.09, pointerEvents: "none" }} />
        <div style={{ position: "relative", padding: "15mm 16mm 12mm" }}>
          <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 20 }}>
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                <img src="/adminwork/symbol-sand.svg" alt="" style={{ height: 42, width: "auto" }} />
                <img src="/adminwork/wordmark-sand.svg" alt="Mada Trips" style={{ height: 31, width: "auto" }} />
              </div>
              <div style={{ marginTop: 14, display: "inline-block" }}>
                <div style={{ fontSize: 15, fontWeight: 700, letterSpacing: "0.11em", textTransform: "uppercase", color: GOLD }}>{statement.title}</div>
                <div style={{ height: 2, width: 34, background: GOLD, borderRadius: 2, marginTop: 6 }} />
              </div>
            </div>
            <div style={{ textAlign: "end" }}>
              <HLabel>Reference</HLabel>
              <div style={{ fontSize: 15, fontWeight: 700, color: "#fff", marginTop: 2 }}>{statement.ref}</div>
              <div style={{ marginTop: 9 }}><HLabel>Issued</HLabel></div>
              <div style={{ fontSize: 12, color: "rgba(255,255,255,0.9)", marginTop: 2 }}>{fmtD(statement.date, locale)}</div>
            </div>
          </div>
        </div>
      </div>
      <div style={{ height: 3, background: `linear-gradient(90deg, ${GOLD}, #e3c488 50%, ${GOLD})` }} />

      {/* Billed-to + period */}
      <div style={{ padding: "20px 16mm 0", display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 16 }}>
        <div>
          <Label>Billed to</Label>
          <div style={{ fontSize: 20, fontWeight: 700, color: GREEN, marginTop: 4 }}>{clientName}</div>
          {clientContact && <div style={{ fontSize: 12, color: SUB, marginTop: 2 }}>{clientContact}</div>}
        </div>
        <div style={{ textAlign: "end" }}>
          {period && <><Label>Period</Label><div style={{ fontSize: 12.5, fontWeight: 600, color: INK, marginTop: 3 }}>{period}</div></>}
          <div style={{ marginTop: period ? 8 : 0 }}><Label>Tickets</Label></div>
          <div style={{ fontSize: 12.5, fontWeight: 600, color: INK, marginTop: 3 }}>{lines.length}</div>
        </div>
      </div>

      {/* Lines */}
      <div style={{ padding: "16px 16mm 0", position: "relative", zIndex: 1 }}>
        <div style={{ display: "grid", gridTemplateColumns: cols, gap: 10, padding: "9px 14px", background: GREEN, borderRadius: "10px 10px 0 0", color: "#fff", fontSize: 9, fontWeight: 700, letterSpacing: "0.07em", textTransform: "uppercase" }}>
          <div>#</div><div>Date</div><div>Ticket / passenger</div>
          {showCost && <div style={{ textAlign: "end" }}>Cost</div>}
          <div style={{ textAlign: "end" }}>Amount</div>
        </div>
        <div style={{ border: `1px solid ${TINTLINE}`, borderTop: "none", borderRadius: "0 0 10px 10px" }}>
          {lines.map((l, i) => (
            <div key={l.id} style={{ display: "grid", gridTemplateColumns: cols, gap: 10, padding: "10px 14px", borderTop: i === 0 ? "none" : `1px solid ${HAIR}`, fontSize: 11.5, alignItems: "center", background: i % 2 ? TINT : "#fff" }}>
              <div style={{ color: SUB }}>{i + 1}</div>
              <div style={{ color: INK }}>{fmtD(l.date, locale)}</div>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600, color: INK, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{l.passenger || "—"}</div>
                <div style={{ fontSize: 10, color: SUB, marginTop: 1 }}>{[SERVICE_LABEL[l.service] ?? l.service, l.reference, l.description].filter(Boolean).join(" · ")}</div>
              </div>
              {showCost && <div style={{ textAlign: "end", color: SUB, fontVariantNumeric: "tabular-nums" }}>{money(l.cost)}</div>}
              <div style={{ textAlign: "end", fontWeight: 600, color: INK, fontVariantNumeric: "tabular-nums" }}>{money(l.sell)}</div>
            </div>
          ))}
          {lines.length === 0 && <div style={{ padding: "18px 14px", fontSize: 12, color: SUB, textAlign: "center" }}>No tickets selected.</div>}
        </div>

        {/* Totals */}
        <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 16 }}>
          <div style={{ width: 300 }}>
            {showCost && (
              <>
                <TotalRow label="Total selling" value={money(subtotal)} />
                <TotalRow label="Total cost" value={money(costTotal)} muted />
                <TotalRow label="Margin" value={money(margin)} muted />
                <div style={{ height: 1, background: TINTLINE, margin: "8px 0" }} />
              </>
            )}
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", background: GREEN, borderRadius: 12, padding: "13px 18px" }}>
              <div style={{ color: "rgba(255,255,255,0.8)", fontSize: 10.5, fontWeight: 600, letterSpacing: "0.08em", textTransform: "uppercase" }}>Total due</div>
              <div style={{ color: "#fff", fontSize: 20, fontWeight: 800, fontVariantNumeric: "tabular-nums" }}>SAR {money(subtotal)}</div>
            </div>
          </div>
        </div>

        {statement.note && (
          <div style={{ marginTop: 18, padding: "12px 16px", background: TINT, border: `1px solid ${TINTLINE}`, borderRadius: 12, fontSize: 11.5, color: INK, whiteSpace: "pre-wrap" }}>{statement.note}</div>
        )}
      </div>

      {/* Footer */}
      <div style={{ marginTop: "auto", padding: "18px 16mm 16mm" }}>
        <div style={{ borderTop: `1px solid ${HAIR}`, paddingTop: 12, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, fontSize: 10.5, color: SUB }}>
          <div>Mada Trips · <span dir="ltr">www.madatrips.sa</span></div>
          <div>{statement.status === "cancelled" ? "CANCELLED" : "Thank you for your business."}</div>
        </div>
      </div>
    </div>
  );
}

function TotalRow({ label, value, muted }: { label: string; value: string; muted?: boolean }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", padding: "4px 2px", fontSize: 12, color: muted ? SUB : INK }}>
      <span>{label}</span><span style={{ fontVariantNumeric: "tabular-nums", fontWeight: muted ? 500 : 600 }} dir="ltr">SAR {value}</span>
    </div>
  );
}
