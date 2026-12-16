// إيقاف هادي للسيرفر (تدقيق INFRA-003): لما Railway يبعت SIGTERM وقت نشر نسخة جديدة،
// السيرفر يبطّل ياخد طلبات جديدة، يخلّص اللي شغال، والـ jobs ماتبدأش دورة جديدة،
// وبعدين يقفل الاتصال بقاعدة البيانات. قبل كده العملية كانت بتتقفل في نص أي حاجة
let shuttingDown = false;

export function isShuttingDown(): boolean {
  return shuttingDown;
}

export function markShuttingDown(): void {
  shuttingDown = true;
}

// شغل في الخلفية (job أو حملة) بنستناه وقت الإيقاف قبل ما نقفل قاعدة البيانات (OPS-R-19)
const work = new Set<Promise<unknown>>();

export function trackWork<T>(p: Promise<T>): Promise<T> {
  const safe = p.catch(() => undefined);
  work.add(safe);
  void safe.finally(() => work.delete(safe));
  return p;
}

// بنعيد الفحص لأن شغل ممكن يبدأ شغل تاني وهو بيخلص (بوست متكرر مثلًا)
export async function pendingWork(): Promise<void> {
  while (work.size > 0) await Promise.allSettled([...work]);
}
