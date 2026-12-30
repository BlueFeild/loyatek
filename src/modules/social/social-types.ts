import { AppError } from "../../core/errors";

// النشر على السوشيال ميديا: العقود اللي الخدمات بتعتمد عليها (مش على Meta نفسها).
// كل منصة = class بينفّذ SocialPublisher، ونسخة وهمية للاختبارات

export const SOCIAL_PLATFORMS = ["FACEBOOK", "INSTAGRAM", "TIKTOK", "SNAPCHAT", "BLUESKY"] as const;
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];

export const SOCIAL_LIMITS = {
  captionMax: 5000,
  // حد انستجرام للكابشن
  instagramCaptionMax: 2200,
  imageMaxBytes: 8 * 1024 * 1024,
  videoMaxBytes: 100 * 1024 * 1024,
  // ألبوم الصور (انستجرام: carousel من 2 لـ 10)
  albumMin: 2,
  albumMax: 10,
  blueskyAlbumMax: 4,
  firstCommentMax: 2000,
  // أقصى ميعاد للجدولة
  scheduleMaxDays: 90,
  // بوست فضل PUBLISHING أكتر من كده (السيرفر اتعاد تشغيله) = اتقطع
  staleAfterMs: 20 * 60 * 1000,
} as const;

export const SOCIAL_MEDIA_TYPES: Record<string, "image" | "video"> = {
  "image/jpeg": "image",
  "image/png": "image",
  "video/mp4": "video",
  "video/quicktime": "video",
};

// حساب جاي من المنصة وقت الربط (قبل ما يتحفظ)
export interface DiscoveredAccount {
  platform: SocialPlatform;
  externalId: string;
  name: string;
  username: string | null;
  pictureUrl: string | null;
  parentId: string | null;
  accessToken: string;
  tokenExpiresAt: Date | null;
  // تيك توك بس
  refreshToken?: string | null;
  refreshExpiresAt?: Date | null;
}

export interface MetaConnection {
  accounts: DiscoveredAccount[];
  userToken: string;
  userTokenExpiresAt: Date | null;
}

// ربط Meta: الكود اللي رجع من نافذة فيسبوك → صفحات + حسابات انستجرام
export interface MetaAccountConnector {
  discoverAccounts(login: { code: string } | { accessToken: string }): Promise<DiscoveredAccount[]>;
  // نفس الربط + توكن المستخدم الطويل (للإعلانات المدفوعة)
  connect?(login: { code: string } | { accessToken: string }): Promise<MetaConnection>;
  // نخلّي الصفحة تبعت تعليقاتها ورسايلها على الـ webhook بتاعنا (مش إجباري - لو فشل الصندوق بيتحدّث بالمزامنة)
  subscribePage?(pageId: string, pageToken: string): Promise<void>;
}

export interface PublishAccount {
  platform: SocialPlatform;
  externalId: string;
  accessToken: string;
  username?: string | null;
}

export interface PublishMedia {
  kind: "image" | "video";
  // لينك عام (فيسبوك/انستجرام بيجيبوا الملف منه)
  url: string;
  mimeType?: string;
  // تيك توك بيترفعله الفيديو نفسه (من غير توثيق دومين)
  load?: () => Promise<Buffer>;
}

// نوع المحتوى: بوست عادي / ألبوم صور / ريلز (فيديو) / ستوري 24 ساعة
export const POST_KINDS = ["post", "album", "reel", "story"] as const;
export type PostKind = (typeof POST_KINDS)[number];

export interface PublishContent {
  caption: string;
  // أول ملف (أو الوحيد). الألبوم كله في items بالترتيب
  media: PublishMedia | null;
  items?: PublishMedia[];
  kind?: PostKind;
  // بيتكتب بعد ما البوست ينزل (فيسبوك وانستجرام بس)
  firstComment?: string;
  options?: PostOptions;
}

export interface PublishResult {
  externalPostId: string;
  permalink: string | null;
  // البوست نزل بس فيه حاجة صغيرة ماتمتش (مثلًا أول تعليق) - بتظهر للتاجر كملاحظة، مش كفشل
  note?: string | null;
}

export interface SocialPublisher {
  publish(account: PublishAccount, content: PublishContent): Promise<PublishResult>;
}

// ---------- تيك توك ----------

// تيك توك بيطلب إن التاجر يختار بنفسه (مفيش اختيار افتراضي) - شروط الـ Audit بتاعهم
export interface TikTokOptions {
  privacyLevel: string; // من creator_info: PUBLIC_TO_EVERYONE | MUTUAL_FOLLOW_FRIENDS | FOLLOWER_OF_CREATOR | SELF_ONLY
  allowComment: boolean;
  allowDuet: boolean;
  allowStitch: boolean;
  // إفصاح المحتوى التجاري
  brandOrganic: boolean; // "Your brand" - بيروّج لنشاطه هو
  brandedContent: boolean; // "Branded content" - إعلان مدفوع لطرف تاني
}

export interface PostOptions {
  tiktok?: TikTokOptions;
  // نسخة الصورة المقصوصة لانستجرام (4:5 أو 1:1) - فيسبوك وباقي المنصات بياخدوا الأصل
  instagramMediaId?: string;
  kind?: PostKind;
  // ملفات الألبوم بالترتيب (الأول = mediaId بتاع البوست)
  mediaIds?: string[];
  // نسخة انستجرام المقصوصة لكل صورة في الألبوم بنفس الترتيب (null = الأصل)
  instagramMediaIds?: (string | null)[];
  firstComment?: string;
}

export interface TikTokCreatorInfo {
  nickname: string;
  username: string;
  avatarUrl: string | null;
  privacyLevelOptions: string[];
  commentDisabled: boolean;
  duetDisabled: boolean;
  stitchDisabled: boolean;
  maxVideoDurationSec: number;
}

export interface RefreshedTokens {
  accessToken: string;
  tokenExpiresAt: Date;
  refreshToken: string;
  refreshExpiresAt: Date | null;
}

// ربط بصفحة دخول المنصة (OAuth): لينك الدخول → الكود → الحساب
export interface OAuthConnector {
  readonly enabled: boolean;
  authorizeUrl(state: string, redirectUri: string): string;
  exchangeCode(code: string, redirectUri: string): Promise<DiscoveredAccount>;
  refresh(refreshToken: string): Promise<RefreshedTokens>;
}

export interface SnapchatProfileReader {
  myProfile(accessToken: string): Promise<{ id: string; name: string; username: string | null; logoUrl: string | null }>;
}

export interface TikTokConnector extends OAuthConnector {
  creatorInfo(accessToken: string): Promise<TikTokCreatorInfo>;
}

// خطأ من المنصة. needsReconnect = التوكن مابقاش شغال (التاجر يربط تاني)
export class SocialPlatformError extends AppError {
  constructor(
    message: string,
    public readonly needsReconnect = false,
    // رقم الخطأ عند Meta (مثلًا 200 = صلاحية ناقصة، 100 = بيانات غلط)
    public readonly platformCode?: number
  ) {
    super(502, "SOCIAL_PLATFORM_ERROR", message);
  }
}

// ---------- صندوق التعليقات والرسايل ----------

export type InboxKind = "COMMENT" | "DM";

// تعليق أو رسالة جاية من المنصة (webhook أو مزامنة) بشكل موحّد
export interface InboxEvent {
  platform: "FACEBOOK" | "INSTAGRAM";
  // الصفحة / حساب انستجرام اللي الحدث وصله
  accountExternalId: string;
  kind: InboxKind;
  direction: "IN" | "OUT";
  externalId: string;
  threadKey: string;
  parentExternalId: string | null;
  postExternalId: string | null;
  postCaption: string | null;
  authorId: string | null;
  authorName: string | null;
  text: string;
  createdAt: Date;
  // رسالة خاصة: العميل داس زرار رد سريع (Quick reply) - الـ payload بتاعه
  replyId?: string | null;
}

export interface InboxAccount {
  platform: SocialPlatform;
  externalId: string;
  // انستجرام: صفحة فيسبوك المربوطة (الرسايل بتتبعت عن طريقها)
  parentId: string | null;
  accessToken: string;
}

// warnings = جزء ماقدرناش نجيبه (صلاحية ناقصة مثلًا) والباقي اتجاب عادي
export interface RecentInbox {
  events: InboxEvent[];
  warnings: string[];
}

export interface SocialInboxGateway {
  replyToComment(account: InboxAccount, commentId: string, text: string): Promise<{ id: string }>;
  sendDirectMessage(account: InboxAccount, recipientId: string, text: string): Promise<{ id: string }>;
  // رسالة خاصة بزراير رد سريع (السيناريوهات على انستجرام / ماسنجر)
  sendQuickReplies?(account: InboxAccount, recipientId: string, text: string, options: { id: string; title: string }[]): Promise<{ id: string }>;
  // رسالة خاصة لصاحب تعليق (Private Reply - مرة واحدة لكل تعليق، خلال 7 أيام منه)
  privateReply?(account: InboxAccount, commentId: string, text: string): Promise<{ id: string }>;
  // آخر التعليقات والرسايل (لو الـ webhook لسه مش شغال أو فاتنا حاجة)
  fetchRecent(account: InboxAccount): Promise<RecentInbox>;
  // اسم العميل (رسايل الـ webhook مابيجيش فيها الاسم)
  lookupName?(account: InboxAccount, userId: string): Promise<string | null>;
}

// Meta بتسمح بالرد على الرسايل الخاصة لحد 24 ساعة من آخر رسالة من العميل
export const DM_REPLY_WINDOW_MS = 24 * 60 * 60 * 1000;
