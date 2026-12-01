import "dotenv/config";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import express from "express";
import type { Request, Response, NextFunction } from "express";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === "production";

const SESSION_SECRET =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16
    ? process.env.SESSION_SECRET
    : crypto.randomBytes(32).toString("hex");

const PIN_DIGEST =
  "719687e671e5e359efc1abc42ac22d4720d03145bb3a6489aa675234d75697f0";
const PATTERN_DIGESTS = [
  "ac17f5525756a30727d7639188caa7ccab36243ff9217eb55373578c9beae631",
  "b94acfb8774cd973dbcae4306ce92b2dd630cfa88022c81ddb06293de04cbd40",
];

interface UsedUtrRecord {
  utr: string;
  screenshotHash?: string;
  amount: number;
  date: string;
  time: string;
  beneficiary?: string;
  bank?: string;
  accEnding?: string;
  aiSummary: string;
  status: "verified" | "revoked";
  createdAt: string;
}

interface DuplicateAttemptRecord {
  id: string;
  utr: string;
  reason: string;
  attemptedAt: string;
}

interface GiftCodeRecord {
  code: string;
  durationDays: number;
  createdAt: string;
  redeemedAt: string | null;
  active: boolean;
}

interface ReportRecord {
  id: string;
  topic: string;
  note: string;
  createdAt: string;
  resolved: boolean;
}

interface CustomWallpaperRecord {
  id: string;
  title: string;
  category: string;
  is4K: boolean;
  imageUrl: string;
  createdAt: string;
}

interface StoreData {
  usedUtrs: UsedUtrRecord[];
  duplicateAttempts: DuplicateAttemptRecord[];
  giftCodes: GiftCodeRecord[];
  reports: ReportRecord[];
  customWallpapers: CustomWallpaperRecord[];
  stats: {
    totalDownloads: number;
    trialDownloads: number;
    proDownloads: number;
  };
}

const DATA_DIR = path.resolve(process.cwd(), "data");
const STORE_PATH = path.resolve(DATA_DIR, "pixelpeak-store.json");

const defaultStore: StoreData = {
  usedUtrs: [],
  duplicateAttempts: [],
  giftCodes: [],
  reports: [],
  customWallpapers: [],
  stats: {
    totalDownloads: 0,
    trialDownloads: 0,
    proDownloads: 0,
  },
};

function loadStore(): StoreData {
  try {
    if (fs.existsSync(STORE_PATH)) {
      const raw = fs.readFileSync(STORE_PATH, "utf8");
      const parsed = JSON.parse(raw) as Partial<StoreData>;
      return {
        usedUtrs: Array.isArray(parsed.usedUtrs) ? parsed.usedUtrs : [],
        duplicateAttempts: Array.isArray(parsed.duplicateAttempts)
          ? parsed.duplicateAttempts
          : [],
        giftCodes: Array.isArray(parsed.giftCodes) ? parsed.giftCodes : [],
        reports: Array.isArray(parsed.reports) ? parsed.reports : [],
        customWallpapers: Array.isArray(parsed.customWallpapers)
          ? parsed.customWallpapers
          : [],
        stats: parsed.stats ?? {
          totalDownloads: 0,
          trialDownloads: 0,
          proDownloads: 0,
        },
      };
    }
  } catch {
    // Fall back to in-memory default store
  }
  return structuredClone(defaultStore);
}

const store: StoreData = loadStore();

function saveStore(): void {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(STORE_PATH, JSON.stringify(store, null, 2), "utf8");
  } catch {
    // Keep operating cleanly in memory if disk is ephemeral/read-only
  }
}

function sha256Hex(value: string): string {
  return crypto
    .createHash("sha256")
    .update(`pp_salt_v1:${value}`)
    .digest("hex");
}

function safeDigestEqual(aHex: string, bHex: string): boolean {
  const aBuf = Buffer.from(aHex, "utf8");
  const bBuf = Buffer.from(bHex, "utf8");
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

function signToken(payload: Record<string, unknown>, ttlMs: number): string {
  const data = {
    ...payload,
    exp: Date.now() + ttlMs,
  };
  const encoded = Buffer.from(JSON.stringify(data), "utf8").toString(
    "base64url",
  );
  const sig = crypto
    .createHmac("sha256", SESSION_SECRET)
    .update(encoded)
    .digest("base64url");
  return `${encoded}.${sig}`;
}

function verifyToken(
  token: string,
  expectedScope: string,
): Record<string, unknown> | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto
    .createHmac("sha256", SESSION_SECRET)
    .update(encoded)
    .digest("base64url");
  const sigBuf = Buffer.from(sig, "utf8");
  const expBuf = Buffer.from(expectedSig, "utf8");
  if (sigBuf.length !== expBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expBuf)) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8"),
    ) as Record<string, unknown>;
    if (typeof parsed.exp !== "number" || Date.now() > parsed.exp) {
      return null;
    }
    if (parsed.scope !== expectedScope) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  const auth = req.headers.authorization || "";
  if (!auth.startsWith("Bearer ")) {
    res.status(401).json({ ok: false, message: "Admin authorization required." });
    return;
  }
  const token = auth.slice(7).trim();
  const payload = verifyToken(token, "admin_session");
  if (!payload) {
    res
      .status(401)
      .json({ ok: false, message: "Admin session expired or invalid." });
    return;
  }
  next();
}

function isSafeImageUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.startsWith("/src/assets/")) return true;
  try {
    const u = new URL(trimmed);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

const app = express();
app.use(express.json({ limit: "12mb" }));

// Public catalog & stats
app.get("/api/catalog", (_req, res) => {
  res.json({
    ok: true,
    customWallpapers: store.customWallpapers,
    stats: store.stats,
  });
});

// Track download count
app.post("/api/downloads/track", (req, res) => {
  const tier = req.body?.tier === "pro" ? "pro" : "trial";
  store.stats.totalDownloads += 1;
  if (tier === "pro") {
    store.stats.proDownloads += 1;
  } else {
    store.stats.trialDownloads += 1;
  }
  saveStore();
  res.json({ ok: true, stats: store.stats });
});

// Server-side AI Payment Verification + 30-Min Window + Duplicate UTR/Screenshot Blocker
app.post("/api/verify-payment", async (req, res) => {
  try {
    const imageBase64 =
      typeof req.body?.imageBase64 === "string" ? req.body.imageBase64 : "";
    const mimeType =
      typeof req.body?.mimeType === "string" ? req.body.mimeType.trim() : "";
    const clientLocalTime =
      typeof req.body?.clientLocalTime === "string"
        ? req.body.clientLocalTime.trim().slice(0, 80)
        : "";

    const allowedMimes = ["image/png", "image/jpeg", "image/jpg", "image/webp"];
    if (!allowedMimes.includes(mimeType) || imageBase64.length < 100) {
      res.status(400).json({
        ok: false,
        message: "Please upload a valid UPI payment screenshot (PNG/JPG/WEBP).",
      });
      return;
    }

    const screenshotHash = sha256Hex(imageBase64);
    const existingScreenshot = store.usedUtrs.find(
      (entry) =>
        entry.screenshotHash === screenshotHash && entry.status === "verified",
    );
    if (existingScreenshot) {
      store.duplicateAttempts.unshift({
        id: crypto.randomUUID(),
        utr: existingScreenshot.utr,
        reason: `Duplicate screenshot blocked (originally verified ${existingScreenshot.createdAt})`,
        attemptedAt: new Date().toISOString(),
      });
      saveStore();
      res.status(409).json({
        ok: false,
        duplicate: true,
        message:
          "Duplicate screenshot blocked: this receipt has already been used to activate a plan.",
      });
      return;
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey || apiKey === "MY_GEMINI_API_KEY") {
      res.status(503).json({
        ok: false,
        message:
          "AI payment verifier requires a valid GEMINI_API_KEY configured in Settings > Secrets.",
      });
      return;
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });

    const currentUtcIso = new Date().toISOString();
    const currentIstTime = new Date().toLocaleString("en-IN", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    });

    const prompt = `Fast UPI payment verification for PixelPeak (Recipient: Davinder Kaur / HDFC Bank ••••1847 / PixelPeak / 9888982262-3@axl, Fixed Plan: ₹99 INR).
Current Server UTC Time: ${currentUtcIso}
Current IST Time (India Standard Time): ${currentIstTime}
${clientLocalTime ? `User Local Time: ${clientLocalTime}` : ""}

Inspect the uploaded screenshot carefully and extract/verify:
1. isPaymentScreenshot: true if this is a genuine UPI/bank payment receipt.
2. paymentStatus: "SUCCESS", "PENDING", "FAILED", or "UNKNOWN".
3. detectedAmount: numeric INR amount shown on receipt (must be >= 99).
4. detectedDate: payment date shown on receipt (YYYY-MM-DD or text, else empty string).
5. detectedTime: payment time shown on receipt (HH:MM or text, else empty string).
6. detectedUtr: extract the alphanumeric UTR / UPI Ref No. / Transaction ID visible in the screenshot (else empty string).
7. recipientAcceptable: true if payee matches Davinder Kaur, HDFC Bank 1847, PixelPeak, 9888982262-3@axl, 9888982262, or recipient is not clearly someone unrelated; false if clearly paid to an unrelated party.
8. within30Minutes: compare the visible payment date & time against Current IST Time or User Local Time. Return false ONLY if a clear payment date/time is visible on the screenshot and it is more than 30 minutes older than both Current IST Time and User Local Time (or from an earlier day); otherwise true.
9. detectedBeneficiary: visible recipient name on receipt (else "PixelPeak").
10. detectedBank: visible bank or UPI handle on receipt (else "UPI").
11. detectedAccEnding: last 4 digits if shown (else "").
12. reason: concise 1-sentence verdict.`;

    const verifyPromise = ai.models.generateContent({
      model: "gemini-4-hydrogen",
      contents: {
        parts: [
          {
            inlineData: {
              mimeType: mimeType === "image/jpg" ? "image/jpeg" : mimeType,
              data: imageBase64,
            },
          },
          { text: prompt },
        ],
      },
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            isPaymentScreenshot: { type: Type.BOOLEAN },
            paymentStatus: { type: Type.STRING },
            detectedAmount: { type: Type.NUMBER },
            detectedDate: { type: Type.STRING },
            detectedTime: { type: Type.STRING },
            detectedUtr: { type: Type.STRING },
            recipientAcceptable: { type: Type.BOOLEAN },
            within30Minutes: { type: Type.BOOLEAN },
            detectedBeneficiary: { type: Type.STRING },
            detectedBank: { type: Type.STRING },
            detectedAccEnding: { type: Type.STRING },
            reason: { type: Type.STRING },
          },
          required: [
            "isPaymentScreenshot",
            "paymentStatus",
            "detectedAmount",
            "detectedDate",
            "detectedTime",
            "detectedUtr",
            "recipientAcceptable",
            "within30Minutes",
            "detectedBeneficiary",
            "detectedBank",
            "detectedAccEnding",
            "reason",
          ],
        },
      },
    });

    const timeoutPromise = new Promise<never>((_, reject) => {
      setTimeout(
        () => reject(new Error("AI verification timed out (10s limit).")),
        9500,
      );
    });

    const response = await Promise.race([verifyPromise, timeoutPromise]);

    const rawText = (response.text ?? "{}").trim();
    const verdict = JSON.parse(rawText) as {
      isPaymentScreenshot: boolean;
      paymentStatus: string;
      detectedAmount: number;
      detectedDate: string;
      detectedTime: string;
      detectedUtr: string;
      recipientAcceptable: boolean;
      within30Minutes: boolean;
      detectedBeneficiary: string;
      detectedBank: string;
      detectedAccEnding: string;
      reason: string;
    };

    const statusUpper = (verdict.paymentStatus || "").toUpperCase();
    const paymentConfirmed =
      verdict.isPaymentScreenshot &&
      (statusUpper.includes("SUCCESS") ||
        statusUpper.includes("PAID") ||
        statusUpper.includes("COMPLET")) &&
      Number(verdict.detectedAmount) >= 99 &&
      verdict.recipientAcceptable;

    if (!paymentConfirmed) {
      res.status(422).json({
        ok: false,
        message:
          verdict.reason ||
          "AI verification could not confirm a successful ₹99 UPI payment to PixelPeak.",
        verdict,
      });
      return;
    }

    if (!verdict.within30Minutes) {
      res.status(422).json({
        ok: false,
        message:
          verdict.reason ||
          "Screenshot expired: payment screenshot must be uploaded within 30 minutes of payment.",
        verdict,
      });
      return;
    }

    const extractedUtr = (verdict.detectedUtr || "")
      .replace(/[^A-Za-z0-9]/g, "")
      .toUpperCase()
      .slice(0, 30);
    const finalUtr =
      extractedUtr.length >= 6
        ? extractedUtr
        : `PP-${screenshotHash.slice(0, 12).toUpperCase()}`;

    const existingUtr = store.usedUtrs.find(
      (entry) => entry.utr === finalUtr && entry.status === "verified",
    );
    if (existingUtr) {
      store.duplicateAttempts.unshift({
        id: crypto.randomUUID(),
        utr: finalUtr,
        reason: `Duplicate UTR blocked (originally verified ${existingUtr.createdAt})`,
        attemptedAt: new Date().toISOString(),
      });
      saveStore();
      res.status(409).json({
        ok: false,
        duplicate: true,
        message:
          "Duplicate UTR blocked: this transaction reference has already been used to activate a plan.",
      });
      return;
    }

    const nowIso = new Date().toISOString();
    const detectedDate = verdict.detectedDate?.trim() || nowIso.slice(0, 10);
    const detectedTime = verdict.detectedTime?.trim() || nowIso.slice(11, 16);

    store.usedUtrs.unshift({
      utr: finalUtr,
      screenshotHash,
      amount: 99,
      date: detectedDate,
      time: detectedTime,
      beneficiary: verdict.detectedBeneficiary?.trim() || "PixelPeak",
      bank: verdict.detectedBank?.trim() || "UPI",
      accEnding: verdict.detectedAccEnding?.trim() || "",
      aiSummary: verdict.reason,
      status: "verified",
      createdAt: nowIso,
    });
    saveStore();

    res.json({
      ok: true,
      planDays: 30,
      utr: finalUtr,
      detectedDate,
      detectedTime,
      message: `Verified ₹99 (${detectedDate} ${detectedTime})! ${verdict.reason}`,
    });
  } catch (err: unknown) {
    const msg =
      err instanceof Error ? err.message : "Payment verification error.";
    if (msg.includes("403") || msg.includes("API_KEY_INVALID")) {
      res.status(403).json({
        ok: false,
        message:
          "Invalid or missing GEMINI_API_KEY. Please check Settings > Secrets.",
      });
      return;
    }
    res.status(500).json({
      ok: false,
      message: `AI verification failed: ${msg}`,
    });
  }
});

// Single-use Gift Code Redemption
app.post("/api/gift-codes/redeem", (req, res) => {
  const code =
    typeof req.body?.code === "string"
      ? req.body.code.trim().toUpperCase()
      : "";
  if (!code) {
    res
      .status(400)
      .json({ ok: false, message: "Please enter a gift code." });
    return;
  }

  const record = store.giftCodes.find((g) => g.code === code);
  if (!record) {
    res.status(404).json({
      ok: false,
      message: "Gift code not found. Check spelling and try again.",
    });
    return;
  }

  if (!record.active || record.redeemedAt) {
    res.status(409).json({
      ok: false,
      message: "This gift code has already been redeemed (1-time use only).",
    });
    return;
  }

  record.redeemedAt = new Date().toISOString();
  record.active = false;
  saveStore();

  res.json({
    ok: true,
    code: record.code,
    durationDays: record.durationDays,
    message: `Gift code redeemed! Pro plan unlocked for ${record.durationDays} days.`,
  });
});

// Submit User Report
app.post("/api/reports", (req, res) => {
  const topic =
    typeof req.body?.topic === "string" ? req.body.topic.trim() : "";
  const note = typeof req.body?.note === "string" ? req.body.note.trim() : "";
  if (topic.length < 2 || note.length < 3) {
    res.status(400).json({
      ok: false,
      message: "Please provide both an issue topic and brief description.",
    });
    return;
  }

  const report: ReportRecord = {
    id: crypto.randomUUID(),
    topic: topic.slice(0, 120),
    note: note.slice(0, 600),
    createdAt: new Date().toISOString(),
    resolved: false,
  };
  store.reports.unshift(report);
  saveStore();
  res.json({ ok: true, id: report.id });
});

// Admin Double-Lock Step 1: Verify PIN
app.post("/api/admin/step1", (req, res) => {
  const pin = typeof req.body?.pin === "string" ? req.body.pin.trim() : "";
  if (!/^\d{4}$/.test(pin)) {
    res.status(400).json({ ok: false, message: "Enter a 4-digit PIN." });
    return;
  }

  const configuredPin = process.env.ADMIN_PIN?.trim();
  let matched = false;
  if (configuredPin && configuredPin.length > 0) {
    matched = safeDigestEqual(sha256Hex(pin), sha256Hex(configuredPin));
  } else {
    matched = safeDigestEqual(sha256Hex(pin), PIN_DIGEST);
  }

  if (!matched) {
    res.status(401).json({ ok: false, message: "Incorrect PIN." });
    return;
  }

  const step1Token = signToken({ scope: "admin_step1" }, 5 * 60 * 1000);
  res.json({ ok: true, step1Token });
});

// Admin Double-Lock Step 2: Verify Pattern (M)
app.post("/api/admin/step2", (req, res) => {
  const step1Token =
    typeof req.body?.step1Token === "string" ? req.body.step1Token : "";
  const verifiedStep1 = verifyToken(step1Token, "admin_step1");
  if (!verifiedStep1) {
    res.status(401).json({
      ok: false,
      message: "PIN step expired. Please enter PIN again.",
    });
    return;
  }

  const nodes = Array.isArray(req.body?.pattern)
    ? req.body.pattern.map((n: unknown) => Number(n))
    : [];
  const patternStr = nodes.join("-");
  const digest = sha256Hex(patternStr);
  const matched = PATTERN_DIGESTS.some((expected) =>
    safeDigestEqual(digest, expected),
  );

  if (!matched) {
    res.status(401).json({
      ok: false,
      message: "Pattern does not match. Draw M from bottom-left to bottom-right.",
    });
    return;
  }

  const adminToken = signToken({ scope: "admin_session" }, 4 * 60 * 60 * 1000);
  res.json({ ok: true, adminToken });
});

// Protected Admin Routes
app.get("/api/admin/overview", requireAdmin, (_req, res) => {
  res.json({
    ok: true,
    giftCodes: store.giftCodes,
    usedUtrs: store.usedUtrs,
    duplicateAttempts: store.duplicateAttempts,
    reports: store.reports,
    customWallpapers: store.customWallpapers,
    stats: store.stats,
  });
});

app.post("/api/admin/gift-codes", requireAdmin, (req, res) => {
  const unit =
    typeof req.body?.durationUnit === "string"
      ? req.body.durationUnit.toLowerCase()
      : "days";
  const rawVal = Number(req.body?.durationValue ?? req.body?.durationDays);
  const val = Number.isFinite(rawVal) && rawVal >= 1 ? Math.round(rawVal) : 30;
  const multiplier =
    unit === "weeks"
      ? 7
      : unit === "months"
        ? 30
        : unit === "years"
          ? 365
          : 1;
  const durationDays = Math.min(3650, Math.max(1, val * multiplier));

  const suffix = crypto.randomBytes(3).toString("hex").toUpperCase();
  const code = `PP-FREE99-${suffix}`;
  const record: GiftCodeRecord = {
    code,
    durationDays,
    createdAt: new Date().toISOString(),
    redeemedAt: null,
    active: true,
  };
  store.giftCodes.unshift(record);
  saveStore();
  res.json({ ok: true, giftCode: record });
});

app.delete("/api/admin/gift-codes/:code", requireAdmin, (req, res) => {
  const code = String(req.params.code || "").trim().toUpperCase();
  store.giftCodes = store.giftCodes.filter((g) => g.code !== code);
  saveStore();
  res.json({ ok: true });
});

app.post("/api/admin/utrs/:utr/revoke", requireAdmin, (req, res) => {
  const utr = String(req.params.utr || "").trim().toUpperCase();
  const target = store.usedUtrs.find((u) => u.utr === utr);
  if (target) {
    target.status = target.status === "verified" ? "revoked" : "verified";
    saveStore();
  }
  res.json({ ok: true });
});

app.patch("/api/admin/reports/:id", requireAdmin, (req, res) => {
  const id = String(req.params.id || "");
  const report = store.reports.find((r) => r.id === id);
  if (report) {
    report.resolved = !report.resolved;
    saveStore();
  }
  res.json({ ok: true });
});

app.post("/api/admin/wallpapers", requireAdmin, async (req, res) => {
  const title =
    typeof req.body?.title === "string" ? req.body.title.trim() : "";
  const rawCategory =
    typeof req.body?.category === "string" ? req.body.category.trim() : "";
  const imageUrl =
    typeof req.body?.imageUrl === "string" ? req.body.imageUrl.trim() : "";
  let is4K = Boolean(req.body?.is4K) || /\b4k\b/i.test(title);

  if (title.length < 2 || !isSafeImageUrl(imageUrl)) {
    res.status(400).json({
      ok: false,
      message: "Provide a title and valid http(s) or asset image URL.",
    });
    return;
  }

  let category = rawCategory;
  if (!category) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey || apiKey === "MY_GEMINI_API_KEY") {
      res.status(400).json({
        ok: false,
        message:
          "Enter a category manually or configure GEMINI_API_KEY in Settings > Secrets for AI auto-section.",
      });
      return;
    }

    try {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: { "User-Agent": "aistudio-build" },
        },
      });
      const response = await ai.models.generateContent({
        model: "gemini-4-hydrogen",
        contents: `Classify this mobile wallpaper title into the best single-word category.
Title: "${title}"
Existing categories: Nature, Cars, Bikes, Animals, Artistic, Flowers, Urban, Abstract.
If none fit well, create one clean Title-Case single-word category (e.g. Space, Anime, Gaming, Minimal).
Also indicate if the title implies 4K resolution.`,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              category: { type: Type.STRING },
              is4K: { type: Type.BOOLEAN },
            },
            required: ["category", "is4K"],
          },
        },
      });
      const parsed = JSON.parse((response.text ?? "{}").trim()) as {
        category?: string;
        is4K?: boolean;
      };
      category = (parsed.category || "Abstract").trim().split(/\s+/)[0] || "Abstract";
      is4K = is4K || Boolean(parsed.is4K);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "AI categorization failed.";
      res.status(500).json({
        ok: false,
        message: `AI auto-section failed: ${msg}`,
      });
      return;
    }
  }

  const normalizedCat =
    category.charAt(0).toUpperCase() + category.slice(1).toLowerCase();

  const item: CustomWallpaperRecord = {
    id: `custom-${crypto.randomUUID().slice(0, 8)}`,
    title: title.slice(0, 60),
    category: normalizedCat.slice(0, 30),
    is4K,
    imageUrl,
    createdAt: new Date().toISOString(),
  };
  store.customWallpapers.unshift(item);
  saveStore();
  res.json({ ok: true, wallpaper: item });
});

app.delete("/api/admin/wallpapers/:id", requireAdmin, (req, res) => {
  const id = String(req.params.id || "");
  store.customWallpapers = store.customWallpapers.filter((w) => w.id !== id);
  saveStore();
  res.json({ ok: true });
});

async function startServer() {
  if (!isProduction) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), "dist");
    app.use(express.static(distDir));
    app.get("/{*splat}", (_req, res) => {
      res.sendFile(path.resolve(distDir, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`PixelPeak server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
