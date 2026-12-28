"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { requirePerm } from "@/lib/auth";
import { runOpsAgent } from "@/lib/ops-agent";
import { setSetting } from "@/lib/settings";
import { flash } from "@/lib/actions";

/** Director/finance runs the ops sweep on demand. */
export async function runOpsAgentNow() {
  const u = await requirePerm("finance.view");
  const run = await runOpsAgent({ trigger: "manual", actorId: u.id });
  await flash(`Ops sweep ${run.ref} complete — ${run.tasksCreated} task${run.tasksCreated === 1 ? "" : "s"} opened`);
  revalidatePath("/adminwork", "layout");
  redirect("/adminwork/automations");
}

/** Turn auto-confirm of clean imports on or off (directors). */
export async function setAutoConfirm(fd: FormData) {
  const u = await requirePerm("settings.manage");
  const on = String(fd.get("on")) === "1";
  await db.transaction((tx) => setSetting(tx, "autoConfirmImports", on ? 1 : 0, u.id));
  await flash(on ? "Auto-confirm turned on — clean bookings now log themselves" : "Auto-confirm turned off");
  revalidatePath("/adminwork", "layout");
  redirect("/adminwork/automations");
}

/** Turn automatic monthly client billing of vehicle leases on or off (directors). */
export async function setAutoBillLeases(fd: FormData) {
  const u = await requirePerm("settings.manage");
  const on = String(fd.get("on")) === "1";
  await db.transaction((tx) => setSetting(tx, "autoBillLeases", on ? 1 : 0, u.id));
  await flash(on ? "Auto-billing turned on — lease months now invoice themselves when due" : "Auto-billing turned off");
  revalidatePath("/adminwork", "layout");
  redirect("/adminwork/automations");
}
