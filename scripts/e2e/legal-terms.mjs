// node scripts/e2e/legal-terms.mjs
// Owner report 2026-12-10: Alfred couldn't add a terms PDF to Settings → Legal
// so it's on every new estimate. Checks src/lib/legalTerms.ts. Demo data only.
import { load, check, done } from "./trash-audit-lib.mjs";
const lib = await load(`export * from "./src/lib/legalTerms.ts";`, "neutral");
const now = "2026-12-10T18:00:00.000Z";
const base = { companyName: "Demo Wash Co", termsAndConditionsResidential: "Old terms.", legalTemplates: [{ id: "old", category: "terms", name: "Old", appliesTo: "residential", body: "Old terms.", updatedAt: now }], myPhone: "+15555550100" };
const both = lib.withTermsTemplate(base, { body: "1. Payment due on completion.\n2. Card on file is charged.", name: "New CC", appliesTo: "both", id: "t1", now });
check("L1", "new template added, old kept", both.legalTemplates.length === 2 && both.legalTemplates[1].name === "New CC" && both.legalTemplates[1].category === "terms");
check("L2", "live for residential and commercial", both.termsAndConditionsResidential.startsWith("1. Payment") && both.termsAndConditionsCommercial.startsWith("1. Payment") && both.activeTermsResidentialTemplateId === "t1" && both.activeTermsCommercialTemplateId === "t1");
check("L3", "other settings untouched, input not changed", both.myPhone === base.myPhone && base.legalTemplates.length === 1 && base.termsAndConditionsResidential === "Old terms.");
const com = lib.withTermsTemplate(base, { body: "Commercial only terms here.", appliesTo: "commercial", id: "t2", now });
check("L4", "commercial-only leaves residential alone", com.termsAndConditionsResidential === "Old terms." && com.termsAndConditionsCommercial === "Commercial only terms here.");
check("L5", "new estimates use the saved terms", lib.estimateTermsFor(both) === both.termsAndConditionsResidential && lib.estimateTermsFor(com, "commercial") === "Commercial only terms here.");
check("L6", "no saved terms falls back to the default line", lib.estimateTermsFor({}) === lib.FALLBACK_ESTIMATE_TERMS && lib.estimateTermsFor(null) === lib.FALLBACK_ESTIMATE_TERMS);
check("L7", "add mode appends after current terms", lib.nextTermsBody(base, "Extra clause.", "add") === "Old terms.\n\nExtra clause." && lib.nextTermsBody(base, "Only this.", "replace") === "Only this.");
check("L8", "tool is offered with a body and file option", lib.SET_TERMS_TOOL.name === "set_terms_and_conditions" && !!lib.SET_TERMS_TOOL.input_schema.properties.body && !!lib.SET_TERMS_TOOL.input_schema.properties.fileUrl);
done();
