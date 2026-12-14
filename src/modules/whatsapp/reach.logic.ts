import { STATUS_RANK } from "./campaign-report";
import { csvCell } from "./contact-book.service";

// "وصل لمين؟": أرقام كل الحملات (أو حملة واحدة) من حالات ميتا نفسها + ضغطات أزرار الرد السريع
export const REACH_FILTERS = ["all", "read", "delivered", "clicked", "failed"] as const;
export type ReachFilter = (typeof REACH_FILTERS)[number];

export interface StatusCount {
  status: string;
  count: number;
  clicked: number;
}
export interface ReachTotals {
  targeted: number;
  sent: number;
  delivered: number;
  read: number;
  clicked: number;
  failed: number;
  skipped: number;
}

// الأرقام تراكمية: اللي اتقرا محسوب في "اتسلّم" وفي "اتبعت". skipped = لغوا الاشتراك قبل الإرسال
export function reachTotals(rows: StatusCount[], skipped: number): ReachTotals {
  const t: ReachTotals = { targeted: skipped, sent: 0, delivered: 0, read: 0, clicked: 0, failed: 0, skipped };
  for (const r of rows) {
    t.targeted += r.count;
    t.clicked += r.clicked;
    if (r.status === "failed") {
      t.failed += r.count;
      continue;
    }
    const rank = STATUS_RANK[r.status] ?? 0;
    if (rank >= 1) t.sent += r.count;
    if (rank >= 2) t.delivered += r.count;
    if (rank >= 3) t.read += r.count;
  }
  return t;
}

// فلتر الشاشة ← حالات الرسالة ("تم الاستلام" بيشمل اللي اتقرا)
export function statusesFor(filter: ReachFilter): string[] | null {
  if (filter === "read") return ["read"];
  if (filter === "delivered") return ["delivered", "read"];
  if (filter === "failed") return ["failed"];
  return null;
}

// اسم الزرار اللي العميل داس عليه. payload الكاروسيل "card2_btn1" ← رقم البطاقة كمان
export function clickLabel(text: string, payload: string | undefined): string {
  const card = /^card(\d{1,2})_btn\d$/.exec(payload ?? "")?.[1];
  const label = text.trim().slice(0, 80) || "Button";
  return card ? `${label} · #${card}` : label;
}

export interface ReachRow {
  id: string;
  name: string | null;
  phone: string;
  campaignId: string | null;
  campaign: string | null;
  status: string;
  error: string | null;
  clickedButton: string | null;
  clickedAt: Date | null;
  at: Date;
}

export function reachCsv(rows: ReachRow[]): string {
  const head = ["Customer", "Phone", "Campaign", "Status", "Button clicked", "Clicked at", "Sent at", "Error"];
  const lines = rows.map((r) => [r.name ?? "", "+" + r.phone, r.campaign ?? "", r.status, r.clickedButton ?? "", r.clickedAt?.toISOString() ?? "", r.at.toISOString(), r.error ?? ""]);
  return "﻿" + [head, ...lines].map((l) => l.map(csvCell).join(",")).join("\r\n");
}
