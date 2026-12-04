// auto-extracted from Crew Boss OS monolith
import React, { useState, useEffect, useRef, useCallback } from "react";
import { createPortal } from "react-dom";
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
import { fmt, uid, today, daysFromNow, daysSince, filterByTimeframe, TIMEFRAMES, pipelineStages, priorityLevels, cancelReasons, recurringFreqs, equipmentList, jobTagOptions, expenseCats, personalities, normalizeAutomation, IRS_RATE } from "../../lib/utils";
import type { Customer, Estimate, Job, Employee, Vehicle, MaintenanceRecord, Expense, Chemical, Service, Campaign, Automation, Review, SocialPost, AccountabilityEntry, Goal, Win, Reminder, RewardTier, Referral, MileageLog, PersonalTransaction, AppSettings, InboxThread, InboxMessage, AlfredConversation, AlfredMemory, AlfredMessage, Timeline, TimelineEntry, ModelStatus, LineItem, ChecklistItem, Photo, ChemicalUsed, CommLogEntry, AutomationStep, CustomField } from "../../types";
import { twilioSend, sendEmail } from "../../lib/messaging";
import { seedWeather } from "../../lib/weather";
import { seedCustomers, seedEstimates, seedJobs, seedEmployees, seedVehicles, seedExpenses, seedChemicals, seedServices, seedAutomations, seedEmailTemplates, seedSmsTemplates, seedRewardTiers, seedReferrals, seedMaintenance, campaignTemplates, seedSocialPosts, seedTimeline, seedGoals, seedReminders, seedAccountabilityEntries, seedMileage, seedLeadSrc, STEP_TYPES, AUTOMATION_TEMPLATES } from "../../lib/seed";
import { callModel, MODELS } from "../../lib/api";
import { createCalendarEvent, updateCalendarEvent, deleteCalendarEvent, fetchDriveFiles, MOCK_GOOGLE_DATA, fmtSize, fmtDate, fileIcon } from "../../lib/google";
import { usePersistent } from "../../hooks/usePersistent";
import { usePersistentRaw } from "../../hooks/usePersistentRaw";
import { Glass } from "./Glass";
import { GBtn } from "./GBtn";
import { GInput } from "./GInput";
import { GDate } from "./GDate";
import { GSel } from "./GSel";
import { GTxt } from "./GTxt";
import { Modal } from "./Modal";
import { Badge } from "./Badge";
import { Stat } from "./Stat";
import { PBar } from "./PBar";
import { PageFade } from "./PageFade";
import { TimeframeSelector } from "./TimeframeSelector";
import { searchCustomers, customerDisplayName, customerMatchesSearch, textMatchesSearch, requestOpenCustomer } from "../../lib/customerSearch";

export function GlobalSearch({ customers = [], jobs = [], estimates = [], onNav }: { customers?: any[]; jobs?: any[]; estimates?: any[]; onNav: (page: any) => void }) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const inputRef = useRef(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  // BUG FIX (owner report): on a phone the results box opened off the left
  // edge of the screen. It was pinned to the search button's right side at a
  // fixed 320px width, and the button sits mid-header on a phone. The box now
  // renders on top of the page and is placed from the button's real position:
  // full width with a small margin on a phone, under the button on desktop.
  const [pos, setPos] = useState<React.CSSProperties>({});
  const place = useCallback(() => {
    const r = btnRef.current?.getBoundingClientRect();
    if (!r) return;
    const w = window.innerWidth;
    if (w < 768) setPos({ top: r.bottom + 8, left: 12, right: 12 });
    else setPos({ top: r.bottom + 8, right: Math.max(12, w - r.right), width: Math.min(384, w - 24) });
  }, []);
  useEffect(() => {
    if (!open) return;
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open, place]);

  // BUG FIX (crew report: "I can see him but he doesn't come up when I
  // search") — customers were matched by looking for the whole typed text in
  // "first last phone email address" (extra spaces, word order, couples,
  // company-only names and phone formats all missed), only the first 5 hits
  // in list order were shown (so a common first name buried the one you
  // wanted), and picking one just opened the Customers page without him.
  // Shared matcher + ranking from lib/customerSearch.ts, 8 results, and a
  // customer result opens that customer.
  const results: any[] = q.trim().length < 2 ? [] : (() => {
    const res: any[] = [];
    const byId = new Map<string, any>(customers.map((c: any) => [c.id, c]));
    searchCustomers(customers, q, 8).forEach((c: any) =>
      res.push({ type: "customer", icon: "👤", title: customerDisplayName(c) || "(no name)", sub: [c.phone, c.email || c.address].filter(Boolean).join(" · "), page: "customers", id: c.id })
    );
    jobs.filter((j: any) => { const c = byId.get(j.customerId); return textMatchesSearch((j.address || "") + " " + (j.status || ""), q) || (!!c && customerMatchesSearch(c, q)); }).slice(0, 4).forEach((j: any) =>
      res.push({ type: "job", icon: "🔨", title: j.address?.split(",")[0] || customerDisplayName(byId.get(j.customerId)) || "Job", sub: j.scheduledDate + " · " + fmt(j.amount), page: "jobs" })
    );
    estimates.filter((e: any) => textMatchesSearch(e.lineItems?.map((l: any) => l.description).join(" ") || "", q)).slice(0, 3).forEach((e: any) => {
      const c = byId.get(e.customerId);
      res.push({ type: "estimate", icon: "📋", title: (c ? customerDisplayName(c) : "Estimate") + " — " + fmt(e.total), sub: e.status + " · " + e.createdAt, page: "estimates" });
    });
    return res;
  })();

  // Keyboard shortcut: Cmd+K / Ctrl+K
  useEffect(() => {
    const handler = e => { if ((e.metaKey || e.ctrlKey) && e.key === "k") { e.preventDefault(); setOpen(true); setTimeout(() => inputRef.current?.focus(), 50); } if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  return (
    <div className="relative">
      <button ref={btnRef} aria-label="Search" data-global-search onClick={() => { setOpen(!open); setTimeout(() => inputRef.current?.focus(), 50); }} className="flex items-center gap-2 px-3 py-1.5 bg-black/40 border border-red-900/30 rounded-xl text-xs text-white/50 hover:text-white hover:border-red-600/50 transition">
        <Search size={13} />
        <span className="hidden md:block">Search</span>
        <span className="hidden md:block text-[10px] text-white/30 border border-white/10 rounded px-1">⌘K</span>
      </button>
      {open && createPortal(<>
        <div className="fixed inset-0 z-[90]" onClick={() => setOpen(false)} />
        <div style={pos} data-global-search-panel className="fixed bg-black/95 border border-red-900/40 rounded-xl shadow-2xl z-[91] overflow-hidden backdrop-blur">
          <div className="p-3 border-b border-red-900/30">
            <div className="flex items-center gap-2">
              <Search size={14} className="text-white/50 flex-shrink-0" />
              <input ref={inputRef} value={q} onChange={e => setQ(e.target.value)} placeholder="Search customers, jobs, estimates…" className="flex-1 min-w-0 bg-transparent text-[16px] md:text-sm text-white placeholder-white/40 focus:outline-none" autoFocus />
              {q && <button onClick={() => setQ("")} className="text-white/40 hover:text-white"><X size={12} /></button>}
            </div>
          </div>
          {q.trim().length >= 2 && (results.length === 0
            ? <div className="p-6 text-center text-sm text-white/40">No results for "{q}"</div>
            : <div className="max-h-80 overflow-y-auto">
              {results.map((r, i) => (
                <button key={i} onClick={() => { if (r.type === "customer" && r.id) requestOpenCustomer(r.id); onNav(r.page); setOpen(false); setQ(""); }} className="w-full flex items-center gap-3 px-4 py-2.5 hover:bg-white/5 text-left transition border-b border-red-900/10 last:border-0">
                  <span className="text-lg flex-shrink-0">{r.icon}</span>
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-medium truncate">{r.title}</div>
                    <div className="text-[10px] text-white/40 truncate">{r.sub}</div>
                  </div>
                  <Badge tone="gray">{r.type}</Badge>
                </button>
              ))}
            </div>
          )}
          {q.trim().length < 2 && <div className="p-4 text-xs text-white/40 space-y-1.5">
            <div>Type to search across all CRM data</div>
            <div className="flex gap-2 flex-wrap">
              {["Customers", "Jobs", "Estimates", "Invoices"].map(s => <button key={s} onClick={() => { onNav(s.toLowerCase()); setOpen(false); }} className="px-2 py-1 rounded-lg bg-white/5 border border-white/10 hover:bg-white/10 transition">{s}</button>)}
            </div>
          </div>}
        </div>
      </>, document.body)}
    </div>
  );
}

// ===== ERROR BOUNDARY =====
class ErrorBoundary extends React.Component<{children?: React.ReactNode}, {error: any}> {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(err) { return { error: err }; }
  componentDidCatch(err, info) { console.error("CRM Error:", err, info); }
  render() {
    if (this.state.error) {
      return (
        <div className="min-h-screen bg-black flex items-center justify-center p-8">
          <div className="max-w-md text-center space-y-4">
            <div className="text-6xl">⚠️</div>
            <h2 className="text-xl font-bold text-red-400">Something crashed</h2>
            <p className="text-white/60 text-sm">{this.state.error?.message || "Unknown error"}</p>
            <button onClick={() => this.setState({ error: null })} className="px-6 py-2.5 bg-red-700 hover:bg-red-600 text-white rounded-xl text-sm font-semibold transition">
              Go Back
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

// ===== PAGE WRAPPER WITH ERROR BOUNDARY =====
