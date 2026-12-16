// MyDouyin · cum.st (OnlyHaven) 插件 v0.1（MyDouyin moejs 插件运行时）
// 能力：
//   - 创作者目录、创作者主页、创作者与作品联合搜索、直链粘贴（cum.st/creators/<service>/<id>[/post/<postId>] 或 <service>/<id>）
//   - 视频作品多清晰度切线（原画 / 1080P / 720P / 240P）、多视频附件自动展开选集、Range 流式播放
//   - 纯图片作品 & 纯图片创作者走 content_kind="gallery" 高清原图左右翻页浏览
//   - 视频创作者点开直接进入播放器并分页列出全部视频作品，同时在 variants 展示相似创作者
//   - 免登录即可使用；可选在「会话 / 额度」导入订阅创作者列表，在首页顶部置顶展示

import type {
  AuthInfo,
  BrowsePage,
  BrowseQuery,
  CatalogCard,
  ChannelSpec,
  EpisodeItem,
  EpisodePage,
  EpisodeResolve,
  FeedSection,
  FilterGroup,
  GalleryImage,
  HomeFeed,
  LineOption,
  ResolvedStream,
  SeasonVariant,
  Suggestion,
  WorkDetail,
} from "../types/mydouyin-plugin";

const DEFAULT_SITE = "https://cum.st";
const CDN_BASE = "https://cdn.cum.st";
const IMG_BASE = "https://img.cum.st";
const USER_AGENT = "Mozilla/5.0 MyDouyin-CumSt-Plugin/0.1";
const CFG_COOKIE = "cumsubs";
const CFG_ORIGIN = "https://config.cumst.local";

const PAGE_DEFAULT = 24;
const MAX_GALLERY_IMAGES = 120;
const MAX_CACHE = 240;

const VALID_SERVICES = ["onlyfans", "fansly", "patreon"];

interface SubscribedCreator {
  service: string;
  id: string;
  name: string;
}

interface AttachmentVariant {
  name: string;
  bytes?: number;
}

interface PostAttachment {
  position?: number;
  id?: string;
  sha256?: string;
  kind?: string;
  mimeType?: string;
  originalFilename?: string;
  width?: number | null;
  height?: number | null;
  durationMs?: number | null;
  bytes?: number;
  storageKey?: string;
  variants?: AttachmentVariant[];
  hasPreview?: boolean;
}

interface PostRow {
  id: string;
  service: string;
  creatorId?: string;
  creatorName?: string;
  title?: string | null;
  caption?: string | null;
  captionText?: string | null;
  added?: number;
  published?: number;
  bookmarked?: number;
  score?: number;
  attachments?: PostAttachment[];
  tags?: string[];
  creatorTags?: string[];
}

interface CreatorRow {
  id: string;
  name: string;
  displayName?: string;
  service: string;
  indexed?: number;
  updated?: number;
  contentUpdated?: number;
  bookmarked?: number;
  dmCount?: number;
  postCount?: number;
  videoCount?: number;
  imageCount?: number;
  gender?: string | null;
  creatorTags?: string[];
  communityTags?: string[];
}

interface NormalizedAttachment {
  index: number;
  mediaKind: "video" | "audio" | "image";
  storageKey: string;
  thumbUrl: string;
  originalUrl: string;
  originalExt: string;
  filename: string;
  durationMs: number;
  width: number;
  height: number;
  lines: LineOption[];
}

type ParsedId =
  | { kind: "creator"; service: string; creatorId: string }
  | { kind: "post"; service: string; creatorId: string; postId: string }
  | { kind: "attachment"; service: string; creatorId: string; postId: string; attIdx: number };

const postCache: Record<string, PostRow> = {};
const postCacheOrder: string[] = [];

function siteBase(): string {
  try {
    const cfg = host.config();
    const b = String((cfg && cfg.baseUrl) || "").trim();
    if (b) return b.replace(/\/+$/, "");
  } catch (_e) {}
  return DEFAULT_SITE;
}

function cdnBase(): string {
  const s = siteBase();
  if (s !== DEFAULT_SITE) return s;
  return CDN_BASE;
}

function imgBase(): string {
  const s = siteBase();
  if (s !== DEFAULT_SITE) return s;
  return IMG_BASE;
}

function cachePost(service: string, creatorId: string, post: PostRow): void {
  if (!post || !post.id) return;
  const key = service + "/" + creatorId + "/" + post.id;
  if (!postCache[key]) {
    postCacheOrder.push(key);
    while (postCacheOrder.length > MAX_CACHE) {
      const oldest = postCacheOrder.shift();
      if (oldest) delete postCache[oldest];
    }
  }
  postCache[key] = post;
}

function getCachedPost(service: string, creatorId: string, postId: string): PostRow | null {
  return postCache[service + "/" + creatorId + "/" + postId] || null;
}

// ---------- 文本与格式化工具 ----------

function decodeHtml(raw: string): string {
  return String(raw || "")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#([0-9]+);/gi, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&");
}

function stripHtml(raw: string): string {
  return decodeHtml(
    String(raw || "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/p>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
  )
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function humanSize(bytes: number | undefined): string {
  const n = Number(bytes || 0);
  if (!n || !isFinite(n)) return "";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = n;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  return (u === 0 ? String(v) : v.toFixed(v >= 100 ? 0 : v >= 10 ? 1 : 2)) + " " + units[u];
}

function humanDuration(ms: number | undefined): string {
  const totalSec = Math.floor(Number(ms || 0) / 1000);
  if (!totalSec || totalSec <= 0) return "";
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const p = (x: number) => (x < 10 ? "0" + x : String(x));
  return h > 0 ? h + ":" + p(m) + ":" + p(s) : m + ":" + p(s);
}

function serviceLabel(service: string): string {
  const s = String(service || "").toLowerCase();
  if (s === "onlyfans") return "OnlyFans";
  if (s === "fansly") return "Fansly";
  if (s === "patreon") return "Patreon";
  return service;
}

function extOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i >= 0 ? name.slice(i + 1).toLowerCase() : "";
}

function audioUrlKind(ext: string): string {
  if (ext === "mp3" || ext === "aac" || ext === "m4a" || ext === "ogg" || ext === "flac") {
    return ext;
  }
  return "audio";
}

function normalizeServiceFilter(raw: string | undefined): string {
  const s = String(raw || "").trim().toLowerCase();
  if (VALID_SERVICES.indexOf(s) >= 0) return s;
  return "";
}

// ---------- URL / 目标解析（支持创作者链接、帖子链接、service/id 简写） ----------

function parseTargetInput(
  input: string
):
  | { kind: "creator"; service: string; creatorId: string }
  | { kind: "post"; service: string; creatorId: string; postId: string }
  | null {
  const raw = String(input || "").trim();
  if (!raw) return null;

  // https://cum.st/(zh/)?creators/<service>/<creatorId>/post/<postId>
  let m = raw.match(
    /cum\.st\/(?:[a-z]{2}\/)?(?:creators\/)?(onlyfans|fansly|patreon)\/(?:user\/)?([^/?#\s]+)\/post\/([^/?#\s]+)/i
  );
  if (m) {
    return { kind: "post", service: m[1].toLowerCase(), creatorId: m[2], postId: m[3] };
  }

  // https://cum.st/(zh/)?creators/<service>/<creatorId>
  m = raw.match(
    /cum\.st\/(?:[a-z]{2}\/)?(?:creators\/)?(onlyfans|fansly|patreon)\/(?:user\/)?([^/?#\s]+)/i
  );
  if (m) {
    return { kind: "creator", service: m[1].toLowerCase(), creatorId: m[2] };
  }

  // <service>/<creatorId>/<postId>
  m = raw.match(/^(onlyfans|fansly|patreon)\/([A-Za-z0-9._:-]+)\/([A-Za-z0-9._:-]+)$/i);
  if (m) {
    return { kind: "post", service: m[1].toLowerCase(), creatorId: m[2], postId: m[3] };
  }

  // <service>/<creatorId>
  m = raw.match(/^(onlyfans|fansly|patreon)\/([A-Za-z0-9._:-]+)$/i);
  if (m) {
    return { kind: "creator", service: m[1].toLowerCase(), creatorId: m[2] };
  }
  return null;
}

// ---------- 安全 ID 编解码（不含 "|"，兼容 MyDouyin Core） ----------

function makeCreatorId(service: string, creatorId: string): string {
  return "cr::" + encodeURIComponent(service) + "::" + encodeURIComponent(creatorId);
}

function makePostId(service: string, creatorId: string, postId: string): string {
  return (
    "pt::" +
    encodeURIComponent(service) +
    "::" +
    encodeURIComponent(creatorId) +
    "::" +
    encodeURIComponent(postId)
  );
}

function makeAttachmentToken(
  service: string,
  creatorId: string,
  postId: string,
  attIdx: number
): string {
  return (
    "at::" +
    encodeURIComponent(service) +
    "::" +
    encodeURIComponent(creatorId) +
    "::" +
    encodeURIComponent(postId) +
    "::" +
    String(attIdx)
  );
}

function dec(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch (_e) {
    return s;
  }
}

function parseId(raw: string): ParsedId | null {
  const s = String(raw || "").trim();
  if (!s) return null;
  const parts = s.split("::");
  if (parts[0] === "cr" && parts.length >= 3) {
    return { kind: "creator", service: dec(parts[1]), creatorId: dec(parts[2]) };
  }
  if (parts[0] === "pt" && parts.length >= 4) {
    return {
      kind: "post",
      service: dec(parts[1]),
      creatorId: dec(parts[2]),
      postId: dec(parts[3]),
    };
  }
  if (parts[0] === "at" && parts.length >= 5) {
    return {
      kind: "attachment",
      service: dec(parts[1]),
      creatorId: dec(parts[2]),
      postId: dec(parts[3]),
      attIdx: Math.max(0, parseInt(parts[4], 10) || 0),
    };
  }
  const target = parseTargetInput(s);
  if (target) return target;
  return null;
}

// ---------- 订阅创作者（可选，存在独立域 Cookie 中） ----------

function readCookieValue(header: string, name: string): string {
  if (!header) return "";
  const parts = header.split(";");
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i].trim();
    if (p.indexOf(name + "=") === 0) return p.slice(name.length + 1);
  }
  return "";
}

function decodeSubscriptions(val: string): SubscribedCreator[] {
  if (!val) return [];
  try {
    const arr = JSON.parse(decodeURIComponent(val));
    if (!Array.isArray(arr)) return [];
    const out: SubscribedCreator[] = [];
    for (let i = 0; i < arr.length; i++) {
      const it = arr[i];
      if (!it || !it.service || !it.id) continue;
      out.push({
        service: String(it.service).toLowerCase(),
        id: String(it.id),
        name: String(it.name || it.service + "/" + it.id),
      });
    }
    return out;
  } catch (_e) {
    return [];
  }
}

function subscriptions(): SubscribedCreator[] {
  let header = "";
  try {
    header = String(host.getCookieHeader(CFG_ORIGIN) || "");
  } catch (_e) {
    header = "";
  }
  return decodeSubscriptions(readCookieValue(header, CFG_COOKIE));
}

function saveSubscriptions(list: SubscribedCreator[]): void {
  try {
    host.clearCookies();
  } catch (_e) {}
  if (!list.length) return;
  host.importCookie(CFG_COOKIE + "=" + encodeURIComponent(JSON.stringify(list)), CFG_ORIGIN);
}

function parseSubscriptions(raw: string): SubscribedCreator[] {
  let text = String(raw || "").trim();
  if (!text) throw new Error("请粘贴创作者链接（如 https://cum.st/creators/patreon/6255090 或 patreon/6255090）");
  if (/^cookie\s*:/i.test(text)) text = text.replace(/^cookie\s*:/i, "").trim();

  const direct = readCookieValue(text, CFG_COOKIE);
  if (direct) {
    const list = decodeSubscriptions(direct);
    if (list.length) return list;
  }

  if (text.charAt(0) === "[" || text.charAt(0) === "{") {
    const arr = JSON.parse(text);
    const items = Array.isArray(arr) ? arr : [arr];
    const out: SubscribedCreator[] = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i] || {};
      if (it.url || it.creator_url) {
        const parsed = parseTargetInput(String(it.url || it.creator_url));
        if (parsed) {
          out.push({
            service: parsed.service,
            id: parsed.creatorId,
            name: String(it.name || parsed.service + "/" + parsed.creatorId),
          });
          continue;
        }
      }
      if (it.service && it.id) {
        out.push({
          service: String(it.service).toLowerCase(),
          id: String(it.id),
          name: String(it.name || it.service + "/" + it.id),
        });
      }
    }
    if (!out.length) throw new Error("JSON 中没有有效的创作者配置");
    return out;
  }

  let lines = text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s.charAt(0) !== "#");
  if (lines.length === 1 && lines[0].indexOf(";") >= 0) {
    lines = lines[0]
      .split(";")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }

  const out: SubscribedCreator[] = [];
  const seen: Record<string, boolean> = {};
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let customName = "";
    let targetRaw = line;
    if (line.indexOf("|") >= 0) {
      const seg = line.split("|").map((s) => s.trim());
      if (parseTargetInput(seg[0])) {
        targetRaw = seg[0];
        customName = seg[1] || "";
      } else {
        customName = seg[0] || "";
        targetRaw = seg[1] || "";
      }
    } else if (/^creator_url\s*=/i.test(line)) {
      targetRaw = line.replace(/^creator_url\s*=/i, "").trim();
    }
    const parsed = parseTargetInput(targetRaw);
    if (!parsed) {
      throw new Error(
        "第 " + (i + 1) + " 行无法识别创作者，示例：patreon/6255090 或 https://cum.st/creators/patreon/6255090"
      );
    }
    const key = parsed.service + "/" + parsed.creatorId;
    if (seen[key]) continue;
    seen[key] = true;
    out.push({
      service: parsed.service,
      id: parsed.creatorId,
      name: customName || key,
    });
  }
  if (!out.length) throw new Error("没有解析到有效的创作者");
  return out;
}

// ---------- API 请求层 ----------

async function apiGet<T>(pathAndQuery: string): Promise<T> {
  const url = siteBase() + pathAndQuery;
  const res = await fetch(url, {
    headers: {
      "User-Agent": USER_AGENT,
      Referer: DEFAULT_SITE + "/",
      Accept: "application/json",
    },
  });
  if (!res.ok) {
    throw new Error("cum.st API 返回 HTTP " + res.status);
  }
  return (await res.json()) as T;
}

function creatorAvatarUrl(service: string, id: string, updated?: number): string {
  const base =
    imgBase() + "/creator/" + encodeURIComponent(service) + "/" + encodeURIComponent(id) + "/avatar.webp";
  return updated ? base + "?v=" + updated : base;
}

function creatorHeaderUrl(service: string, id: string, updated?: number): string {
  const base =
    imgBase() + "/creator/" + encodeURIComponent(service) + "/" + encodeURIComponent(id) + "/header.webp";
  return updated ? base + "?v=" + updated : base;
}

function thumbUrlFor(storageKey: string): string {
  return imgBase() + "/thumbnail/" + encodeURIComponent(storageKey) + "/preview.webp";
}

function mediaUrlFor(storageKey: string, variantName: string): string {
  return cdnBase() + "/media/" + encodeURIComponent(storageKey) + "/" + encodeURIComponent(variantName);
}

// ---------- 附件与清晰度解析 ----------

function variantPriority(name: string): { id: string; label: string; weight: number } {
  const lower = name.toLowerCase();
  if (/^original\./.test(lower)) return { id: "original", label: "原画", weight: 100 };
  const qm = lower.match(/^(\d{3,4}p)\./);
  if (qm) {
    const q = qm[1];
    const num = parseInt(q, 10) || 0;
    return { id: q, label: q.toUpperCase(), weight: Math.min(99, Math.max(20, Math.floor(num / 10))) };
  }
  return { id: "direct", label: "直链", weight: 50 };
}

function inferAttachmentKind(att: PostAttachment, variants: AttachmentVariant[]): "video" | "audio" | "image" {
  // 注意：cum.st 中 kind="gif" 的附件变体可能是 original.mp4，必须优先看实际变体扩展名
  for (let i = 0; i < variants.length; i++) {
    const n = String(variants[i].name || "").toLowerCase();
    if (/\.(mp4|webm|m4v|mov|m3u8|flv|mkv)$/i.test(n)) return "video";
  }
  for (let i = 0; i < variants.length; i++) {
    const n = String(variants[i].name || "").toLowerCase();
    if (/\.(mp3|flac|m4a|aac|ogg|wav|opus)$/i.test(n)) return "audio";
  }
  const k = String(att.kind || "").toLowerCase();
  const mime = String(att.mimeType || "").toLowerCase();
  if (k === "video" || mime.indexOf("video/") === 0) return "video";
  if (k === "audio" || mime.indexOf("audio/") === 0) return "audio";
  return "image";
}

function normalizeAttachments(post: PostRow): NormalizedAttachment[] {
  const raw = Array.isArray(post.attachments) ? post.attachments : [];
  const out: NormalizedAttachment[] = [];
  for (let i = 0; i < raw.length; i++) {
    const att = raw[i];
    const sk = String((att && (att.storageKey || att.sha256)) || "").trim();
    if (!sk) continue;
    const variants = Array.isArray(att.variants) ? att.variants.filter((v) => v && v.name) : [];
    const mediaKind = inferAttachmentKind(att, variants);
    const thumb = thumbUrlFor(sk);

    // 选出原画 / 默认变体
    let primaryName = "";
    for (let j = 0; j < variants.length; j++) {
      if (/^original\./i.test(variants[j].name)) {
        primaryName = variants[j].name;
        break;
      }
    }
    if (!primaryName && variants.length > 0) primaryName = variants[0].name;

    const originalUrl = primaryName ? mediaUrlFor(sk, primaryName) : thumb;
    const originalExt = extOf(primaryName || String(att.originalFilename || ""));

    const lines: LineOption[] = [];
    if (mediaKind === "video" || mediaKind === "audio") {
      for (let j = 0; j < variants.length; j++) {
        const v = variants[j];
        const vExt = extOf(v.name);
        if (mediaKind === "video" && !/^(mp4|webm|m4v|mov|flv|m3u8|mkv)$/.test(vExt)) continue;
        const meta = variantPriority(v.name);
        const sz = humanSize(v.bytes);
        lines.push({
          id: meta.id + "-" + j,
          provider_id: meta.id,
          label: sz ? meta.label + " · " + sz : meta.label,
          quality: meta.label,
          url: mediaUrlFor(sk, v.name),
          url_kind: mediaKind === "audio" ? audioUrlKind(vExt) : vExt === "flv" ? "flv" : "mp4",
          resolve_required: false,
          preference_weight: meta.weight,
        });
      }
      lines.sort((a, b) => (b.preference_weight || 0) - (a.preference_weight || 0));
      if (!lines.length && primaryName) {
        lines.push({
          id: "direct",
          provider_id: "original",
          label: "原画直链",
          quality: "原画",
          url: originalUrl,
          url_kind: mediaKind === "audio" ? audioUrlKind(originalExt) : "mp4",
          resolve_required: false,
          preference_weight: 100,
        });
      }
    }

    out.push({
      index: out.length,
      mediaKind: mediaKind,
      storageKey: sk,
      thumbUrl: thumb,
      originalUrl: originalUrl,
      originalExt: originalExt,
      filename: String(att.originalFilename || "").trim(),
      durationMs: Number(att.durationMs || 0),
      width: Number(att.width || 0),
      height: Number(att.height || 0),
      lines: lines,
    });
  }
  return out;
}

// ---------- 卡片构造（创作者卡片 & 作品卡片） ----------

function creatorCard(c: CreatorRow): CatalogCard {
  const title = String(c.displayName || c.name || c.id).trim();
  const vidN = Number(c.videoCount || 0);
  const imgN = Number(c.imageCount || 0);
  const postN = Number(c.postCount || 0);
  const isGalleryOnly = vidN === 0 && imgN > 0;
  const bits: string[] = [];
  if (vidN > 0) bits.push(vidN + " 视频");
  if (imgN > 0) bits.push(imgN + " 图");
  if (!bits.length && postN > 0) bits.push(postN + " 作品");
  const tags = Array.isArray(c.creatorTags) ? c.creatorTags.slice(0, 3) : [];
  return {
    id: makeCreatorId(c.service, c.id),
    title: title,
    content_kind: isGalleryOnly ? "gallery" : "",
    area: serviceLabel(c.service),
    genres: tags.length ? tags : ["创作者"],
    poster_url: creatorAvatarUrl(c.service, c.id, c.updated),
    backdrop_url: creatorHeaderUrl(c.service, c.id, c.updated),
    remarks: bits.join(" · ") || "创作者",
    description:
      title +
      " (" +
      serviceLabel(c.service) +
      "/" +
      c.id +
      ")" +
      (postN ? " · " + postN + " 篇作品" : ""),
    heat_value: Number(c.bookmarked || 0),
    playable: !isGalleryOnly,
  };
}

function postTitleOf(post: PostRow): string {
  const raw = String(post.title || post.captionText || stripHtml(post.caption || "") || "").replace(
    /\s+/g,
    " "
  ).trim();
  if (!raw) return "作品 #" + post.id;
  return raw.length > 64 ? raw.slice(0, 63) + "…" : raw;
}

function postCard(post: PostRow, fallbackService?: string, fallbackCreatorId?: string): CatalogCard | null {
  const service = String(post.service || fallbackService || "").toLowerCase();
  const creatorId = String(post.creatorId || fallbackCreatorId || "");
  if (!service || !creatorId || !post.id) return null;

  const atts = normalizeAttachments(post);
  if (!atts.length) return null;

  cachePost(service, creatorId, {
    ...post,
    service: service,
    creatorId: creatorId,
  });

  let vidCount = 0;
  let audioCount = 0;
  let imgCount = 0;
  let maxDurMs = 0;
  let cover = "";
  for (let i = 0; i < atts.length; i++) {
    const a = atts[i];
    if (!cover) cover = a.thumbUrl || a.originalUrl;
    if (a.mediaKind === "video") {
      vidCount++;
      if (a.durationMs > maxDurMs) maxDurMs = a.durationMs;
    } else if (a.mediaKind === "audio") {
      audioCount++;
      if (a.durationMs > maxDurMs) maxDurMs = a.durationMs;
    } else {
      imgCount++;
    }
  }

  const playable = vidCount > 0 || audioCount > 0;
  const contentKind = !playable ? "gallery" : vidCount === 0 && audioCount > 0 ? "audio" : "";
  const bits: string[] = [];
  if (vidCount > 0) bits.push(vidCount > 1 ? vidCount + " 视频" : "视频");
  if (maxDurMs > 0) bits.push(humanDuration(maxDurMs));
  if (audioCount > 0) bits.push(audioCount + " 音频");
  if (imgCount > 0) bits.push(imgCount + " 图");

  const tags = Array.isArray(post.tags) && post.tags.length ? post.tags.slice(0, 3) : [];
  const creatorLabel = post.creatorName ? post.creatorName : serviceLabel(service);

  return {
    id: makePostId(service, creatorId, post.id),
    title: postTitleOf(post),
    content_kind: contentKind,
    area: creatorLabel,
    genres: tags.length ? tags : [serviceLabel(service)],
    actors: post.creatorName ? [post.creatorName] : [],
    poster_url: cover,
    remarks: bits.join(" · "),
    description: String(post.captionText || stripHtml(post.caption || "")).trim(),
    heat_value: Number(post.bookmarked || post.score || 0),
    playable: playable,
  };
}

// ---------- 频道配置（与 manifest.json 一致） ----------

const SERVICE_FILTER: FilterGroup = {
  key: "area",
  label: "平台",
  options: [
    { value: "", label: "全部平台" },
    { value: "onlyfans", label: "OnlyFans" },
    { value: "fansly", label: "Fansly" },
    { value: "patreon", label: "Patreon" },
  ],
};

// ---------------- 导出的 hook ----------------

export function channels(): ChannelSpec[] {
  return [
    { id: "home", title: "推荐", kind: "shelves" },
    {
      id: "creators",
      title: "创作者",
      kind: "grid",
      filters: [
        SERVICE_FILTER,
        {
          key: "sort",
          label: "排序",
          options: [
            { value: "bookmarked", label: "最多收藏" },
            { value: "updated", label: "最近更新" },
            { value: "post_count", label: "作品最多" },
            { value: "indexed", label: "最新收录" },
            { value: "name", label: "名称" },
          ],
        },
      ],
    },
    {
      id: "popular",
      title: "热门作品",
      kind: "grid",
      filters: [
        {
          key: "period",
          label: "榜单",
          options: [
            { value: "day", label: "今日热门" },
            { value: "week", label: "本周热门" },
            { value: "month", label: "本月热门" },
          ],
        },
        {
          key: "type",
          label: "媒体",
          options: [
            { value: "media", label: "全部媒体" },
            { value: "videos", label: "视频" },
            { value: "photos", label: "图集" },
            { value: "audio", label: "音频" },
          ],
        },
        SERVICE_FILTER,
      ],
    },
    {
      id: "videos",
      title: "视频作品",
      kind: "grid",
      filters: [
        SERVICE_FILTER,
        {
          key: "sort",
          label: "排序",
          options: [
            { value: "popular", label: "最多收藏" },
            { value: "recent", label: "最新发布" },
            { value: "imported", label: "最新收录" },
            { value: "videos", label: "视频优先" },
          ],
        },
      ],
    },
    {
      id: "photos",
      title: "图集作品",
      kind: "grid",
      filters: [
        SERVICE_FILTER,
        {
          key: "sort",
          label: "排序",
          options: [
            { value: "popular", label: "最多收藏" },
            { value: "recent", label: "最新发布" },
            { value: "attachments", label: "图片最多" },
            { value: "imported", label: "最新收录" },
          ],
        },
      ],
    },
    {
      id: "posts",
      title: "全部作品",
      kind: "grid",
      filters: [
        SERVICE_FILTER,
        {
          key: "sort",
          label: "排序",
          options: [
            { value: "recent", label: "最新发布" },
            { value: "popular", label: "最多收藏" },
            { value: "imported", label: "最新收录" },
            { value: "attachments", label: "附件最多" },
          ],
        },
      ],
    },
  ];
}

export function importCookie(raw: string): void {
  const list = parseSubscriptions(raw);
  saveSubscriptions(list);
}

export function logout(): void {
  saveSubscriptions([]);
}

export function authStatus(): AuthInfo {
  const subs = subscriptions();
  if (!subs.length) {
    return {
      signed_in: false,
      is_guest: true,
      nickname: "免登录浏览（可导入订阅创作者）",
    };
  }
  const names = subs.map((s) => s.name).join(" / ");
  return {
    signed_in: true,
    is_guest: false,
    user_id: subs[0].service + "/" + subs[0].id,
    nickname: subs.length > 1 ? names + " (" + subs.length + " 订阅)" : names,
  };
}

export async function homeFeed(_cursor: string): Promise<HomeFeed> {
  const subs = subscriptions();
  const sections: FeedSection[] = [];

  // 若用户通过「导入 Cookie」订阅了创作者，在首页最上方优先展示订阅创作者与最新作品
  if (subs.length > 0) {
    const subResults = await Promise.all(
      subs.slice(0, 6).map(async (s) => {
        const [prof, posts] = await Promise.all([
          apiGet<CreatorRow>(
            "/api/v1/" + encodeURIComponent(s.service) + "/user/" + encodeURIComponent(s.id) + "/profile"
          ).catch(() => null),
          apiGet<{ total: number; posts: PostRow[] }>(
            "/api/v1/" +
              encodeURIComponent(s.service) +
              "/user/" +
              encodeURIComponent(s.id) +
              "/posts?n=8&o=0&type=media"
          ).catch(() => ({ total: 0, posts: [] as PostRow[] })),
        ]);
        return { sub: s, prof: prof, posts: posts.posts || [] };
      })
    );

    const subCreatorCards: CatalogCard[] = [];
    const subPostCards: CatalogCard[] = [];
    for (let i = 0; i < subResults.length; i++) {
      const r = subResults[i];
      if (r.prof) {
        subCreatorCards.push(creatorCard(r.prof));
      } else {
        subCreatorCards.push({
          id: makeCreatorId(r.sub.service, r.sub.id),
          title: r.sub.name,
          area: serviceLabel(r.sub.service),
          genres: ["创作者"],
          poster_url: creatorAvatarUrl(r.sub.service, r.sub.id),
          remarks: "已订阅",
          playable: true,
        });
      }
      for (let j = 0; j < r.posts.length; j++) {
        const c = postCard(r.posts[j], r.sub.service, r.sub.id);
        if (c) subPostCards.push(c);
      }
    }
    if (subCreatorCards.length) {
      sections.push({
        id: "subscribed-creators",
        title: "我的订阅创作者",
        subtitle: "点击直接浏览创作者全部作品",
        cards: subCreatorCards,
      });
    }
    if (subPostCards.length) {
      sections.push({
        id: "subscribed-posts",
        title: "订阅创作者最新作品",
        cards: subPostCards.slice(0, 18),
      });
    }
  }

  const [popVideos, popCreators, popPhotos, recentPosts] = await Promise.all([
    apiGet<{ posts: PostRow[] }>("/api/v1/posts/popular?period=day&type=videos&n=18&o=0").catch(() => ({
      posts: [] as PostRow[],
    })),
    apiGet<{ creators: CreatorRow[] }>("/api/v1/creators?sort=bookmarked&content=imported&n=12&o=0").catch(
      () => ({ creators: [] as CreatorRow[] })
    ),
    apiGet<{ posts: PostRow[] }>("/api/v1/posts/popular?period=day&type=photos&n=12&o=0").catch(() => ({
      posts: [] as PostRow[],
    })),
    apiGet<{ posts: PostRow[] }>("/api/v1/posts?type=media&sort=recent&n=12&o=0").catch(() => ({
      posts: [] as PostRow[],
    })),
  ]);

  const mapPosts = (list: PostRow[]): CatalogCard[] => {
    const out: CatalogCard[] = [];
    for (let i = 0; i < list.length; i++) {
      const c = postCard(list[i]);
      if (c) out.push(c);
    }
    return out;
  };

  const vidCards = mapPosts(popVideos.posts || []);
  const crCards = (popCreators.creators || []).map(creatorCard);
  const photoCards = mapPosts(popPhotos.posts || []);
  const recentCards = mapPosts(recentPosts.posts || []);

  if (vidCards.length) {
    sections.push({ id: "popular-videos", title: "今日热门视频", cards: vidCards });
  }
  if (crCards.length) {
    sections.push({
      id: "popular-creators",
      title: "热门创作者",
      subtitle: "点击视频创作者连播全部视频，点击图集创作者直开画廊",
      cards: crCards,
    });
  }
  if (photoCards.length) {
    sections.push({ id: "popular-photos", title: "今日热门图集", cards: photoCards });
  }
  if (recentCards.length) {
    sections.push({ id: "recent-posts", title: "最新作品", cards: recentCards });
  }

  return { sections: sections, next_cursor: "", has_more: false };
}

function mapCreatorSort(raw: string | undefined): string {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "updated" || s === "recent" || s === "updated_desc") return "updated";
  if (s === "post_count" || s === "attachments" || s === "videos") return "post_count";
  if (s === "indexed") return "indexed";
  if (s === "name") return "name";
  return "bookmarked";
}

function mapPostSort(raw: string | undefined, hasQuery: boolean): string {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "popular" || s === "trending" || s === "heat_desc") return "popular";
  if (s === "recent" || s === "updated_desc") return "recent";
  if (s === "imported") return "imported";
  if (s === "videos") return "videos";
  if (s === "attachments") return "attachments";
  if (s === "oldest") return "oldest";
  return hasQuery ? "relevance" : "recent";
}

export async function browseCatalog(q: BrowseQuery): Promise<BrowsePage> {
  const page = Math.max(1, Number((q && q.page) || 1));
  const limit = Math.min(50, Math.max(1, Number((q && q.limit) || PAGE_DEFAULT)));
  const offset = (page - 1) * limit;
  const filters = (q && q.filters) || {};
  const kind = String((q && q.kind) || filters.kind || "").trim().toLowerCase();
  const service = normalizeServiceFilter((q && q.area) || filters.area || filters.service);
  const query = String((q && q.query) || "").trim();

  // 1) 搜索模式（支持直接粘贴创作者 URL / 帖子 URL / service/id / 关键词联合搜创作者+作品）
  if (query) {
    const direct = parseTargetInput(query);
    if (direct && direct.kind === "post") {
      const p = await fetchPost(direct.service, direct.creatorId, direct.postId);
      const card = postCard(p, direct.service, direct.creatorId);
      return { cards: card ? [card] : [], page: page, has_more: false };
    }
    if (direct && direct.kind === "creator") {
      const [prof, res] = await Promise.all([
        page === 1
          ? apiGet<CreatorRow>(
              "/api/v1/" +
                encodeURIComponent(direct.service) +
                "/user/" +
                encodeURIComponent(direct.creatorId) +
                "/profile"
            ).catch(() => null)
          : Promise.resolve(null),
        apiGet<{ total: number; posts: PostRow[] }>(
          "/api/v1/" +
            encodeURIComponent(direct.service) +
            "/user/" +
            encodeURIComponent(direct.creatorId) +
            "/posts?type=media&n=" +
            limit +
            "&o=" +
            offset
        ),
      ]);
      const cards: CatalogCard[] = [];
      if (prof) cards.push(creatorCard(prof));
      const posts = res.posts || [];
      for (let i = 0; i < posts.length; i++) {
        const c = postCard(posts[i], direct.service, direct.creatorId);
        if (c) cards.push(c);
      }
      return {
        cards: cards,
        page: page,
        has_more: offset + posts.length < Number(res.total || 0),
      };
    }

    // 普通关键词：第 1 页同时搜创作者 + 作品；后续页分页拉作品
    const qParams = ["q=" + encodeURIComponent(query), "type=media", "n=" + limit, "o=" + offset];
    if (service) qParams.push("service=" + encodeURIComponent(service));
    const sortVal = mapPostSort((q && q.sort) || filters.sort, true);
    if (sortVal) qParams.push("sort=" + encodeURIComponent(sortVal));

    const creatorParams = ["q=" + encodeURIComponent(query), "content=imported", "n=8", "o=0"];
    if (service) creatorParams.push("service=" + encodeURIComponent(service));

    const [creatorRes, postRes] = await Promise.all([
      page === 1 && kind !== "videos" && kind !== "photos"
        ? apiGet<{ total: number; creators: CreatorRow[] }>(
            "/api/v1/creators?" + creatorParams.join("&")
          ).catch(() => ({ total: 0, creators: [] as CreatorRow[] }))
        : Promise.resolve({ total: 0, creators: [] as CreatorRow[] }),
      kind === "creators"
        ? Promise.resolve({ total: 0, posts: [] as PostRow[] })
        : apiGet<{ total: number; posts: PostRow[] }>("/api/v1/posts?" + qParams.join("&")).catch(
            () => ({ total: 0, posts: [] as PostRow[] })
          ),
    ]);

    const cards: CatalogCard[] = [];
    for (let i = 0; i < (creatorRes.creators || []).length; i++) {
      cards.push(creatorCard(creatorRes.creators[i]));
    }
    const posts = postRes.posts || [];
    for (let i = 0; i < posts.length; i++) {
      const c = postCard(posts[i]);
      if (c) cards.push(c);
    }
    return {
      cards: cards,
      page: page,
      has_more: offset + posts.length < Number(postRes.total || 0),
    };
  }

  // 2) 创作者频道
  if (kind === "creators") {
    const params = [
      "content=imported",
      "sort=" + encodeURIComponent(mapCreatorSort((q && q.sort) || filters.sort)),
      "n=" + limit,
      "o=" + offset,
    ];
    if (service) params.push("service=" + encodeURIComponent(service));
    const res = await apiGet<{ total: number; creators: CreatorRow[] }>(
      "/api/v1/creators?" + params.join("&")
    );
    const list = res.creators || [];
    return {
      cards: list.map(creatorCard),
      page: page,
      has_more: offset + list.length < Number(res.total || 0),
    };
  }

  // 3) 热门作品频道（含桌面端默认空 kind）
  if (kind === "" || kind === "popular") {
    const rawPeriod = String(filters.period || "day").toLowerCase();
    const period = rawPeriod === "week" || rawPeriod === "month" ? rawPeriod : "day";
    const rawType = String(filters.type || "media").toLowerCase();
    const mediaType =
      rawType === "videos" || rawType === "photos" || rawType === "audio" ? rawType : "media";
    const params = [
      "period=" + period,
      "type=" + mediaType,
      "n=" + limit,
      "o=" + offset,
    ];
    if (service) params.push("service=" + encodeURIComponent(service));
    const res = await apiGet<{ total: number; posts: PostRow[] }>(
      "/api/v1/posts/popular?" + params.join("&")
    );
    const posts = res.posts || [];
    const cards: CatalogCard[] = [];
    for (let i = 0; i < posts.length; i++) {
      const c = postCard(posts[i]);
      if (c) cards.push(c);
    }
    return {
      cards: cards,
      page: page,
      has_more: offset + posts.length < Number(res.total || 0),
    };
  }

  // 4) 视频 / 图集 / 全部作品频道
  const mediaType = kind === "videos" ? "videos" : kind === "photos" ? "photos" : "media";
  const sort = mapPostSort((q && q.sort) || filters.sort, false);
  const params = ["type=" + mediaType, "sort=" + encodeURIComponent(sort), "n=" + limit, "o=" + offset];
  if (service) params.push("service=" + encodeURIComponent(service));
  const res = await apiGet<{ total: number; posts: PostRow[] }>("/api/v1/posts?" + params.join("&"));
  const posts = res.posts || [];
  const cards: CatalogCard[] = [];
  for (let i = 0; i < posts.length; i++) {
    const c = postCard(posts[i]);
    if (c) cards.push(c);
  }
  return {
    cards: cards,
    page: page,
    has_more: offset + posts.length < Number(res.total || 0),
  };
}

export async function suggest(prefix: string): Promise<Suggestion[]> {
  const p = String(prefix || "").trim();
  if (!p) {
    // Web/TV 热搜：返回热门创作者名
    const res = await apiGet<{ creators: CreatorRow[] }>(
      "/api/v1/creators?sort=bookmarked&content=imported&n=8&o=0"
    ).catch(() => ({ creators: [] as CreatorRow[] }));
    return (res.creators || []).map((c) => ({
      label: c.displayName || c.name,
      subtitle: serviceLabel(c.service) + " · " + (c.postCount || 0) + " 作品",
    }));
  }

  const direct = parseTargetInput(p);
  if (direct) {
    return [
      {
        label: direct.service + "/" + direct.creatorId + (direct.kind === "post" ? "/" + direct.postId : ""),
        subtitle: direct.kind === "post" ? "直达作品" : "直达创作者主页",
      },
    ];
  }

  // cum.st /api/v1/creators 要求 q >= 3 字符
  if (p.length < 3) return [];
  const res = await apiGet<{ creators: CreatorRow[] }>(
    "/api/v1/creators?q=" + encodeURIComponent(p) + "&content=imported&n=8&o=0"
  ).catch(() => ({ creators: [] as CreatorRow[] }));
  const out: Suggestion[] = [];
  for (let i = 0; i < (res.creators || []).length; i++) {
    const c = res.creators[i];
    const hasVideos = Number(c.videoCount || 0) > 0;
    const item: Suggestion = {
      label: c.displayName || c.name,
      subtitle:
        serviceLabel(c.service) +
        " · " +
        (c.videoCount ? c.videoCount + " 视频" : (c.imageCount || 0) + " 图"),
      playable: hasVideos,
    };
    if (hasVideos) {
      item.variant_id = makeCreatorId(c.service, c.id);
    }
    out.push(item);
  }
  return out;
}

async function fetchPost(service: string, creatorId: string, postId: string): Promise<PostRow> {
  const cached = getCachedPost(service, creatorId, postId);
  if (cached && Array.isArray(cached.attachments) && cached.attachments.length > 0) {
    return cached;
  }
  const raw = await apiGet<PostRow & { post?: PostRow }>(
    "/api/v1/" +
      encodeURIComponent(service) +
      "/user/" +
      encodeURIComponent(creatorId) +
      "/post/" +
      encodeURIComponent(postId)
  );
  const post: PostRow = raw && raw.post ? raw.post : raw;
  post.service = post.service || service;
  post.creatorId = post.creatorId || creatorId;
  post.id = post.id || postId;
  cachePost(service, creatorId, post);
  return post;
}

export async function detail(variantID: string): Promise<WorkDetail> {
  const parsed = parseId(variantID);
  if (!parsed) throw new Error("无法识别的 cum.st ID：" + variantID);

  // 1) 创作者详情（视频创作者展示资料 + 相似创作者 variants；纯图集创作者直接聚合图集供画廊翻阅）
  if (parsed.kind === "creator") {
    const [prof, similarRes] = await Promise.all([
      apiGet<CreatorRow>(
        "/api/v1/" +
          encodeURIComponent(parsed.service) +
          "/user/" +
          encodeURIComponent(parsed.creatorId) +
          "/profile"
      ),
      apiGet<{ creators?: CreatorRow[] } | CreatorRow[]>(
        "/api/v1/" +
          encodeURIComponent(parsed.service) +
          "/user/" +
          encodeURIComponent(parsed.creatorId) +
          "/similar?n=10&o=0"
      ).catch(() => []),
    ]);

    const card = creatorCard(prof);
    const vidN = Number(prof.videoCount || 0);
    const imgN = Number(prof.imageCount || 0);
    const postN = Number(prof.postCount || 0);

    const similarList: CreatorRow[] = Array.isArray(similarRes)
      ? similarRes
      : Array.isArray((similarRes as { creators?: CreatorRow[] }).creators)
        ? ((similarRes as { creators: CreatorRow[] }).creators)
        : [];
    const variants: SeasonVariant[] = similarList.slice(0, 10).map((s) => ({
      id: makeCreatorId(s.service, s.id),
      title: s.displayName || s.name || s.id,
      season: "相似创作者",
      remarks: serviceLabel(s.service) + (s.videoCount ? " · " + s.videoCount + " 视频" : ""),
    }));

    const images: GalleryImage[] = [];
    if (vidN === 0 && imgN > 0) {
      const photoRes = await apiGet<{ posts: PostRow[] }>(
        "/api/v1/" +
          encodeURIComponent(parsed.service) +
          "/user/" +
          encodeURIComponent(parsed.creatorId) +
          "/posts?type=photos&n=30&o=0"
      ).catch(() => ({ posts: [] as PostRow[] }));
      const posts = photoRes.posts || [];
      for (let i = 0; i < posts.length && images.length < MAX_GALLERY_IMAGES; i++) {
        const atts = normalizeAttachments(posts[i]);
        for (let j = 0; j < atts.length && images.length < MAX_GALLERY_IMAGES; j++) {
          if (atts[j].mediaKind === "image") {
            images.push({
              url: atts[j].originalUrl,
              width: atts[j].width,
              height: atts[j].height,
            });
          }
        }
      }
    }

    const desc =
      serviceLabel(prof.service) +
      " 创作者：" +
      (prof.displayName || prof.name) +
      "\n共 " +
      postN +
      " 篇作品（视频 " +
      vidN +
      " · 图片 " +
      imgN +
      " · 收藏 " +
      (prof.bookmarked || 0) +
      "）\n主页：" +
      DEFAULT_SITE +
      "/creators/" +
      prof.service +
      "/" +
      prof.id;

    return {
      card: card,
      images: images,
      description: desc,
      current_episode_count: vidN,
      total_episode_count: vidN,
      episode_progress_text: vidN > 0 ? "共 " + vidN + " 个视频" : imgN + " 张图片",
      variants: variants,
    };
  }

  // 2) 单个作品详情
  const service = parsed.service;
  const creatorId = parsed.creatorId;
  const postId = parsed.postId;
  const post = await fetchPost(service, creatorId, postId);
  const atts = normalizeAttachments(post);
  const card = postCard(post, service, creatorId) || {
    id: makePostId(service, creatorId, postId),
    title: postTitleOf(post),
    area: serviceLabel(service),
    playable: false,
  };

  const images: GalleryImage[] = [];
  let playableCount = 0;
  for (let i = 0; i < atts.length; i++) {
    if (atts[i].mediaKind === "image") {
      images.push({ url: atts[i].originalUrl, width: atts[i].width, height: atts[i].height });
    } else {
      playableCount++;
    }
  }

  const captionPlain = String(post.captionText || stripHtml(post.caption || "")).trim();
  const metaLine =
    "创作者：" +
    (post.creatorName || creatorId) +
    "（" +
    serviceLabel(service) +
    "）\n原帖：" +
    DEFAULT_SITE +
    "/creators/" +
    service +
    "/" +
    creatorId +
    "/post/" +
    postId;

  const variants: SeasonVariant[] = [
    {
      id: makeCreatorId(service, creatorId),
      title: (post.creatorName || creatorId) + " 全部作品",
      season: "创作者主页",
      remarks: serviceLabel(service),
    },
  ];

  return {
    card: card,
    images: images,
    description: captionPlain ? captionPlain + "\n\n" + metaLine : metaLine,
    current_episode_count: playableCount,
    total_episode_count: playableCount,
    episode_progress_text:
      playableCount > 0 ? "共 " + playableCount + " 个视频" : images.length + " 张图片",
    variants: variants,
  };
}

export async function episodes(
  variantID: string,
  offset: number,
  limit: number
): Promise<EpisodePage> {
  const parsed = parseId(variantID);
  const off = Math.max(0, Number(offset || 0));
  const lim = Math.min(50, Math.max(1, Number(limit || 48)));
  if (!parsed) {
    return { episodes: [], offset: off, limit: lim, total_count: 0, has_more: false };
  }

  // 1) 创作者的选集：分页拉取该创作者的视频作品
  if (parsed.kind === "creator") {
    const res = await apiGet<{ total: number; posts: PostRow[] }>(
      "/api/v1/" +
        encodeURIComponent(parsed.service) +
        "/user/" +
        encodeURIComponent(parsed.creatorId) +
        "/posts?type=videos&n=" +
        lim +
        "&o=" +
        off
    );
    const posts = res.posts || [];
    const eps: EpisodeItem[] = [];
    let num = off;
    for (let i = 0; i < posts.length; i++) {
      const p = posts[i];
      p.service = p.service || parsed.service;
      p.creatorId = p.creatorId || parsed.creatorId;
      cachePost(parsed.service, parsed.creatorId, p);
      const atts = normalizeAttachments(p);
      const playableAtts = atts.filter((a) => a.mediaKind === "video" || a.mediaKind === "audio");
      const baseTitle = postTitleOf(p);
      for (let j = 0; j < playableAtts.length; j++) {
        num++;
        const att = playableAtts[j];
        const tok = makeAttachmentToken(parsed.service, parsed.creatorId, p.id, att.index);
        const dur = humanDuration(att.durationMs);
        const suffix = playableAtts.length > 1 ? " [" + (j + 1) + "/" + playableAtts.length + "]" : "";
        eps.push({
          id: tok,
          number: num,
          title: baseTitle + suffix + (dur ? " (" + dur + ")" : ""),
          token: tok,
        });
      }
    }
    const totalPosts = Number(res.total || 0);
    return {
      episodes: eps,
      offset: off,
      limit: lim,
      total_count: Math.max(totalPosts, off + eps.length),
      has_more: off + posts.length < totalPosts,
    };
  }

  // 2) 单个作品的选集：展开该帖子里的全部视频/音频附件
  const post = await fetchPost(parsed.service, parsed.creatorId, parsed.postId);
  const atts = normalizeAttachments(post);
  const playableAtts = atts.filter((a) => a.mediaKind === "video" || a.mediaKind === "audio");
  const baseTitle = postTitleOf(post);
  const all: EpisodeItem[] = [];
  for (let i = 0; i < playableAtts.length; i++) {
    const att = playableAtts[i];
    const tok = makeAttachmentToken(parsed.service, parsed.creatorId, parsed.postId, att.index);
    const dur = humanDuration(att.durationMs);
    const label =
      playableAtts.length > 1
        ? "第 " + (i + 1) + " 段" + (dur ? " (" + dur + ")" : "")
        : baseTitle + (dur ? " (" + dur + ")" : "");
    all.push({
      id: tok,
      number: i + 1,
      title: label,
      token: tok,
    });
  }
  const slice = all.slice(off, off + lim);
  return {
    episodes: slice,
    offset: off,
    limit: lim,
    total_count: all.length,
    has_more: off + slice.length < all.length,
  };
}

export async function allEpisodes(variantID: string): Promise<EpisodeItem[]> {
  const parsed = parseId(variantID);
  if (!parsed) return [];
  if (parsed.kind === "creator") {
    // 创作者作品可能很多，最多自动拉前 4 页（200 篇视频帖），其余仍可分页
    const out: EpisodeItem[] = [];
    let off = 0;
    for (let p = 0; p < 4; p++) {
      const page = await episodes(variantID, off, 50);
      for (let i = 0; i < page.episodes.length; i++) out.push(page.episodes[i]);
      if (!page.has_more || page.episodes.length === 0) break;
      off += 50;
    }
    return out;
  }
  const page = await episodes(variantID, 0, 50);
  return page.episodes;
}

async function resolveAttachment(episodeToken: string): Promise<{
  token: string;
  title: string;
  att: NormalizedAttachment;
}> {
  const parsed = parseId(episodeToken);
  if (!parsed || parsed.kind === "creator") {
    throw new Error("无效的播放凭证：" + episodeToken);
  }
  const post = await fetchPost(parsed.service, parsed.creatorId, parsed.postId);
  const atts = normalizeAttachments(post);
  let att: NormalizedAttachment | null = null;
  if (parsed.kind === "attachment" && parsed.attIdx < atts.length) {
    const cand = atts[parsed.attIdx];
    if (cand && (cand.mediaKind === "video" || cand.mediaKind === "audio")) {
      att = cand;
    }
  }
  if (!att) {
    for (let i = 0; i < atts.length; i++) {
      if (atts[i].mediaKind === "video" || atts[i].mediaKind === "audio") {
        att = atts[i];
        break;
      }
    }
  }
  if (!att || !att.lines.length) {
    throw new Error("该作品没有可播放的视频或音频");
  }
  const normToken = makeAttachmentToken(parsed.service, parsed.creatorId, parsed.postId, att.index);
  return {
    token: normToken,
    title: postTitleOf(post),
    att: att,
  };
}

export async function resolveEpisode(episodeToken: string): Promise<EpisodeResolve> {
  const res = await resolveAttachment(episodeToken);
  return {
    episode_id: res.token,
    episode_token: res.token,
    display_name: res.title,
    episode_number: res.att.index + 1,
    lines: res.att.lines,
  };
}

export async function resolvePlayable(
  episodeToken: string,
  preferredProviderID: string
): Promise<ResolvedStream> {
  const res = await resolveAttachment(episodeToken);
  const lines = res.att.lines;
  const pref = String(preferredProviderID || "").trim().toLowerCase();
  let chosen = lines[0];
  if (pref) {
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].provider_id.toLowerCase() === pref) {
        chosen = lines[i];
        break;
      }
    }
  }
  return {
    stream_url: chosen.url,
    url_kind: chosen.url_kind,
    is_live: false,
    provider_id: chosen.provider_id,
    label: chosen.label,
    headers: {
      "User-Agent": USER_AGENT,
      Referer: DEFAULT_SITE + "/",
    },
    sniff_container_magic: true,
    episode_id: res.token,
    episode_token: res.token,
    display_name: res.title,
    lines: lines,
  };
}
