// Settings → "Alfred for customers": one place to let Alfred answer
// customer texts and to choose exactly what it may do. The switches here are
// what the server reads (functions/api/twilio-sms-webhook.ts and
// _lib/alfredCustomerAgent.ts via src/lib/alfredCustomerPerms.ts), so a
// switch that's off really stops that action.
//
// Customer on/off is the per-customer column customers."alfredAutoRespond"
// (bulk-set here, owner-scoped, checking rows came back). Everything else is
// app_settings.data.alfredCustomerAgent, saved right away (not on close) so
// the server sees a change within seconds.
import React, { useEffect, useMemo, useState } from "react";
import { Bot, Check, ShieldCheck, Search, AlertTriangle, Loader2 } from "lucide-react";
import { Glass } from "./Glass";
import { supabase } from "../../lib/supabase";
import {
  customerAgentConfig, customerKinds, inScope, resolveCustomerPerms, permsPatch, PERM_TEXT,
  type AlfredActMode, type AlfredCustomerPerms, type AlfredCustomerScope,
} from "../../lib/alfredCustomerPerms";

const CHUNK = 100;

const Switch = ({ on, onClick, label, disabled }: { on: boolean; onClick: () => void; label: string; disabled?: boolean }) => (
  <button
    type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={onClick}
    className={"relative inline-flex h-7 w-12 flex-shrink-0 items-center rounded-full transition " + (on ? "bg-red-600" : "bg-white/15") + (disabled ? " opacity-50" : "")}
  >
    <span className={"inline-block h-5 w-5 rounded-full bg-white shadow transition " + (on ? "translate-x-6" : "translate-x-1")} />
  </button>
);

const MODE_LABEL: Record<AlfredActMode, string> = { off: "Never", ask: "Ask me first", auto: "On its own" };

export function AlfredCustomersSection({ f, setF, setSettings, customers = [], setCustomers, jobs = [], toast }: {
  f: any; setF: (fn: any) => void; setSettings: (fn: any) => void; customers?: any[]; setCustomers?: (fn: any) => void; jobs?: any[]; toast?: (m: string, c?: string) => void;
}) {
  const cfg = customerAgentConfig(f);
  const perms = resolveCustomerPerms(f);
  const [busy, setBusy] = useState<string>("");
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [query, setQuery] = useState("");
  const [showN, setShowN] = useState(40);
  const [triggerInstalled, setTriggerInstalled] = useState<boolean | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    (supabase as any).rpc("alfred_new_customer_default_installed").then((r: any) => setTriggerInstalled(!r?.error && r?.data === true)).catch(() => setTriggerInstalled(false));
  }, []);

  const kindsById = useMemo(() => {
    const m = new Map<string, { trash: boolean; cleaning: boolean }>();
    for (const c of customers) m.set(c.id, customerKinds(c.id, jobs));
    return m;
  }, [customers, jobs]);
  const counts = useMemo(() => {
    let trash = 0, cleaning = 0, on = 0;
    for (const c of customers) {
      const k = kindsById.get(c.id)!;
      if (k?.trash) trash++;
      if (k?.cleaning) cleaning++;
      if (c.alfredAutoRespond) on++;
    }
    return { all: customers.length, trash, cleaning, on };
  }, [customers, kindsById]);

  const scope: AlfredCustomerScope = cfg.scope || "all";
  // Never saved before: it's on only if some customer's own box is on
  // (the server reads it the same way).
  const masterOn = cfg.enabled === true || (cfg.enabled === undefined && counts.on > 0);

  // Saves to settings right away (and to the Settings draft, so closing
  // Settings doesn't put the old value back).
  const saveSettings = (patch: Record<string, unknown>) => {
    setF((prev: any) => ({ ...prev, ...patch }));
    setSettings((prev: any) => ({ ...prev, ...patch }));
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
  };
  const saveCfg = (next: Record<string, unknown>) => saveSettings({ alfredCustomerAgent: { ...customerAgentConfig(f), ...next } });
  const setPerm = <K extends keyof AlfredCustomerPerms>(key: K, value: AlfredCustomerPerms[K]) => saveSettings(permsPatch(f, { ...perms, [key]: value }));

  // Bulk-sets customers."alfredAutoRespond". Only rows that need a change
  // are written; each batch checks which rows actually came back.
  const writeFlags = async (wantOn: Set<string>, ids: string[]): Promise<{ done: number; failed: number; error?: string }> => {
    const { data: { session } } = await supabase.auth.getSession();
    const ownerId = session?.user?.id;
    if (!ownerId) return { done: 0, failed: ids.length, error: "You're signed out — sign in again." };
    const toOn = ids.filter(id => wantOn.has(id));
    const toOff = ids.filter(id => !wantOn.has(id));
    const confirmed = new Map<string, boolean>();
    let error = "";
    for (const [value, list] of [[true, toOn], [false, toOff]] as Array<[boolean, string[]]>) {
      for (let i = 0; i < list.length; i += CHUNK) {
        const chunk = list.slice(i, i + CHUNK);
        const { data, error: err } = await (supabase as any).from("customers").update({ alfredAutoRespond: value }).in("id", chunk).eq("owner_id", ownerId).select("id");
        if (err) { error = err.message || String(err); continue; }
        (data || []).forEach((r: any) => confirmed.set(r.id, value));
        setBusy(`Saving… ${confirmed.size} of ${ids.length}`);
      }
    }
    if (confirmed.size && setCustomers) setCustomers((prev: any[]) => prev.map(c => confirmed.has(c.id) ? { ...c, alfredAutoRespond: confirmed.get(c.id) } : c));
    return { done: confirmed.size, failed: ids.length - confirmed.size, error: error || undefined };
  };

  const applyScope = async (next: AlfredCustomerScope) => {
    if (busy) return;
    setResult(null);
    if (next === "picked") { saveCfg({ enabled: true, scope: "picked" }); return; }
    const wantOn = new Set(customers.filter(c => inScope(next, kindsById.get(c.id) || { trash: false, cleaning: false })).map(c => c.id));
    const changes = customers.filter(c => !!c.alfredAutoRespond !== wantOn.has(c.id)).map(c => c.id);
    setBusy(`Saving… 0 of ${changes.length}`);
    const r = changes.length ? await writeFlags(wantOn, changes) : { done: 0, failed: 0 };
    setBusy("");
    if (r.failed) {
      setResult({ ok: false, text: `${r.done} saved, ${r.failed} didn't save${r.error ? ` (${r.error})` : ""}. Tap the button again to retry.` });
      return;
    }
    saveCfg({ enabled: true, scope: next });
    setResult({ ok: true, text: `Done. Alfred now answers ${wantOn.size.toLocaleString()} customer${wantOn.size === 1 ? "" : "s"}.` });
    toast?.("Alfred for customers saved");
  };

  const toggleMaster = () => {
    if (busy) return;
    if (masterOn) {
      saveCfg({ enabled: false });
      setResult({ ok: true, text: "Off. Alfred won't answer any customer texts. Your picks are kept for next time." });
    } else {
      applyScope(scope);
    }
  };

  const toggleOne = async (c: any) => {
    if (busy) return;
    const want = !c.alfredAutoRespond;
    setBusy("Saving…");
    const r = await writeFlags(want ? new Set([c.id]) : new Set(), [c.id]);
    setBusy("");
    if (r.failed) setResult({ ok: false, text: `Couldn't save ${c.firstName || "that customer"}${r.error ? ` (${r.error})` : ""}.` });
  };

  const scopeBtn = (key: AlfredCustomerScope, label: string, n?: number) => {
    const active = masterOn && scope === key;
    return (
      <button key={key} type="button" disabled={!!busy} onClick={() => applyScope(key)}
        className={"flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left text-sm transition " + (active ? "border-red-500/60 bg-red-950/40 text-white" : "border-white/10 bg-white/5 text-white/80 hover:border-white/25")}>
        <span className="flex items-center gap-2">{active ? <Check size={14} className="text-red-400" /> : <span className="w-[14px]" />}{label}</span>
        {n !== undefined && <span className="text-xs text-white/40">{n.toLocaleString()}</span>}
      </button>
    );
  };

  const modeRow = (key: "reschedule" | "skip" | "invoices") => {
    const t = PERM_TEXT[key];
    const v = perms[key];
    return (
      <div key={key} className="py-3 border-t border-white/5 first:border-t-0">
        <div className="text-sm font-medium text-white">{t.label}</div>
        <div className="mt-2 flex gap-1 rounded-xl bg-black/30 p-1" role="radiogroup" aria-label={t.label}>
          {(["off", "ask", "auto"] as AlfredActMode[]).map(m => (
            <button key={m} type="button" role="radio" aria-checked={v === m} onClick={() => setPerm(key, m)}
              className={"flex-1 rounded-lg px-1 py-2 text-[11px] font-medium transition " + (v === m ? (m === "auto" ? "bg-red-600 text-white" : m === "ask" ? "bg-white/20 text-white" : "bg-white/10 text-white/80") : "text-white/50 hover:text-white")}>
              {MODE_LABEL[m]}
            </button>
          ))}
        </div>
        <div className="mt-1.5 text-xs text-white/50">{t[v]}</div>
      </div>
    );
  };

  const onOffRow = (key: "pricing" | "schedule") => {
    const t = PERM_TEXT[key];
    const v = perms[key];
    return (
      <div key={key} className="py-3 border-t border-white/5 first:border-t-0">
        <div className="flex items-center justify-between gap-3">
          <div className="text-sm font-medium text-white">{t.label}</div>
          <Switch on={v} label={t.label} onClick={() => setPerm(key, !v)} />
        </div>
        <div className="mt-1.5 text-xs text-white/50">{v ? t.on : t.off}</div>
      </div>
    );
  };

  const missing: string[] = [];
  if (!Object.values(f.modelKeys || {}).some(Boolean)) missing.push("an AI key (Settings → Alfred)");
  if (!f.twilioFrom) missing.push("your business texting number (Settings → Integrations → Twilio)");
  if (!f.myPhone) missing.push("your own cell number (Settings → My Profile), so Alfred can text you requests");

  const q = query.trim().toLowerCase();
  const pickList = customers
    .filter(c => !q || `${c.firstName || ""} ${c.lastName || ""} ${c.phone || ""} ${c.address || ""}`.toLowerCase().includes(q))
    .sort((a, b) => `${a.firstName || ""} ${a.lastName || ""}`.localeCompare(`${b.firstName || ""} ${b.lastName || ""}`));

  return (
    <div className="space-y-4" data-testid="alfred-customers-panel">
      <div>
        <div className="text-base font-semibold text-white flex items-center gap-2"><Bot size={16} />Alfred for customers</div>
        <div className="text-xs text-white/50 mt-1">Let Alfred text back your trash can and cleaning customers, and choose exactly what it may do.{saved && <span className="ml-2 text-green-400">Saved</span>}</div>
      </div>

      {missing.length > 0 && (
        <div className="flex gap-2 rounded-xl border border-amber-500/30 bg-amber-950/30 p-3 text-xs text-amber-200">
          <AlertTriangle size={14} className="mt-0.5 flex-shrink-0" />
          <div>Alfred can't answer texts until you add {missing.join(", ")}.</div>
        </div>
      )}

      {/* 1. Master switch + who */}
      <Glass className="p-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="text-sm font-semibold text-white">Let Alfred answer customer texts</div>
            <div className="text-xs text-white/50 mt-0.5">
              {masterOn ? `On for ${counts.on.toLocaleString()} of ${counts.all.toLocaleString()} customers.` : "Off. Customer texts wait in your Inbox for you."}
            </div>
          </div>
          <Switch on={masterOn} label="Let Alfred answer customer texts" disabled={!!busy} onClick={toggleMaster} />
        </div>

        <div className="mt-4 text-xs font-medium uppercase tracking-wide text-white/40">Which customers</div>
        <div className="mt-2 grid grid-cols-1 gap-2">
          {scopeBtn("all", "All customers", counts.all)}
          {scopeBtn("trash", "Trash can customers only", counts.trash)}
          {scopeBtn("cleaning", "Cleaning customers only", counts.cleaning)}
          {scopeBtn("picked", "Pick customers one by one")}
        </div>

        {busy && <div className="mt-3 flex items-center gap-2 text-xs text-white/70"><Loader2 size={13} className="animate-spin" />{busy}</div>}
        {result && !busy && <div className={"mt-3 text-xs " + (result.ok ? "text-green-400" : "text-red-400")}>{result.text}</div>}

        {masterOn && scope === "picked" && (
          <div className="mt-3">
            <div className="relative">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-white/40" />
              <input value={query} onChange={e => { setQuery(e.target.value); setShowN(40); }} placeholder="Search name, phone or address"
                className="w-full rounded-xl border border-white/10 bg-black/30 py-2.5 pl-9 pr-3 text-sm text-white placeholder-white/30 outline-none focus:border-red-500/50" />
            </div>
            <div className="mt-2 max-h-80 overflow-y-auto rounded-xl border border-white/5 divide-y divide-white/5">
              {pickList.slice(0, showN).map(c => {
                const k = kindsById.get(c.id);
                return (
                  <label key={c.id} className="flex items-center gap-3 px-3 py-2.5 cursor-pointer hover:bg-white/5">
                    <input type="checkbox" checked={!!c.alfredAutoRespond} onChange={() => toggleOne(c)} disabled={!!busy} className="h-4 w-4 accent-red-600 flex-shrink-0" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm text-white">{`${c.firstName || ""} ${c.lastName || ""}`.trim() || c.phone || "No name"}</span>
                      <span className="block truncate text-[11px] text-white/40">{[k?.trash ? "Trash cans" : "", k?.cleaning ? "Cleaning" : "", c.phone || "no phone"].filter(Boolean).join(" · ")}</span>
                    </span>
                  </label>
                );
              })}
              {pickList.length === 0 && <div className="px-3 py-4 text-xs text-white/40">No customers match.</div>}
            </div>
            {pickList.length > showN && <button type="button" onClick={() => setShowN(n => n + 80)} className="mt-2 text-xs text-red-400">Show more ({(pickList.length - showN).toLocaleString()} left)</button>}
          </div>
        )}

        <div className="mt-4 flex items-start justify-between gap-3 border-t border-white/5 pt-4">
          <div>
            <div className="text-sm font-medium text-white">New customers start with Alfred on</div>
            <div className="text-xs text-white/50 mt-0.5">
              {cfg.newCustomersOn ? "Every customer added from now on gets Alfred, wherever they come from." : "New customers start off. You can turn them on here or on their file."}
              {cfg.newCustomersOn && triggerInstalled === false && <span className="block mt-1 text-amber-300">Waiting on a one-time database update (SQL 0110) before this works.</span>}
            </div>
          </div>
          <Switch on={!!cfg.newCustomersOn} label="New customers start with Alfred on" onClick={() => saveCfg({ newCustomersOn: !cfg.newCustomersOn })} />
        </div>
      </Glass>

      {/* 2. What Alfred may do */}
      <Glass className="p-4">
        <div className="text-sm font-semibold text-white">What Alfred may do</div>
        <div className="text-xs text-white/50 mt-0.5 mb-1">Applies to every customer above.</div>
        {onOffRow("pricing")}
        {onOffRow("schedule")}
        {modeRow("reschedule")}
        {modeRow("skip")}
        {modeRow("invoices")}
      </Glass>

      {/* 3. Rules that never change */}
      <Glass className="p-4">
        <div className="text-sm font-semibold text-white flex items-center gap-2"><ShieldCheck size={15} className="text-green-400" />Always, no matter what's on</div>
        <ul className="mt-2 space-y-1.5 text-xs text-white/60 list-disc pl-4">
          <li>A customer who texts STOP never gets another text from Alfred.</li>
          <li>Alfred never makes up a price, date or discount. If it isn't in your price list or schedule, it says you'll get back to them.</li>
          <li>Complaints, damage, refunds, custom quotes or anything it isn't sure about get handed to you by text.</li>
          <li>Alfred only sees that one customer's own visits and bills, never anyone else's.</li>
          <li>Everything Alfred sends shows in your Inbox with an Alfred badge.</li>
        </ul>
      </Glass>
    </div>
  );
}
