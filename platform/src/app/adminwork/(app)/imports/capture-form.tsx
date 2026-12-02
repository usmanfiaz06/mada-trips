"use client";
import { useRef } from "react";
import { ActionForm, SubmitButton } from "@/components/client";
import { Field, Textarea } from "@/components/ui";
import { useT } from "@/lib/i18n/client";
import { captureImport } from "./actions";

/** Paste a booking confirmation and/or attach the carrier e-ticket PDF to drop it into the inbox by hand. */
export function CaptureForm() {
  const t = useT();
  const fileRef = useRef<HTMLInputElement>(null);
  return (
    <ActionForm action={captureImport} resetOnOk className="grid gap-4">
      <Field label={t("Paste the booking")} hint={t("The confirmation email or any note. Add a line like COST 2000 SELL 2500 CLIENT KEO and we'll read it.")}>
        <Textarea name="text" rows={4} placeholder={t("Paste email text, PNR, prices…")} />
      </Field>
      <Field label={t("Attach the e-ticket (PDF)")} hint={t("Optional. We'll read the PNR, passengers and route from it.")}>
        <input ref={fileRef} type="file" name="file" accept="application/pdf" className="field" />
      </Field>
      <div className="flex justify-end">
        <SubmitButton>{t("Add to inbox")}</SubmitButton>
      </div>
    </ActionForm>
  );
}
