import { KeyRound, Link2, ShieldAlert, Smartphone, Fingerprint, Users } from "lucide-react";
import { requireUser } from "@/lib/auth";
import { getT } from "@/lib/i18n";
import { listVault, vaultUsers, vaultReady, type VaultItemView } from "@/lib/vault";
import { Card, PageHeader, Notice, Empty, cx } from "@/components/ui";
import { RevealButton, LogButton, VaultForm, ShareControls, DeleteEntry, AuthBadge, Copyable, type Entry } from "./vault-ui";

export const metadata = { title: "Credential vault" };

function toEntry(v: VaultItemView): Entry {
  return {
    id: v.id, name: v.name, platform: v.platform, parentId: v.parentId, url: v.url, username: v.username, hint: v.hint,
    authMethod: v.authMethod, otpContact: v.otpContact, otpHolder: v.otpHolder, authenticatorHolder: v.authenticatorHolder,
    hasPassword: v.hasPassword, hasNote: v.hasNote,
    lastPasswordChangeAt: v.lastPasswordChangeAt ? v.lastPasswordChangeAt.toISOString() : null, lastPasswordChangeBy: v.lastPasswordChangeBy,
    canManage: v.canManage, canReveal: v.canReveal, sharedWith: v.sharedWith,
  };
}

export default async function VaultPage() {
  const u = await requireUser();
  const t = await getT();
  const [items, users] = await Promise.all([listVault(u), vaultUsers()]);
  const manager = u.permissions.has("vault.manage");
  const ready = vaultReady();
  const parents = items.map((i) => ({ id: i.id, name: i.name }));

  // Group top-level entries by platform; sub-accounts render under their parent.
  const childrenOf = (id: string) => items.filter((i) => i.parentId === id);
  const visibleIds = new Set(items.map((i) => i.id));
  const tops = items.filter((i) => !i.parentId || !visibleIds.has(i.parentId));
  const groups = new Map<string, VaultItemView[]>();
  for (const it of tops) { const g = it.platform || t("Other"); groups.set(g, [...(groups.get(g) ?? []), it]); }

  return (
    <>
      <PageHeader eyebrow={t("Treasury")} title={t("Credential vault")}
        subtitle={manager
          ? t("Every platform login in one directory — main accounts and their sub-accounts, who holds the OTP and authenticator, who can see each one. Passwords are encrypted; every reveal is logged.")
          : t("The platform logins shared with you. Passwords are encrypted and every reveal is logged.")}
        actions={manager && ready ? <VaultForm users={users} parents={parents} trigger="add" /> : undefined} />

      {manager && !ready && (
        <Notice tone="warn" title={t("Finish vault setup")} icon={<ShieldAlert className="size-4" />}>
          {t("To store passwords securely, add a VAULT_KEY secret (a 32-byte key, base64 or hex) to the deployment's environment. Until then you can list accounts and holders, but not store or reveal passwords.")}
        </Notice>
      )}

      {items.length === 0 ? (
        <Card className="mt-4"><Empty icon={<KeyRound className="size-5" />} title={manager ? t("No credentials yet") : t("Nothing shared with you")}
          hint={manager ? t("Add your first platform login above.") : t("A director can share platform logins with you here.")} /></Card>
      ) : (
        <div className="mt-4 space-y-6">
          {[...groups.entries()].map(([platform, list]) => (
            <section key={platform}>
              <h2 className="mb-2 px-1 text-[12.5px] font-medium uppercase tracking-wide text-ink-3">{platform}</h2>
              <div className="space-y-3">
                {list.map((it) => <EntryCard key={it.id} v={it} users={users} parents={parents} childrenV={childrenOf(it.id)} t={t} depth={0} />)}
              </div>
            </section>
          ))}
        </div>
      )}
    </>
  );
}

function EntryCard({ v, users, parents, childrenV, t, depth }: {
  v: VaultItemView; users: { id: string; name: string }[]; parents: { id: string; name: string }[];
  childrenV: VaultItemView[]; t: Awaited<ReturnType<typeof getT>>; depth: number;
}) {
  const e = toEntry(v);
  return (
    <Card className={cx(depth > 0 && "ms-4 border-s-2 border-line-strong sm:ms-6")}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="truncate text-[15px] font-medium text-ink">{v.name}</span>
            {depth > 0 && <span className="rounded-full bg-sunken px-2 py-0.5 text-[11px] text-ink-3">{t("sub-account")}</span>}
            <AuthBadge method={v.authMethod} />
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px] text-ink-3">
            {v.username && <span className="inline-flex items-center gap-1.5">{t("User")}: <span className="num text-ink-2" dir="ltr">{v.username}</span> <Copyable text={v.username} /></span>}
            {v.url && <a href={v.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-ink-3 hover:text-ink"><Link2 className="size-3.5" />{t("Open")}</a>}
            {v.hint && <span className="text-ink-4">{v.hint}</span>}
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {v.hasPassword
            ? (v.canReveal ? <RevealButton id={v.id} which="password" label={t("Reveal password")} /> : <span className="text-[12px] text-ink-4">{t("Password hidden")}</span>)
            : <span className="text-[12px] text-ink-4">{t("No password stored")}</span>}
          {v.hasNote && v.canReveal && <RevealButton id={v.id} which="note" label={t("Notes")} />}
        </div>
      </div>

      {/* Who holds what */}
      <div className="mt-3 grid gap-2 border-t border-line pt-3 text-[12.5px] sm:grid-cols-3">
        <Holder icon={<Smartphone className="size-3.5" />} label={t("OTP to")} name={v.otpHolder?.name} extra={v.otpContact} t={t} />
        <Holder icon={<Fingerprint className="size-3.5" />} label={t("Authenticator")} name={v.authenticatorHolder?.name} t={t} />
        <div className="flex items-start gap-1.5 text-ink-3">
          <KeyRound className="mt-0.5 size-3.5 shrink-0" />
          <span>{t("Password changed")}: <span className="text-ink-2">{v.lastPasswordChangeAt ? v.lastPasswordChangeAt.toISOString().slice(0, 10) : "—"}</span>{v.lastPasswordChangeBy ? ` · ${v.lastPasswordChangeBy}` : ""}</span>
        </div>
      </div>

      {/* Manager controls */}
      {v.canManage && (
        <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-line pt-3">
          <VaultForm entry={e} users={users} parents={parents} trigger="edit" />
          <ShareControls id={v.id} users={users} shares={v.sharedWith} />
          <LogButton id={v.id} />
          <span className="ms-auto"><DeleteEntry id={v.id} name={v.name} /></span>
        </div>
      )}
      {!v.canManage && (
        <div className="mt-3 flex items-center gap-2 border-t border-line pt-3 text-[12px] text-ink-3">
          <Users className="size-3.5" />{t("Shared with you by a director")}
        </div>
      )}

      {childrenV.length > 0 && (
        <div className="mt-3 space-y-3">
          {childrenV.map((c) => <EntryCard key={c.id} v={c} users={users} parents={parents} childrenV={[]} t={t} depth={depth + 1} />)}
        </div>
      )}
    </Card>
  );
}

function Holder({ icon, label, name, extra, t }: { icon: React.ReactNode; label: string; name?: string; extra?: string | null; t: Awaited<ReturnType<typeof getT>> }) {
  return (
    <div className="flex items-start gap-1.5 text-ink-3">
      <span className="mt-0.5 shrink-0">{icon}</span>
      <span>{label}: <span className="text-ink-2">{name ?? t("not set")}</span>{extra ? <span className="num ms-1 text-ink-4" dir="ltr">{extra}</span> : ""}</span>
    </div>
  );
}
