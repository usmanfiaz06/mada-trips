"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { requireUser, can } from "@/lib/auth";
import { createStatement, cancelStatement } from "@/lib/statements";
import { str, optStr, flash, toState, type ActionState } from "@/lib/actions";
import { isUuid, isIsoDate } from "@/lib/security";

const isoOrNull = (v: string | null) => (v && isIsoDate(v) ? v : null);

/** Build a statement of account from the selected tickets, mark them invoiced, then open it. */
export async function createStatementAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requireUser();
  if (!can(u, "sales.create")) return { error: "You can't create statements" };
  const clientId = str(fd, "clientId");
  if (!isUuid(clientId)) return { error: "Choose a client" };
  const bookingIds = fd.getAll("bookingIds").map(String).filter(isUuid);
  if (!bookingIds.length) return { error: "Pick at least one ticket to put on the statement" };
  // Cost (and margin) are finance-only: a user who can't see finance can only make a sell-only statement.
  const showCost = str(fd, "showCost") === "on" && can(u, "finance.view");
  let id = "";
  try {
    const st = await db.transaction((tx) => createStatement(tx, {
      clientId, bookingIds, title: str(fd, "title") || "Statement of Account", showCost,
      note: optStr(fd, "note"), periodStart: isoOrNull(optStr(fd, "from")), periodEnd: isoOrNull(optStr(fd, "to")),
      createdBy: u.id,
    }));
    id = st.id;
    await flash(`Statement ${st.ref} created`);
  } catch (e) { return toState(e); }
  revalidatePath("/adminwork", "layout");
  redirect(`/adminwork/clients/${clientId}/statement/${id}`);
}

/** Cancel a statement and release its tickets so they can be billed again. */
export async function cancelStatementAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requireUser();
  if (!can(u, "sales.create")) return { error: "You can't change statements" };
  const clientId = str(fd, "clientId");
  const id = str(fd, "id");
  if (!isUuid(id)) return { error: "Statement not found" };
  try {
    await db.transaction((tx) => cancelStatement(tx, id, u.id));
    await flash("Statement cancelled; its tickets can be billed again");
  } catch (e) { return toState(e); }
  revalidatePath("/adminwork", "layout");
  redirect(`/adminwork/clients/${clientId}`);
}
