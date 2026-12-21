// auto-extracted from Crew Boss OS monolith
import React, { useState, useEffect, useRef, useCallback } from "react";
import {
  LayoutDashboard, Users, FileText, Briefcase, Bot, BarChart3,
  Settings, Bell, Menu, X, Plus, Search, Edit, Trash2, Send,
  DollarSign, TrendingUp, CheckCircle, Clock, MapPin, Phone, Mail,
  Calendar, AlertTriangle, Truck, Receipt, FlaskConical, MessageSquare,
  Sun, Moon, Download, Undo2, Redo2, Volume2, Play, Cloud, Star,
  Award, Target, Shield, Key, Eye, EyeOff, Save, ChevronRight,
  ChevronLeft, GripVertical, Tag, Copy, Ban, RefreshCw, Percent,
  CreditCard, Repeat, XCircle, Activity, Zap, UserCheck, AlertCircle,
  Clipboard, Heart, Dumbbell, Droplet, Smile, Flame, Wind, Snowflake,
  Globe, Share2, Trophy, ExternalLink, Workflow, ToggleLeft, ToggleRight,
  Navigation, TrendingDown, PieChart as PieIcon, Package, Wrench,
  CheckSquare, Route, Users2, Layers, ArrowRight, BarChart2, Filter,
  Paperclip, ImageIcon, FileImage, MoreVertical, Mic, Upload, Link, Lock, User
} from "lucide-react";
import {
  BarChart, Bar, PieChart, Pie, Cell, XAxis, YAxis, CartesianGrid,
  Tooltip, ResponsiveContainer, Area, AreaChart, LineChart, Line,
  ComposedChart, Legend
} from "recharts";
import { fmt, uid, today, daysFromNow, daysSince, filterByTimeframe, TIMEFRAMES, pipelineStages, priorityLevels, cancelReasons, recurringFreqs, equipmentList, jobTagOptions, expenseCats, personalities, normalizeAutomation, IRS_RATE, normalizePhoneDigits, rememberOAuthReturnPage } from "../../lib/utils";
import type { Customer, Estimate, Job, Employee, Vehicle, MaintenanceRecord, Expense, Chemical, Service, Campaign, Automation, Review, SocialPost, AccountabilityEntry, Goal, Win, Reminder, RewardTier, Referral, MileageLog, PersonalTransaction, AppSettings, InboxThread, InboxMessage, AlfredConversation, AlfredMemory, AlfredMessage, Timeline, TimelineEntry, ModelStatus, LineItem, ChecklistItem, Photo, ChemicalUsed, CommLogEntry, AutomationStep, CustomField } from "../../types";
import { twilioSend, sendEmail, pollTwilioIncoming, getFreshOwnerGoogleToken } from "../../lib/messaging";
import { supabase, getStoredGoogleConnection, setStoredGoogleToken } from "../../lib/supabase";
import { seedWeather } from "../../lib/weather";
import { seedCustomers, seedEstimates, seedJobs, seedEmployees, seedVehicles, seedExpenses, seedChemicals, seedServices, seedAutomations, seedEmailTemplates, seedSmsTemplates, seedRewardTiers, seedReferrals, seedMaintenance, campaignTemplates, seedSocialPosts, seedTimeline, seedGoals, seedReminders, seedAccountabilityEntries, seedMileage, seedLeadSrc, STEP_TYPES, AUTOMATION_TEMPLATES } from "../../lib/seed";
import { callModel, MODELS } from "../../lib/api";
import { createCalendarEvent, updateCalendarEvent, deleteCalendarEvent, fetchDriveFiles, MOCK_GOOGLE_DATA, fmtSize, fmtDate, fileIcon } from "../../lib/google";
import { fetchGmailMessages, sendGmailMessage, markGmailRead } from "../../lib/googleApi";
import { usePersistent } from "../../hooks/usePersistent";
import { usePersistentRaw } from "../../hooks/usePersistentRaw";
import { usePollGate } from "../../hooks/usePollGate";
import { Glass } from "../ui/Glass";
import { GBtn } from "../ui/GBtn";
import { GInput } from "../ui/GInput";
import { GDate } from "../ui/GDate";
import { GSel } from "../ui/GSel";
import { GTxt } from "../ui/GTxt";
import { Modal } from "../ui/Modal";
import { Badge } from "../ui/Badge";
import { Stat } from "../ui/Stat";
import { PBar } from "../ui/PBar";
import { PageFade } from "../ui/PageFade";
import { TimeframeSelector } from "../ui/TimeframeSelector";
import { AddressAutocomplete } from "../ui/AddressAutocomplete";
import { BeforeAfterSlider } from "../ui/BeforeAfterSlider";
import { CustomerModal } from "../ui/CustomerModal";
import { CustomerDetail } from "../ui/CustomerDetail";
import { saveCustomersTolerant } from "../../lib/customerImport";
import { CustomerAnalytics } from "../ui/CustomerAnalytics";
import { EstimateBuilder } from "../ui/EstimateBuilder";
import { EstimatePreview } from "../ui/EstimatePreview";
import { JobDetailModal } from "../ui/JobDetailModal";
import { PipelineScrollContainer } from "../ui/PipelineScrollContainer";
import { SwipeableCard } from "../ui/SwipeableCard";
import { ReviewMonitor } from "../ui/ReviewMonitor";
import { ReviewLandingPage } from "../ui/ReviewLandingPage";
import { ReviewPreview } from "../ui/ReviewPreview";
import { VisualWorkflowBuilder } from "../ui/VisualWorkflowBuilder";
import { AutomationEditor } from "../ui/AutomationEditor";
import { VoiceMicButton } from "../ui/VoiceMicButton";
import { DocumentVault } from "../ui/DocumentVault";
import { ESignatureStep } from "../ui/ESignatureStep";
import { ChemicalCostCalc } from "../ui/ChemicalCostCalc";
import { CACCalculator } from "../ui/CACCalculator";
import { MileageUpdateModal } from "../ui/MileageUpdateModal";
import { VehicleModal } from "../ui/VehicleModal";
import { MaintenanceModal } from "../ui/MaintenanceModal";
import { SocialCalendar } from "../ui/SocialCalendar";
import { BulkPhotoUpload } from "../ui/BulkPhotoUpload";
import { ReviewToGraphic } from "../ui/ReviewToGraphic";
import { ABTestPanel } from "../ui/ABTestPanel";
import { CampaignScheduler } from "../ui/CampaignScheduler";
import { PinSettings } from "../ui/PinSettings";
import { ServiceCatalogSection } from "../ui/ServiceCatalogSection";
import { TemplateEditor } from "../ui/TemplateEditor";
import { AIModelsSection } from "../ui/AIModelsSection";
import { ChemicalModal } from "../ui/ChemicalModal";
import { WeeklyBusinessReview } from "../ui/WeeklyBusinessReview";
import { WeeklyReflectionTab } from "../ui/WeeklyReflectionTab";
import { customerMatchesSearch, textMatchesSearch, searchCustomers, customerDisplayName } from "../../lib/customerSearch";

// ─── Inbox loading (crew report: "the inbox is slow and it's not updating
// the texts correctly") ──────────────────────────────────────────────────
// ROOT CAUSES fixed here:
//  1. Every load did `select("*")` on inbox_threads with no paging and no
//     order. Supabase returns at most 1,000 rows per request, so once bulk
//     texts gave more than 1,000 people a conversation, the rest never
//     loaded, and WHICH ones were missing changed from load to load (no
//     order) — new texts "didn't show" or showed and vanished.
//  2. That same full download (every conversation with every message) ran
//     on every realtime event for ANY conversation and every 20 s, and each
//     time rebuilt the whole list and re-saved it to this device's storage.
//  3. The fallback poll stopped after 5 minutes without touching the
//     screen, so an Inbox left open on a phone stopped updating.
// Now: a light list of (id, updated_at, …) is read in pages, and only
// conversations whose row changed are downloaded again, newest first. A
// quick check for rows changed since the last one runs every 8 s while the
// Inbox is on screen (every ~30 s when idle), with a full re-check every
// 2 minutes and whenever a realtime event arrives. The downloaded rows are
// kept for the whole session, so coming back to the Inbox is instant.
const INBOX_INDEX_COLS = "id,updated_at,last_message_at,unread,contact_name,customer_id";
const INBOX_PAGE = 500;          // under the server's 1,000-row cap
const INBOX_FETCH_CHUNK = 40;    // conversations per full-row request
const INBOX_QUICK_MS = 8000;
const INBOX_FULL_MS = 2 * 60000;
const inboxRowVersion = (r: any) => [r?.updated_at || r?.updatedAt || "", r?.last_message_at ?? r?.lastMessageAt ?? "", r?.unread ? 1 : 0, r?.contact_name ?? r?.contactName ?? "", r?.customer_id ?? r?.customerId ?? ""].join("|");
const inboxMsgTs = (m: any): number => {
  const t = m?.ts;
  if (typeof t === "number") return t;
  const n = Number(t);
  if (Number.isFinite(n) && n > 0) return n;
  const d = Date.parse(t);
  return Number.isFinite(d) ? d : 0;
};
/** The newest message in a conversation (messages can be stored out of order). */
const inboxLastMsg = (t: any): any => {
  const msgs = Array.isArray(t?.messages) ? t.messages : [];
  let best: any = null;
  for (const m of msgs) if (!best || inboxMsgTs(m) >= inboxMsgTs(best)) best = m;
  return best;
};
const inboxRowCache = new Map<string, any>(); // server row id -> normalized row (has _v)
let inboxCacheSeeded = false;
let inboxCacheOwner = "";
let inboxMaxUpdatedAt = "";
let inboxLastFullAt = 0;

export function InboxPage({ listKey = 0, threads = [], setThreads, customers = [], setCustomers, setJobs, settings = {} as AppSettings, toast, ownerId = "", onNav, onViewCustomerInCrm, jobs = [], estimates = [], employees = [] }: { listKey?: number; jobs?: any[]; estimates?: any[]; employees?: any[]; threads?: any[]; setThreads?: any; customers?: any[]; setCustomers?: any; setJobs?: any; settings?: AppSettings; toast?: any; ownerId?: string; onNav?: (page: string) => void; onViewCustomerInCrm?: (customerId: string) => void }) {
  // Opening the Inbox shows the conversation list; nothing opens until tapped.
  const [active, setActive] = useState<string | null>(null);
  // Tapping Inbox in the menu while a conversation is open goes back to the list.
  useEffect(() => { if (listKey) setActive(null); }, [listKey]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [search, setSearch] = useState("");
  const [newModal, setNewModal] = useState(false);
  const [newDraft, setNewDraft] = useState({ channel: "sms", to: "", phone: "", email: "", subject: "", body: "" });
  const [polling, setPolling] = useState(false);
  const [gmailThreads, setGmailThreads] = useState<any[]>([]);
  const [gmailLoading, setGmailLoading] = useState(false);
  // ISSUE 1 — Gmail 403s (missing gmail.modify scope — see the OAuth scope
  // fix in App.tsx/GoogleWorkspacePage.tsx/SettingsModal.tsx) used to retry
  // silently forever: fetchGmailMessages() re-ran on every gmailToken
  // reference change, and markGmailRead() fired on every single click into
  // a Gmail thread regardless of whether it had already failed — burning
  // API quota on a call that could never succeed until the owner
  // reconnects with the right permission. A 403 now sets this flag, which
  // (a) shows a real "reconnect" banner instead of silently doing nothing,
  // and (b) gates OFF further Gmail calls for the rest of this session so
  // a permanently-missing scope can't keep re-failing on every click/poll.
  const [gmailPermissionError, setGmailPermissionError] = useState(false);
  // ISSUE 1 (round 3) — reconnecting Google generates a brand new token, but
  // the 403 gate above never reset once tripped, so the banner (and the
  // Gmail-load effect it gates) stayed stuck forever even after a real
  // reconnect — "reconnect required" even after reconnecting. Track WHICH
  // token actually failed; only suppress retries against that same token,
  // and clear the flag the moment a different (freshly reconnected) token
  // shows up.
  const lastFailedGmailTokenRef = useRef<string>("");
  // GoogleConnect — this page used to read `settings.googleToken`, a field
  // NOTHING in the app ever writes (the real field everywhere else is
  // googleProviderToken) — so Gmail-in-Inbox was silently non-functional
  // regardless of connection state. Also switched to getStoredGoogleConnection()
  // (localStorage), the same authoritative source Settings and Google
  // Workspace now use, instead of trusting settings/React state alone.
  const [storedGoogle, setStoredGoogle] = useState(() => getStoredGoogleConnection());
  useEffect(() => {
    const refresh = () => setStoredGoogle(getStoredGoogleConnection());
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);
  const gmailToken = storedGoogle?.token || (settings as any)?.googleProviderToken || "";
  const msgEndRef = useRef(null);
  const inputRef = useRef(null);
  // EGRESS FIX — skip the inbox_threads poll below while the tab is hidden
  // or the owner has been idle 5+ minutes; realtime (subscribed below)
  // already delivers new messages instantly, this is just the fallback.
  // Coming back to the tab checks for new texts right away.
  const shouldPollInbox = usePollGate(() => loadRef.current("quick"));
  const appendedSidsRef = useRef<Set<string>>(new Set());

  const activeThread = threads.find(t => t.id === active || (t as any).aliasIds?.includes(active)) || gmailThreads.find(t => t.id === active);

  // ISSUE 9/17 (round 3) — a real customer thread (+17173841589) was found
  // with the SAME automated message duplicated 8-10x, every duplicate
  // sharing the identical Twilio timestamp. Root cause: the Twilio poll
  // effect below only re-runs when settings.twilioSid/googleBackendUrl
  // change, so its `poll` closure captured `threads`/`customers` from the
  // moment it was created and never saw newer state — `since` was
  // recomputed from that frozen snapshot on every single interval tick
  // forever, so the same already-seen messages kept re-qualifying against
  // Twilio's DateSent> filter and got re-appended with a fresh uid() each
  // time. Refs give the poll closure a way to always read current state
  // without re-subscribing the effect.
  const threadsRef = useRef(threads);
  useEffect(() => { threadsRef.current = threads; }, [threads]);
  const customersRef = useRef(customers);
  useEffect(() => { customersRef.current = customers; }, [customers]);

  // ISSUE 4 (round 8) — ROOT CAUSE of repeated opt-in/opt-out notifications:
  // deriving "have we already told the owner about this STOP/START message"
  // purely from `threadsRef.current` (live React state) breaks the instant
  // that state gets rebuilt from a server refetch (loadInboxThreads below
  // runs on its own poll AND on every realtime change to inbox_threads —
  // not just changes to the thread involved). If a refetch lands before a
  // message's `sid` has been synced back to the server, the next Twilio
  // poll's `knownSids` set (built from the same live state) is missing it
  // and reprocesses it as brand new — re-toasting "re-subscribed" for a
  // message already handled. A localStorage-backed set of notified sids
  // survives any such state rebuild, so a given physical message can only
  // ever trigger the opt-in/opt-out toast once, full stop.
  const [notifiedSmsSids, setNotifiedSmsSids] = usePersistent<string[]>("smocks.inboxNotifiedSids", []);
  const notifiedSidsRef = useRef<Set<string>>(new Set(notifiedSmsSids));
  useEffect(() => { notifiedSidsRef.current = new Set(notifiedSmsSids); }, [notifiedSmsSids]);
  const markSidNotified = (sid: string) => {
    if (!sid || notifiedSidsRef.current.has(sid)) return;
    notifiedSidsRef.current.add(sid);
    setNotifiedSmsSids((prev: string[]) => prev.includes(sid) ? prev : [...prev, sid].slice(-1000));
  };

  // Defensive de-dup: collapse messages that are the same physical message,
  // keeping the first. Applied wherever threads are normalized so any
  // already-corrupted server data self-heals on load instead of needing a
  // manual database fix.
  //
  // ISSUE 2 (round 6) — primary key is now Twilio's own message `sid` when
  // present (both the webhook and the client poll tag inbound messages with
  // it — see twilio-sms-webhook.ts and the poll effect below), which is the
  // one identifier both write paths actually agree on. Falls back to the
  // dir/body/ts composite for messages with no sid (manual sends, campaign
  // sends, Gmail messages) — this was the ONLY check before, which missed
  // duplicates whenever the two write paths recorded different timestamps
  // for the same real message.
  const dedupeMessages = (msgs: any[]) => {
    const seenSids = new Set<string>();
    const seenKeys = new Set<string>();
    const seenIds = new Set<string>();
    const out: any[] = [];
    for (const m of msgs) {
      if (m?.id) {
        if (seenIds.has(m.id)) continue;
        seenIds.add(m.id);
      }
      if (m?.sid) {
        if (seenSids.has(m.sid)) continue;
        seenSids.add(m.sid);
      } else {
        const key = (m?.dir || "") + "|" + (m?.ts || "") + "|" + (m?.body || "");
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
      }
      out.push(m);
    }
    return out;
  };

  // FIX — SMS Inbox sync. `inbox_threads` in Supabase is the shared source of
  // truth for SMS conversations (written by both this page and, critically, by
  // employees sending OTW/Running Late/invoice texts from their own devices in
  // the field portal — see logOutboundSmsToInbox in lib/messaging.ts). Poll +
  // realtime so a text sent from a tech's phone shows up here without a
  // manual refresh. Only the "sms" channel is server-synced; manually
  // composed email threads stay local-only, same as before.
  // Alfred Cockpit status texts ("Alfred Cockpit #9ee7 · Ready to try…")
  // are app-building notes to the owner and developer, not customer
  // conversations. Older copies are hidden (cockpitBridge.ts no longer adds them).
  const isCockpitNote = (m: any) => m?.dir === "out" && /^Alfred Cockpit #[0-9a-f]{4}/.test(String(m?.body || ""));
  // Messages are put in time order here: writers append in arrival order,
  // and a text logged late (poll vs webhook vs Alfred) used to show above
  // older ones and become the conversation's "last message" preview.
  const normalizeInboxThread = (r: any) => ({
    id: r.id,
    channel: "sms" as const,
    contactName: r.contact_name || r.contactName || r.contact_phone || "Unknown",
    contactPhone: r.contact_phone || r.contactPhone || "",
    contactEmail: r.contact_email || r.contactEmail || "",
    customerId: r.customer_id || r.customerId || null,
    unread: !!r.unread,
    _v: inboxRowVersion(r),
    messages: dedupeMessages(Array.isArray(r.messages) ? r.messages : [])
      .filter((m: any) => !isCockpitNote(m))
      .map((m: any, i: number) => [m, i] as const)
      .sort((a, b) => (inboxMsgTs(a[0]) - inboxMsgTs(b[0])) || (a[1] - b[1]))
      .map(([m]) => m),
  });
  // BUG FIX (owner report: "duplicate phone numbers... when I click on it,
  // it just disappears") — one conversation per phone number on screen.
  // Duplicate rows for the same number (left over until the 0106 clean-up
  // SQL is run) are shown as one, with every message, and remember all
  // their ids (aliasIds) so opening or marking read works whichever row
  // was tapped. Nothing is deleted from here any more: the old in-browser
  // merge deleted rows, and could delete the conversation just opened.
  const isPlaceholderName = (t: any) => !t.contactName || t.contactName === "Unknown" || /^alfred$/i.test(String(t.contactName).trim()) || normalizePhoneDigits(t.contactName) === normalizePhoneDigits(t.contactPhone);
  const collapseSmsByPhone = (list: any[]) => {
    const out: any[] = [];
    const groups = new Map<string, any[]>();
    for (const t of list) {
      const d = t.channel === "sms" ? normalizePhoneDigits(t.contactPhone) : "";
      if (!d) { out.push(t); continue; }
      if (!groups.has(d)) groups.set(d, []);
      groups.get(d)!.push(t);
    }
    groups.forEach(rows => {
      const ids = Array.from(new Set(rows.flatMap((r: any) => [r.id, ...(r.aliasIds || [])])));
      if (rows.length === 1) { out.push({ ...rows[0], aliasIds: ids }); return; }
      const sorted = [...rows].sort((a, b) => String(a.id).localeCompare(String(b.id)));
      const keep = sorted.find(t => !isPlaceholderName(t)) || sorted[0];
      const messages = dedupeMessages(rows.flatMap((t: any) => t.messages || [])).sort((a: any, b: any) => (a.ts || 0) - (b.ts || 0));
      out.push({ ...keep, customerId: rows.find((r: any) => r.customerId)?.customerId || null, unread: rows.some((r: any) => r.unread), messages, aliasIds: ids });
    });
    return out;
  };
  // Adds one message to a conversation on the server (found or created by
  // phone number, never a second conversation for the same number).
  const appendSmsMessage = async (t: any, msg: any, unread = false): Promise<string | null> => {
    try {
      const { data, error } = await (supabase as any).rpc("find_or_create_inbox_thread", {
        p_owner_id: null, p_channel: "sms", p_contact_phone: t.contactPhone, p_contact_name: t.contactName,
        p_customer_id: t.customerId || null, p_message: msg, p_unread: unread,
      });
      if (!error) return typeof data === "string" ? data : null;
      console.warn("[Inbox] append failed, saving the whole conversation instead:", error.message);
    } catch (e: any) {
      console.warn("[Inbox] append threw:", e?.message);
    }
    await syncThreadToSupabase({ ...t, messages: [...(t.messages || []).filter((m: any) => m.id !== msg.id), msg] });
    return null;
  };
  // Sets one message's status without rewriting the conversation.
  const setMessageStatus = async (msgId: string, status: string, error?: string) => {
    try {
      const r = await (supabase as any).rpc("set_inbox_message_status", { p_message_id: msgId, p_status: status, p_error: error || null });
      if (!r?.error) return;
    } catch { /* fall back below */ }
    const t = threadsRef.current.find((x: any) => (x.messages || []).some((m: any) => m.id === msgId));
    if (t) syncThreadToSupabase(t);
  };
  // ONE-TIME CLEANUP — merges any pre-existing duplicate sms threads left
  // over from the phone-normalization mismatch fixed above (see
  // normalizePhoneDigits in lib/utils.ts). Threads created via the Twilio
  // webhook (11-digit contact_phone) vs. threads created/matched
  // client-side (10-digit, no leading "1") for the SAME real number never
  // compared equal, so the same conversation silently split into two rows —
  // one accumulating Alfred's replies (badged), one not. Runs once per
  // session load, combines every duplicate group's messages into a single
  // canonical row (deduped, sorted by ts), and deletes the rest.
  // BUG FIX — "two threads for the same number, one labeled Alfred, the
  // other not, still didn't merge." This used to run at most ONCE per tab
  // (a boolean ref flipped true on the first call, permanently blocking
  // every later call) — but loadInboxThreads below re-runs on every
  // realtime change AND poll, so if a SECOND duplicate got created (e.g. by
  // texting Alfred) any time after that first check, this never got a
  // chance to look again for the rest of the session, no matter how long
  // it stayed open. A short cooldown instead of a permanent one-shot lets
  // it keep periodically catching new duplicates without hammering the
  // database on every single poll tick.
  // Seed this session's row cache from the copy saved on this device, so
  // the first check only downloads conversations that changed since.
  if (inboxCacheOwner !== ownerId) {
    // Another account signed in on this tab — never show its conversations.
    inboxRowCache.clear(); inboxMaxUpdatedAt = ""; inboxLastFullAt = 0; inboxCacheSeeded = false;
    inboxCacheOwner = ownerId;
  }
  if (!inboxCacheSeeded) {
    inboxCacheSeeded = true;
    for (const t of threads as any[]) {
      if (t?.channel !== "sms" || !t._v || ((t.aliasIds || []).length > 1) || inboxRowCache.has(t.id)) continue;
      const { aliasIds: _a, ...row } = t;
      inboxRowCache.set(t.id, { ...row, messages: (row.messages || []).filter((m: any) => m?.status !== "sending") });
    }
  }
  const loadRef = useRef<(mode: "quick" | "full", forceIds?: string[]) => void>(() => {});
  useEffect(() => {
    let cancelled = false;
    let running = false;
    let queued: { mode: "quick" | "full"; force: Set<string> } | null = null;
    let publishedOnce = false;
    const readIndex = async (sinceIso: string) => {
      const rows: any[] = [];
      for (let from = 0; from < 200000; from += INBOX_PAGE) {
        let q = (supabase as any).from("inbox_threads").select(INBOX_INDEX_COLS).eq("channel", "sms");
        if (sinceIso) q = q.gte("updated_at", sinceIso);
        const { data, error } = await q.order("id", { ascending: true }).range(from, from + INBOX_PAGE - 1);
        if (error) throw error;
        const page = Array.isArray(data) ? data : [];
        rows.push(...page);
        if (page.length < INBOX_PAGE) break;
      }
      return rows;
    };
    const publish = () => {
      if (cancelled) return;
      const fromServer = Array.from(inboxRowCache.values()).filter((t: any) => Array.isArray(t.messages) && t.messages.length > 0);
        setThreads((prev: any[]) => {
          const byId = new Map(fromServer.map(t => [t.id, t]));
          // ISSUE 1 (round 8) — this used to wholesale-replace an EXISTING
          // thread's messages with whatever the server had, even if a message
          // had just been optimistically added locally (e.g. a manual send —
          // see send() below) but hadn't finished its own upsert yet. This
          // effect re-runs on every realtime change to inbox_threads for the
          // WHOLE table (any row, any column, any other conversation), so it
          // could fire mid-send and silently wipe the just-composed message
          // from view before it ever synced — a message the owner just typed
          // vanishing (or a later poll re-adding it via a different path with
          // different metadata) is exactly the kind of thing that reads as
          // "my message showed up wrong." Merge in any locally-known message
          // the server fetch doesn't have yet, instead of dropping it.
          const merged = fromServer.map(t => {
            const local = prev.find(p => p.id === t.id || (p as any).aliasIds?.includes(t.id));
            if (!local || !Array.isArray(local.messages) || local.messages.length === 0) return t;
            const serverIds = new Set(t.messages.map((m: any) => m.id));
            // Only messages still on their way to the server. Keeping every
            // local-only message forever brought deleted or dropped messages
            // back ("random messages going in and out").
            const pendingLocal = local.messages.filter((m: any) => !serverIds.has(m.id) && (m.status === "sending" || Date.now() - (m.ts || 0) < 2 * 60000));
            if (pendingLocal.length === 0) return t;
            const combined = dedupeMessages([...t.messages, ...pendingLocal]).sort((a: any, b: any) => (a.ts || 0) - (b.ts || 0));
            return { ...t, messages: combined };
          });
          // Keep any local sms thread not yet confirmed server-side (e.g. a message
          // just sent, before its own upsert lands) so it doesn't flicker away.
          // BUG FIX — "still shows two conversations for the same number."
          // This used to keep a local-only thread FOREVER once loaded into
          // this tab's state, with no way to tell "still syncing" apart
          // from "no longer exists server-side" (e.g. merged/deleted by the
          // dedupe cleanup, or on another device). A tab that had the old
          // duplicate loaded before a merge ran would keep showing it
          // indefinitely — only a full reload (fresh, empty `prev`) ever
          // cleared it. Cap it to 5 minutes past its newest message; a real
          // pending send resolves within seconds, so anything older than
          // that and still missing from the server is stale, not pending.
          const FIVE_MIN = 5 * 60000;
          const localOnlySms = prev.filter(t => {
            if (t.channel !== "sms" || byId.has(t.id) || ((t as any).aliasIds || []).some((id: string) => byId.has(id))) return false;
            const newestTs = Math.max(0, ...(Array.isArray(t.messages) ? t.messages.map((m: any) => m.ts || 0) : []));
            return Date.now() - newestTs < FIVE_MIN;
          });
          const nonSms = prev.filter(t => t.channel !== "sms");
          return [...collapseSmsByPhone([...merged, ...localOnlySms]), ...nonSms];
        });
    };
    const run = async (mode: "quick" | "full", force: Set<string>) => {
      const full = mode === "full" || !inboxMaxUpdatedAt;
      // 30 s overlap: a write that committed late with an earlier
      // updated_at is still caught; unchanged rows are skipped by version.
      const since = full ? "" : new Date(Math.max(0, Date.parse(inboxMaxUpdatedAt) - 30000)).toISOString();
      const index = await readIndex(since);
      if (cancelled) return;
      let removed = 0;
      if (full) {
        inboxLastFullAt = Date.now();
        const live = new Set(index.map((r: any) => r.id));
        for (const id of Array.from(inboxRowCache.keys())) if (!live.has(id)) { inboxRowCache.delete(id); removed++; }
      }
      for (const r of index) {
        if (r.updated_at && (!inboxMaxUpdatedAt || Date.parse(r.updated_at) > Date.parse(inboxMaxUpdatedAt))) inboxMaxUpdatedAt = r.updated_at;
      }
      const changed = index
        .filter((r: any) => force.has(r.id) || inboxRowCache.get(r.id)?._v !== inboxRowVersion(r))
        .sort((a: any, b: any) => (Number(b.last_message_at) || 0) - (Number(a.last_message_at) || 0));
      if (changed.length === 0) {
        if (removed > 0 || !publishedOnce) { publishedOnce = true; publish(); }
        return;
      }
      // Newest conversations first, a chunk at a time. The first chunk is
      // shown as soon as it lands so the top of the list is ready right
      // away; after that the list is updated every few chunks and at the
      // end (each update re-saves the list on this device).
      for (let i = 0, n = 0; i < changed.length; i += INBOX_FETCH_CHUNK, n++) {
        const ids = changed.slice(i, i + INBOX_FETCH_CHUNK).map((r: any) => r.id);
        const { data, error } = await (supabase as any).from("inbox_threads").select("*").in("id", ids);
        if (error) throw error;
        if (cancelled) return;
        for (const row of (Array.isArray(data) ? data : [])) inboxRowCache.set(row.id, normalizeInboxThread(row));
        const last = i + INBOX_FETCH_CHUNK >= changed.length;
        if (n === 0 || n % 5 === 0 || last) { publishedOnce = true; publish(); }
      }
    };
    const loadInboxThreads = async (mode: "quick" | "full" = "quick", forceIds: string[] = []) => {
      if (running) {
        queued = { mode: queued?.mode === "full" || mode === "full" ? "full" : "quick", force: new Set([...(queued?.force || []), ...forceIds]) };
        return;
      }
      running = true;
      try {
        await run(mode, new Set(forceIds));
      } catch (e: any) {
        console.warn("[Inbox] inbox_threads load failed — run the inbox_threads SQL if the table is missing:", e?.message || e);
      } finally {
        running = false;
        if (queued && !cancelled) { const q = queued; queued = null; loadInboxThreads(q.mode, Array.from(q.force)); }
      }
    };
    loadRef.current = loadInboxThreads;
    // Show what this session already has at once, then check the server.
    if (inboxRowCache.size > 0 && Date.now() - inboxLastFullAt < INBOX_FULL_MS) { publishedOnce = true; publish(); loadInboxThreads("quick"); }
    else loadInboxThreads("full");
    let tick = 0;
    const interval = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      tick++;
      // Idle (no touch for 5 min) slows the check to ~every 30 s instead of
      // stopping it, so an Inbox left open on screen still updates.
      if (!shouldPollInbox() && tick % 4 !== 0) return;
      loadInboxThreads(Date.now() - inboxLastFullAt > INBOX_FULL_MS ? "full" : "quick");
    }, INBOX_QUICK_MS);
    // Realtime: instant when the table is in the supabase_realtime
    // publication (see supabase/migrations/0111_inbox_realtime.sql). A unique
    // topic per mount — reusing one name handed back the previous, still-
    // closing channel, and adding listeners to it throws.
    let channel: any = null;
    let debounce: any = null;
    const pendingForce = new Set<string>();
    try {
      channel = (supabase as any)
        .channel("inbox_threads_changes_" + Math.random().toString(36).slice(2))
        .on("postgres_changes", { event: "*", schema: "public", table: "inbox_threads" }, (payload: any) => {
          if (payload?.eventType === "DELETE" && payload?.old?.id) {
            if (inboxRowCache.delete(payload.old.id)) publish();
            return;
          }
          if (payload?.new?.id) pendingForce.add(payload.new.id);
          clearTimeout(debounce);
          debounce = setTimeout(() => { const ids = Array.from(pendingForce); pendingForce.clear(); loadInboxThreads("quick", ids); }, 250);
        })
        .subscribe();
    } catch (e: any) {
      console.warn("[Inbox] realtime subscribe failed — falling back to polling:", e?.message);
    }
    return () => { cancelled = true; clearInterval(interval); clearTimeout(debounce); if (channel) (supabase as any).removeChannel(channel); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Upserts one sms thread's full row to Supabase — called after any local
  // mutation (send, incoming poll, mark read) so other devices/sessions see it.
  //
  // ISSUE 3/7 — this used to blindly overwrite the server's `messages`
  // array with whatever this session's local `t.messages` happened to be.
  // At least THREE independent writers can touch the same thread row
  // (this page's own send/poll, an employee's OTW/Running Late text via
  // logOutboundSmsToInbox in lib/messaging.ts, and Campaigns' bulk sends) —
  // if two writes raced, whichever landed second silently discarded any
  // message the other had just added, since each write only knew about
  // its OWN local snapshot. A message that got wiped this way would look
  // exactly like "a sent message is missing" or, once the array shifts,
  // like the whole conversation's dir/order looks wrong. Re-reads the
  // server's current messages right before writing and merges by message
  // id (local copy wins on conflict, since it reflects the freshest
  // status like "sent" vs "sending") instead of blind-overwriting.
  const syncThreadToSupabase = async (t: any) => {
    if (t.channel !== "sms") return;
    try {
      const { data: serverRow } = await (supabase as any).from("inbox_threads").select("messages").eq("id", t.id).maybeSingle();
      const serverMessages: any[] = Array.isArray(serverRow?.messages) ? serverRow.messages : [];
      const byId = new Map<string, any>();
      serverMessages.forEach(m => { if (m?.id) byId.set(m.id, m); });
      (t.messages || []).forEach((m: any) => { if (m?.id) byId.set(m.id, m); }); // local wins on conflict
      const merged = dedupeMessages(Array.from(byId.values()).sort((a, b) => (a.ts || 0) - (b.ts || 0)));
      const r: any = await (supabase as any).from("inbox_threads").upsert({
        id: t.id, channel: "sms", contact_name: t.contactName, contact_phone: t.contactPhone,
        customer_id: t.customerId || null, unread: !!t.unread, messages: merged,
        last_message_at: merged[merged.length - 1]?.ts || Date.now(), updated_at: new Date().toISOString(),
      }, { onConflict: "id" });
      if (r?.error) console.warn("[Inbox] thread sync failed:", r.error.message);
    } catch (e: any) {
      console.warn("[Inbox] thread sync threw:", e?.message);
    }
  };

  // ISSUE 6 (round 3) — opening a conversation used "smooth" scroll for the
  // very first render of a freshly-mounted, un-scrolled messages panel,
  // which animated from the top all the way down — reads as an ugly
  // instant "jump" rather than loading already at the right spot. Jump to
  // the correct position immediately when switching threads; only animate
  // for a new message arriving while a thread is already open.
  useEffect(() => { msgEndRef.current?.scrollIntoView({ behavior: "auto" }); }, [active]);
  useEffect(() => { if (active) msgEndRef.current?.scrollIntoView({ behavior: "smooth" }); }, [activeThread?.messages.length]);

  // Poll for incoming Twilio messages every 15s
  useEffect(() => {
    if (!settings.twilioSid && !settings.googleBackendUrl) return;
    const poll = async () => {
      setPolling(true);
      try {
        // BLOCKER — this used to max() over EVERY thread regardless of
        // channel. If Gmail activity (a separate channel merged into the
        // same `threads` array below) was more recent than the last real
        // SMS, `since` got pinned to that later email timestamp — any SMS
        // that arrived in the gap between the true last-SMS time and that
        // email time would never satisfy Twilio's DateSent> filter on any
        // future poll, permanently disappearing instead of just being late.
        const lastTs = Math.max(0, ...threadsRef.current.filter(t => t.channel === "sms").flatMap(t => t.messages.map((m: any) => m.ts)));
        const incoming = await pollTwilioIncoming(settings, new Date(lastTs).toISOString());
        if (incoming.length > 0) {
          // ISSUE 2/4 (round 6) — ROOT CAUSE of double-showing messages AND
          // duplicate opt-in/opt-out toasts: this used to generate a fresh
          // uid() for every message every poll and only checked for a
          // content match (dir/body/ts) against the CURRENT thread — but
          // functions/api/twilio-sms-webhook.ts (when configured) already
          // records the same inbound message the instant Twilio receives
          // it, using Date.now() as its ts, while this poll used Twilio's
          // own DateSent as ITS ts — two different clocks for the same
          // physical message, so the content-match check could never
          // reliably catch it as a duplicate, and the STOP/START handling
          // below ran a second time for a message the webhook had already
          // processed. Both sides now key on Twilio's own MessageSid, so a
          // message already present ANYWHERE in the current threads is
          // skipped entirely here — before the STOP/START side effects run,
          // not just before the final append.
          const knownSids = new Set<string>(
            threadsRef.current.flatMap(t => t.messages.map((m: any) => m.sid).filter(Boolean))
          );
          const touchedIds = new Set<string>();
          const newMsgs: { threadId: string; m: any }[] = [];
          // ISSUE 2 (round 8) — ROOT CAUSE of the "N new messages" toast (and,
          // by extension, its accompanying opt-in/opt-out toast) firing
          // repeatedly with nothing actually new: this counted `incoming.length`
          // — Twilio's RAW fetch count for this poll — regardless of how many
          // of those messages the knownSids check below actually treated as
          // new. A poll that re-fetched 7 already-seen messages (e.g. because
          // `since` briefly regressed after a concurrent full-table refetch
          // reset threadsRef — see loadInboxThreads below) reported "7 new
          // messages" even though every single one was skipped. Track the
          // ACTUAL processed count instead.
          let newlyProcessedCount = 0;
          const toAppend: { t: any; m: any }[] = [];
          setThreads(prev => {
            let updated = [...prev];
            incoming.forEach(msg => {
              if (msg.sid && knownSids.has(msg.sid)) return; // already recorded (likely by the webhook) — skip entirely
              const phone = msg.from;
              const customer = customersRef.current.find(c => normalizePhoneDigits(c.phone) === normalizePhoneDigits(phone));
              const newMsg = { id: msg.sid || uid(), sid: msg.sid || null, dir: "in", body: msg.body, ts: msg.dateSent ? new Date(msg.dateSent).getTime() : Date.now() };

              // Handle STOP/UNSTOP opt-out keywords (Twilio compliance).
              // AUDIT FIX — this used to only toast; it never actually wrote
              // smsOptOut anywhere, so twilioSend's opt-out check (see
              // setOptedOutPhones in lib/messaging.ts) had nothing to block
              // on and a customer who replied STOP kept getting texted by
              // every automation/manual send in the app. This is a fallback
              // path only (fires while the owner's Inbox tab is open and
              // polling) — functions/api/twilio-sms-webhook.ts is the real,
              // always-on fix once configured as the Twilio Messaging
              // Service's inbound webhook URL.
              //
              // ISSUE 2 (round 8) — gated on notifiedSidsRef (localStorage-
              // backed, see above) rather than only on the knownSids check
              // above: knownSids is rebuilt from live thread state every poll
              // and can be briefly incomplete after a concurrent server
              // refetch, which previously let the SAME sid re-trigger this
              // toast on a later poll even though it had already fired once.
              const body = (msg.body || "").trim().toUpperCase();
              const alreadyNotified = !!(msg.sid && notifiedSidsRef.current.has(msg.sid));
              if (["STOP", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT"].includes(body)) {
                if (customer?.id && setCustomers) {
                  setCustomers((prev: Customer[]) => prev.map(c => c.id === customer.id
                    ? { ...c, smsOptOut: true, optOutDate: today(), smsOptIn: false } as Customer
                    : c));
                  // BUG FIX (audit 2026-11-17) — STOP was only marked on this
                  // screen; after a reload (or on another device) the customer
                  // was texted again. Save it to the customer record.
                  if (!alreadyNotified) {
                    (supabase as any).from("customers").update({ smsOptOut: true, optOutDate: today(), smsOptIn: false }).eq("id", customer.id).select("id")
                      .then((r: any) => {
                        if (r?.error) toast("⚠ Couldn't save the STOP for " + (customer.firstName || phone) + " — " + r.error.message + ". Turn off texts on their profile by hand.", "red");
                        else if (!r?.data || r.data.length === 0) toast("⚠ Couldn't save the STOP for " + (customer.firstName || phone) + " — the server rejected it. Turn off texts on their profile by hand.", "red");
                      })
                      .catch((e: any) => toast("⚠ Couldn't save the STOP for " + (customer.firstName || phone) + " — " + (e?.message || "unknown error"), "red"));
                  }
                  if (!alreadyNotified) toast("⛔ " + (customer.firstName || phone) + " replied STOP — unsubscribed");
                } else if (!alreadyNotified) {
                  toast("⛔ STOP received from unknown number " + phone + " — no matching customer to unsubscribe");
                }
                if (msg.sid) markSidNotified(msg.sid);
              } else if (["START", "UNSTOP", "YES"].includes(body)) {
                if (customer?.id && setCustomers) {
                  setCustomers((prev: Customer[]) => prev.map(c => c.id === customer.id
                    ? { ...c, smsOptOut: false, smsOptIn: true, smsOptInAt: new Date().toISOString() } as Customer
                    : c));
                  // BUG FIX (audit 2026-11-17) — same as STOP: save the re-subscribe.
                  if (!alreadyNotified) {
                    (supabase as any).from("customers").update({ smsOptOut: false, smsOptIn: true, smsOptInAt: new Date().toISOString() }).eq("id", customer.id).select("id")
                      .then((r: any) => { if (r?.error || !r?.data?.length) toast("Couldn't save that " + (customer.firstName || phone) + " re-subscribed — " + (r?.error?.message || "the server rejected it"), "red"); })
                      .catch((e: any) => toast("Couldn't save that " + (customer.firstName || phone) + " re-subscribed — " + (e?.message || "unknown error"), "red"));
                  }
                }
                if (!alreadyNotified) toast("✅ " + (customer?.firstName || phone) + " re-subscribed");
                if (msg.sid) markSidNotified(msg.sid);
              }

              const existingThread = updated.find(t => t.channel === "sms" && normalizePhoneDigits(t.contactPhone) === normalizePhoneDigits(phone));
              if (existingThread) {
                // Belt-and-suspenders against the stale-closure duplicate bug
                // above: never append a message that's identical (dir/body/ts)
                // to one already in the thread.
                const isDup = existingThread.messages.some((m: any) => m.dir === newMsg.dir && m.body === newMsg.body && m.ts === newMsg.ts);
                if (!isDup) {
                  updated = updated.map(t => t.id === existingThread.id ? { ...t, unread: true, messages: [...t.messages, newMsg] } : t);
                  touchedIds.add(existingThread.id);
                  newMsgs.push({ threadId: existingThread.id, m: newMsg });
                  newlyProcessedCount++;
                }
              } else {
                const newThreadId = uid();
                updated = [{ id: newThreadId, channel: "sms", contactName: customer ? customer.firstName + " " + customer.lastName : phone, contactPhone: phone, contactEmail: "", customerId: customer?.id || null, unread: true, messages: [newMsg] }, ...updated];
                touchedIds.add(newThreadId);
                newMsgs.push({ threadId: newThreadId, m: newMsg });
                newlyProcessedCount++;
              }
            });
            // BUG FIX (audit 2026-11-17) — only the LAST new text in each
            // conversation was saved, so when a customer sent two or three
            // texts in a row the others vanished after a reload. Save each one.
            newMsgs.forEach(({ threadId, m }) => {
              const t = updated.find(x => x.id === threadId);
              if (t && m && !appendedSidsRef.current.has(m.id)) { appendedSidsRef.current.add(m.id); toAppend.push({ t, m }); }
            });
            return updated;
          });
          // One at a time, in order, so the conversation keeps its order.
          setTimeout(() => { (async () => { for (const { t, m } of toAppend) await appendSmsMessage(t, m, true); })(); }, 0);
          if (newlyProcessedCount > 0) toast(newlyProcessedCount + " new message" + (newlyProcessedCount > 1 ? "s" : ""));
        }
      } catch { /* silent */ } finally { setPolling(false); }
    };
    poll();
    // ISSUE 7 (round 2) — widened 15s -> 30s. This hits Twilio's REST API
    // directly (real API usage, unlike the realtime-backed inbox_threads
    // poll above) and is now mostly a fallback: functions/api/
    // twilio-sms-webhook.ts persists inbound SMS straight to inbox_threads
    // the instant Twilio receives it (once configured as the Messaging
    // Service's inbound webhook — see that file's setup comment), which the
    // realtime subscription above already picks up instantly. This poll
    // only still matters for STOP/START detection on a deployment that
    // hasn't set up that webhook yet, or as a catch-up if it's briefly down.
    const h = setInterval(() => { if (shouldPollInbox()) poll(); }, 30000);
    return () => clearInterval(h);
  }, [settings.twilioSid, settings.googleBackendUrl]);

  // Load Gmail messages when Google is connected
  //
  // ROOT FIX (Inbox "keeps asking to reconnect Google") — this used to read
  // `gmailToken` directly (a raw access token, good for ~1hr) and treat a 401
  // from an ordinary, expected expiry EXACTLY like a real 403 permission
  // error: gate the token forever and show "reconnect required." Every other
  // Gmail-sending call site in this app (sendOwnerGmailOnly, Calendar sync)
  // goes through getFreshOwnerGoogleToken() first, which proactively
  // refreshes an expiring token using the stored refresh_token BEFORE it's
  // used — Inbox was the one place that skipped that step, so it hit an
  // expired token on essentially every session and asked the owner to fully
  // reconnect instead of silently refreshing like everywhere else. Now this
  // resolves a fresh token the same way, and persists any refresh back to
  // localStorage (setStoredGoogleToken) so gmailToken itself picks it up too.
  useEffect(() => {
    if (!gmailToken) {
      console.log("[GoogleConnect] Inbox — no gmail token available, skipping Gmail load");
      return;
    }
    // A new/different token (e.g. just reconnected) always gets a fresh
    // attempt, regardless of whether some OLDER token previously 403'd.
    if (gmailPermissionError && gmailToken === lastFailedGmailTokenRef.current) {
      console.log("[GoogleConnect] Inbox — skipping Gmail load, this token already failed with a permission error (reconnect required)");
      return;
    }
    if (gmailPermissionError && gmailToken !== lastFailedGmailTokenRef.current) {
      console.log("[GoogleConnect] Inbox — token changed since last failure, clearing permission-error gate and retrying");
      setGmailPermissionError(false);
      return; // the state flip above re-triggers this effect with a clean pass
    }
    let cancelled = false;
    setGmailLoading(true);
    (async () => {
      // Proactively refresh before using — mirrors sendOwnerGmailOnly/
      // getFreshOwnerGoogleToken's own pattern instead of waiting to hit a
      // 401 first.
      const freshToken = await getFreshOwnerGoogleToken(settings as any, (token, expiresAt) => {
        setStoredGoogleToken(token, expiresAt);
        // storedGoogle (React state) only otherwise refreshes on window
        // focus — without this, a refresh that happens mid-session leaves
        // `gmailToken` (and markRead's use of it below) pointing at the old,
        // now-replaced token until the tab loses and regains focus.
        setStoredGoogle(getStoredGoogleConnection());
      }) || gmailToken;
      if (cancelled) return;
      console.log("[GoogleConnect] Inbox — loading Gmail messages, token source:", freshToken === gmailToken ? (storedGoogle?.token ? "localStorage" : "settings (legacy)") : "proactively refreshed");
      return fetchGmailMessages(freshToken).then(msgs => ({ msgs, usedToken: freshToken }));
    })()
      .then((result) => {
        if (cancelled || !result) return;
        const { msgs } = result;
        // ISSUE 7 — this used to make ONE "thread" per individual Gmail
        // MESSAGE (id: "gmail-" + m.id), so a back-and-forth conversation
        // with several inbox messages from the same person showed up as
        // that many separate, disconnected conversations in the sidebar
        // instead of one thread — exactly "messages from the same
        // conversation appearing as separate incoming messages." Gmail's
        // API already tells us the real grouping via each message's
        // threadId; group by that instead.
        const byThread = new Map<string, typeof msgs>();
        msgs.forEach(m => { const arr = byThread.get(m.threadId) || []; arr.push(m); byThread.set(m.threadId, arr); });
        const gThreads = Array.from(byThread.entries()).map(([threadId, msgsInThread]) => {
          const sorted = [...msgsInThread].sort((a, b) => (new Date(a.date).getTime() || 0) - (new Date(b.date).getTime() || 0));
          const latest = sorted[sorted.length - 1];
          const nameMatch = latest.from.match(/^(.+?)\s*<(.+?)>$/);
          const contactName = nameMatch ? nameMatch[1].replace(/"/g, "").trim() : latest.from;
          const contactEmail = nameMatch ? nameMatch[2] : latest.from;
          return {
            id: "gmail-" + threadId,
            gmailThreadId: threadId,
            unreadGmailMessageIds: sorted.filter(m => !m.read).map(m => m.id),
            channel: "email" as const,
            contactName,
            contactEmail,
            contactPhone: "",
            customerId: null,
            unread: sorted.some(m => !m.read),
            messages: sorted.map(m => ({
              id: m.id,
              dir: "in",
              body: m.snippet,
              subject: m.subject,
              ts: new Date(m.date).getTime() || Date.now(),
            })),
          };
        });
        setGmailThreads(gThreads);
      })
      .catch((e: any) => {
        if (cancelled) return;
        // Reaching here now means a PROACTIVELY REFRESHED token (or a
        // refresh attempt that itself failed) still got a 401/403 — a real
        // permission/reconnect problem, not routine hourly expiry, which the
        // refresh step above already handles silently.
        if (e?.status === 403 || e?.status === 401) {
          console.error("[GoogleConnect] Inbox — Gmail " + e.status + " — disabling further Gmail calls for this token. Reconnect Google in Settings → Integrations.");
          lastFailedGmailTokenRef.current = gmailToken;
          setGmailPermissionError(true);
        } else {
          console.warn("[GoogleConnect] Inbox — Gmail load failed:", e?.message);
        }
      })
      .finally(() => { if (!cancelled) setGmailLoading(false); });
    return () => { cancelled = true; };
  }, [gmailToken, gmailPermissionError]);

  const markRead = id => {
    if (id.startsWith("gmail-")) {
      const gThread = gmailThreads.find(t => t.id === id);
      // Skip the API call entirely if there's nothing unread (repeat clicks
      // into an already-read thread used to keep re-firing markGmailRead
      // for no reason) or if Gmail has already told us this session lacks
      // permission for it.
      if (gThread?.unread && gmailToken && !gmailPermissionError) {
        const idsToMark: string[] = gThread.unreadGmailMessageIds?.length ? gThread.unreadGmailMessageIds : (gThread.gmailMessageId ? [gThread.gmailMessageId] : []);
        Promise.all(idsToMark.map((mid: string) => markGmailRead(gmailToken, mid))).catch((e: any) => {
          if (e?.status === 403 || e?.status === 401) {
            console.error("[GoogleConnect] Inbox — markGmailRead " + e.status + " — disabling further Gmail calls for this token. Reconnect Google in Settings → Integrations.");
            lastFailedGmailTokenRef.current = gmailToken;
            setGmailPermissionError(true);
          } else {
            console.warn("[GoogleConnect] Inbox — markGmailRead failed:", e?.message);
          }
        });
      }
      setGmailThreads(prev => prev.map(t => t.id === id ? { ...t, unread: false, unreadGmailMessageIds: [] } : t));
    } else {
      // Only the unread flag — this used to re-save the whole conversation,
      // which could overwrite messages that had just arrived.
      const t: any = threads.find(x => x.id === id || (x as any).aliasIds?.includes(id));
      if (!t || !t.unread) return;
      setThreads(prev => prev.map(x => x === t || x.id === t.id ? { ...x, unread: false } : x));
      if (t.channel === "sms") {
        const ids = t.aliasIds?.length ? t.aliasIds : [t.id];
        // AUDIT FIX (2026-12-21) — a save that changed no row went unnoticed
        // and the conversation came back unread after a reload.
        (supabase as any).from("inbox_threads").update({ unread: false }).in("id", ids).select("id")
          .then((r: any) => {
            if (r?.error) console.warn("[Inbox] mark read failed:", r.error.message);
            else if (!Array.isArray(r?.data) || r.data.length === 0) console.warn("[Inbox] mark read changed no rows for", ids.join(","));
          });
      }
    }
  };

  const appendedRef = useRef<Promise<any> | null>(null);
  const send = async () => {
    if (!input.trim() || !activeThread || sending) return;
    const msgText = input.trim();
    const outMsg = { id: uid(), dir: "out", body: msgText, ts: Date.now(), status: "sending" };
    const isGmail = !!(activeThread as any).gmailMessageId;
    // Optimistic add
    if (isGmail) {
      setGmailThreads(prev => prev.map(t => t.id === active ? { ...t, messages: [...t.messages, outMsg] } : t));
    } else {
      setThreads(prev => prev.map(t => t.id === active || (t as any).aliasIds?.includes(active) ? { ...t, messages: [...t.messages, outMsg] } : t));
      // ISSUE 1 (round 8) — sync this message to Supabase RIGHT NOW, not only
      // after twilioSend resolves. Previously the message sat in local-only
      // state for the whole duration of the outbound API call; if a realtime
      // refresh (any inbox_threads change, any conversation) landed during
      // that window, the old wholesale-replace in loadInboxThreads (fixed
      // above) could wipe it before it was ever written — after which
      // finishing the send couldn't re-attach "sent" status either, since the
      // message was gone from local state to match against. Persisting it
      // immediately, with dir "out" already set, closes that window: even if
      // a concurrent refetch runs a moment later, the merge fix above will
      // already find this message on the server and keep it correctly.
      appendedRef.current = appendSmsMessage(activeThread, outMsg);
    }
    setInput("");
    setSending(true);
    const updateMsg = (status: string, extra: any = {}) => {
      if (isGmail) {
        setGmailThreads(prev => prev.map(t => t.id === active ? { ...t, messages: t.messages.map(m => m.id === outMsg.id ? { ...m, status, ...extra } : m) } : t));
      } else {
        setThreads(prev => prev.map(t => (t.messages || []).some((m: any) => m.id === outMsg.id) ? { ...t, messages: t.messages.map(m => m.id === outMsg.id ? { ...m, status, ...extra } : m) } : t));
        Promise.resolve(appendedRef.current).finally(() => setMessageStatus(outMsg.id, status, extra?.error));
      }
    };
    try {
      if (activeThread.channel === "sms") {
        if (!activeThread.contactPhone) throw new Error("No phone number for this contact");
        await twilioSend(settings, activeThread.contactPhone, msgText);
        updateMsg("sent");
        toast("SMS sent ✓");
      } else {
        if (!activeThread.contactEmail) throw new Error("No email for this contact");
        const lastSubject = activeThread.messages.find(m => m.subject)?.subject || "";
        if (isGmail && gmailToken) {
          const gmailFromEmail = storedGoogle?.email || (settings as any)?.googleEmail || "";
          await sendGmailMessage(gmailToken, activeThread.contactEmail, "Re: " + lastSubject, msgText, gmailFromEmail);
        } else {
          await sendEmail(settings, { to: activeThread.contactEmail, subject: "Re: " + lastSubject, body: msgText });
        }
        updateMsg("sent");
        toast("Email sent ✓");
      }
    } catch (err) {
      updateMsg("failed", { error: err.message });
      toast("Send failed: " + err.message, "error");
    } finally { setSending(false); }
  };

  // A double tap on Send texted the customer twice.
  const startingNewRef = useRef(false);
  const startNew = async () => {
    if (startingNewRef.current) return;
    startingNewRef.current = true;
    try { await startNewInner(); } finally { startingNewRef.current = false; }
  };
  const startNewInner = async () => {
    if (!newDraft.to.trim() || !newDraft.body.trim()) return;
    // Was `c.phone?.includes(newDraft.phone)` — an empty phone (email
    // message) matched the first customer with any phone number.
    const draftDigits = normalizePhoneDigits(newDraft.phone);
    const customer = customers.find(c => (draftDigits && normalizePhoneDigits(c.phone) === draftDigits) || (newDraft.email && (c.email || "").toLowerCase() === newDraft.email.trim().toLowerCase()))
      || customers.find(c => customerDisplayName(c).toLowerCase() === newDraft.to.trim().toLowerCase());
    if (newDraft.channel === "sms" && !newDraft.phone) { toast("Enter a phone number", "error"); return; }
    if (newDraft.channel === "email" && !newDraft.email) { toast("Enter an email", "error"); return; }
    const outMsg = { id: uid(), dir: "out", body: newDraft.body, ts: Date.now(), status: "sending", subject: newDraft.subject };
    // ISSUE 7 — this always created a brand-new thread, even when one
    // already existed for the same phone/email — "New Message" to someone
    // you already had a conversation with silently forked it into a second,
    // disconnected thread instead of continuing the real one.
    let existing = newDraft.channel === "sms"
      ? threads.find(t => t.channel === "sms" && t.contactPhone && newDraft.phone && normalizePhoneDigits(t.contactPhone) === normalizePhoneDigits(newDraft.phone))
      : threads.find(t => t.channel === "email" && t.contactEmail && newDraft.email && t.contactEmail.toLowerCase() === newDraft.email.toLowerCase());
    // ISSUE 1 (round 8) — the local `threads` state above only knows about
    // conversations already loaded into this session. If Twilio's inbound
    // webhook (functions/api/twilio-sms-webhook.ts) already created a server
    // row for this exact phone number — e.g. this contact texted the opt-in
    // keyword moments ago and this session's periodic/realtime refresh
    // hasn't caught up yet — composing "New Message" here used to mint a
    // SECOND, disconnected thread row for the same phone number instead of
    // reusing that one. That leaves the conversation split across two rows:
    // one holding only the webhook's inbound message, one holding only this
    // outbound reply — from inside the "wrong" half it looks exactly like
    // "my sent message never shows up with their replies." Check the server
    // directly by phone before deciding to create a new row.
    if (!existing && newDraft.channel === "sms" && newDraft.phone) {
      try {
        const digits = normalizePhoneDigits(newDraft.phone);
        // Look up just this number (contact_phone_digits, migration 0090)
        // instead of downloading every conversation — that read also
        // stopped at 1,000 rows, so the match could be missed.
        let rows: any[] = [];
        if (digits) {
          const byDigits = await (supabase as any).from("inbox_threads").select("*").eq("channel", "sms").eq("contact_phone_digits", digits).limit(5);
          if (!byDigits.error) rows = byDigits.data || [];
          else {
            const cached = Array.from(inboxRowCache.values()).find((t: any) => normalizePhoneDigits(t.contactPhone) === digits);
            if (cached) rows = [{ id: cached.id }];
          }
          if (rows.length && !rows[0].messages) {
            const one = await (supabase as any).from("inbox_threads").select("*").eq("id", rows[0].id).maybeSingle();
            rows = one?.data ? [one.data] : [];
          }
        }
        const serverMatch = rows.find((r: any) => normalizePhoneDigits(r.contact_phone) === digits) || null;
        if (serverMatch) existing = normalizeInboxThread(serverMatch);
      } catch (e: any) {
        console.warn("[Inbox] startNew server thread lookup failed, creating new thread:", e?.message);
      }
    }
    const threadId = existing?.id || uid();
    let composedThread: any;
    if (existing) {
      const alreadyLocal = threads.some(t => t.id === existing.id);
      composedThread = { ...existing, messages: [...existing.messages, outMsg] };
      if (alreadyLocal) {
        setThreads(prev => prev.map(t => t.id === threadId ? composedThread : t));
      } else {
        // Found server-side but this session's local `threads` doesn't have
        // it yet — hydrate it in now instead of waiting for the next poll.
        setThreads(prev => [composedThread, ...prev]);
      }
    } else {
      composedThread = { id: threadId, channel: newDraft.channel, contactName: newDraft.to, contactPhone: newDraft.phone, contactEmail: newDraft.email, customerId: customer?.id || null, unread: false, messages: [outMsg] };
      setThreads(prev => [composedThread, ...prev]);
    }
    const appended = newDraft.channel === "sms" ? appendSmsMessage(composedThread, outMsg) : Promise.resolve(null);
    appended.then(serverId => {
      if (serverId && serverId !== threadId) {
        setThreads(prev => prev.map(t => t.id === threadId ? { ...t, id: serverId, aliasIds: Array.from(new Set([serverId, threadId, ...((t as any).aliasIds || [])])) } : t));
        setActive(a => a === threadId ? serverId : a);
      }
    });
    setActive(threadId);
    setNewModal(false);
    const finalize = (status: "sent" | "failed", extra: any = {}) => {
      setThreads(prev => prev.map(t => (t.messages || []).some((m: any) => m.id === outMsg.id) ? { ...t, messages: t.messages.map(m => m.id === outMsg.id ? { ...m, status, ...extra } : m) } : t));
      if (newDraft.channel === "sms") appended.finally(() => setMessageStatus(outMsg.id, status, extra?.error));
    };
    try {
      if (newDraft.channel === "sms") {
        await twilioSend(settings, newDraft.phone, newDraft.body);
      } else {
        await sendEmail(settings, { to: newDraft.email, subject: newDraft.subject, body: newDraft.body });
      }
      finalize("sent");
      toast(existing ? "Sent ✓ (added to existing conversation)" : "Sent ✓");
    } catch (err) {
      finalize("failed", { error: err.message });
      toast("Send failed: " + err.message + (err.message.includes("Twilio not configured") ? " — add Twilio credentials in Settings" : ""), "error");
    }
    setNewDraft({ channel: "sms", to: "", phone: "", email: "", subject: "", body: "" });
  };

  const allThreads = [...threads, ...gmailThreads];
  // ISSUE 4 — no way to view just Email or just SMS, only a combined list
  // with no way to tell them apart besides a small colored dot.
  // ISSUE 12 (round 11) — this reset to "all" on every reload/navigation
  // away and back, even though the owner had deliberately switched to just
  // SMS or just Email. Persisted the same way as the other Inbox view
  // preferences (hiddenThreadIds, nicknameOverrides) below.
  const [channelView, setChannelView] = usePersistent<"all" | "sms" | "email">("smocks.inboxChannelView", "all");
  // ISSUE 6 — no sort or unread-only filter existed at all, just substring
  // search.
  const [sortBy, setSortBy] = useState<"recent" | "sender" | "unread">("recent");
  const [unreadOnly, setUnreadOnly] = useState(false);
  // ISSUE 7 (round 3) — date-range filter, on top of the existing sort/unread controls.
  const [dateRange, setDateRange] = useState<"all" | "today" | "week" | "month">("all");
  // ISSUE 4 (round 3) — the three-dot menu did nothing; hide is a local-only
  // preference (doesn't touch other devices' view of the same server data),
  // delete removes the row from Supabase for sms threads (gmail/local-only
  // threads have no server row to delete).
  const [hiddenThreadIds, setHiddenThreadIds] = usePersistent<string[]>("smocks.inboxHiddenThreadIds", []);
  const [showHidden, setShowHidden] = useState(false);
  const [menuOpenId, setMenuOpenId] = useState<string | null>(null);
  // ISSUE 3 (round 6) — nickname/rename. "sms" threads are backed by a real
  // inbox_threads row with its own contact_name column, so renaming one
  // updates that column directly (synced cross-device, same as any other
  // field on the row). Gmail/local threads have no server row to update —
  // for those the override lives in localStorage only, applied at display
  // time via displayName() below.
  const [nicknameOverrides, setNicknameOverrides] = usePersistent<Record<string, string>>("smocks.inboxNicknames", {});
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const displayName = (t: any) => nicknameOverrides[t.id] || t.contactName;
  const startRename = (t: any) => {
    setRenamingId(t.id);
    setRenameDraft(displayName(t));
    setMenuOpenId(null);
  };
  const saveRename = async (t: any) => {
    const name = renameDraft.trim();
    setRenamingId(null);
    if (!name || name === displayName(t)) return;
    if (t.channel === "sms") {
      setThreads((prev: any[]) => prev.map(x => x.id === t.id ? { ...x, contactName: name } : x));
      // Also keep it as this device's nickname, so a refresh that brings
      // back the old name (server didn't take the change) can't undo it here.
      setNicknameOverrides((prev: Record<string, string>) => ({ ...prev, [t.id]: name }));
      try {
        const r: any = await (supabase as any).from("inbox_threads").update({ contact_name: name }).eq("id", t.id).select("id");
        if (r?.error) toast("Renamed locally, but failed to sync — " + r.error.message, "red");
        else if (!r?.data?.length) toast("Renamed on this device, but the server didn't save it", "red");
      } catch (e: any) {
        toast("Renamed locally, but failed to sync — " + (e?.message || "unknown error"), "error");
      }
    } else {
      setNicknameOverrides((prev: Record<string, string>) => ({ ...prev, [t.id]: name }));
    }
    toast("Renamed to " + name + " ✓");
  };
  const hideThread = (id: string) => {
    setHiddenThreadIds((prev: string[]) => prev.includes(id) ? prev : [...prev, id]);
    setMenuOpenId(null);
    toast("Conversation hidden");
  };
  const unhideThread = (id: string) => {
    setHiddenThreadIds((prev: string[]) => prev.filter(x => x !== id));
  };
  const deleteThread = async (t: any) => {
    setMenuOpenId(null);
    if (t.channel === "sms") {
      try {
        const r: any = await (supabase as any).from("inbox_threads").delete().eq("id", t.id).select("id");
        if (r?.error) { toast("Delete failed: " + r.error.message, "error"); return; }
        if (!Array.isArray(r?.data) || r.data.length === 0) { toast("Delete failed: the server didn't remove this conversation", "error"); return; }
      } catch (e: any) {
        toast("Delete failed: " + (e?.message || "unknown error"), "error");
        return;
      }
      setThreads((prev: any[]) => prev.filter(x => x.id !== t.id));
    } else {
      setGmailThreads(prev => prev.filter(x => x.id !== t.id));
    }
    if (active === t.id) setActive(null);
    toast("Conversation deleted");
  };
  // ISSUE 3 (round 9) — copy a single message's text to the clipboard. Bubble
  // text also has `select-text` (see render below) so manual drag-select +
  // Ctrl/Cmd-C works too; this is just a one-click shortcut for it.
  const copyMessage = async (body: string) => {
    try {
      await navigator.clipboard.writeText(body || "");
      toast("Copied ✓");
    } catch {
      toast("Couldn't copy automatically — select the text and copy manually", "error");
    }
  };
  // ISSUE 3 (round 9) — per-message delete. This removes the message from
  // the CRM's own record (inbox_threads / this session's Gmail view), not
  // from Twilio's or Gmail's own server-side history — Twilio does expose a
  // DELETE-message endpoint, but calling it would permanently erase the
  // carrier-side delivery record too (no undo, and it'd need a new backend
  // proxy + the account's Twilio credentials round-tripped again), which is
  // more than "let the owner clean up an accidental send" calls for. This is
  // the same fallback the owner already has for whole conversations
  // (deleteThread above) — hide/remove it from the CRM view.
  //
  // Deliberately does NOT reuse syncThreadToSupabase — that helper is
  // union/merge-based by design (never drops a message either side already
  // has, so concurrent writers can't stomp each other — see its own
  // comments), which would silently un-delete this message on the very next
  // sync. Deletion needs an explicit overwrite of the server's message list.
  const deleteMessage = async (t: any, messageId: string) => {
    const isGmailThread = !!(t as any).gmailMessageId || (t.id || "").startsWith("gmail-");
    if (isGmailThread) {
      // No Gmail delete/trash scope wired up here — remove from this CRM
      // view only; the real email is untouched in the owner's mailbox.
      setGmailThreads(prev => prev.map(x => x.id === t.id ? { ...x, messages: x.messages.filter((m: any) => m.id !== messageId) } : x));
      toast("Removed from CRM view (source email is unaffected)");
      return;
    }
    setThreads((prev: any[]) => prev.map(x => x.id === t.id ? { ...x, messages: x.messages.filter((m: any) => m.id !== messageId) } : x));
    if (t.channel !== "sms") { toast("Message deleted"); return; }
    try {
      const { data: serverRow } = await (supabase as any).from("inbox_threads").select("messages").eq("id", t.id).maybeSingle();
      const serverMessages: any[] = Array.isArray(serverRow?.messages) ? serverRow.messages : [];
      const filtered = serverMessages.filter((m: any) => m.id !== messageId);
      const r: any = await (supabase as any).from("inbox_threads").update({ messages: filtered, updated_at: new Date().toISOString() }).eq("id", t.id).select("id");
      if (r?.error) { toast("Deleted locally, but failed to sync — " + r.error.message, "error"); return; }
      // AUDIT FIX (2026-12-21) — 0 rows changed meant the message came back.
      if (!Array.isArray(r?.data) || r.data.length === 0) { toast("Deleted here, but the server didn't save it — it may come back after a reload.", "error"); return; }
      toast("Message deleted");
    } catch (e: any) {
      toast("Deleted locally, but failed to sync — " + (e?.message || "unknown error"), "error");
    }
  };
  // ISSUE 5 (round 3) — convert a conversation's contact into a real customer
  // lead, same insert shape LeadFormPage.tsx uses (customers table, pipelineStage "lead").
  const convertToLead = async (t: any) => {
    setMenuOpenId(null);
    if (!setCustomers) { toast("Can't create customers from this view", "error"); return; }
    const existing = findCustomer(t);
    const name = nicknameOverrides[t.id] || t.contactName;
    if (existing) { toast((name || "This contact") + " is already a customer"); return; }
    const nameParts = (name || "").trim().split(/\s+/);
    const newCustomer: any = {
      id: uid(),
      firstName: nameParts[0] || name || "Unknown",
      lastName: nameParts.slice(1).join(" ") || "",
      phone: t.contactPhone || "",
      email: t.contactEmail || "",
      pipelineStage: "lead",
      createdAt: new Date().toISOString(),
      // BUG FIX — missing owner_id violated the owner_id-scoped RLS policy
      // added by the multi-tenant migration, silently rejecting every
      // "convert to lead" insert from the Inbox.
      owner_id: ownerId,
    };
    try {
      const r: any = await (supabase as any).from("customers").insert(newCustomer);
      if (r?.error) { toast("Failed to create lead: " + r.error.message, "error"); return; }
    } catch (e: any) {
      toast("Failed to create lead: " + (e?.message || "unknown error"), "error");
      return;
    }
    setCustomers((prev: Customer[]) => [newCustomer, ...prev]);
    toast("✅ Lead created for " + (t.contactName || "contact"));
  };
  // FEATURE — "convert to work order" button for an incoming email/text —
  // same idea as convertToLead above, but reads the thread's own message
  // text with an AI model (text-only extraction, so any configured provider
  // works, unlike WorkOrdersPage.tsx's photo-scan flow which needs Claude
  // specifically for vision) and creates a real commercial work-order Job
  // (migration 0094 fields) instead of a customer lead.
  const [convertingWorkOrderId, setConvertingWorkOrderId] = useState<string | null>(null);
  const convertToWorkOrder = async (t: any) => {
    setMenuOpenId(null);
    if (!setJobs) { toast("Can't create jobs from this view", "error"); return; }
    if (convertingWorkOrderId) return;
    const priority: string[] = (settings as any)?.modelPriority || ["claude", "openai", "gemini", "groq", "mistral"];
    const modelKeys = (settings as any)?.modelKeys || {};
    const modelId = priority.find((mid: string) => { const m = (MODELS as any)[mid]; return m && (!m.needsKey || !!modelKeys[mid]); });
    if (!modelId) { toast("Add an AI model key in Settings → AI Models first.", "red"); return; }
    setConvertingWorkOrderId(t.id);
    try {
      const text = (t.messages || []).map((m: any) => m.body).filter(Boolean).join("\n---\n").slice(0, 6000);
      if (!text.trim()) { toast("This conversation has no message text to read.", "red"); return; }
      const res = await callModel({
        modelId,
        systemPrompt: "You read a commercial-client email/text conversation for a pressure-washing/commercial-services business and extract a work order. Reply with ONLY compact JSON, no prose, no markdown fences: {\"workOrderNumber\":string,\"workOrderClient\":string,\"address\":string,\"requestedDate\":string (YYYY-MM-DD if a real date is stated, else empty),\"requiresManagerSignoff\":boolean,\"notes\":string,\"photoRequirements\":[{\"label\":string,\"kind\":\"photo\"|\"video\",\"minCount\":number,\"instructions\":string}]}. Never invent a work order number, date, or requirement that isn't actually stated in the text — leave those fields empty/omit them rather than guessing.",
        messages: [{ role: "user", content: `Conversation:\n${text}` }],
        maxTokens: 1200,
      });
      const raw = (res?.text || "").trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
      let parsed: any;
      try { parsed = JSON.parse(raw); } catch { throw new Error("Couldn't read a valid response from the model — try Convert to Work Order again, or create it manually in Work Orders."); }
      let existing = findCustomer(t);
      let customerId = existing?.id;
      if (!customerId) {
        const name = nicknameOverrides[t.id] || t.contactName || "Unknown";
        const nameParts = (name || "").trim().split(/\s+/);
        const newCustomer: any = { id: uid(), firstName: nameParts[0] || name, lastName: nameParts.slice(1).join(" ") || "", phone: t.contactPhone || "", email: t.contactEmail || "", createdAt: new Date().toISOString(), owner_id: ownerId };
        const { data, error } = await (supabase as any).from("customers").insert(newCustomer).select().single();
        if (error || !data) throw new Error(error?.message || "Couldn't create a customer for this contact");
        customerId = data.id;
        setCustomers?.((prev: Customer[]) => [data, ...prev]);
      }
      const photoRequirements = Array.isArray(parsed.photoRequirements)
        ? parsed.photoRequirements.map((r: any) => ({ id: uid(), label: String(r.label || ""), kind: r.kind === "video" ? "video" : "photo", minCount: Math.max(1, Number(r.minCount) || 1), instructions: String(r.instructions || "") })).filter((r: any) => r.label)
        : [];
      const newJob: any = {
        id: uid(), customerId,
        address: String(parsed.address || ""), amount: 0, status: "scheduled",
        scheduledDate: /^\d{4}-\d{2}-\d{2}$/.test(parsed.requestedDate) ? parsed.requestedDate : today(),
        scheduledTime: "", priority: "normal", jobType: "commercial", notes: String(parsed.notes || ""),
        crew: [], checklist: [], photos: [], commLog: [], chemicalsUsed: [], equipment: [], tags: [],
        loggedHours: 0, createdAt: today(), owner_id: ownerId,
        isWorkOrder: true, workOrderNumber: String(parsed.workOrderNumber || ""), workOrderClient: String(parsed.workOrderClient || ""),
        requiresManagerSignoff: !!parsed.requiresManagerSignoff, photoRequirements,
      };
      const { data: saved, error: saveErr } = await (supabase as any).from("jobs").insert(newJob).select().single();
      if (saveErr || !saved) throw new Error(saveErr?.message || "Couldn't save the job");
      setJobs((prev: any[]) => [...prev, saved]);
      toast("✅ Work order created — review it in Work Orders", "green");
      onNav?.("workorders");
    } catch (e: any) {
      toast("Couldn't create work order — " + (e?.message || "unknown error"), "red");
    } finally {
      setConvertingWorkOrderId(null);
    }
  };
  // ISSUE 5 — a thread only ever showed contactName; the matching customer
  // record's tags (set up in CustomersPage — see its folder/tag system)
  // never surfaced here, so there was no way to tell at a glance who's a
  // VIP/problem customer/etc. straight from the inbox. Threads created by
  // the incoming-SMS poll set customerId when a phone match is found;
  // gmail threads never do (no customer FK on a raw email), so also try a
  // live email match as a fallback.
  // FEATURE — tap the photo or name in a conversation to open that
  // customer's file right here (pop-up), with a working Edit.
  const [profileCustomerId, setProfileCustomerId] = useState<string | null>(null);
  const [editingCustomer, setEditingCustomer] = useState<any>(null);
  const profileCustomer = profileCustomerId ? customers.find((c: any) => c.id === profileCustomerId) || null : null;
  const openProfile = (t: any) => {
    const c = findCustomer(t);
    if (c) setProfileCustomerId(c.id);
    else toast("This number isn't a customer yet — use Convert to Lead to add them", "yellow");
  };
  const saveEditedCustomer = (d: any) => {
    const record = { ...(customers.find((c: any) => c.id === d.id) || {}), ...d };
    setCustomers((prev: any[]) => prev.map((c: any) => c.id === record.id ? record : c));
    setEditingCustomer(null);
    saveCustomersTolerant([record])
      .then(r => { if (r.failed) toast("Saved here, but failed to sync — " + r.error, "red"); else toast("Customer saved ✓", "green"); })
      .catch((e: any) => toast("Saved here, but failed to sync — " + (e?.message || "unknown error"), "red"));
  };
  // SPEED — this ran a scan of every customer for every conversation row
  // on every render (each keystroke in the message box): ~1,300 customers x
  // ~1,000 conversations. Lookup tables built once per customer-list change.
  const customerIndex = React.useMemo(() => {
    const byId = new Map<string, any>(), byEmail = new Map<string, any>(), byPhone = new Map<string, any>();
    for (const c of customers as any[]) {
      if (!c) continue;
      if (c.id) byId.set(c.id, c);
      const em = String(c.email || "").trim().toLowerCase();
      if (em && !byEmail.has(em)) byEmail.set(em, c);
      const ph = normalizePhoneDigits(c.phone);
      if (ph && !byPhone.has(ph)) byPhone.set(ph, c);
    }
    return { byId, byEmail, byPhone };
  }, [customers]);
  const findCustomer = (t: any) => {
    if (!t) return null;
    // AUDIT FIX (2026-12-21) — after a customer merge the conversation's
    // customer id points at the merged-away record; fall back to email/phone.
    if (t.customerId && customerIndex.byId.get(t.customerId)) return customerIndex.byId.get(t.customerId);
    if (t.contactEmail && customerIndex.byEmail.get(String(t.contactEmail).trim().toLowerCase())) return customerIndex.byEmail.get(String(t.contactEmail).trim().toLowerCase());
    if (t.contactEmail && !t.contactPhone) return customerIndex.byEmail.get(String(t.contactEmail).trim().toLowerCase());
    if (t.contactPhone) return customerIndex.byPhone.get(normalizePhoneDigits(t.contactPhone));
    return null;
  };
  const dateRangeCutoff = (() => {
    if (dateRange === "all") return 0;
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    if (dateRange === "today") return d.getTime();
    if (dateRange === "week") return d.getTime() - 6 * 86400000;
    return d.getTime() - 29 * 86400000; // month
  })();
  // Search also finds a conversation by phone number (any format) and by
  // the linked customer's name (same rule as every customer search), not
  // only by the conversation's saved label. Sorting/previews use the newest
  // message by time, not whichever was appended last.
  const filteredThreads = React.useMemo(() => {
    const q = search.trim();
    const qLower = q.toLowerCase();
    const qDigits = /[a-z]/i.test(q) ? "" : q.replace(/\D/g, "");
    const lastTs = new Map<any, number>();
    for (const t of allThreads) lastTs.set(t, inboxMsgTs(inboxLastMsg(t)));
    return allThreads
      .filter(t => showHidden ? hiddenThreadIds.includes(t.id) : !hiddenThreadIds.includes(t.id))
      .filter(t => channelView === "all" || t.channel === channelView)
      .filter(t => !unreadOnly || t.unread || t.id === active || (t as any).aliasIds?.includes(active))
      .filter(t => dateRange === "all" || (lastTs.get(t) || 0) >= dateRangeCutoff)
      .filter(t => {
        if (!q) return true;
        if (textMatchesSearch(displayName(t) + " " + (t.contactEmail || ""), q)) return true;
        if (qDigits.length >= 3 && normalizePhoneDigits(t.contactPhone).includes(normalizePhoneDigits(qDigits))) return true;
        const cust = findCustomer(t);
        if (cust && customerMatchesSearch(cust, q)) return true;
        return (t.messages || []).some((m: any) => String(m.body || "").toLowerCase().includes(qLower));
      })
      .sort((a, b) => {
        if (sortBy === "sender") return (displayName(a) || "").localeCompare(displayName(b) || "");
        if (sortBy === "unread") return ((b.unread ? 1 : 0) - (a.unread ? 1 : 0)) || ((lastTs.get(b) || 0) - (lastTs.get(a) || 0));
        return (lastTs.get(b) || 0) - (lastTs.get(a) || 0);
      });
  }, [threads, gmailThreads, showHidden, hiddenThreadIds, channelView, unreadOnly, active, dateRange, dateRangeCutoff, search, sortBy, nicknameOverrides, customerIndex]); // eslint-disable-line react-hooks/exhaustive-deps
  // SPEED — draw the list a page at a time (it drew every conversation).
  const THREAD_LIST_PAGE = 60;
  const [threadListLimit, setThreadListLimit] = useState(THREAD_LIST_PAGE);
  useEffect(() => { setThreadListLimit(THREAD_LIST_PAGE); }, [search, channelView, unreadOnly, dateRange, showHidden, sortBy]);
  const activeIndex = active ? filteredThreads.findIndex(t => t.id === active || (t as any).aliasIds?.includes(active)) : -1;
  const shownThreads = filteredThreads.slice(0, Math.max(threadListLimit, activeIndex + 1));
  const twilioReady = !!(settings.twilioSid && settings.twilioToken && settings.twilioFrom);
  const emailReady = !!gmailToken;
  const relTime = ts => { const s = Math.floor((Date.now() - ts) / 1000); if (s < 60) return "now"; if (s < 3600) return Math.floor(s/60)+"m"; if (s < 86400) return Math.floor(s/3600)+"h"; return Math.floor(s/86400)+"d"; };

  return (
    // FIX (mobile) — was a fixed `height: calc(100vh - 57px)` guess plus a
    // negative-margin bleed against the old padded page wrapper. App.tsx now
    // gives the Inbox page the same no-padding flex-column treatment as
    // Alfred (see the FIX 19 comment there), so this just needs to fill that
    // real flex-1 space — no vh math, no bleed margins to fight it.
    <div className="flex flex-1 min-h-0 bg-black overflow-hidden rounded-xl border border-red-900/30">
      {/* Thread list */}
      <div className="w-full md:w-80 border-r border-red-900/30 flex flex-col min-h-0 flex-shrink-0" style={{ display: activeThread && window.innerWidth < 768 ? "none" : "flex" }}>
        <div className="p-3 border-b border-red-900/30 space-y-2">
          <div className="flex items-center justify-between">
            <div className="font-semibold flex items-center gap-2"><MessageSquare size={14} className="text-red-400" />Inbox <span className="text-[10px] text-white/50">{allThreads.filter(t => t.unread).length > 0 ? allThreads.filter(t => t.unread).length + " unread" : "all read"}</span></div>
            <div className="flex items-center gap-1.5">
              {(polling || gmailLoading) && <div className="w-1.5 h-1.5 bg-green-400 rounded-full animate-pulse" title="Loading messages" />}
              <button onClick={() => setNewModal(true)} className="p-1.5 rounded-lg bg-red-600 hover:bg-red-500 text-white" title="New message"><Plus size={14} /></button>
            </div>
          </div>
          <div className="relative"><Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-white/40" /><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search..." className="w-full bg-black/40 border border-red-900/30 rounded-lg pl-7 pr-2 py-1.5 text-xs text-white placeholder-white/30 focus:outline-none focus:border-red-500/60" /></div>
          {/* ISSUE 4 — Email / SMS / Combined channel switch */}
          <div className="flex gap-1 p-0.5 bg-black/40 border border-white/10 rounded-lg">
            {([["all", "All"], ["sms", "SMS"], ["email", "Email"]] as const).map(([k, l]) => (
              <button key={k} onClick={() => setChannelView(k)} className={"flex-1 text-[10px] py-1 rounded font-medium transition " + (channelView === k ? "bg-red-700/60 text-white" : "text-white/40 hover:text-white/60")}>{l}</button>
            ))}
          </div>
          {/* ISSUE 6 — sort + unread-only filter */}
          <div className="flex items-center gap-1.5">
            <GSel value={sortBy} onChange={e => setSortBy(e.target.value as any)} className="!text-[10px] !py-1.5 flex-1">
              <option value="recent">Sort: Most recent</option>
              <option value="sender">Sort: Sender A-Z</option>
              <option value="unread">Sort: Unread first</option>
            </GSel>
            <button onClick={() => setUnreadOnly(v => !v)} className={"flex-shrink-0 px-2.5 py-1.5 rounded-lg text-[10px] font-medium border transition " + (unreadOnly ? "bg-red-900/40 border-red-600/50 text-white" : "bg-black/40 border-white/10 text-white/50 hover:text-white")}>
              Unread only
            </button>
          </div>
          {/* ISSUE 7 (round 3) — date-range filter */}
          <div className="flex items-center gap-1.5">
            <GSel value={dateRange} onChange={e => setDateRange(e.target.value as any)} className="!text-[10px] !py-1.5 flex-1">
              <option value="all">Any date</option>
              <option value="today">Today</option>
              <option value="week">Last 7 days</option>
              <option value="month">Last 30 days</option>
            </GSel>
            <button onClick={() => setShowHidden(v => !v)} title="Show hidden conversations" className={"flex-shrink-0 px-2.5 py-1.5 rounded-lg text-[10px] font-medium border transition " + (showHidden ? "bg-red-900/40 border-red-600/50 text-white" : "bg-black/40 border-white/10 text-white/50 hover:text-white")}>
              {showHidden ? <><Eye size={10} className="inline mr-1" />Hidden ({hiddenThreadIds.length})</> : <EyeOff size={10} className="inline mr-1" />}
              {!showHidden && "Hidden"}
            </button>
          </div>
          {(!twilioReady && !emailReady) && <div className="text-[9px] text-yellow-400/80 bg-yellow-950/20 border border-yellow-800/30 rounded px-2 py-1">⚠ Connect Twilio or Gmail in Settings to send/receive</div>}
          {/* ISSUE 8 — a text-only banner made "reconnect" a multi-page hunt
              (Settings → Integrations → find the button). Fire the same
              OAuth flow (with gmail.modify included) directly from here. */}
          {gmailPermissionError && (
            <div className="text-[9px] text-red-400/90 bg-red-950/20 border border-red-800/30 rounded px-2 py-1.5 flex items-center justify-between gap-2">
              <span>⚠ Gmail needs to be reconnected to restore email in the inbox.</span>
              <button
                onClick={() => {
                  rememberOAuthReturnPage("inbox");
                  supabase.auth.signInWithOAuth({
                    provider: "google",
                    options: {
                      redirectTo: window.location.origin + window.location.pathname,
                      scopes: "email profile https://www.googleapis.com/auth/calendar https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/drive.readonly",
                      queryParams: { access_type: "offline", prompt: "consent" },
                    },
                  });
                }}
                className="flex-shrink-0 px-2 py-0.5 rounded bg-red-800/50 hover:bg-red-700/60 text-white font-semibold"
              >
                Reconnect
              </button>
            </div>
          )}
        </div>
        {/* BUG FIX (user report) — "I can slide the messages to the right,
            moving the conversation off screen... locked so you can't move
            it left or right." On mobile Safari/Chrome a horizontal swipe
            over scrollable content is read as a "swipe back" page-navigation
            gesture, sliding the whole view off screen — touch-action:pan-y
            restricts touch scrolling here to vertical only, and
            overscroll-x-none stops any residual horizontal rubber-banding,
            so a swipe can never be mistaken for that gesture. Vertical
            scroll/tap-to-open are untouched. */}
        <div className="flex-1 overflow-y-auto overscroll-x-none [touch-action:pan-y]">
          {filteredThreads.length === 0 && <div className="text-center py-10 text-xs text-white/40">No conversations{search || unreadOnly || channelView !== "all" ? " match these filters" : " yet"}</div>}
          {shownThreads.map(t => {
            const last = inboxLastMsg(t);
            const isActive = t.id === active;
            const cust = findCustomer(t);
            const tags: string[] = Array.isArray(cust?.tags) ? cust.tags : [];
            return <div key={t.id} className={"relative w-full flex items-start gap-3 p-3 border-b border-red-900/20 hover:bg-white/5 transition " + (isActive ? "bg-red-950/20" : "")}>
              <button onClick={() => { if (renamingId !== t.id) { setActive(t.id); markRead(t.id); } }} className="flex-1 min-w-0 flex items-start gap-3 text-left">
                <div className="relative flex-shrink-0">
                  <div className="w-9 h-9 rounded-full bg-gradient-to-br from-red-700 to-red-950 flex items-center justify-center text-xs font-bold">{displayName(t)[0]}</div>
                  <div className={"absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border border-black flex items-center justify-center " + (t.channel === "sms" ? "bg-green-500" : "bg-blue-500")}>
                    {t.channel === "sms" ? <MessageSquare size={6} /> : <Mail size={6} />}
                  </div>
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between">
                    {/* ISSUE 3 (round 6) — inline rename */}
                    {renamingId === t.id ? (
                      <input
                        autoFocus
                        value={renameDraft}
                        onChange={e => setRenameDraft(e.target.value)}
                        onClick={e => e.stopPropagation()}
                        onKeyDown={e => { e.stopPropagation(); if (e.key === "Enter") saveRename(t); if (e.key === "Escape") setRenamingId(null); }}
                        onBlur={() => saveRename(t)}
                        className="text-xs font-semibold bg-black/60 border border-red-500/50 rounded px-1.5 py-0.5 w-full text-white focus:outline-none"
                      />
                    ) : (
                      <div className={"text-xs font-semibold truncate " + (t.unread ? "text-white" : "text-white/70")}>{displayName(t)}</div>
                    )}
                    <div className="text-[9px] text-white/40 flex-shrink-0">{relTime(last?.ts || 0)}</div>
                  </div>
                  {/* ISSUE 5 — customer tags/labels, when a matching customer record has any */}
                  {tags.length > 0 && (
                    <div className="flex flex-wrap gap-1 mt-0.5">
                      {tags.slice(0, 3).map((tag: string) => (
                        <span key={tag} className="text-[8px] px-1.5 py-0.5 rounded-full bg-blue-950/40 border border-blue-700/30 text-blue-300 leading-none">{tag}</span>
                      ))}
                    </div>
                  )}
                  <div className={"text-[10px] truncate mt-0.5 " + (t.unread ? "text-white/80" : "text-white/40")}>{last?.dir === "out" ? (last?.via === "alfred" ? "Alfred: " : "You: ") : ""}{last?.body || "…"}</div>
                </div>
                {t.unread && <div className="w-2 h-2 rounded-full bg-red-500 flex-shrink-0 mt-1.5" />}
              </button>
              {/* ISSUE 4 (round 3) — three-dot menu: Hide/Unhide + Delete */}
              <div className="relative flex-shrink-0">
                <button onClick={e => { e.stopPropagation(); setMenuOpenId(menuOpenId === t.id ? null : t.id); }} className="p-1 rounded hover:bg-white/10 text-white/40 hover:text-white/70">
                  <MoreVertical size={14} />
                </button>
                {menuOpenId === t.id && (
                  <>
                    <div className="fixed inset-0 z-10" onClick={() => setMenuOpenId(null)} />
                    <div className="absolute right-0 top-6 z-20 w-36 rounded-lg bg-black border border-red-900/40 shadow-xl overflow-hidden">
                      {showHidden ? (
                        <button onClick={() => { unhideThread(t.id); setMenuOpenId(null); }} className="w-full flex items-center gap-2 px-3 py-2 text-[11px] text-white/80 hover:bg-white/10 text-left"><Eye size={11} />Unhide</button>
                      ) : (
                        <button onClick={() => hideThread(t.id)} className="w-full flex items-center gap-2 px-3 py-2 text-[11px] text-white/80 hover:bg-white/10 text-left"><EyeOff size={11} />Hide</button>
                      )}
                      <button onClick={() => startRename(t)} className="w-full flex items-center gap-2 px-3 py-2 text-[11px] text-white/80 hover:bg-white/10 text-left"><Edit size={11} />Rename</button>
                      {!findCustomer(t) && (
                        <button onClick={() => convertToLead(t)} className="w-full flex items-center gap-2 px-3 py-2 text-[11px] text-white/80 hover:bg-white/10 text-left"><UserCheck size={11} />Convert to lead</button>
                      )}
                      <button onClick={() => convertToWorkOrder(t)} disabled={convertingWorkOrderId === t.id} className="w-full flex items-center gap-2 px-3 py-2 text-[11px] text-white/80 hover:bg-white/10 text-left disabled:opacity-40"><FileText size={11} />{convertingWorkOrderId === t.id ? "Reading conversation…" : "Convert to work order"}</button>
                      <button onClick={() => deleteThread(t)} className="w-full flex items-center gap-2 px-3 py-2 text-[11px] text-red-400 hover:bg-red-950/40 text-left"><Trash2 size={11} />Delete</button>
                    </div>
                  </>
                )}
              </div>
            </div>;
          })}
          {filteredThreads.length > shownThreads.length && (
            <button onClick={() => setThreadListLimit(n => n + THREAD_LIST_PAGE)} className="w-full py-3 text-[11px] text-white/50 hover:text-white hover:bg-white/5 transition">
              Show more ({filteredThreads.length - shownThreads.length} older)
            </button>
          )}
        </div>
      </div>

      {/* Conversation panel */}
      {activeThread ? (
        <div className="flex-1 flex flex-col min-w-0 min-h-0 overscroll-x-none [touch-action:pan-y]">
          {/* Header — BUG FIX (user report) — "formatting at the top bar...
              is weird" on mobile: the action buttons (View CRM/Convert to
              Lead, etc.) used to squeeze onto the same row as the
              avatar/name, wrapping mid-row and overlapping. flex-wrap on
              the header itself plus a full-width button row on mobile
              (w-full md:w-auto below) drops them cleanly onto their own
              line instead. */}
          <div className="flex flex-wrap items-center gap-3 p-3 border-b border-red-900/30 bg-black/40">
            {/* BUG (mobile) — this button sits near enough to the left edge that
                its touches could fall inside App.tsx's sidebar edge-swipe zone
                (see EDGE_ZONE_PX there); stopPropagation on touchstart/touchmove
                is a belt-and-suspenders guard so a tap/drag here can never be
                misread as a sidebar-open swipe, on top of the zone itself now
                being narrowed to a true screen-edge width. */}
            <button
              onClick={() => setActive(null)}
              onTouchStart={e => e.stopPropagation()}
              onTouchMove={e => e.stopPropagation()}
              className="md:hidden p-1.5 rounded-lg hover:bg-white/5 text-white/60"
            ><ChevronLeft size={16} /></button>
            <button onClick={() => openProfile(activeThread)} title="Open customer file" className="w-8 h-8 rounded-full bg-gradient-to-br from-red-700 to-red-950 flex items-center justify-center text-xs font-bold flex-shrink-0 overflow-hidden hover:ring-2 hover:ring-red-500/60 transition">
              {findCustomer(activeThread)?.photoUrl ? <img src={findCustomer(activeThread).photoUrl} alt="" className="w-full h-full object-cover" /> : (displayName(activeThread) || "?")[0]}
            </button>
            <div className="flex-1 min-w-0">
              <div className="font-semibold text-sm flex items-center gap-1.5 flex-wrap">
                {/* ISSUE 3 (round 6) — rename from the open-conversation header too */}
                {renamingId === activeThread.id ? (
                  <input
                    autoFocus
                    value={renameDraft}
                    onChange={e => setRenameDraft(e.target.value)}
                    onKeyDown={e => { if (e.key === "Enter") saveRename(activeThread); if (e.key === "Escape") setRenamingId(null); }}
                    onBlur={() => saveRename(activeThread)}
                    className="text-sm font-semibold bg-black/60 border border-red-500/50 rounded px-1.5 py-0.5 text-white focus:outline-none"
                  />
                ) : (
                  <>
                    <button onClick={() => openProfile(activeThread)} title="Open customer file" className="hover:underline text-left">{displayName(activeThread)}</button>
                    <button onClick={() => startRename(activeThread)} title="Rename this conversation" className="text-white/30 hover:text-white/70 transition"><Edit size={11} /></button>
                  </>
                )}
                {/* ISSUE 5 — customer labels in the conversation header too */}
                {(() => {
                  const cust = findCustomer(activeThread);
                  const tags: string[] = Array.isArray(cust?.tags) ? cust.tags : [];
                  return tags.map((tag: string) => <span key={tag} className="text-[9px] px-1.5 py-0.5 rounded-full bg-blue-950/40 border border-blue-700/30 text-blue-300 font-normal leading-none">{tag}</span>);
                })()}
              </div>
              <div className="text-[10px] text-white/50 flex items-center gap-2">
                <span className={"px-1.5 py-0.5 rounded text-[8px] uppercase font-bold " + (activeThread.channel === "sms" ? "bg-green-900/40 text-green-300" : "bg-blue-900/40 text-blue-300")}>{activeThread.channel}</span>
                {activeThread.contactPhone && <span>{activeThread.contactPhone}</span>}
                {activeThread.contactEmail && <span>{activeThread.contactEmail}</span>}
              </div>
            </div>
            <div className="flex items-center gap-2 flex-wrap w-full md:w-auto">
              {findCustomer(activeThread) ? (
                // BUG FIX (user report) — "pressing View CRM doesn't do
                // anything." Had no onClick at all — not mobile-specific,
                // just never wired up.
                <GBtn variant="ghost" onClick={() => openProfile(activeThread)} className="!text-xs !py-1"><Users size={11} className="inline mr-1" />Customer file</GBtn>
              ) : (
                <GBtn variant="ghost" onClick={() => convertToLead(activeThread)} className="!text-xs !py-1"><UserCheck size={11} className="inline mr-1" />Convert to Lead</GBtn>
              )}
              <GBtn variant="ghost" disabled={convertingWorkOrderId === activeThread?.id} onClick={() => convertToWorkOrder(activeThread)} className="!text-xs !py-1"><FileText size={11} className="inline mr-1" />{convertingWorkOrderId === activeThread?.id ? "Reading…" : "Convert to Work Order"}</GBtn>
            </div>
          </div>
          {/* Messages */}
          <div className="flex-1 overflow-y-auto overscroll-x-none [touch-action:pan-y] p-4 space-y-3">
            {/* ISSUE 2 (round 6) — final safety net: dedupe at render time too,
                so even a row that somehow still has duplicate entries (e.g.
                loaded before this round's fix ran once to self-heal it via
                syncThreadToSupabase) never visibly shows them twice. */}
            {dedupeMessages(activeThread.messages).map((m: any, i: number) => [m, i] as const).sort((x, y) => (inboxMsgTs(x[0]) - inboxMsgTs(y[0])) || (x[1] - y[1])).map(([m]) => m).map(m => {
              const isOut = m.dir === "out";
              return <div key={m.id} className={"group flex items-center gap-1 " + (isOut ? "justify-end" : "justify-start")}>
                {/* ISSUE 3 (round 9) — per-message copy/delete. Placed on the
                    OUTER side of the bubble (left of an outgoing bubble,
                    right of an incoming one) so the toolbar never sits on
                    top of message text, and only shown on hover so the
                    thread doesn't look cluttered by default. */}
                {isOut && (
                  <div className="opacity-0 group-hover:opacity-100 transition flex items-center gap-1 flex-shrink-0">
                    <button onClick={() => copyMessage(m.body)} title="Copy" className="p-1 rounded hover:bg-white/10 text-white/40 hover:text-white/80"><Copy size={12} /></button>
                    <button onClick={() => deleteMessage(activeThread, m.id)} title="Delete" className="p-1 rounded hover:bg-red-900/40 text-white/40 hover:text-red-400"><Trash2 size={12} /></button>
                  </div>
                )}
                <div className={"max-w-[80%]"}>
                  {m.subject && <div className="text-[10px] text-white/50 mb-1 font-medium">Subject: {m.subject}</div>}
                  {/* Alfred sent this on the owner's behalf — badge it so it's
                      never confused with something the owner typed
                      themselves, in ANY thread (a customer thread included). */}
                  {isOut && m.via === "alfred" && (
                    <div className="text-[9px] font-bold text-purple-300 mb-1 text-right flex items-center justify-end gap-1">
                      <Bot size={10} />from Alfred
                    </div>
                  )}
                  <div className={"px-4 py-2.5 rounded-2xl text-sm whitespace-pre-wrap select-text " + (isOut ? "bg-gradient-to-br from-red-600 to-red-800 text-white rounded-br-sm" : "bg-black/50 border border-red-900/30 text-white/90 rounded-bl-sm")}>
                    {/* BUG FIX — a voice memo/photo/PDF sent to/from this
                        thread used to log with an empty body and no media
                        reference at all, showing as a blank bubble with
                        nothing to interact with. */}
                    {(m as any).mediaUrl && (m as any).mediaType?.startsWith("audio/") && (
                      <audio controls preload="none" src={(m as any).mediaUrl} className="max-w-full mb-1" style={{ height: 32 }} />
                    )}
                    {(m as any).mediaUrl && (m as any).mediaType?.startsWith("image/") && (
                      <a href={(m as any).mediaUrl} target="_blank" rel="noopener noreferrer">
                        <img src={(m as any).mediaUrl} alt="attachment" className="max-w-full rounded-lg mb-1" style={{ maxHeight: 220 }} />
                      </a>
                    )}
                    {(m as any).mediaUrl && !(m as any).mediaType?.startsWith("audio/") && !(m as any).mediaType?.startsWith("image/") && (
                      <a href={(m as any).mediaUrl} target="_blank" rel="noopener noreferrer" className="underline text-blue-300 block mb-1">📎 View attachment</a>
                    )}
                    {m.body}
                  </div>
                  <div className={"text-[9px] mt-1 flex items-center gap-1 " + (isOut ? "justify-end text-white/40" : "text-white/30")}>
                    {relTime(m.ts)}
                    {m.via && <span data-msg-via className="text-amber-300/70"> · {m.via === "automation" ? "automation" : m.via === "trash cans" ? "trash cans" : m.via === "receipt" ? "receipt" : m.via === "campaign" ? "campaign" : "automatic"}</span>}
                    {isOut && m.status === "sending" && " · sending…"}
                    {isOut && m.status === "sent" && " · ✓"}
                    {isOut && m.status === "failed" && <span className="text-red-400"> · ✗ {m.error?.slice(0, 40)}</span>}
                  </div>
                </div>
                {!isOut && (
                  <div className="opacity-0 group-hover:opacity-100 transition flex items-center gap-1 flex-shrink-0">
                    <button onClick={() => copyMessage(m.body)} title="Copy" className="p-1 rounded hover:bg-white/10 text-white/40 hover:text-white/80"><Copy size={12} /></button>
                    <button onClick={() => deleteMessage(activeThread, m.id)} title="Delete" className="p-1 rounded hover:bg-red-900/40 text-white/40 hover:text-red-400"><Trash2 size={12} /></button>
                  </div>
                )}
              </div>;
            })}
            <div ref={msgEndRef} />
          </div>
          {/* Composer */}
          <div className="border-t border-red-900/30 p-3 bg-black/40">
            <div className="flex items-end gap-2 bg-black/60 border border-red-900/40 rounded-2xl p-2 focus-within:border-red-500/60 transition">
              <textarea ref={inputRef} rows={1} placeholder={"Message" + (activeThread.channel === "sms" ? " (SMS)" : " (Email)")} value={input} onChange={e => setInput(e.target.value)} onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }} onInput={e => { (e.target as HTMLTextAreaElement).style.height = "auto"; (e.target as HTMLTextAreaElement).style.height = Math.min((e.target as HTMLTextAreaElement).scrollHeight, 120) + "px"; }} className="flex-1 bg-transparent px-2 py-1 text-sm text-white placeholder-white/30 focus:outline-none resize-none max-h-[120px]" />
              <button onClick={send} disabled={sending || !input.trim()} className={"p-2 rounded-xl transition " + (sending || !input.trim() ? "bg-white/5 text-white/30" : "bg-gradient-to-br from-red-600 to-red-800 text-white hover:scale-105")}>{sending ? <RefreshCw size={14} className="animate-spin" /> : <Send size={14} />}</button>
            </div>
            {activeThread.channel === "sms" && !twilioReady && <div className="text-[9px] text-yellow-400 mt-1 text-center">Add Twilio credentials in Settings to send real SMS</div>}
            {activeThread.channel === "email" && !emailReady && <div className="text-[9px] text-yellow-400 mt-1 text-center">Connect Gmail in Settings → Integrations to send real emails</div>}
          </div>
        </div>
      ) : (
        <div className="flex-1 flex items-center justify-center text-white/40 hidden md:flex">
          <div className="text-center"><MessageSquare size={40} className="mx-auto mb-3 opacity-30" /><div className="text-sm">Select a conversation</div></div>
        </div>
      )}

      {/* New message modal */}
      <Modal open={newModal} onClose={() => setNewModal(false)} title="New Message" maxW="max-w-lg">
        <div className="space-y-3">
          <div className="flex gap-2">
            {["sms", "email"].map(ch => <button key={ch} onClick={() => setNewDraft({ ...newDraft, channel: ch })} className={"flex-1 py-2 rounded-xl border text-xs font-medium uppercase transition " + (newDraft.channel === ch ? "bg-red-900/40 border-red-500/50 text-white" : "bg-black/40 border-white/10 text-white/60")}>{ch === "sms" ? "💬 SMS" : "📧 Email"}</button>)}
          </div>
          <GInput placeholder="Contact name" value={newDraft.to} onChange={e => { const v = e.target.value; const c: any = v.trim().length >= 2 ? searchCustomers(customers, v, 1)[0] : null; setNewDraft({ ...newDraft, to: v, phone: c?.phone || newDraft.phone, email: c?.email || newDraft.email }); }} list="contact-names" />
          <datalist id="contact-names">{(newDraft.to.trim().length >= 2 ? searchCustomers(customers, newDraft.to, 30) : []).map((c: any) => <option key={c.id} value={customerDisplayName(c)} />)}</datalist>
          {newDraft.channel === "sms" && <GInput placeholder="Phone (+15551234567)" value={newDraft.phone} onChange={e => setNewDraft({ ...newDraft, phone: e.target.value })} />}
          {newDraft.channel === "email" && <>
            <GInput placeholder="Email address" value={newDraft.email} onChange={e => setNewDraft({ ...newDraft, email: e.target.value })} />
            <GInput placeholder="Subject" value={newDraft.subject} onChange={e => setNewDraft({ ...newDraft, subject: e.target.value })} />
          </>}
          <GTxt rows={4} placeholder="Message..." value={newDraft.body} onChange={e => setNewDraft({ ...newDraft, body: e.target.value })} />
          {newDraft.channel === "sms" && <div className="text-[10px] text-white/40">{newDraft.body.length} chars · {Math.ceil(newDraft.body.length / 160)} SMS segment{Math.ceil(newDraft.body.length / 160) !== 1 ? "s" : ""}</div>}
          <div className="flex gap-2 justify-end">
            <GBtn variant="ghost" onClick={() => setNewModal(false)}>Cancel</GBtn>
            <GBtn onClick={startNew} disabled={!newDraft.to || !newDraft.body || (newDraft.channel === "sms" ? !newDraft.phone : !newDraft.email)}><Send size={12} className="inline mr-1.5" />Send</GBtn>
          </div>
        </div>
      </Modal>
      <CustomerDetail customer={profileCustomer} onClose={() => setProfileCustomerId(null)} onDelete={undefined} onEdit={(c: any) => { setProfileCustomerId(null); setEditingCustomer(c); }}
        estimates={estimates} jobs={jobs} employees={employees} settings={settings} toast={toast} setCustomers={setCustomers}
        onOpenEstimate={() => { const id = profileCustomerId; setProfileCustomerId(null); if (id) onViewCustomerInCrm?.(id); }} />
      <CustomerModal open={!!editingCustomer} onClose={() => setEditingCustomer(null)} data={editingCustomer} onSave={saveEditedCustomer} mapsKey={(settings as any).googleMapsKey || (settings as any).mapsKey || ""} customers={customers} />
    </div>
  );
}

