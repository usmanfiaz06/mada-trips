import "server-only";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { db, schema, type Tx } from "@/db";
import type { CurrentUser } from "./auth";
import { audit } from "./audit";
import { encryptSecret, decryptSecret, vaultReady } from "./secret-crypto";
import { isUuid } from "./security";

export const AUTH_METHODS = ["none", "sms_otp", "email_otp", "authenticator", "backup_codes", "hardware_key"] as const;
export type AuthMethod = (typeof AUTH_METHODS)[number];

type Holder = { id: string; name: string } | null;
export type VaultItemView = {
  id: string; name: string; platform: string | null; parentId: string | null;
  url: string | null; username: string | null; hint: string | null;
  authMethod: string; otpContact: string | null;
  otpHolder: Holder; authenticatorHolder: Holder;
  hasPassword: boolean; hasNote: boolean; archived: boolean;
  lastPasswordChangeAt: Date | null; lastPasswordChangeBy: string | null;
  updatedAt: Date;
  canManage: boolean; canReveal: boolean;
  sharedWith: { id: string; name: string; canReveal: boolean }[]; // populated for managers only
};

const isManager = (u: CurrentUser) => u.permissions.has("vault.manage");
export { vaultReady };

/** The vault entries this user may see: everything for a manager (director), else only what's shared with them. */
export async function listVault(u: CurrentUser): Promise<VaultItemView[]> {
  const manager = isManager(u);
  const items = await db.select().from(schema.vaultItems).orderBy(asc(schema.vaultItems.platform), asc(schema.vaultItems.sort), asc(schema.vaultItems.name));
  const access = await db.select().from(schema.vaultAccess);
  const names = await userNameMap();

  const myAccess = new Map(access.filter((a) => a.userId === u.id).map((a) => [a.itemId, a] as const));
  const visible = items.filter((it) => manager || myAccess.has(it.id));
  const byItemShares = new Map<string, { id: string; name: string; canReveal: boolean }[]>();
  if (manager) for (const a of access) {
    const list = byItemShares.get(a.itemId) ?? [];
    list.push({ id: a.userId, name: names.get(a.userId) ?? "—", canReveal: a.canReveal });
    byItemShares.set(a.itemId, list);
  }
  return visible.map((it) => ({
    id: it.id, name: it.name, platform: it.platform, parentId: it.parentId,
    url: it.url, username: it.username, hint: it.hint,
    authMethod: it.authMethod, otpContact: it.otpContact,
    otpHolder: it.otpHolderId ? { id: it.otpHolderId, name: names.get(it.otpHolderId) ?? "—" } : null,
    authenticatorHolder: it.authenticatorHolderId ? { id: it.authenticatorHolderId, name: names.get(it.authenticatorHolderId) ?? "—" } : null,
    hasPassword: !!it.secretCipher, hasNote: !!it.noteCipher, archived: it.archived,
    lastPasswordChangeAt: it.lastPasswordChangeAt, lastPasswordChangeBy: it.lastPasswordChangeBy ? names.get(it.lastPasswordChangeBy) ?? "—" : null,
    updatedAt: it.updatedAt,
    canManage: manager,
    canReveal: manager || !!myAccess.get(it.id)?.canReveal,
    sharedWith: byItemShares.get(it.id) ?? [],
  }));
}

async function userNameMap(): Promise<Map<string, string>> {
  const rows = await db.select({ id: schema.users.id, name: schema.users.name }).from(schema.users);
  return new Map(rows.map((r) => [r.id, r.name] as const));
}

/** Whether a non-manager has any entry shared with them — decides if the Vault nav item shows for them. */
export async function hasVaultShares(userId: string): Promise<boolean> {
  const [row] = await db.select({ id: schema.vaultAccess.id }).from(schema.vaultAccess).where(eq(schema.vaultAccess.userId, userId)).limit(1);
  return !!row;
}

/** Active staff for the holder / share pickers. */
export async function vaultUsers() {
  return db.select({ id: schema.users.id, name: schema.users.name }).from(schema.users)
    .where(eq(schema.users.active, true)).orderBy(asc(schema.users.name));
}

async function requireManager(u: CurrentUser) {
  if (!isManager(u)) throw new Error("Only a director can manage the credential vault");
}

export type VaultInput = {
  name: string; platform: string | null; parentId: string | null; url: string | null; username: string | null;
  password: string | null; note: string | null; hint: string | null;
  authMethod: string; otpContact: string | null; otpHolderId: string | null; authenticatorHolderId: string | null;
};

const cleanAuth = (m: string): AuthMethod => (AUTH_METHODS as readonly string[]).includes(m) ? (m as AuthMethod) : "none";
const optUser = (id: string | null) => (id && isUuid(id) ? id : null);

export async function createVaultItem(u: CurrentUser, input: VaultInput) {
  await requireManager(u);
  if (!input.name.trim()) throw new Error("Give the entry a name");
  if (input.password && !vaultReady()) throw new Error("The credential vault isn't set up yet: ask a director to add a VAULT_KEY secret to the deployment.");
  const now = new Date();
  const [it] = await db.transaction(async (tx) => {
    const rows = await tx.insert(schema.vaultItems).values({
      name: input.name.trim(), platform: input.platform?.trim() || null, parentId: optUser(input.parentId),
      url: input.url?.trim() || null, username: input.username?.trim() || null,
      secretCipher: input.password ? encryptSecret(input.password) : null,
      noteCipher: input.note ? encryptSecret(input.note) : null,
      hint: input.hint?.trim() || null, authMethod: cleanAuth(input.authMethod), otpContact: input.otpContact?.trim() || null,
      otpHolderId: optUser(input.otpHolderId), authenticatorHolderId: optUser(input.authenticatorHolderId),
      lastPasswordChangeAt: input.password ? now : null, lastPasswordChangeBy: input.password ? u.id : null,
      createdBy: u.id, updatedBy: u.id,
    }).returning();
    await audit(tx, { actorId: u.id, action: "vault.created", entityType: "vault", entityId: rows[0].id, entityRef: rows[0].name,
      summary: `Added credential entry "${rows[0].name}"${rows[0].platform ? ` · ${rows[0].platform}` : ""}` });
    return rows;
  });
  return it.id;
}

export async function updateVaultItem(u: CurrentUser, id: string, input: VaultInput) {
  await requireManager(u);
  if (!isUuid(id)) throw new Error("Entry not found");
  if (input.password && !vaultReady()) throw new Error("The credential vault isn't set up yet: ask a director to add a VAULT_KEY secret to the deployment.");
  await db.transaction(async (tx) => {
    const [cur] = await tx.select().from(schema.vaultItems).where(eq(schema.vaultItems.id, id));
    if (!cur) throw new Error("Entry not found");
    if (optUser(input.parentId) === id) throw new Error("An entry can't be its own parent");
    const changingPassword = !!input.password; // empty password = keep the current one
    const patch: Partial<typeof schema.vaultItems.$inferInsert> = {
      name: input.name.trim(), platform: input.platform?.trim() || null, parentId: optUser(input.parentId),
      url: input.url?.trim() || null, username: input.username?.trim() || null,
      noteCipher: input.note === null ? cur.noteCipher : input.note ? encryptSecret(input.note) : null,
      hint: input.hint?.trim() || null, authMethod: cleanAuth(input.authMethod), otpContact: input.otpContact?.trim() || null,
      otpHolderId: optUser(input.otpHolderId), authenticatorHolderId: optUser(input.authenticatorHolderId),
      updatedBy: u.id, updatedAt: new Date(),
    };
    if (changingPassword) { patch.secretCipher = encryptSecret(input.password!); patch.lastPasswordChangeAt = new Date(); patch.lastPasswordChangeBy = u.id; }
    await tx.update(schema.vaultItems).set(patch).where(eq(schema.vaultItems.id, id));
    await audit(tx, { actorId: u.id, action: "vault.updated", entityType: "vault", entityId: id, entityRef: input.name.trim(),
      summary: `Edited credential entry "${input.name.trim()}"` });
    if (changingPassword) await audit(tx, { actorId: u.id, action: "vault.password_changed", entityType: "vault", entityId: id, entityRef: input.name.trim(),
      summary: `Changed the password for "${input.name.trim()}"` });
  });
}

/** Reveal a secret — the ONLY path that decrypts. Checks access, logs who revealed what, returns the plaintext. */
export async function revealSecret(u: CurrentUser, id: string, which: "password" | "note"): Promise<string> {
  if (!isUuid(id)) throw new Error("Entry not found");
  const [it] = await db.select().from(schema.vaultItems).where(eq(schema.vaultItems.id, id));
  if (!it) throw new Error("Entry not found");
  let allowed = isManager(u);
  if (!allowed) {
    const [a] = await db.select().from(schema.vaultAccess).where(and(eq(schema.vaultAccess.itemId, id), eq(schema.vaultAccess.userId, u.id)));
    allowed = !!a?.canReveal;
  }
  if (!allowed) throw new Error("You don't have permission to reveal this");
  const blob = which === "password" ? it.secretCipher : it.noteCipher;
  if (!blob) throw new Error(which === "password" ? "No password is stored for this entry" : "No notes are stored for this entry");
  const plain = decryptSecret(blob);
  // Record the reveal (never the value).
  await audit(db, { actorId: u.id, action: "vault.revealed", entityType: "vault", entityId: id, entityRef: it.name,
    summary: `Revealed the ${which === "password" ? "password" : "private notes"} for "${it.name}"` });
  return plain;
}

export async function shareVaultItem(u: CurrentUser, id: string, userId: string, canReveal: boolean) {
  await requireManager(u);
  if (!isUuid(id) || !isUuid(userId)) throw new Error("Choose who to share with");
  await db.transaction(async (tx) => {
    const [it] = await tx.select({ name: schema.vaultItems.name }).from(schema.vaultItems).where(eq(schema.vaultItems.id, id));
    if (!it) throw new Error("Entry not found");
    const [who] = await tx.select({ name: schema.users.name }).from(schema.users).where(and(eq(schema.users.id, userId), eq(schema.users.active, true)));
    if (!who) throw new Error("Choose an active team member");
    await tx.insert(schema.vaultAccess).values({ itemId: id, userId, canReveal, grantedBy: u.id })
      .onConflictDoUpdate({ target: [schema.vaultAccess.itemId, schema.vaultAccess.userId], set: { canReveal, grantedBy: u.id } });
    await audit(tx, { actorId: u.id, action: "vault.shared", entityType: "vault", entityId: id, entityRef: it.name,
      summary: `Shared "${it.name}" with ${who.name}${canReveal ? " (can reveal the password)" : " (details only, not the password)"}` });
  });
}

export async function unshareVaultItem(u: CurrentUser, id: string, userId: string) {
  await requireManager(u);
  if (!isUuid(id) || !isUuid(userId)) throw new Error("Nothing to remove");
  await db.transaction(async (tx) => {
    const [it] = await tx.select({ name: schema.vaultItems.name }).from(schema.vaultItems).where(eq(schema.vaultItems.id, id));
    const [who] = await tx.select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, userId));
    await tx.delete(schema.vaultAccess).where(and(eq(schema.vaultAccess.itemId, id), eq(schema.vaultAccess.userId, userId)));
    await audit(tx, { actorId: u.id, action: "vault.unshared", entityType: "vault", entityId: id, entityRef: it?.name ?? id,
      summary: `Removed ${who?.name ?? "a team member"}'s access to "${it?.name ?? "an entry"}"` });
  });
}

export async function deleteVaultItem(u: CurrentUser, id: string) {
  await requireManager(u);
  if (!isUuid(id)) throw new Error("Entry not found");
  await db.transaction(async (tx) => {
    const [it] = await tx.select({ name: schema.vaultItems.name }).from(schema.vaultItems).where(eq(schema.vaultItems.id, id));
    if (!it) throw new Error("Entry not found");
    // Detach sub-accounts first so they survive as top-level entries, then remove this one (access cascades).
    await tx.update(schema.vaultItems).set({ parentId: null }).where(eq(schema.vaultItems.parentId, id));
    await tx.delete(schema.vaultItems).where(eq(schema.vaultItems.id, id));
    await audit(tx, { actorId: u.id, action: "vault.deleted", entityType: "vault", entityId: id, entityRef: it.name,
      summary: `Deleted credential entry "${it.name}"` });
  });
}

/** The access/change log for one entry — who revealed, changed, shared it. Managers (and users with access) only. */
export async function vaultItemLog(u: CurrentUser, id: string, limit = 50) {
  if (!isUuid(id)) return [];
  if (!isManager(u)) {
    const [a] = await db.select().from(schema.vaultAccess).where(and(eq(schema.vaultAccess.itemId, id), eq(schema.vaultAccess.userId, u.id)));
    if (!a) return [];
  }
  const rows = await db.select({ at: schema.auditEvents.at, action: schema.auditEvents.action, actorId: schema.auditEvents.actorId, summary: schema.auditEvents.summary })
    .from(schema.auditEvents).where(and(eq(schema.auditEvents.entityType, "vault"), eq(schema.auditEvents.entityId, id)))
    .orderBy(desc(schema.auditEvents.at)).limit(limit);
  const ids = [...new Set(rows.map((r) => r.actorId).filter((x): x is string => !!x))];
  const names = ids.length ? new Map((await db.select({ id: schema.users.id, name: schema.users.name }).from(schema.users).where(inArray(schema.users.id, ids))).map((r) => [r.id, r.name] as const)) : new Map();
  return rows.map((r) => ({ at: r.at, action: r.action, who: r.actorId ? names.get(r.actorId) ?? "—" : "System", summary: r.summary }));
}
