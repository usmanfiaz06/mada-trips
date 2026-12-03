"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requirePerm } from "@/lib/auth";
import { runOpsAgent } from "@/lib/ops-agent";
import { flash } from "@/lib/actions";

/** Director/finance runs the ops sweep on demand. */
export async function runOpsAgentNow() {
  const u = await requirePerm("finance.view");
  const run = await runOpsAgent({ trigger: "manual", actorId: u.id });
  await flash(`Ops sweep ${run.ref} complete — ${run.tasksCreated} task${run.tasksCreated === 1 ? "" : "s"} opened`);
  revalidatePath("/adminwork", "layout");
  redirect("/adminwork/automations");
}
