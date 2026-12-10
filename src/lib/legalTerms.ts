// Terms & conditions: one place for (1) the terms a new estimate starts with
// and (2) saving new terms as the live Legal template.
//
// Owner report 2026-12-10: Will sent Alfred a PDF of new terms ("add this to
// my terms and conditions so it's on every new estimate they sign") and
// Alfred said it couldn't. New estimates also never used the Legal terms:
// they started with a hard-coded line. Pure functions (no imports), so the
// in-app Alfred, text-Alfred and the Claude connector share them.

export const FALLBACK_ESTIMATE_TERMS = "Payment due upon completion. 3-day cancellation notice requested. Weather reschedules free of charge.";

// Same order as resolveTermsForJobType (lib/utils.ts): commercial terms for a
// commercial job when set, else residential, else the old single field.
export const estimateTermsFor = (settings: any, jobType?: string): string => {
  const s = settings || {};
  const pick = jobType === "commercial" && s.termsAndConditionsCommercial ? s.termsAndConditionsCommercial
    : s.termsAndConditionsResidential || s.termsAndConditions || "";
  return String(pick || "").trim() ? pick : FALLBACK_ESTIMATE_TERMS;
};

export type TermsScope = "residential" | "commercial" | "both";

// Returns settings data with a new Legal "terms" template added and made the
// live version for the scope (what the Legal page's "Set live" does), so new
// estimates and the customer sign-off screen use it. Nothing else changes.
export function withTermsTemplate(data: any, opts: { body: string; name?: string; appliesTo?: TermsScope; id: string; now: string }): any {
  const d = { ...(data || {}) };
  const body = String(opts.body || "").trim();
  const appliesTo: TermsScope = opts.appliesTo === "commercial" || opts.appliesTo === "both" ? opts.appliesTo : "residential";
  const tpl = { id: opts.id, category: "terms", name: (opts.name || "").trim() || `Terms ${opts.now.slice(0, 10)}`, appliesTo, body, updatedAt: opts.now };
  d.legalTemplates = [...(Array.isArray(d.legalTemplates) ? d.legalTemplates : []), tpl];
  if (appliesTo !== "commercial") {
    d.activeTermsResidentialTemplateId = tpl.id;
    d.termsAndConditionsResidential = body;
    d.termsOfService = body;
  }
  if (appliesTo !== "residential") {
    d.activeTermsCommercialTemplateId = tpl.id;
    d.termsAndConditionsCommercial = body;
  }
  return d;
}

export const SET_TERMS_TOOL = {
  name: "set_terms_and_conditions",
  description: "Save new terms & conditions as the business's live terms (Settings → Legal). Every NEW estimate then includes them, and customers see them when they review and sign. Use when the owner says 'add this to my terms', 'make this my terms and conditions', 'put this on every estimate', including when they attach a PDF or photo of their terms: read the attachment and pass its FULL text, word for word, as body. Don't summarize or shorten it. Estimates already sent keep the terms they had.",
  input_schema: {
    type: "object",
    properties: {
      body: { type: "string", description: "The full terms text, exactly as written (keep headings and numbered points; plain text)." },
      fileUrl: { type: "string", description: "Over text message only: the https url of the attached PDF/photo of the terms (from the attached-file line), when you can't see its text. The server reads it word for word." },
      fileType: { type: "string", description: "The attached file's type, e.g. application/pdf." },
      name: { type: "string", description: "Short name for this version, e.g. 'Terms Dec 2026' or the file name." },
      appliesTo: { type: "string", enum: ["residential", "commercial", "both"], description: "Which jobs these terms are for. Default both unless the owner says only residential or only commercial." },
      mode: { type: "string", enum: ["replace", "add"], description: "replace (default) = these become the terms. add = put this text after the current terms." },
    },
    required: [],
  },
} as const;

// The text to save: replace, or the current terms followed by the new text.
export const nextTermsBody = (settings: any, body: string, mode?: string, appliesTo?: TermsScope): string => {
  const add = String(body || "").trim();
  if (mode !== "add") return add;
  const current = appliesTo === "commercial" ? (settings?.termsAndConditionsCommercial || "") : (settings?.termsAndConditionsResidential || settings?.termsAndConditions || "");
  return String(current).trim() ? `${String(current).trim()}\n\n${add}` : add;
};
