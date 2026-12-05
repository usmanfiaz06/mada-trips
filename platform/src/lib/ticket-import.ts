import "server-only";
import { AIRPORTS, AIRLINES } from "@/lib/travel-data";

// Read a SAPTCO / SAT bus e-ticket PDF: pull out the trip details and the QR code, so a Mada-branded
// transport ticket can be pre-filled (the user reviews and saves). SAT-templated for now; other operators
// return what text we can, for manual completion.

export type ParsedTicket = {
  operator: string; serviceNo: string; bookingRef: string;
  from: string; to: string; date: string; departTime: string; arriveTime: string;
  travelClass: string; seat: string; passenger: string;
  qrImage: string; // data URL of a regenerated QR (empty if none found)
};

const MONTHS: Record<string, number> = { january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12 };

/** pdfjs needs a few browser globals and a canvas factory in Node — set once, lazily. */
async function pdfModules() {
  const napi = await import("@napi-rs/canvas");
  const g = globalThis as unknown as Record<string, unknown>;
  g.DOMMatrix ??= napi.DOMMatrix;
  g.Path2D ??= napi.Path2D;
  g.ImageData ??= napi.ImageData;
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  // Point pdfjs at the worker file explicitly. On Vercel the default (a path pdfjs computes relative to its
  // own module) can resolve to a file that was pruned from the bundle; resolving it ourselves and handing it
  // over as a file URL uses the copy we force-bundle in next.config. Falls back to the default if unresolved.
  if (!pdfjs.GlobalWorkerOptions.workerSrc) {
    try {
      const { createRequire } = await import("node:module");
      const { pathToFileURL } = await import("node:url");
      const req = createRequire(import.meta.url);
      pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(req.resolve("pdfjs-dist/legacy/build/pdf.worker.mjs")).href;
    } catch { /* keep pdfjs's default worker resolution */ }
  }
  const { createCanvas } = napi;
  class CanvasFactory {
    create(w: number, h: number) { const c = createCanvas(Math.max(1, Math.ceil(w)), Math.max(1, Math.ceil(h))); return { canvas: c, context: c.getContext("2d") }; }
    reset(cc: { canvas: { width: number; height: number } }, w: number, h: number) { cc.canvas.width = Math.max(1, Math.ceil(w)); cc.canvas.height = Math.max(1, Math.ceil(h)); }
    destroy(cc: { canvas: { width: number; height: number } }) { cc.canvas.width = 0; cc.canvas.height = 0; }
  }
  return { pdfjs, napi, createCanvas, CanvasFactory };
}

type Item = { x: number; w: number; s: string };
const lineOf = (arr: Item[]) => { arr.sort((a, b) => a.x - b.x); let o = "", pe: number | null = null; for (const it of arr) { if (pe !== null && it.x - pe > 1.5) o += " "; o += it.s; pe = it.x + it.w; } return o.replace(/\s+/g, " ").trim(); };

/**
 * Pull a QR code out of any ticket PDF (airline e-ticket, boarding pass, bus/train ticket): render page 1,
 * decode a QR on it and regenerate a crisp QR encoding the same value. Returns empty strings when none is
 * found. Used so the team can drop a carrier PDF in and have its QR carried onto the Mada ticket.
 */
export async function extractQrFromPdf(bytes: Uint8Array): Promise<{ value: string; image: string }> {
  try {
    const { pdfjs, createCanvas, CanvasFactory } = await pdfModules();
    const doc = await pdfjs.getDocument({ data: bytes, useSystemFonts: true, CanvasFactory, isEvalSupported: false }).promise;
    const jsQR = (await import("jsqr")).default;
    const QRCode = (await import("qrcode")).default;
    // Scan every page — the barcode can sit on a later page of a multi-page e-ticket.
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const vp = page.getViewport({ scale: 2 });
      const canvas = createCanvas(Math.ceil(vp.width), Math.ceil(vp.height));
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx as unknown as CanvasRenderingContext2D, viewport: vp }).promise;
      const idata = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const found = jsQR(idata.data as unknown as Uint8ClampedArray, idata.width, idata.height, { inversionAttempts: "attemptBoth" });
      if (found?.data) return { value: found.data, image: await QRCode.toDataURL(found.data, { margin: 1, width: 240 }) };
    }
    return { value: "", image: "" };
  } catch { return { value: "", image: "" }; }
}

/* ───────────────────────── Airline e-ticket import ───────────────────────── */

// A flight leg / journey divider parsed from an e-ticket, shaped to the itinerary builder's items.
export type ParsedFlight = {
  kind: "flight"; airline: string; airlineCode: string; flightNo: string;
  fromCode: string; fromCity: string; toCode: string; toCity: string;
  fromTerminal: string; toTerminal: string;
  departDate: string; departTime: string; arriveDate: string; arriveTime: string;
  cabin: string; baggage: string;
};
export type ParsedItItem = ParsedFlight | { kind: "divider"; label: string };
export type ParsedItinerary = { bookingRef: string; ticketNumbers: string; passengers: { name: string; kind: string }[]; items: ParsedItItem[] };

// Reconstruct positioned text lines across every page of a PDF (top-to-bottom, gap-aware left-to-right).
async function pdfLines(bytes: Uint8Array): Promise<string[]> {
  const { pdfjs, CanvasFactory } = await pdfModules();
  // Pass our CanvasFactory even for text-only extraction: pdfjs's default factory needs a browser `document`
  // and throws in the serverless build, which is why this worked in dev but failed in production.
  const doc = await pdfjs.getDocument({ data: bytes, useSystemFonts: true, isEvalSupported: false, CanvasFactory }).promise;
  const lines: string[] = [];
  for (let pi = 1; pi <= doc.numPages; pi++) {
    const page = await doc.getPage(pi);
    const tc = await page.getTextContent();
    const rows = new Map<number, Item[]>();
    for (const it of tc.items as { str?: string; transform: number[]; width: number }[]) {
      if (!it.str) continue;
      const y = Math.round(it.transform[5]);
      (rows.get(y) ?? rows.set(y, []).get(y)!).push({ x: it.transform[4], w: it.width, s: it.str });
    }
    for (const y of [...rows.keys()].sort((a, b) => b - a)) { const l = lineOf(rows.get(y)!); if (l) lines.push(l); }
  }
  return lines;
}

const norm = (s: string) => (s || "").toLowerCase().replace(/international|intl|airport|[().]/g, "").replace(/\s+/g, " ").trim();
// Resolve a city + airport name (as printed on the ticket) to an IATA code using the app's airport list.
function airportCode(city: string, apName: string): string {
  const c = (city || "").trim().toLowerCase();
  const cands = AIRPORTS.filter((a) => a.city.toLowerCase() === c);
  if (cands.length === 1) return cands[0].code;
  const n = norm(apName);
  if (cands.length > 1) {
    const m = cands.find((a) => norm(a.name).split(" ").some((t) => t.length > 3 && n.includes(t)));
    return (m ?? cands[0]).code;
  }
  const byName = AIRPORTS.find((a) => { const an = norm(a.name); return an && an.split(" ").filter((t) => t.length > 3).some((t) => n.includes(t)); });
  return byName?.code ?? "";
}

/**
 * Read an airline e-ticket / itinerary PDF (Amadeus "CheckMyTrip" style, as issued by iTrip and many B2B
 * agencies) and return a pre-filled itinerary for the builder: PNR, ticket numbers, passengers and each
 * flight leg. Nothing is saved — the user reviews and saves. Other layouts return what can be read.
 */
export async function parseAirlineTicket(bytes: Uint8Array): Promise<{ ok: true; data: ParsedItinerary } | { ok: false; error: string }> {
  try {
    const lines = await pdfLines(bytes);
    const all = lines.join("\n");

    const bookingRef = (all.match(/Booking ref:\s*([A-Z0-9]{5,7})/i) || all.match(/Booking Reference[\s\S]{0,40}?:\s*([A-Z0-9]{5,7})/i) || all.match(/\bPNR[:\s]+([A-Z0-9]{6})\b/i) || [])[1] || "";
    const tickets = [...new Set([...all.matchAll(/\b(\d{3}-\d{10})\b/g)].map((m) => m[1]))];

    const stripTitle = (s: string) => s.replace(/^(Mr|Mrs|Ms|Mstr|Master|Miss|Dr)\.?\s+/i, "").trim();
    const pax = new Set<string>();
    const trav = all.match(/^Traveler\s+(.+?)(?:\s+Agency)?$/mi); if (trav) pax.add(trav[1]);
    for (const m of all.matchAll(/\bfor\s+(Mr|Mrs|Ms|Mstr|Master|Miss|Dr)\.?\s+([A-Z][A-Za-z .'-]+?)(?:\s*$|\s{2})/gmi)) pax.add(`${m[1]} ${m[2]}`.trim());
    const passengers = [...pax].map((n) => ({ name: stripTitle(n), kind: "Adult" })).filter((p) => p.name.length > 1);

    const items: ParsedItItem[] = [];
    let lastArr: string | null = null, curYear = new Date().getFullYear();
    const dateHdr = /^(?:Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)\s+\d{1,2}\s+[A-Za-z]+\s+(\d{4})$/i;
    const segLine = /^(.+?)\s+([A-Z][A-Z0-9])\s?(\d{1,4})$/;
    const legRe = (label: string) => new RegExp(`^${label}\\s+(\\d{1,2})\\s+([A-Za-z]+)\\s+(\\d{2}:\\d{2})\\s+(.+?),\\s*\\(([^)]+)\\)(?:[^T]*Terminal:\\s*(\\S+))?`);
    const mk = (d: RegExpMatchArray | null | undefined) => d ? `${curYear}-${String(MONTHS[d[2].toLowerCase()] ?? 0).padStart(2, "0")}-${String(+d[1]).padStart(2, "0")}` : "";
    for (let i = 0; i < lines.length; i++) {
      const dh = lines[i].match(dateHdr); if (dh) { curYear = +dh[1]; continue; }
      const sl = lines[i].match(segLine);
      if (!sl || !lines.slice(i + 1, i + 4).some((l) => /^Departure /.test(l))) continue;
      const [, airlineText, code, num] = sl;
      const win = lines.slice(i, i + 12);
      const dep = (win.find((l) => /^Departure /.test(l)) || "").match(legRe("Departure"));
      const arr = (win.find((l) => /^Arrival /.test(l)) || "").match(legRe("Arrival"));
      const cabin = (win.find((l) => /^Class /.test(l)) || "").replace(/^Class\s+/, "").replace(/\s*\([A-Z]\)\s*$/, "").trim();
      const baggage = ((win.find((l) => /^Baggage allowance /.test(l)) || "").match(/^Baggage allowance\s+(.+?)\s+for\b/) || [])[1] || "";
      const al = AIRLINES.find((a) => a.code === code);
      const f: ParsedFlight = {
        kind: "flight", airline: al?.name ?? airlineText, airlineCode: code, flightNo: `${code} ${num}`,
        fromCode: dep ? airportCode(dep[4], dep[5]) : "", fromCity: dep?.[4] ?? "", toCode: arr ? airportCode(arr[4], arr[5]) : "", toCity: arr?.[4] ?? "",
        fromTerminal: dep?.[6] ?? "", toTerminal: arr?.[6] ?? "",
        departDate: mk(dep), departTime: dep?.[3] ?? "", arriveDate: mk(arr), arriveTime: arr?.[3] ?? "",
        cabin: cabin || "Economy", baggage,
      };
      if (lastArr && f.departDate && f.departDate > lastArr && (Date.parse(f.departDate) - Date.parse(lastArr)) / 864e5 >= 1) items.push({ kind: "divider", label: "Return" });
      items.push(f);
      lastArr = f.arriveDate || lastArr;
    }

    if (!items.length && !bookingRef) {
      // No text at all → the PDF is an image / "Print to PDF" with no text layer (common for Akbar Travels
      // tickets). Say so clearly so the user knows to type the details rather than hunting for a fix.
      const noText = lines.length < 3;
      return { ok: false, error: noText
        ? "This ticket has no readable text — it was saved as an image (e.g. “Print to PDF”), so it can't be read automatically. Enter the details below from the ticket."
        : `Couldn't read this e-ticket's layout (found ${lines.length} lines). Enter the details below.` };
    }
    return { ok: true, data: { bookingRef, ticketNumbers: tickets.join("\n"), passengers, items } };
  } catch (e) {
    return { ok: false, error: `Couldn't read this e-ticket: ${e instanceof Error ? e.message : String(e)}. Fill it in manually` };
  }
}

export async function parseBusTicket(bytes: Uint8Array): Promise<{ ok: true; data: ParsedTicket } | { ok: false; error: string }> {
  try {
    const { pdfjs, createCanvas, CanvasFactory } = await pdfModules();
    const doc = await pdfjs.getDocument({ data: bytes, useSystemFonts: true, CanvasFactory, isEvalSupported: false }).promise;
    const page = await doc.getPage(1);

    // 1) Reconstruct positioned lines (and keep the raw rows for column splitting).
    const tc = await page.getTextContent();
    const rows = new Map<number, Item[]>();
    for (const it of tc.items as { str?: string; transform: number[]; width: number }[]) {
      if (!it.str) continue;
      const y = Math.round(it.transform[5]);
      (rows.get(y) ?? rows.set(y, []).get(y)!).push({ x: it.transform[4], w: it.width, s: it.str });
    }
    const ys = [...rows.keys()].sort((a, b) => b - a);
    const lines = ys.map((y) => lineOf(rows.get(y)!)).filter(Boolean);
    const all = lines.join("\n");
    const mid = page.getViewport({ scale: 1 }).width / 2;

    // 2) QR: render page 1 and decode, then regenerate a crisp QR encoding the same value.
    let qrValue = "", qrImage = "";
    try {
      const jsQR = (await import("jsqr")).default;
      const QRCode = (await import("qrcode")).default;
      const vp = page.getViewport({ scale: 2 });
      const canvas = createCanvas(Math.ceil(vp.width), Math.ceil(vp.height));
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx as unknown as CanvasRenderingContext2D, viewport: vp }).promise;
      const idata = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const found = jsQR(idata.data as unknown as Uint8ClampedArray, idata.width, idata.height, { inversionAttempts: "attemptBoth" });
      qrValue = found?.data ?? "";
      if (qrValue) qrImage = await QRCode.toDataURL(qrValue, { margin: 1, width: 240 });
    } catch { /* QR is best-effort; fields still import */ }

    // 3) Fields from the reconstructed text.
    const bookingRef = all.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i)?.[1] ?? "";
    const nameLine = lines.find((l) => /^[A-Z][A-Z .'-]{4,}\s+\d{4}-\d{2}-\d{2}/.test(l));
    const passenger = nameLine ? nameLine.replace(/\s+\d{4}-\d{2}-\d{2}.*/, "").trim() : "";
    const times = [...all.matchAll(/\b([01]\d|2[0-3]):[0-5]\d\b/g)].map((x) => x[0]);
    const dm = all.match(/(\d{1,2})\s+(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{4})/i);
    const date = dm ? `${dm[3]}-${String(MONTHS[dm[2].toLowerCase()]).padStart(2, "0")}-${String(dm[1]).padStart(2, "0")}` : "";

    // from / to by column (departure on the left, arrival on the right).
    let from = "", to = "";
    for (const y of ys) {
      const arr = rows.get(y)!; const t = lineOf(arr);
      if (/Azziziya|Jeddah|Dammam|Makkah|Madinah|Riyadh|Khobar|Abha|Tabuk|Jubail/i.test(t) && !/BAGGAGE|Baggage|DEPARTURE|ARRIVAL/i.test(t)) {
        from = lineOf(arr.filter((i) => i.x < mid)).replace(/\s*-\s*/, " - ");
        to = lineOf(arr.filter((i) => i.x >= mid));
        break;
      }
    }

    // The SAT ticket number ends "-<seat>", so the QR's trailing number is the seat.
    const serviceNo = qrValue || "";
    const seat = qrValue.match(/-(\d{1,3})$/)?.[1] ?? "";

    return { ok: true, data: {
      operator: "SAPTCO ALSA (SAT)", serviceNo, bookingRef, from, to, date,
      departTime: times[0] ?? "", arriveTime: times[1] ?? "", travelClass: "", seat, passenger, qrImage,
    } };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Could not read this PDF" };
  }
}

/* ───────────────── Loose, format-agnostic extraction ─────────────────
 * When parseAirlineTicket can't fully read a PDF (an unfamiliar layout, a supplier voucher), or when all we
 * have is pasted/forwarded text, we still sniff out whatever is recognisable: PNR, ticket numbers, the route
 * (validated against real IATA codes), the carrier and a travel date. Reused by the Import inbox. */
const AIRSET = new Set(AIRPORTS.map((a) => a.code));
const MON3: Record<string, string> = { jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06", jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12" };

export type LooseItinerary = { bookingRef: string; ticketNumbers: string; route: string; airline: string; travelDate: string | null };

export function sniffItinerary(text: string): LooseItinerary {
  const t = text || "";
  const up = t.toUpperCase();

  // PNR / booking reference — labelled first, else a lone 6-char token that mixes letters and digits.
  let bookingRef = "";
  // Require a real separator (": " or whitespace) before the value, so "REFERENCE" doesn't yield "ERENCE".
  const pm = t.match(/\b(?:PNR|booking\s*(?:ref(?:erence)?|code)|reservation(?:\s*code)?|record\s*locator|airline\s*ref(?:erence)?|file\s*key|gds\s*ref)(?:\s*[:#.]\s*|\s+)([A-Z0-9]{5,7})\b/i);
  if (pm && /[A-Z]/i.test(pm[1]) && /\d/.test(pm[1])) bookingRef = pm[1].toUpperCase();
  else { const lone = up.match(/\b(?=[A-Z0-9]{6}\b)(?=[A-Z0-9]*[A-Z])(?=[A-Z0-9]*\d)[A-Z0-9]{6}\b/); if (lone) bookingRef = lone[0]; }

  // e-ticket numbers: 13 digits (3-digit airline prefix + 10), or a labelled ticket number.
  const tks = new Set<string>();
  for (const m of t.matchAll(/\b(\d{3})[- ]?(\d{10})\b/g)) tks.add(`${m[1]}-${m[2]}`);
  if (!tks.size) { const lm = t.match(/\bticket\s*(?:no|number|#)s?\s*[:#.]?\s*([\d][\d \-]{9,16})/i); if (lm) tks.add(lm[1].trim()); }
  const ticketNumbers = [...tks].join(", ");

  // Route: prefer explicit "AAA-BBB / AAA → BBB / AAA to BBB" pairs, else any run of valid IATA codes in order.
  const seq: string[] = [];
  const pairRe = /\b([A-Z]{3})\s*(?:-|–|—|→|>|\/|\bto\b)\s*([A-Z]{3})\b/gi;
  let pr: RegExpExecArray | null;
  while ((pr = pairRe.exec(up))) { const a = pr[1], b = pr[2]; if (AIRSET.has(a) && AIRSET.has(b)) { if (seq[seq.length - 1] !== a) seq.push(a); seq.push(b); } }
  if (!seq.length) for (const m of up.matchAll(/\b[A-Z]{3}\b/g)) { const c = m[0]; if (AIRSET.has(c) && seq[seq.length - 1] !== c) seq.push(c); }
  const route = [...seq].slice(0, 6).join(" → ");

  // Carrier: first known airline name that appears.
  let airline = "";
  const low = t.toLowerCase();
  for (const a of [...AIRLINES].sort((x, y) => y.name.length - x.name.length)) { if (a.name.length > 3 && low.includes(a.name.toLowerCase())) { airline = a.name; break; } }

  // Travel date: prefer "12 Dec 2026" style, skipping one that's clearly the issue/booking date, then fall
  // back to ISO or day-first numeric. (A travel date near "ISSUED"/"booked" is the issue date, not travel.)
  let travelDate: string | null = null;
  const named = [...t.matchAll(/\b(\d{1,2})\s+([A-Za-z]{3,})\.?\s+(\d{4})\b/g)].filter((m) => MON3[m[2].slice(0, 3).toLowerCase()]);
  const pickNamed = named.find((m) => !/issue|issued|booked|date of issue|invoice/i.test(t.slice(Math.max(0, (m.index ?? 0) - 20), m.index ?? 0))) ?? named[0];
  const d2 = t.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  const d3 = t.match(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/);
  if (pickNamed) travelDate = `${pickNamed[3]}-${MON3[pickNamed[2].slice(0, 3).toLowerCase()]}-${pickNamed[1].padStart(2, "0")}`;
  else if (d2) travelDate = `${d2[1]}-${d2[2]}-${d2[3]}`;
  else if (d3) travelDate = `${d3[3]}-${d3[2].padStart(2, "0")}-${d3[1].padStart(2, "0")}`;

  return { bookingRef, ticketNumbers, route, airline, travelDate };
}

/** Full text of a PDF, for a loose sniff when the structured parse didn't recognise the layout. */
export async function pdfTextOf(bytes: Uint8Array): Promise<string> {
  try { return (await pdfLines(bytes)).join("\n"); } catch { return ""; }
}

/* ───────────────── OCR fallback (image / "Print to PDF" tickets) ─────────────────
 * Akbar Travels (and some airlines) hand out tickets printed to PDF with no text layer — the glyphs are
 * vector outlines, so text extraction yields nothing. For those, render the page to a high-res image and
 * read it with OCR, then extract the booking data. OCR is imperfect, so the builder flags it for review. */

/** Render up to the first `maxPages` pages to crisp images and OCR them to plain text. */
export async function ocrPdfText(bytes: Uint8Array, maxPages = 2): Promise<string> {
  const { pdfjs, createCanvas, CanvasFactory } = await pdfModules();
  const doc = await pdfjs.getDocument({ data: bytes, useSystemFonts: true, isEvalSupported: false, CanvasFactory }).promise;
  const { createWorker } = await import("tesseract.js");
  const worker = await createWorker("eng", 1, { cachePath: "/tmp" });
  let text = "";
  try {
    for (let i = 1; i <= Math.min(doc.numPages, maxPages); i++) {
      const page = await doc.getPage(i);
      const vp = page.getViewport({ scale: 3 }); // high DPI → much better OCR accuracy on vector-outline text
      const canvas = createCanvas(Math.ceil(vp.width), Math.ceil(vp.height));
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx as unknown as CanvasRenderingContext2D, viewport: vp }).promise;
      const png = canvas.toBuffer("image/png");
      const { data } = await worker.recognize(png);
      text += `\n${data.text}`;
    }
  } finally { await worker.terminate(); }
  return text;
}

/** Pull booking fields out of OCR'd ticket text — best-effort, for the user to review. */
export function parseAirlineOcr(text: string): ParsedItinerary {
  const s = sniffItinerary(text);
  const pnr = (text.match(/airline\s*ref[:.\s]+([A-Z0-9]{5,7})/i)?.[1] || s.bookingRef || "").toUpperCase();
  const tks = [...new Set([...text.matchAll(/\b(\d{3})[- ]?(\d{10})\b/g)].map((m) => `${m[1]}-${m[2]}`))];
  const tickets = tks.length ? tks.join("\n") : (s.ticketNumbers || "");
  const passengers: { name: string; kind: string }[] = [];
  // When OCR flattens the layout, a passenger name often runs straight into the next field on the same
  // visual line ("YASMIN AHMED Flight SV"). Cut the name at the first word that is plainly not part of it.
  const STOP = /^(flight|dep|arr|departure|arrival|ticket|airline|ref|pnr|economy|business|class|seat|adult|child|infant|date|booking|baggage|terminal|gate|to|from|fare|status|confirmed|issued)$/i;
  for (const m of text.matchAll(/\b(?:Mr|Mrs|Ms|Miss|Mstr|Master|Dr)\.?\s+([A-Z][A-Za-z.]+(?:\s+[A-Za-z.]+){0,3})/g)) {
    const words: string[] = [];
    for (const w of m[1].split(/\s+/)) {
      if (STOP.test(w) || /^[A-Z]{2}\d*$/.test(w)) break; // stop at a keyword or a short all-caps code (e.g. SV)
      words.push(w);
    }
    const name = words.join(" ").replace(/[.\s]+$/, "").trim();
    if (name.length > 2 && !passengers.some((p) => p.name.toUpperCase() === name.toUpperCase())) passengers.push({ name, kind: "Adult" });
  }
  const codes = s.route ? s.route.split(" → ") : [];
  const times = [...text.matchAll(/\b([0-2]?\d:[0-5]\d)\b/g)].map((m) => m[1]);
  const fno = text.match(/\b([A-Z]{2})\s?(\d{2,4})\b(?!\d)/);
  const items: ParsedItItem[] = [];
  if (codes.length >= 2) {
    items.push({
      kind: "flight", airline: s.airline || "", airlineCode: fno?.[1] ?? "", flightNo: fno ? `${fno[1]}${fno[2]}` : "",
      fromCode: codes[0], fromCity: "", toCode: codes[codes.length - 1], toCity: "", fromTerminal: "", toTerminal: "",
      departDate: s.travelDate || "", departTime: times[0] || "", arriveDate: "", arriveTime: times[1] || "",
      cabin: /\bbusiness\b/i.test(text) ? "Business" : /\beconomy\b/i.test(text) ? "Economy" : "",
      baggage: text.match(/(\d{1,2}\s*KG)/i)?.[1]?.toUpperCase() ?? "",
    });
  }
  return { bookingRef: pnr, ticketNumbers: tickets, passengers, items };
}

/** OCR a text-less ticket PDF and extract what we can. Returns an error only if OCR itself fails. */
export async function parseAirlineTicketOcr(bytes: Uint8Array): Promise<{ ok: true; data: ParsedItinerary } | { ok: false; error: string }> {
  try {
    const text = await ocrPdfText(bytes);
    if (text.replace(/\s/g, "").length < 20) return { ok: false, error: "Couldn't read enough from this PDF, even with OCR. Enter the details manually." };
    return { ok: true, data: parseAirlineOcr(text) };
  } catch (e) {
    return { ok: false, error: `OCR failed: ${e instanceof Error ? e.message : String(e)}. Enter the details manually.` };
  }
}
