// Settings → Alfred → "Connect your Claude".
// Makes one private link the owner adds to their own Claude (phone app,
// claude.ai, Claude Code) as a custom connector, so Claude can work the CRM
// with Alfred's tools (functions/api/mcp/[key].ts). The full link is shown
// only right after it's made; the server keeps just a hash.
import React, { useEffect, useState } from "react";
import { supabase } from "../../lib/supabase";

type Status = { connected: boolean; createdAt?: string | null; needsSetup?: boolean; setupHint?: string };

const call = async (action: string): Promise<any> => {
  const { data: { session } } = await supabase.auth.getSession();
  const token = session?.access_token;
  if (!token) throw new Error("Sign in again, then try once more.");
  const res = await fetch("/api/owner-secrets-action", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ action }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data?.error) throw new Error(data?.error || `Request failed (${res.status})`);
  return data;
};

export function ClaudeConnectorPanel({ toast }: { toast: (msg: string, color?: string) => void }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    call("claude_connector_status").then(setStatus).catch(e => setErr(e.message));
  }, []);

  const make = async () => {
    if (status?.connected && !window.confirm("Make a new link? The old link stops working right away, so you'll need to add the new one to Claude.")) return;
    setBusy(true); setErr("");
    try {
      const d = await call("create_claude_connector");
      setLink(d.url);
      setStatus({ connected: true, createdAt: new Date().toISOString() });
    } catch (e: any) { setErr(e.message); }
    setBusy(false);
  };
  const turnOff = async () => {
    if (!window.confirm("Turn off the Claude connection? Claude loses access to the CRM right away.")) return;
    setBusy(true); setErr("");
    try {
      await call("revoke_claude_connector");
      setLink("");
      setStatus({ connected: false });
      toast("Claude connection turned off");
    } catch (e: any) { setErr(e.message); }
    setBusy(false);
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(link); toast("Link copied"); } catch { toast("Couldn't copy. Press and hold the link to copy it.", "red"); }
  };

  return (
    <div className="rounded-xl border border-white/10 bg-white/5 p-3 space-y-2">
      <div>
        <h4 className="font-semibold text-sm">Connect your Claude</h4>
        <div className="text-[11px] text-white/50 mt-1">
          Use your own Claude app (phone, computer or Claude Code) to run the CRM: "add a job for Sarah Friday at 10", "move the Millers to next week", "text John we're running late". Claude gets the same tools as Alfred, and your Alfred settings (what Alfred may do, ask-first) still apply.
        </div>
      </div>

      {status?.needsSetup && <div className="text-[11px] text-amber-300">One-time setup needed: {status.setupHint}</div>}
      {err && <div className="text-[11px] text-red-400">{err}</div>}

      {link ? (
        <div className="space-y-2">
          <div className="text-[11px] text-amber-300 font-semibold">Copy this link now. It won't be shown again. Anyone with it can run your CRM, so don't share it.</div>
          <div className="flex gap-2">
            <input readOnly value={link} onFocus={e => e.currentTarget.select()} className="flex-1 min-w-0 text-[11px] bg-black/40 border border-white/10 rounded-lg px-2 py-1.5 font-mono" />
            <button onClick={copy} className="text-xs px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 font-semibold">Copy</button>
          </div>
          <ol className="text-[11px] text-white/60 list-decimal pl-4 space-y-0.5">
            <li>On claude.ai (computer or phone browser): Settings → Connectors → Add custom connector.</li>
            <li>Name it "CrewBoss", paste the link, then Add. It shows up in the Claude phone app too.</li>
            <li>For Claude Code on a computer: <span className="font-mono">claude mcp add --transport http crewboss &lt;link&gt;</span></li>
            <li>Ask Claude something like "what's on the schedule today?" to check it works.</li>
          </ol>
        </div>
      ) : status?.connected ? (
        <div className="text-[11px] text-green-400">Connected{status.createdAt ? ` since ${new Date(status.createdAt).toLocaleDateString()}` : ""}. Lost the link? Make a new one.</div>
      ) : null}

      <div className="flex gap-2">
        <button disabled={busy || !status || status.needsSetup} onClick={make} className="text-xs px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 disabled:opacity-40 font-semibold">
          {status?.connected ? "Make a new link" : "Make my link"}
        </button>
        {status?.connected && (
          <button disabled={busy} onClick={turnOff} className="text-xs px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 disabled:opacity-40">Turn off</button>
        )}
      </div>
    </div>
  );
}
