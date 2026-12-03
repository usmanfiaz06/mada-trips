"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { requireUser, can } from "@/lib/auth";
import { toHalalas } from "@/lib/money";
import { isUuid, isIsoDate, detectFileType } from "@/lib/security";
import { isValidAccount } from "@/lib/accounts";
import { flash, optStr, str, toState, type ActionState } from "@/lib/actions";
import { createImport, confirmImport, dismissImport, tryAutoConfirm, type ImportAttachment } from "@/lib/imports";

/** Capture a booking by pasting the confirmation text and/or attaching the carrier PDF, straight into the inbox. */
export async function captureImport(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requireUser();
  if (!can(u, "sales.create")) return { error: "You can't capture bookings" };
  const text = str(fd, "text");
  const file = fd.get("file");
  const hasFile = file instanceof File && file.size > 0;
  const attachments: ImportAttachment[] = [];
  if (hasFile) {
    if (file.size > 10 * 1024 * 1024) return { error: "The attached file must be under 10 MB", fields: { file: "x" } };
    const bytes = Buffer.from(await file.arrayBuffer());
    const mime = detectFileType(bytes);
    if (mime !== "application/pdf") return { error: "Attach the e-ticket as a PDF", fields: { file: "x" } };
    attachments.push({ name: file.name?.replace(/[\u0000-\u001f\u007f/\\]/g, "_").slice(0, 200) || "upload.pdf", bytes });
  }
  if (!hasFile && text.length < 8) return { error: "Paste the booking details, attach the e-ticket PDF, or both" };
  let autoBookingId: string | undefined;
  try {
    const imp = await db.transaction(async (tx) => createImport(tx, { source: "upload", attachments, text: text || null, createdBy: u.id }));
    const auto = await tryAutoConfirm(imp.id);
    autoBookingId = auto.bookingId;
    await flash(auto.confirmed ? "Clean booking — confirmed into a sale automatically" : "Added to the import inbox");
  } catch (e) { return toState(e); }
  revalidatePath("/adminwork", "layout");
  if (autoBookingId) redirect(`/adminwork/sales/${autoBookingId}`);
  return { ok: "Added to the import inbox" };
}

export async function dismissImportForm(fd: FormData): Promise<void> {
  const u = await requireUser();
  if (!can(u, "sales.create")) throw new Error("You can't change imports");
  const id = str(fd, "id");
  if (!isUuid(id)) throw new Error("Import not found");
  await db.transaction(async (tx) => { await dismissImport(tx, id, u.id); });
  await flash("Import dismissed");
  revalidatePath("/adminwork", "layout");
  redirect("/adminwork/imports");
}

/** Review screen → create the real sale from the import, then open it. */
export async function confirmImportAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requireUser();
  if (!can(u, "sales.create")) return { error: "You can't record sales" };
  const id = str(fd, "id");
  if (!isUuid(id)) return { error: "Import not found" };
  const clientId = str(fd, "clientId");
  if (!isUuid(clientId)) return { error: "Choose the client this sale is for" };

  const method = str(fd, "paymentMethod");
  const paidNow = str(fd, "paidNow") ? toHalalas(str(fd, "paidNow")) : 0;
  const supplierPay = str(fd, "supplierPay") as "unpaid" | "bank" | "portal";
  if (paidNow > 0 && !["cash", "mada", "card", "transfer"].includes(method)) return { error: "Choose how the customer paid" };

  let bookingId = "";
  try {
    const b = await db.transaction(async (tx) => confirmImport(tx, id, {
      clientId,
      serviceType: str(fd, "serviceType") || "flight",
      sellPrice: toHalalas(str(fd, "sellPrice")),
      netCost: str(fd, "netCost") ? toHalalas(str(fd, "netCost")) : 0,
      supplier: optStr(fd, "supplier"),
      pnr: optStr(fd, "pnr"),
      ticketNumbers: optStr(fd, "ticketNumbers"),
      description: optStr(fd, "description"),
      travelDate: isIsoDate(str(fd, "travelDate")) ? str(fd, "travelDate") : null,
      soldBy: isUuid(str(fd, "soldBy")) ? str(fd, "soldBy") : u.id,
      paidNow,
      paymentMethod: method || "transfer",
      paymentAccount: (await isValidAccount(str(fd, "paymentAccount"))) ? str(fd, "paymentAccount") : "",
      issueNow: str(fd, "issueNow") === "on",
      supplierPay: ["unpaid", "bank", "portal"].includes(supplierPay) ? supplierPay : "unpaid",
      supplierAccount: optStr(fd, "supplierAccount"),
      supplierPortalId: isUuid(str(fd, "supplierPortalId")) ? str(fd, "supplierPortalId") : null,
    }, u.id));
    bookingId = b.id;
    await flash(`Sale ${b.ref} created from the import`);
  } catch (e) { return toState(e); }
  revalidatePath("/adminwork", "layout");
  redirect(`/adminwork/sales/${bookingId}`);
}
