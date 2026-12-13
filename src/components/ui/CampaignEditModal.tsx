// Edit a campaign that was already created (owner request, Dec 2026: "click a
// campaign and edit it — when it goes out, who it goes to, etc."). Only
// campaigns that haven't gone out yet can be changed; a sent campaign opens
// here as a copy, saved as a new campaign.
import React, { useMemo, useState } from "react";
import { Modal } from "./Modal";
import { GBtn } from "./GBtn";
import { GInput } from "./GInput";
import { GTxt } from "./GTxt";
import { uid, today } from "../../lib/utils";

const pad = (n: number) => String(n).padStart(2, "0");

// sendAt is either local "YYYY-MM-DDTHH:MM" (Schedule button) or a full ISO
// string (Alfred). Show both in the owner's local time.
function splitSendAt(sendAt?: string): { date: string; time: string } {
  if (!sendAt) return { date: "", time: "09:00" };
  const d = new Date(sendAt);
  if (isNaN(d.getTime())) return { date: "", time: "09:00" };
  return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: `${pad(d.getHours())}:${pad(d.getMinutes())}` };
}

function initialRecipients(camp: any, customers: any[]): string[] {
  if (Array.isArray(camp.matches) && camp.matches.length) return camp.matches;
  // Alfred-made campaigns save a tag segment instead of a recipient list.
  const tags: string[] = camp.segment?.tags || [];
  if (tags.length) return customers.filter((c: any) => (c.tags || []).some((t: string) => tags.includes(t))).map((c: any) => c.id);
  return [];
}

export function CampaignEditModal({ campaign, customers = [], setCampaigns, onClose, toast }: { campaign: any; customers: any[]; setCampaigns: any; onClose: () => void; toast?: any }) {
  const isCopy = campaign.status === "sent" || campaign.status === "sending" || !!campaign.sentAt;
  const start = splitSendAt(campaign.sendAt);
  const [name, setName] = useState(campaign.name || "");
  const [ch, setCh] = useState<string>(campaign.ch === "email" ? "email" : "sms");
  const [subject, setSubject] = useState(campaign.subject || campaign.subj || "");
  const [body, setBody] = useState(campaign.body || "");
  const [date, setDate] = useState(isCopy ? "" : start.date);
  const [time, setTime] = useState(start.time);
  const [picked, setPicked] = useState<Set<string>>(() => new Set(initialRecipients(campaign, customers)));
  const [search, setSearch] = useState("");

  const reachable = (c: any) => (ch === "sms" ? !!c.phone && !c.smsOptOut : !!c.email);
  const list = useMemo(() => {
    const q = search.trim().toLowerCase();
    return customers
      .filter(reachable)
      .filter((c: any) => !q || `${c.firstName || ""} ${c.lastName || ""} ${c.address || ""} ${c.phone || ""} ${(c.tags || []).join(" ")}`.toLowerCase().includes(q))
      .sort((a: any, b: any) => `${a.firstName || ""} ${a.lastName || ""}`.localeCompare(`${b.firstName || ""} ${b.lastName || ""}`));
  }, [customers, ch, search]); // eslint-disable-line react-hooks/exhaustive-deps
  const recipientIds = customers.filter((c: any) => picked.has(c.id) && reachable(c)).map((c: any) => c.id);

  const toggle = (id: string) => setPicked(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const setAllShown = (on: boolean) => setPicked(prev => { const n = new Set(prev); list.forEach((c: any) => (on ? n.add(c.id) : n.delete(c.id))); return n; });

  const save = () => {
    if (!body.trim()) { toast?.("Can't save: the message is empty", "red"); return; }
    if (ch === "email" && !subject.trim()) { toast?.("Can't save: an email needs a subject", "red"); return; }
    if (recipientIds.length === 0) { toast?.("Can't save: pick at least one customer to send to", "red"); return; }
    let sendAt: string | undefined;
    if (date) {
      sendAt = `${date}T${time || "09:00"}`;
      if (new Date(sendAt).getTime() < Date.now() - 60_000) { toast?.("Can't save: that send time has already passed", "red"); return; }
    }
    const fields = {
      name: name.trim() || (ch === "email" ? subject.trim() : "Campaign " + (date || today())),
      ch, subject: ch === "email" ? subject.trim() : "", body,
      matches: recipientIds, recipientCount: recipientIds.length,
      sendAt, status: sendAt ? "scheduled" : "draft",
      segment: undefined, updatedAt: new Date().toISOString(),
    };
    try {
      if (isCopy) {
        setCampaigns((prev: any[]) => [{ id: uid(), createdAt: today(), sentCount: 0, failedCount: 0, ...fields }, ...prev]);
        toast?.(sendAt ? `New campaign scheduled for ${date} at ${time} ✓` : "New campaign saved as a draft ✓", "green");
      } else {
        setCampaigns((prev: any[]) => prev.map((c: any) => (c.id === campaign.id ? { ...c, ...fields } : c)));
        toast?.(sendAt ? `Campaign updated — goes out ${date} at ${time} to ${recipientIds.length} ✓` : "Campaign updated — saved as a draft (no send time) ✓", "green");
      }
      onClose();
    } catch (e: any) {
      toast?.("Couldn't save the campaign: " + (e?.message || "unknown error"), "red");
    }
  };

  const remove = () => {
    if (!window.confirm("Delete this campaign? It won't go out.")) return;
    try {
      setCampaigns((prev: any[]) => prev.filter((c: any) => c.id !== campaign.id));
      toast?.("Campaign deleted ✓", "green");
      onClose();
    } catch (e: any) {
      toast?.("Couldn't delete the campaign: " + (e?.message || "unknown error"), "red");
    }
  };

  const tab = (v: string, label: string) => (
    <button type="button" onClick={() => setCh(v)} className={"flex-1 py-2 rounded-xl text-xs font-semibold border transition " + (ch === v ? "bg-red-900/40 border-red-500/50 text-white" : "bg-black/40 border-white/10 text-white/50 hover:text-white")}>{label}</button>
  );

  return (
    <Modal open onClose={onClose} title={isCopy ? "Copy campaign (this one already went out)" : "Edit campaign"} maxW="max-w-2xl">
      <div className="space-y-4">
        <div>
          <div className="text-xs text-white/50 mb-1">Name</div>
          <GInput value={name} onChange={(e: any) => setName(e.target.value)} placeholder="Campaign name" />
        </div>
        <div className="flex gap-2">{tab("sms", "📱 Text")}{tab("email", "📧 Email")}</div>
        {ch === "email" && <div>
          <div className="text-xs text-white/50 mb-1">Subject</div>
          <GInput value={subject} onChange={(e: any) => setSubject(e.target.value)} placeholder="Email subject" />
        </div>}
        <div>
          <div className="text-xs text-white/50 mb-1">Message</div>
          <GTxt rows={5} value={body} onChange={(e: any) => setBody(e.target.value)} />
          <div className="text-[10px] text-white/40 mt-1">{"{{first_name}}"} becomes each customer's first name.</div>
        </div>
        <div>
          <div className="text-xs text-white/50 mb-1">When it goes out</div>
          <div className="flex gap-2">
            <GInput type="date" value={date} onChange={(e: any) => setDate(e.target.value)} className="flex-1 !text-xs" />
            <GInput type="time" value={time} onChange={(e: any) => setTime(e.target.value)} className="w-28 !text-xs" />
          </div>
          <div className="text-[10px] text-white/40 mt-1">{date ? `Sends ${date} at ${time}.` : "No date = saved as a draft and won't send until you set one."}</div>
        </div>
        <div>
          <div className="flex items-center justify-between mb-1 gap-2 flex-wrap">
            <div className="text-xs text-white/50">Who it goes to: <span className="text-white font-semibold">{recipientIds.length}</span> picked</div>
            <div className="flex gap-3 text-[11px]">
              <button type="button" onClick={() => setAllShown(true)} className="text-red-400 hover:text-red-300">Select all shown</button>
              <button type="button" onClick={() => setAllShown(false)} className="text-white/50 hover:text-white">Clear shown</button>
            </div>
          </div>
          <GInput value={search} onChange={(e: any) => setSearch(e.target.value)} placeholder="Search name, address, tag" className="!text-xs mb-2" />
          <div className="max-h-64 overflow-y-auto rounded-xl border border-white/10 divide-y divide-white/5">
            {list.length === 0 ? <div className="p-4 text-center text-xs text-white/40">No customers with {ch === "sms" ? "a phone number" : "an email"} match.</div>
              : list.map((c: any) => (
                <label key={c.id} className="flex items-center gap-3 px-3 py-2.5 text-sm cursor-pointer hover:bg-white/5">
                  <input type="checkbox" checked={picked.has(c.id)} onChange={() => toggle(c.id)} className="w-4 h-4 accent-red-600" />
                  <span className="flex-1 min-w-0">
                    <span className="block truncate">{`${c.firstName || ""} ${c.lastName || ""}`.trim() || "No name"}</span>
                    <span className="block text-[10px] text-white/40 truncate">{ch === "sms" ? c.phone : c.email}{c.address ? " · " + c.address : ""}</span>
                  </span>
                </label>
              ))}
          </div>
        </div>
        <div className="flex gap-2 pt-1">
          {!isCopy && <GBtn variant="ghost" className="!text-xs" onClick={remove}>Delete</GBtn>}
          <div className="flex-1" />
          <GBtn variant="ghost" className="!text-xs" onClick={onClose}>Cancel</GBtn>
          <GBtn className="!text-xs" onClick={save}>{isCopy ? "Save as new campaign" : "Save changes"}</GBtn>
        </div>
      </div>
    </Modal>
  );
}
