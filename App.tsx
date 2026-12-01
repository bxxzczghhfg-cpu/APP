import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import {
  CheckCircle2,
  Download,
  Eye,
  Gift,
  Lock,
  Search,
  Sparkles,
  Unlock,
  X,
} from "lucide-react";
import { BASE_CATEGORIES, CORE_WALLPAPERS } from "./data/wallpapers";
import type { PlanMode, PlanState, WallpaperItem } from "./types";
import { downloadWallpaperFile } from "./utils/download";
import { ProceduralWallpaper } from "./components/ProceduralWallpaper";
import { PaymentModal } from "./components/PaymentModal";
import { AdminLockModals } from "./components/AdminLockModals";
import { AdminPanelModal } from "./components/AdminPanelModal";
import { IntroOverlay } from "./components/IntroOverlay";

const STORAGE_KEY = "pixelpeak_plan_v1";
const WELCOMED_KEY = "pixelpeak_welcomed_v1";
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function loadInitialPlan(): PlanState {
  const today = todayKey();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PlanState>;
      const dailyCount = parsed.dailyDate === today ? Number(parsed.dailyCount || 0) : 0;
      return {
        trialStartedAt: Number(parsed.trialStartedAt || Date.now()),
        trialDurationMs: Number(parsed.trialDurationMs || SEVEN_DAYS_MS),
        paidUntil: typeof parsed.paidUntil === "number" ? parsed.paidUntil : null,
        paidSource: parsed.paidSource ?? null,
        activeGiftCode: parsed.activeGiftCode ?? null,
        dailyDate: today,
        dailyCount,
      };
    }
  } catch {
    // Ignore storage issues
  }
  return {
    trialStartedAt: Date.now(),
    trialDurationMs: SEVEN_DAYS_MS,
    paidUntil: null,
    paidSource: null,
    activeGiftCode: null,
    dailyDate: today,
    dailyCount: 0,
  };
}

function formatCountdown(ms: number): string {
  if (ms <= 0) return "0d 00h 00m";
  const totalMins = Math.floor(ms / 60000);
  const days = Math.floor(totalMins / (60 * 24));
  const hours = Math.floor((totalMins % (60 * 24)) / 60);
  const mins = totalMins % 60;
  return `${days}d ${String(hours).padStart(2, "0")}h ${String(mins).padStart(2, "0")}m`;
}

export default function App() {
  const [plan, setPlan] = useState<PlanState>(loadInitialPlan);
  const [now, setNow] = useState(() => Date.now());
  const [isFirstVisit, setIsFirstVisit] = useState(() => {
    try {
      return !localStorage.getItem(WELCOMED_KEY);
    } catch {
      return false;
    }
  });
  const [showIntro, setShowIntro] = useState(true);
  const [introRunKey, setIntroRunKey] = useState(1);

  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<string>("All");
  const [customWallpapers, setCustomWallpapers] = useState<WallpaperItem[]>([]);
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});

  // Modals
  const [selectedWp, setSelectedWp] = useState<WallpaperItem | null>(null);
  const [lightboxWp, setLightboxWp] = useState<WallpaperItem | null>(null);
  const [showClockOverlay, setShowClockOverlay] = useState(true);
  const [downloadingRes, setDownloadingRes] = useState<"720p" | "4K" | null>(null);

  const [payModalOpen, setPayModalOpen] = useState(false);
  const [giftModalOpen, setGiftModalOpen] = useState(false);
  const [giftCodeInput, setGiftCodeInput] = useState("");
  const [giftFeedback, setGiftFeedback] = useState<{
    type: "error" | "success";
    text: string;
  } | null>(null);
  const [giftBusy, setGiftBusy] = useState(false);

  const [reportModalOpen, setReportModalOpen] = useState(false);
  const [repTopic, setRepTopic] = useState("");
  const [repNote, setRepNote] = useState("");
  const [repBusy, setRepBusy] = useState(false);

  // Admin Double-Lock & Session Token (held strictly in React memory)
  const [lockStep, setLockStep] = useState<"closed" | "pin" | "pattern">("closed");
  const [adminToken, setAdminToken] = useState("");
  const [adminOpen, setAdminOpen] = useState(false);

  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2800);
    return () => clearTimeout(t);
  }, [toast]);

  // Persist plan to localStorage
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(plan));
    } catch {
      // Ignore storage quota errors
    }
  }, [plan]);

  // Tick timer every 15s
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(id);
  }, []);

  const handleCompleteIntro = useCallback(() => {
    setShowIntro(false);
    try {
      localStorage.setItem(WELCOMED_KEY, "1");
    } catch {
      // Ignore
    }
  }, []);

  function replayIntro(resetFlag: boolean) {
    if (resetFlag) {
      try {
        localStorage.removeItem(WELCOMED_KEY);
      } catch {
        // Ignore
      }
      setIsFirstVisit(true);
    }
    setIntroRunKey((k) => k + 1);
    setShowIntro(true);
  }

  const fetchCustomCatalog = useCallback(async () => {
    try {
      const res = await fetch("/api/catalog");
      const json = (await res.json()) as {
        ok?: boolean;
        customWallpapers?: Array<{
          id: string;
          title: string;
          category: string;
          is4K?: boolean;
          imageUrl: string;
        }>;
      };
      if (res.ok && json.ok && Array.isArray(json.customWallpapers)) {
        const mapped: WallpaperItem[] = json.customWallpapers.map((cw) => ({
          id: cw.id,
          title: cw.title,
          category: cw.category || "Abstract",
          is4K: Boolean(cw.is4K),
          tags: [
            cw.category.toLowerCase(),
            cw.title.toLowerCase(),
            ...(cw.is4K ? ["4k"] : []),
          ],
          imageUrl: cw.imageUrl,
          palette: ["#0F172A", "#0284C7", "#E2E8F0"],
          isCustom: true,
        }));
        setCustomWallpapers(mapped);
      }
    } catch {
      // Ignore offline fetch
    }
  }, []);

  useEffect(() => {
    void fetchCustomCatalog();
  }, [fetchCustomCatalog]);

  // Derived subscription state
  const planMode: PlanMode = useMemo(() => {
    if (plan.paidUntil && plan.paidUntil > now) {
      return plan.paidSource === "gift" ? "gift" : "pro";
    }
    const trialEnds = plan.trialStartedAt + plan.trialDurationMs;
    if (trialEnds > now) {
      return "trial";
    }
    return "expired";
  }, [plan, now]);

  const isPro = planMode === "pro" || planMode === "gift";
  const dailyLimit = isPro ? 5 : planMode === "trial" ? 1 : 0;
  const currentDailyCount = plan.dailyDate === todayKey() ? plan.dailyCount : 0;

  const remainingMs = useMemo(() => {
    if (isPro && plan.paidUntil) {
      return Math.max(0, plan.paidUntil - now);
    }
    return Math.max(0, plan.trialStartedAt + plan.trialDurationMs - now);
  }, [isPro, plan, now]);

  const allWallpapers = useMemo(
    () => [...customWallpapers, ...CORE_WALLPAPERS],
    [customWallpapers],
  );

  const dynamicCategories = useMemo(() => {
    const seen = new Set(BASE_CATEGORIES);
    const extras: string[] = [];
    for (const wp of allWallpapers) {
      if (wp.category && !seen.has(wp.category)) {
        seen.add(wp.category);
        extras.push(wp.category);
      }
    }
    return [...BASE_CATEGORIES, ...extras];
  }, [allWallpapers]);

  const filteredWallpapers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allWallpapers.filter((wp) => {
      const catOk =
        category === "All"
          ? true
          : category === "4K"
            ? wp.is4K
            : wp.category === category;
      if (!catOk) return false;
      if (!q) return true;
      return (
        wp.title.toLowerCase().includes(q) ||
        wp.category.toLowerCase().includes(q) ||
        wp.tags.some((t) => t.includes(q))
      );
    });
  }, [allWallpapers, search, category]);

  async function handleDownloadWithRes(
    res: "720p" | "4K",
    targetWp?: WallpaperItem,
  ) {
    const wp = targetWp ?? selectedWp;
    if (!wp) return;

    if (planMode === "expired") {
      setSelectedWp(null);
      setPayModalOpen(true);
      showToast("7-Day Trial ended — upgrade ₹99/mo or use a Gift Code");
      return;
    }

    if (res === "4K" && !isPro) {
      setSelectedWp(null);
      setPayModalOpen(true);
      showToast("4K Ultra HD requires Pro ₹99/mo or a Gift Code");
      return;
    }

    if (currentDailyCount >= dailyLimit) {
      showToast(
        isPro
          ? "Daily limit reached (5/5 downloads today)"
          : "Trial limit reached (1/1 today) — upgrade for 5/day",
      );
      return;
    }

    setDownloadingRes(res);
    try {
      await downloadWallpaperFile(wp, res);
      const today = todayKey();
      setPlan((prev) => ({
        ...prev,
        dailyDate: today,
        dailyCount: (prev.dailyDate === today ? prev.dailyCount : 0) + 1,
      }));
      void fetch("/api/downloads/track", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tier: isPro ? "pro" : "trial" }),
      });
      setSelectedWp(null);
      showToast(`Downloaded ${wp.title} (${res})`);
    } catch {
      showToast("Could not prepare wallpaper download");
    } finally {
      setDownloadingRes(null);
    }
  }

  async function handleRedeemGiftCode(e: FormEvent) {
    e.preventDefault();
    const cleaned = giftCodeInput.trim().toUpperCase();
    if (!cleaned) return;
    setGiftBusy(true);
    setGiftFeedback(null);
    try {
      const res = await fetch("/api/gift-codes/redeem", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: cleaned }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        durationDays?: number;
        code?: string;
        message?: string;
      };
      if (!res.ok || !data.ok) {
        setGiftFeedback({
          type: "error",
          text: data.message || "Gift code invalid or already redeemed.",
        });
        return;
      }

      const days = data.durationDays ?? 30;
      const nowMs = Date.now();
      setPlan((prev) => ({
        ...prev,
        paidUntil: nowMs + days * 24 * 60 * 60 * 1000,
        paidSource: "gift",
        activeGiftCode: data.code ?? cleaned,
      }));
      setGiftFeedback({
        type: "success",
        text: data.message || `Pro unlocked for ${days} days!`,
      });
      setGiftCodeInput("");
      showToast(`Gift code activated (${days} days Pro)`);
      setTimeout(() => setGiftModalOpen(false), 1100);
    } catch {
      setGiftFeedback({
        type: "error",
        text: "Network error redeeming gift code.",
      });
    } finally {
      setGiftBusy(false);
    }
  }

  async function handleSubmitReport(e: FormEvent) {
    e.preventDefault();
    setRepBusy(true);
    try {
      const res = await fetch("/api/reports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ topic: repTopic, note: repNote }),
      });
      if (res.ok) {
        setRepTopic("");
        setRepNote("");
        setReportModalOpen(false);
        showToast("Report sent to PixelPeak team");
      } else {
        showToast("Please fill out both report fields");
      }
    } catch {
      showToast("Failed to submit report");
    } finally {
      setRepBusy(false);
    }
  }

  function handleSecretTrigger() {
    if (adminToken) {
      setAdminOpen(true);
    } else {
      setLockStep("pin");
    }
  }

  return (
    <div className="min-h-dvh text-slate-900 flex flex-col relative">
      {/* Live Moving Light Background Orbs */}
      <div className="fixed inset-0 pointer-events-none overflow-hidden z-0">
        <div className="pp-blob-1 absolute -top-16 -left-12 w-[280px] h-[280px] rounded-full blur-[50px] opacity-65" />
        <div className="pp-blob-2 absolute -bottom-20 -right-16 w-[310px] h-[310px] rounded-full blur-[50px] opacity-65" />
        <div className="pp-blob-3 absolute top-[38%] left-[55%] w-[240px] h-[240px] rounded-full blur-[50px] opacity-65" />
      </div>

      {/* Starting Scatter -> Combine + First-Time Welcome + Fill-Bar Loader */}
      <IntroOverlay
        visible={showIntro}
        isFirstVisit={isFirstVisit}
        runKey={introRunKey}
        onComplete={handleCompleteIntro}
      />

      {/* Top Navigation Bar — Clean 3-Zone Contract */}
      <header className="sticky top-0 z-30 bg-white/80 backdrop-blur-md border-b border-slate-900/10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
          <a
            href="#gallery"
            onClick={(e) => {
              e.preventDefault();
              setCategory("All");
              setSearch("");
            }}
            className="text-xl font-extrabold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            PixelPeak
          </a>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
            <a
              href="#gallery"
              onClick={(e) => {
                e.preventDefault();
                setCategory("All");
              }}
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Gallery
            </a>
            <button
              type="button"
              onClick={() => {
                setGiftFeedback(null);
                setGiftModalOpen(true);
              }}
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Gift Code
            </button>
            <button
              type="button"
              onClick={() => setReportModalOpen(true)}
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Report
            </button>
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setPayModalOpen(true)}
              className={`min-h-[40px] px-4 py-2 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                isPro
                  ? "bg-emerald-600 hover:bg-emerald-700 text-white"
                  : "bg-sky-600 hover:bg-sky-700 text-white shadow-sm"
              }`}
            >
              {isPro ? "Pro Active" : "Upgrade ₹99/mo"}
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main id="gallery" className="relative z-10 flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6 pb-20">
        {/* Animated Logo Stage Hero (No subtext) + Live Plan Status */}
        <section className="flex flex-col items-center text-center gap-4 pb-6 border-b border-slate-900/10">
          <div className="pp-logo-stage relative w-[min(520px,94vw)] py-5 px-7 rounded-[28px] overflow-hidden flex items-center justify-center border-2 border-white/90 shadow-lg">
            <h1 className="pp-home-logo-text relative z-10 text-[clamp(2.4rem,8vw,4rem)] font-black tracking-tight">
              PixelPeak
            </h1>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1 text-xs sm:text-sm text-slate-700 font-mono-tabular">
            <span
              className={
                planMode === "expired"
                  ? "text-rose-700 font-semibold"
                  : isPro
                    ? "text-emerald-700 font-semibold"
                    : "text-sky-700 font-semibold"
              }
            >
              {planMode === "pro"
                ? `Pro Plan: ${formatCountdown(remainingMs)}`
                : planMode === "gift"
                  ? `Gift Plan: ${formatCountdown(remainingMs)}`
                  : planMode === "trial"
                    ? `7-Day Trial: ${formatCountdown(remainingMs)}`
                    : "7-Day Trial Expired"}
            </span>
            <span aria-hidden="true" className="text-slate-400">
              ·
            </span>
            <span>
              {currentDailyCount}/{dailyLimit} Today
            </span>
            <span aria-hidden="true" className="text-slate-400">
              ·
            </span>
            <span>{isPro ? "4K Ultra HD + 720p" : "720p Unlocked"}</span>
            <span
              id="secretDot"
              role="button"
              tabIndex={0}
              title=""
              aria-label="Admin"
              onClick={handleSecretTrigger}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  handleSecretTrigger();
                }
              }}
              className="inline-block w-[2px] h-[2px] mx-[3px] rounded-full bg-black align-middle cursor-pointer"
            />
          </div>

          {/* Mobile Quick Links for Gift Code & Report */}
          <div className="flex md:hidden items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => {
                setGiftFeedback(null);
                setGiftModalOpen(true);
              }}
              className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5"
            >
              <Gift className="w-3.5 h-3.5 text-sky-600" />
              Gift Code
            </button>
            <button
              type="button"
              onClick={() => setReportModalOpen(true)}
              className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-800"
            >
              Report Issue
            </button>
          </div>
        </section>

        {/* Search & Category Filter Toolbar */}
        <section className="py-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search wallpapers (neon, nature, cars...)"
              aria-label="Search wallpapers"
              className="w-full min-h-[44px] pl-10 pr-4 py-2 rounded-xl border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-sky-600"
            />
          </div>

          <div
            className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-xl overflow-x-auto"
            role="tablist"
            aria-label="Wallpaper categories"
          >
            {dynamicCategories.map((cat) => (
              <button
                key={cat}
                type="button"
                role="tab"
                aria-selected={category === cat}
                onClick={() => setCategory(cat)}
                className={`min-h-[36px] px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  category === cat
                    ? "bg-white text-slate-900 shadow-sm"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {cat}
              </button>
            ))}
          </div>
        </section>

        {/* Wallpaper Grid */}
        {filteredWallpapers.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-2xl p-12 text-center">
            <p className="text-sm font-semibold text-slate-800">
              No wallpapers matched &ldquo;{search}&rdquo;
            </p>
            <button
              type="button"
              onClick={() => {
                setSearch("");
                setCategory("All");
              }}
              className="mt-3 min-h-[40px] px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-semibold"
            >
              Reset Filters
            </button>
          </div>
        ) : (
          <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4 sm:gap-5">
            {filteredWallpapers.map((wp) => {
              const isBroken = brokenImages[wp.id];
              return (
                <article
                  key={wp.id}
                  className="bg-white border border-slate-200 rounded-2xl overflow-hidden flex flex-col shadow-sm hover:shadow-md transition-shadow"
                >
                  <button
                    type="button"
                    onClick={() => setLightboxWp(wp)}
                    aria-label={`Preview ${wp.title}`}
                    className="relative aspect-[9/16] w-full overflow-hidden bg-slate-900 group cursor-pointer focus-visible:outline-2 focus-visible:outline-sky-600"
                  >
                    {wp.procedural ? (
                      <ProceduralWallpaper
                        theme={wp.procedural}
                        className="group-hover:scale-[1.03] transition-transform duration-300"
                      />
                    ) : wp.imageUrl && !isBroken ? (
                      <img
                        src={wp.imageUrl}
                        alt={wp.title}
                        referrerPolicy="no-referrer"
                        loading="lazy"
                        onError={() =>
                          setBrokenImages((prev) => ({ ...prev, [wp.id]: true }))
                        }
                        className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
                      />
                    ) : (
                      <div
                        className="w-full h-full flex flex-col items-center justify-center p-4 text-center text-white"
                        style={{
                          background: `linear-gradient(155deg, ${wp.palette[0]}, ${wp.palette[1]}, ${wp.palette[2]})`,
                        }}
                      >
                        <Sparkles className="w-6 h-6 opacity-80 mb-2" />
                        <span className="text-xs font-semibold">{wp.title}</span>
                      </div>
                    )}

                    <div className="absolute inset-0 bg-gradient-to-t from-black/45 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-opacity flex items-end justify-end p-3">
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-white">
                        <Eye className="w-3.5 h-3.5" />
                        Preview
                      </span>
                    </div>
                  </button>

                  <div className="p-3.5 flex-1 flex flex-col justify-between gap-3">
                    <div>
                      <h2 className="text-sm font-bold text-slate-900 truncate">
                        {wp.title}
                      </h2>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {wp.category}
                      </p>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        disabled={downloadingRes !== null}
                        onClick={() => void handleDownloadWithRes("720p", wp)}
                        className="min-h-[42px] px-2.5 py-2 rounded-xl bg-slate-900 hover:bg-sky-700 disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center justify-center gap-1 transition-colors whitespace-nowrap cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        720p
                      </button>
                      <button
                        type="button"
                        disabled={downloadingRes !== null}
                        onClick={() => void handleDownloadWithRes("4K", wp)}
                        className={`min-h-[42px] px-2.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1 transition-colors whitespace-nowrap cursor-pointer ${
                          isPro
                            ? "bg-emerald-600 hover:bg-emerald-700 text-white"
                            : "bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300"
                        }`}
                      >
                        {isPro ? (
                          <Download className="w-3.5 h-3.5" />
                        ) : (
                          <Lock className="w-3.5 h-3.5" />
                        )}
                        4K
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </section>
        )}
      </main>

      {/* Quiet Footer */}
      <footer className="relative z-10 border-t border-slate-900/10 bg-white/80 backdrop-blur-md py-5 px-4 sm:px-6">
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-4 text-xs text-slate-600">
          <span>PixelPeak · Mobile 9:16 Wallpaper Studio</span>
          <div className="flex flex-wrap items-center gap-4">
            <button
              type="button"
              onClick={() => replayIntro(false)}
              className="hover:text-slate-900 underline-offset-4 hover:underline cursor-pointer"
            >
              Replay Intro
            </button>
            <button
              type="button"
              onClick={() => replayIntro(true)}
              className="hover:text-slate-900 underline-offset-4 hover:underline cursor-pointer"
            >
              Reset Welcome
            </button>
            <button
              type="button"
              onClick={() => {
                setGiftFeedback(null);
                setGiftModalOpen(true);
              }}
              className="hover:text-slate-900 underline-offset-4 hover:underline cursor-pointer"
            >
              Redeem Gift Code
            </button>
            <button
              type="button"
              onClick={() => setReportModalOpen(true)}
              className="hover:text-slate-900 underline-offset-4 hover:underline cursor-pointer"
            >
              Report an Issue
            </button>
          </div>
        </div>
      </footer>

      {/* Lightbox Preview Modal */}
      {lightboxWp && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-md flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`Preview ${lightboxWp.title}`}
        >
          <div className="relative flex flex-col items-center max-w-sm w-full">
            <div className="w-full flex items-center justify-between text-white mb-3">
              <div>
                <h3 className="text-sm font-bold">{lightboxWp.title}</h3>
                <p className="text-xs text-slate-300">
                  {lightboxWp.category} · 9:16 Mobile Frame
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowClockOverlay((v) => !v)}
                  className="min-h-[36px] px-3 rounded-lg bg-white/15 hover:bg-white/25 text-xs font-medium text-white"
                >
                  {showClockOverlay ? "Hide Clock" : "Show Clock"}
                </button>
                <button
                  type="button"
                  onClick={() => setLightboxWp(null)}
                  aria-label="Close preview"
                  className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg bg-white/15 hover:bg-white/25 text-white"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="relative aspect-[9/16] w-full max-h-[70dvh] rounded-3xl overflow-hidden border-4 border-slate-800 shadow-2xl bg-slate-900">
              {lightboxWp.procedural ? (
                <ProceduralWallpaper theme={lightboxWp.procedural} />
              ) : (
                <img
                  src={lightboxWp.imageUrl}
                  alt={lightboxWp.title}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              )}

              {showClockOverlay && (
                <div className="absolute inset-x-0 top-10 text-center text-white pointer-events-none drop-shadow">
                  <div className="text-xs font-medium opacity-90">
                    Monday, November 30
                  </div>
                  <div className="text-5xl font-bold tracking-tight font-mono-tabular mt-1">
                    09:41
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => {
                const target = lightboxWp;
                setLightboxWp(null);
                setSelectedWp(target);
              }}
              className="mt-4 w-full min-h-[46px] px-5 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-sm font-semibold inline-flex items-center justify-center gap-2"
            >
              <Download className="w-4 h-4" />
              Download Wallpaper
            </button>
          </div>
        </div>
      )}

      {/* 1. Download Resolution Modal */}
      {selectedWp && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="pp-res-title"
        >
          <div className="w-full max-w-sm bg-white border border-slate-200 rounded-2xl p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-3 mb-4">
              <div>
                <h2
                  id="pp-res-title"
                  className="text-base font-bold text-slate-900"
                >
                  Select Resolution
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {selectedWp.title} · {currentDailyCount}/{dailyLimit} used today
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedWp(null)}
                aria-label="Close resolution modal"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-900"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2.5">
              <button
                type="button"
                disabled={downloadingRes !== null}
                onClick={() => void handleDownloadWithRes("720p")}
                className={`w-full min-h-[52px] px-4 py-3 rounded-xl border-2 flex items-center justify-between text-xs font-bold transition-colors cursor-pointer ${
                  planMode === "expired"
                    ? "border-amber-300 bg-amber-50 text-amber-900"
                    : "border-emerald-500 bg-emerald-50 text-emerald-900 hover:bg-emerald-100"
                }`}
              >
                <span>720p Standard (720×1280)</span>
                <span className="inline-flex items-center gap-1">
                  {planMode === "expired" ? (
                    <>
                      <Lock className="w-3.5 h-3.5" />
                      EXPIRED
                    </>
                  ) : downloadingRes === "720p" ? (
                    "SAVING..."
                  ) : (
                    <>
                      <Unlock className="w-3.5 h-3.5" />
                      UNLOCKED
                    </>
                  )}
                </span>
              </button>

              <button
                type="button"
                disabled={downloadingRes !== null}
                onClick={() => void handleDownloadWithRes("4K")}
                className={`w-full min-h-[52px] px-4 py-3 rounded-xl border-2 flex items-center justify-between text-xs font-bold transition-colors cursor-pointer ${
                  isPro
                    ? "border-emerald-500 bg-emerald-50 text-emerald-900 hover:bg-emerald-100"
                    : "border-amber-400 bg-amber-50 text-amber-900 hover:bg-amber-100"
                }`}
              >
                <span>4K Ultra HD (2160×3840)</span>
                <span className="inline-flex items-center gap-1">
                  {isPro ? (
                    downloadingRes === "4K" ? (
                      "SAVING..."
                    ) : (
                      <>
                        <Unlock className="w-3.5 h-3.5" />
                        UNLOCKED
                      </>
                    )
                  ) : (
                    <>
                      <Lock className="w-3.5 h-3.5" />
                      LOCKED
                    </>
                  )}
                </span>
              </button>
            </div>

            <div className="flex gap-2 mt-4">
              {!isPro && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedWp(null);
                    setGiftFeedback(null);
                    setGiftModalOpen(true);
                  }}
                  className="flex-1 min-h-[42px] px-3 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-800"
                >
                  Use Gift Code
                </button>
              )}
              <button
                type="button"
                onClick={() => setSelectedWp(null)}
                className="flex-1 min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 2. ₹99/mo UPI Payment + AI Verification Modal */}
      <PaymentModal
        open={payModalOpen}
        onClose={() => setPayModalOpen(false)}
        onToast={showToast}
        onSuccess={(planDays, _utr, msg) => {
          setPlan((prev) => ({
            ...prev,
            paidUntil: Date.now() + planDays * 24 * 60 * 60 * 1000,
            paidSource: "upi",
            activeGiftCode: null,
          }));
          showToast(msg);
          setTimeout(() => setPayModalOpen(false), 1200);
        }}
      />

      {/* 3. Gift Code Redeem Modal */}
      {giftModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="pp-gift-title"
        >
          <div className="w-full max-w-sm bg-white border border-slate-200 rounded-2xl p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-3 mb-2">
              <h2 id="pp-gift-title" className="text-base font-bold text-slate-900">
                Redeem PixelPeak Gift Code
              </h2>
              <button
                type="button"
                onClick={() => setGiftModalOpen(false)}
                aria-label="Close gift code modal"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-900"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-500 mb-4">
              Single-use inside PixelPeak. Unlocks the ₹99 Pro plan (4K Ultra HD &amp; 5 downloads/day).
            </p>
            <form onSubmit={handleRedeemGiftCode} className="space-y-3">
              <input
                type="text"
                required
                value={giftCodeInput}
                onChange={(e) => setGiftCodeInput(e.target.value)}
                placeholder="PP-FREE99-XXXXXX"
                className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 text-center font-mono-tabular text-sm font-bold uppercase text-slate-900 focus:outline-none focus:border-sky-600"
              />
              {giftFeedback && (
                <div
                  className={`rounded-xl px-3 py-2 text-xs font-medium border ${
                    giftFeedback.type === "error"
                      ? "bg-rose-50 text-rose-800 border-rose-200"
                      : "bg-emerald-50 text-emerald-800 border-emerald-200"
                  }`}
                >
                  {giftFeedback.text}
                </div>
              )}
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setGiftModalOpen(false)}
                  className="flex-1 min-h-[44px] rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={giftBusy}
                  className="flex-1 min-h-[44px] rounded-xl bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white text-xs font-semibold"
                >
                  {giftBusy ? "Checking..." : "Redeem Once"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 4. Report Modal */}
      {reportModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="pp-rep-title"
        >
          <div className="w-full max-w-sm bg-white border border-slate-200 rounded-2xl p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-3 mb-3">
              <h2 id="pp-rep-title" className="text-base font-bold text-slate-900">
                Report Issue
              </h2>
              <button
                type="button"
                onClick={() => setReportModalOpen(false)}
                aria-label="Close report modal"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-900"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSubmitReport} className="space-y-3">
              <input
                type="text"
                required
                value={repTopic}
                onChange={(e) => setRepTopic(e.target.value)}
                placeholder="Wallpaper or payment issue"
                className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 text-xs text-slate-900 focus:outline-none focus:border-sky-600"
              />
              <textarea
                required
                rows={3}
                value={repNote}
                onChange={(e) => setRepNote(e.target.value)}
                placeholder="Describe briefly..."
                className="w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-slate-50 text-xs text-slate-900 focus:outline-none focus:border-sky-600"
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setReportModalOpen(false)}
                  className="flex-1 min-h-[44px] rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={repBusy}
                  className="flex-1 min-h-[44px] rounded-xl bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white text-xs font-semibold"
                >
                  {repBusy ? "Sending..." : "Send"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 5 & 6. Admin Double-Lock Modals */}
      <AdminLockModals
        step={lockStep}
        onClose={() => setLockStep("closed")}
        onAdvanceToPattern={() => setLockStep("pattern")}
        onUnlocked={(token) => {
          setAdminToken(token);
          setLockStep("closed");
          setAdminOpen(true);
          showToast("Admin console unlocked");
        }}
      />

      {/* 7. Admin Panel Console */}
      <AdminPanelModal
        open={adminOpen}
        adminToken={adminToken}
        onClose={() => setAdminOpen(false)}
        onToast={showToast}
        onCatalogChanged={() => void fetchCustomCatalog()}
        onResetTrialLocal={() => {
          setPlan({
            trialStartedAt: Date.now(),
            trialDurationMs: SEVEN_DAYS_MS,
            paidUntil: null,
            paidSource: null,
            activeGiftCode: null,
            dailyDate: todayKey(),
            dailyCount: 0,
          });
          showToast("Reset to fresh 7-Day Trial (0/1 today)");
        }}
        onExpireTrialLocal={() => {
          setPlan((prev) => ({
            ...prev,
            trialStartedAt: Date.now() - SEVEN_DAYS_MS - 60000,
            paidUntil: null,
            paidSource: null,
            activeGiftCode: null,
          }));
          showToast("Simulated expired trial state");
        }}
      />

      {/* Top-Right Notification Box */}
      {toast && (
        <div
          id="ppNotif"
          role="status"
          aria-live="polite"
          className="fixed top-4 right-4 z-[2000] max-w-xs bg-slate-900 text-white px-4 py-2.5 rounded-xl text-xs font-semibold shadow-xl flex items-center gap-2"
        >
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{toast}</span>
        </div>
      )}
    </div>
  );
}
