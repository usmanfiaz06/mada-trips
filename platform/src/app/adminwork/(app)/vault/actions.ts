"use server";
import { revalidatePath } from "next/cache";
import { requireUser, requirePerm } from "@/lib/auth";
import { str, optStr, toState, type ActionState } from "@/lib/actions";
import {
  createVaultItem, updateVaultItem, shareVaultItem, unshareVaultItem, deleteVaultItem, revealSecret, vaultItemLog, type VaultInput,
} from "@/lib/vault";

function readItem(fd: FormData): VaultInput {
  return {
    name: str(fd, "name"),
    platform: optStr(fd, "platform") ?? null,
    parentId: optStr(fd, "parentId") ?? null,
    url: optStr(fd, "url") ?? null,
    username: optStr(fd, "username") ?? null,
    password: optStr(fd, "password") ?? null,   // empty on edit = keep the current password
    note: optStr(fd, "note") ?? null,
    hint: optStr(fd, "hint") ?? null,
    authMethod: str(fd, "authMethod") || "none",
    otpContact: optStr(fd, "otpContact") ?? null,
    otpHolderId: optStr(fd, "otpHolderId") ?? null,
    authenticatorHolderId: optStr(fd, "authenticatorHolderId") ?? null,
  };
}

export async function saveVault(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requirePerm("vault.manage");
  try {
    const id = optStr(fd, "id");
    if (id) { await updateVaultItem(u, id, readItem(fd)); }
    else { await createVaultItem(u, readItem(fd)); }
    revalidatePath("/adminwork/vault");
    return { ok: id ? "Saved" : "Credential added" };
  } catch (e) { return toState(e); }
}

export async function shareVault(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requirePerm("vault.manage");
  try {
    await shareVaultItem(u, str(fd, "id"), str(fd, "userId"), str(fd, "canReveal") === "on");
    revalidatePath("/adminwork/vault");
    return { ok: "Shared" };
  } catch (e) { return toState(e); }
}

export async function unshareVault(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requirePerm("vault.manage");
  try {
    await unshareVaultItem(u, str(fd, "id"), str(fd, "userId"));
    revalidatePath("/adminwork/vault");
    return { ok: "Access removed" };
  } catch (e) { return toState(e); }
}

export async function removeVault(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requirePerm("vault.manage");
  try {
    await deleteVaultItem(u, str(fd, "id"));
    revalidatePath("/adminwork/vault");
    return { ok: "Deleted" };
  } catch (e) { return toState(e); }
}

export type RevealState = { secret?: string; which?: "password" | "note"; error?: string } | null;

/** Reveal one secret. Returns the plaintext to the caller only; the reveal is logged server-side. */
export async function revealVault(_: RevealState, fd: FormData): Promise<RevealState> {
  const u = await requireUser();
  try {
    const which = str(fd, "which") === "note" ? "note" : "password";
    const value = await revealSecret(u, str(fd, "id"), which);
    return { secret: value, which };
  } catch (e) { return { error: e instanceof Error ? e.message : "Couldn't reveal this" }; }
}

export type LogState = { log?: { at: string; who: string; action: string; summary: string }[]; error?: string } | null;

/** Fetch the access/change log for one entry (who revealed, changed, shared it). */
export async function loadVaultLog(_: LogState, fd: FormData): Promise<LogState> {
  const u = await requireUser();
  try {
    const rows = await vaultItemLog(u, str(fd, "id"));
    return { log: rows.map((r) => ({ at: r.at.toISOString(), who: r.who, action: r.action, summary: r.summary })) };
  } catch (e) { return { error: e instanceof Error ? e.message : "Couldn't load the log" }; }
}
