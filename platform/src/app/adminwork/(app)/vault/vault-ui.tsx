"use client";
import { useActionState, useEffect, useRef, useState } from "react";
import { Eye, EyeOff, Copy, Check, Plus, Pencil, Trash2, Share2, ScrollText, KeyRound, X } from "lucide-react";
import { useT } from "@/lib/i18n/client";
import { ActionForm, SubmitButton } from "@/components/client";
import { Input, Select, cx } from "@/components/ui";
import { saveVault, shareVault, unshareVault, removeVault, revealVault, loadVaultLog } from "./actions";

type U = { id: string; name: string };
export type Entry = {
  id: string; name: string; platform: string | null; parentId: string | null;
  url: string | null; username: string | null; hint: string | null;
  authMethod: string; otpContact: string | null;
  otpHolder: U | null; authenticatorHolder: U | null;
  hasPassword: boolean; hasNote: boolean;
  lastPasswordChangeAt: string | null; lastPasswordChangeBy: string | null;
  canManage: boolean; canReveal: boolean;
  sharedWith: { id: string; name: string; canReveal: boolean }[];
};

const AUTH_LABELS: Record<string, string> = {
  none: "No 2FA", sms_otp: "SMS OTP", email_otp: "Email OTP", authenticator: "Authenticator app",
  backup_codes: "Backup codes", hardware_key: "Hardware key",
};

export function Copyable({ text, className }: { text: string; className?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" onClick={async () => { try { await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1500); } catch {} }}
      className={cx("inline-flex items-center gap-1 text-ink-3 transition hover:text-ink", className)} title="Copy">
      {done ? <Check className="size-3.5 text-ok" /> : <Copy className="size-3.5" />}
    </button>
  );
}

/** Reveal one secret (password / notes). Calls the audited server action, shows the value, auto-hides. */
export function RevealButton({ id, which, label }: { id: string; which: "password" | "note"; label: string }) {
  const t = useT();
  const [state, run, pending] = useActionState(revealVault, null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (state?.secret) { setOpen(true); const h = setTimeout(() => setOpen(false), 45_000); return () => clearTimeout(h); }
  }, [state]);

  if (state?.secret && open) {
    return (
      <div className="flex items-center gap-2 rounded-xl bg-ink px-2.5 py-1.5">
        <code className="num max-w-[240px] truncate text-[13px] text-bg" dir="ltr">{state.secret}</code>
        <Copyable text={state.secret} className="text-bg/70 hover:text-bg" />
        <button type="button" onClick={() => setOpen(false)} className="text-bg/70 hover:text-bg" title={t("Hide")}><EyeOff className="size-3.5" /></button>
      </div>
    );
  }
  return (
    <form action={run} className="inline">
      <input type="hidden" name="id" value={id} /><input type="hidden" name="which" value={which} />
      <button disabled={pending} className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-[12.5px] text-ink-2 ring-1 ring-line-strong transition hover:text-ink hover:ring-ink/40 disabled:opacity-50">
        <Eye className="size-3.5" />{pending ? t("Revealing…") : label}
      </button>
      {state?.error && <span className="ms-2 text-[12px] text-bad">{t(state.error)}</span>}
    </form>
  );
}

export function LogButton({ id }: { id: string }) {
  const t = useT();
  const [state, run, pending] = useActionState(loadVaultLog, null);
  const [open, setOpen] = useState(false);
  return (
    <div>
      <form action={run} className="inline">
        <input type="hidden" name="id" value={id} />
        <button onClick={() => setOpen((o) => !o)} disabled={pending}
          className="inline-flex items-center gap-1.5 text-[12.5px] text-ink-3 transition hover:text-ink disabled:opacity-50">
          <ScrollText className="size-3.5" />{t("Access log")}
        </button>
      </form>
      {open && state?.log && (
        <div className="mt-2 max-h-56 overflow-auto rounded-xl bg-sunken p-2 text-[12px]">
          {state.log.length === 0 ? <p className="px-2 py-1 text-ink-3">{t("No activity yet.")}</p> : state.log.map((e, i) => (
            <div key={i} className="flex items-start gap-2 px-2 py-1.5">
              <span className="num shrink-0 text-ink-4" dir="ltr">{new Date(e.at).toISOString().slice(0, 16).replace("T", " ")}</span>
              <span className="text-ink-3"><span className="text-ink-2">{e.who}</span> · {e.summary}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Labeled({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="block"><span className="mb-1 block text-[12px] text-ink-3">{label}</span>{children}</label>;
}

/** Add or edit an entry. Rendered collapsed; opens into the full form. Managers only. */
export function VaultForm({ entry, users, parents, trigger }: { entry?: Entry; users: U[]; parents: U[]; trigger?: "add" | "edit" }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const userOpts = [{ value: "", label: t("— none —") }, ...users.map((x) => ({ value: x.id, label: x.name }))];
  const parentOpts = [{ value: "", label: t("— none (this is a main account) —") }, ...parents.filter((p) => p.id !== entry?.id).map((x) => ({ value: x.id, label: x.name }))];

  if (!open) {
    return trigger === "edit"
      ? <button onClick={() => setOpen(true)} className="inline-flex items-center gap-1.5 text-[12.5px] text-ink-3 transition hover:text-ink"><Pencil className="size-3.5" />{t("Edit")}</button>
      : <button onClick={() => setOpen(true)} className="inline-flex h-10 items-center gap-2 rounded-full bg-ink px-4 text-[13.5px] text-bg hover:opacity-90"><Plus className="size-4" />{t("Add credential")}</button>;
  }
  return (
    <div className="rounded-2xl border border-line-strong bg-surface p-4">
      <div className="mb-3 flex items-center justify-between">
        <span className="text-[14px] font-medium text-ink">{entry ? t("Edit credential") : t("New credential")}</span>
        <button onClick={() => setOpen(false)} className="text-ink-3 hover:text-ink"><X className="size-4" /></button>
      </div>
      <ActionForm action={saveVault} className="grid gap-3 sm:grid-cols-2">
        {entry && <input type="hidden" name="id" value={entry.id} />}
        <Labeled label={t("Name")}><Input name="name" defaultValue={entry?.name} placeholder={t("e.g. Amadeus PCC — main")} required /></Labeled>
        <Labeled label={t("Platform / group")}><Input name="platform" defaultValue={entry?.platform ?? ""} placeholder={t("e.g. Amadeus, Akbar, Bank") } /></Labeled>
        <Labeled label={t("Login URL")}><Input name="url" defaultValue={entry?.url ?? ""} dir="ltr" placeholder="https://" /></Labeled>
        <Labeled label={t("Main account (for a sub-account)")}><Select name="parentId" defaultValue={entry?.parentId ?? ""} options={parentOpts} /></Labeled>
        <Labeled label={t("Username / login ID")}><Input name="username" defaultValue={entry?.username ?? ""} dir="ltr" /></Labeled>
        <Labeled label={entry ? t("Password (leave blank to keep)") : t("Password")}><Input name="password" type="password" autoComplete="new-password" dir="ltr" placeholder={entry?.hasPassword ? t("•••••••• unchanged") : ""} /></Labeled>
        <Labeled label={t("2FA method")}><Select name="authMethod" defaultValue={entry?.authMethod ?? "none"} options={Object.entries(AUTH_LABELS).map(([v, l]) => ({ value: v, label: t(l) }))} /></Labeled>
        <Labeled label={t("Where the OTP lands (masked)")}><Input name="otpContact" defaultValue={entry?.otpContact ?? ""} dir="ltr" placeholder={t("e.g. +9665••••12") } /></Labeled>
        <Labeled label={t("Who receives the OTP")}><Select name="otpHolderId" defaultValue={entry?.otpHolder?.id ?? ""} options={userOpts} /></Labeled>
        <Labeled label={t("Who holds the authenticator")}><Select name="authenticatorHolderId" defaultValue={entry?.authenticatorHolder?.id ?? ""} options={userOpts} /></Labeled>
        <Labeled label={t("Hint (not secret)")}><Input name="hint" defaultValue={entry?.hint ?? ""} placeholder={t("e.g. card ends 1234")} /></Labeled>
        <div className="sm:col-span-2"><Labeled label={t("Private notes (encrypted)")}><Input name="note" placeholder={entry?.hasNote ? t("•••••••• keep existing — type to replace") : t("backup codes, recovery email, etc.")} /></Labeled></div>
        <div className="flex items-center gap-2 sm:col-span-2">
          <SubmitButton variant="primary" size="sm">{entry ? t("Save") : t("Add credential")}</SubmitButton>
          <button type="button" onClick={() => setOpen(false)} className="text-[13px] text-ink-3 hover:text-ink">{t("Cancel")}</button>
        </div>
      </ActionForm>
    </div>
  );
}

/** Manage who can see / reveal an entry. Managers only. */
export function ShareControls({ id, users, shares }: { id: string; users: U[]; shares: { id: string; name: string; canReveal: boolean }[] }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const free = users.filter((x) => !shares.some((s) => s.id === x.id));
  return (
    <div>
      <button onClick={() => setOpen((o) => !o)} className="inline-flex items-center gap-1.5 text-[12.5px] text-ink-3 transition hover:text-ink">
        <Share2 className="size-3.5" />{t("Share")}{shares.length > 0 && <span className="num ms-0.5 rounded-full bg-sunken px-1.5 text-[11px]">{shares.length}</span>}
      </button>
      {open && (
        <div className="mt-2 space-y-2 rounded-xl bg-sunken p-3">
          {shares.length > 0 ? shares.map((s) => (
            <div key={s.id} className="flex items-center justify-between gap-2 text-[12.5px]">
              <span className="text-ink-2">{s.name}</span>
              <span className="flex items-center gap-2">
                <span className={cx("rounded-full px-2 py-0.5 text-[11px]", s.canReveal ? "bg-ok-soft text-ok" : "bg-sunken text-ink-3 ring-1 ring-line")}>{s.canReveal ? t("can reveal") : t("details only")}</span>
                <ActionForm action={unshareVault} className="inline"><input type="hidden" name="id" value={id} /><input type="hidden" name="userId" value={s.id} />
                  <button className="text-ink-4 hover:text-bad" title={t("Remove")}><X className="size-3.5" /></button>
                </ActionForm>
              </span>
            </div>
          )) : <p className="text-[12px] text-ink-3">{t("Not shared with anyone yet. Directors always have access.")}</p>}
          {free.length > 0 && (
            <ActionForm action={shareVault} className="flex flex-wrap items-center gap-2 border-t border-line pt-2">
              <input type="hidden" name="id" value={id} />
              <Select name="userId" options={free.map((x) => ({ value: x.id, label: x.name }))} className="h-9 w-auto text-[13px]" />
              <label className="flex items-center gap-1.5 text-[12px] text-ink-2"><input type="checkbox" name="canReveal" className="size-3.5 accent-[var(--gold)]" />{t("can reveal password")}</label>
              <SubmitButton size="sm" variant="outline">{t("Share")}</SubmitButton>
            </ActionForm>
          )}
        </div>
      )}
    </div>
  );
}

export function DeleteEntry({ id, name }: { id: string; name: string }) {
  const t = useT();
  return (
    <ActionForm action={removeVault} className="inline">
      <input type="hidden" name="id" value={id} />
      <SubmitButton size="sm" variant="ghost" confirm={t("Delete \"{name}\"? This can't be undone.", { name })}>
        <span className="inline-flex items-center gap-1.5 text-ink-3 hover:text-bad"><Trash2 className="size-3.5" />{t("Delete")}</span>
      </SubmitButton>
    </ActionForm>
  );
}

export function AuthBadge({ method }: { method: string }) {
  const t = useT();
  return <span className="inline-flex items-center gap-1 rounded-full bg-sunken px-2 py-0.5 text-[11.5px] text-ink-2"><KeyRound className="size-3" />{t(AUTH_LABELS[method] ?? method)}</span>;
}
