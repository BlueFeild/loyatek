// إعدادات صفحة الحجز / المنيو اللي الزائر مسموح يشوفها (SEC-R-17). قايمة سماح مش قايمة منع:
// عمود جديد في الجدول مايطلعش للعامة غير لما حد يضيفه هنا بنفسه
export const PUBLIC_BOOKING_SETTINGS = [
  "id", "tenantId", "industry", "brandName", "logoDataUrl", "services", "openHour", "closeHour", "disabledHours", "weeklyHours", "holidays",
  "slotDurationMin", "address", "mapUrl", "customerCanChange", "customerChangeHours", "bufferMin", "peakFlag", "allocationMode", "themeColor",
  "paymentRequired", "paymentAmount", "servicePrices", "questions", "askCustomerEmail", "timezone", "pageTemplate", "pageStyle", "coverDataUrl",
  "heroTitle", "heroSubtitle", "serviceDetails",
] as const;

export const PUBLIC_MENU_SETTINGS = [
  "id", "tenantId", "brandName", "brandLogoDataUrl", "menuLayout", "dineInEnabled", "pickupEnabled", "tableNames", "prepTime", "themeColor",
  "paymentRequired", "currency", "pageTemplate", "pageFont", "coverDataUrl", "pageStyle", "openingHours",
] as const;

function pick<T extends object, K extends keyof T>(row: T, keys: readonly K[]): Pick<T, K> {
  const out = {} as Pick<T, K>;
  for (const k of keys) if (k in row) out[k] = row[k];
  return out;
}

export function publicBookingSettings<T extends Record<(typeof PUBLIC_BOOKING_SETTINGS)[number], unknown>>(row: T) {
  return pick(row, PUBLIC_BOOKING_SETTINGS);
}
export function publicMenuSettings<T extends Record<(typeof PUBLIC_MENU_SETTINGS)[number], unknown>>(row: T) {
  return pick(row, PUBLIC_MENU_SETTINGS);
}
