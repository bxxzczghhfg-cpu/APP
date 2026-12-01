export type ProceduralTheme =
  | "cosmic-eclipse"
  | "bauhaus-arch"
  | "nordic-horizon"
  | "prism-aurora";

export interface WallpaperItem {
  id: string;
  title: string;
  category: string;
  is4K: boolean;
  tags: string[];
  imageUrl?: string;
  procedural?: ProceduralTheme;
  palette: [string, string, string];
  isCustom?: boolean;
}

export type PlanMode = "trial" | "pro" | "gift" | "expired";

export interface PlanState {
  trialStartedAt: number;
  trialDurationMs: number;
  paidUntil: number | null;
  paidSource: "upi" | "gift" | null;
  activeGiftCode: string | null;
  dailyDate: string;
  dailyCount: number;
}

export interface GiftCodeRecord {
  code: string;
  durationDays: number;
  createdAt: string;
  redeemedAt: string | null;
  active: boolean;
}

export interface UsedUtrRecord {
  utr: string;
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

export interface DuplicateAttemptRecord {
  id: string;
  utr: string;
  reason: string;
  attemptedAt: string;
}

export interface ReportRecord {
  id: string;
  topic: string;
  note: string;
  createdAt: string;
  resolved: boolean;
}

export interface AdminOverviewData {
  giftCodes: GiftCodeRecord[];
  usedUtrs: UsedUtrRecord[];
  duplicateAttempts: DuplicateAttemptRecord[];
  reports: ReportRecord[];
  customWallpapers: Array<{
    id: string;
    title: string;
    category: string;
    is4K: boolean;
    imageUrl: string;
    createdAt: string;
  }>;
  stats: {
    totalDownloads: number;
    trialDownloads: number;
    proDownloads: number;
  };
}
