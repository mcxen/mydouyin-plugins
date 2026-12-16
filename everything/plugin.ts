// Everything 媒体库插件 v0.3（MyDouyin 插件运行时）
// 能力：
//   - 多源 / 多账号（局域网、本机、公网任意 Everything HTTP Server，支持匿名或 Basic 认证）
//   - 全媒体搜索与分类浏览（全部媒体 / 视频 / 音乐 / 图片 / 媒体目录 / 相册目录，支持排序与格式筛选）
//   - Range 直链播放（视频 + 精确音频 url_kind），同目录作品支持同系列切换
//   - 图片与相册目录：走 content_kind="gallery"，自动加载同目录全部图片供左右翻页
//   - 媒体目录：仅列出包含可播视频/音乐的目录，点开后选集分页列出目录内全部可播文件
//
// 账号配置：MyDouyin「设置 → 插件 → Everything → 导入 Cookie」或右上角「会话 / 额度」粘贴：
//   名称|http://host:port|用户名|密码        （多行或分号分隔 = 多个源，用户名/密码可留空）
//   或 http://host:port                     （匿名源）
//   或 用户名:密码                          （地址用 manifest 的 network.baseUrl）
//   或 JSON 数组 [{"name":"…","url":"…","user":"…","pass":"…"}]

import type {
  AuthInfo,
  BrowsePage,
  BrowseQuery,
  CatalogCard,
  ChannelSpec,
  EpisodeItem,
  EpisodePage,
  EpisodeResolve,
  FilterGroup,
  GalleryImage,
  HomeFeed,
  ResolvedStream,
  SeasonVariant,
  Suggestion,
  WorkDetail,
} from "../types/mydouyin-plugin";

const DEFAULT_BASE = "http://10.0.0.2:4321";
const USER_AGENT = "Mozilla/5.0 MyDouyin-Everything-Plugin/0.3";
const CFG_COOKIE = "evcfg";
const CFG_ORIGIN = "https://config.everything.local";

const VIDEO_EXTS = [
  "mp4",
  "mkv",
  "avi",
  "mov",
  "m4v",
  "webm",
  "flv",
  "ts",
  "wmv",
  "rmvb",
  "mpg",
  "mpeg",
  "m2ts",
];
const AUDIO_EXTS = ["mp3", "flac", "m4a", "aac", "wav", "ogg", "opus", "wma"];
const IMAGE_EXTS = ["jpg", "jpeg", "png", "webp", "bmp", "gif", "heic"];
const ALL_MEDIA_EXTS = VIDEO_EXTS.concat(AUDIO_EXTS, IMAGE_EXTS);

const DIR_MEDIA_EXTS = [
  "mp4",
  "mkv",
  "avi",
  "mov",
  "m4v",
  "webm",
  "flv",
  "ts",
  "wmv",
  "mp3",
  "flac",
  "m4a",
  "aac",
  "wav",
  "ogg",
  "opus",
];
const DIR_ALBUM_EXTS = ["jpg", "jpeg", "png", "webp", "gif", "bmp"];

const PATH_EXCLUDES = [
  "!path:AppData",
  "!path:$Recycle.Bin",
  "!path:$RECYCLE.BIN",
  '!path:"C:\\Windows"',
  "!path:node_modules",
  "!path:.git",
];

const PAGE_DEFAULT = 24;
const MAX_DIR_FILES = 500;
const MAX_GALLERY_IMAGES = 120;
const MAX_VARIANTS = 20;

interface Source {
  name: string;
  url: string;
  user: string;
  pass: string;
}

interface EsItem {
  type?: string;
  name: string;
  path: string;
  size?: string;
  date_modified?: string;
}

interface Item {
  src: string;
  it: EsItem;
}

interface EsResult {
  totalResults: number;
  results: EsItem[];
}

type IdKind = "file" | "dir" | "album";

interface ParsedId {
  kind: IdKind;
  src: string;
  full: string;
}

function base(): string {
  try {
    const cfg = host.config();
    const b = String((cfg && cfg.baseUrl) || "").trim();
    if (b) return b.replace(/\/+$/, "");
  } catch (_e) {}
  return DEFAULT_BASE;
}

// 不依赖 btoa：纯 JS UTF-8 base64，moejs 运行时稳定可用。
function b64(input: string): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const bytes: number[] = [];
  for (let i = 0; i < input.length; i++) {
    let c = input.charCodeAt(i);
    if (c < 0x80) {
      bytes.push(c);
    } else if (c < 0x800) {
      bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < input.length) {
      const next = input.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i++;
        c = 0x10000 + (((c - 0xd800) << 10) | (next - 0xdc00));
        bytes.push(
          0xf0 | (c >> 18),
          0x80 | ((c >> 12) & 0x3f),
          0x80 | ((c >> 6) & 0x3f),
          0x80 | (c & 0x3f)
        );
        continue;
      }
      bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    } else {
      bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
  }
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : -1;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : -1;
    out += chars[b0 >> 2];
    out += chars[((b0 & 3) << 4) | (b1 >= 0 ? b1 >> 4 : 0)];
    out += b1 >= 0 ? chars[((b1 & 15) << 2) | (b2 >= 0 ? b2 >> 6 : 0)] : "=";
    out += b2 >= 0 ? chars[b2 & 63] : "=";
  }
  return out;
}

function authOf(s: Source): string {
  if (!s.user && !s.pass) return "";
  return "Basic " + b64(s.user + ":" + s.pass);
}

// ---------- 账号配置（持久化在宿主插件 Cookie 存储，独立域避免泄露给其他源） ----------

function normalizeSource(raw: Record<string, unknown>, fallbackName: string): Source {
  const name = String((raw && raw.name) || fallbackName || "源").trim();
  let url = String((raw && raw.url) || "").trim().replace(/\/+$/, "");
  if (url && url.indexOf("://") < 0) url = "http://" + url;
  const user = String((raw && raw.user) || "").trim();
  const pass = String((raw && raw.pass) || "").trim();
  if (!url) throw new Error("缺少地址：" + name);
  if (!/^https?:\/\/[^/\s]+/i.test(url)) {
    throw new Error("地址格式不对（需要 http:// 或 https://）：" + url);
  }
  return { name: name, url: url, user: user, pass: pass };
}

function dedupeSourceNames(list: Source[]): Source[] {
  const counts: Record<string, number> = {};
  const out: Source[] = [];
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    const key = s.name;
    const n = (counts[key] || 0) + 1;
    counts[key] = n;
    out.push({
      name: n === 1 ? key : key + " #" + n,
      url: s.url,
      user: s.user,
      pass: s.pass,
    });
  }
  return out;
}

function readCookieValue(header: string, name: string): string {
  if (!header) return "";
  const parts = header.split(";");
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i].trim();
    if (p.indexOf(name + "=") === 0) {
      return p.slice(name.length + 1);
    }
  }
  return "";
}

function decodeAccountList(encodedValue: string): Source[] {
  if (!encodedValue) return [];
  try {
    const list = JSON.parse(decodeURIComponent(encodedValue));
    if (!Array.isArray(list) || !list.length) return [];
    const out: Source[] = [];
    for (let i = 0; i < list.length; i++) {
      out.push(normalizeSource(list[i], "源" + (i + 1)));
    }
    return dedupeSourceNames(out);
  } catch (_e) {
    return [];
  }
}

function accounts(): Source[] {
  const origins = [CFG_ORIGIN, base()];
  for (let i = 0; i < origins.length; i++) {
    let header = "";
    try {
      header = String(host.getCookieHeader(origins[i]) || "");
    } catch (_e) {
      header = "";
    }
    const val = readCookieValue(header, CFG_COOKIE);
    if (val) {
      const parsed = decodeAccountList(val);
      if (parsed.length) return parsed;
    }
  }
  return [];
}

function saveAccounts(list: Source[]): void {
  try {
    host.clearCookies();
  } catch (_e) {}
  if (!list || !list.length) return;
  const clean = dedupeSourceNames(list);
  host.importCookie(CFG_COOKIE + "=" + encodeURIComponent(JSON.stringify(clean)), CFG_ORIGIN);
}

// 支持多种粘贴格式（兼容桌面端与 Web/Companion/TV 导入）：
//   1) 多行或分号分隔：名称|地址|用户名|密码（用户名/密码可留空，地址可省 http://）
//   2) 单行：用户名:密码（地址用 manifest 的 network.baseUrl）
//   3) 单行：http://host:port（匿名源）
//   4) JSON 数组或对象：[{"name":"…","url":"…","user":"…","pass":"…"}]
//   5) Cookie 格式：evcfg=… 或 url=…; user=…; pass=…; name=…
function parseAccounts(raw: string): Source[] {
  let text = String(raw || "").trim();
  if (!text) throw new Error("请粘贴账号配置");

  if (/^cookie\s*:/i.test(text)) {
    text = text.replace(/^cookie\s*:/i, "").trim();
  }

  // 直接导入已编码的 evcfg=...
  const directEvcfg = readCookieValue(text, CFG_COOKIE);
  if (directEvcfg) {
    const decoded = decodeAccountList(directEvcfg);
    if (decoded.length) return decoded;
  }

  // JSON 数组或对象
  if (text.charAt(0) === "[" || text.charAt(0) === "{") {
    const arr = JSON.parse(text);
    const list = Array.isArray(arr) ? arr : [arr];
    const out: Source[] = [];
    for (let i = 0; i < list.length; i++) {
      out.push(normalizeSource(list[i], "源" + (i + 1)));
    }
    if (!out.length) throw new Error("JSON 中没有有效源配置");
    return dedupeSourceNames(out);
  }

  // Web/Companion 将 JSON 对象转换成 "key=value; ..." 的场景
  if (text.indexOf("|") < 0 && text.indexOf("\n") < 0 && /(?:^|;\s*)url\s*=/i.test(text)) {
    const kv: Record<string, string> = {};
    const segs = text.split(";");
    for (let i = 0; i < segs.length; i++) {
      const p = segs[i].trim();
      const eq = p.indexOf("=");
      if (eq > 0) {
        kv[p.slice(0, eq).trim().toLowerCase()] = p.slice(eq + 1).trim();
      }
    }
    return dedupeSourceNames([normalizeSource(kv, "源1")]);
  }

  // 支持多行；如果单行里用分号分隔了多个带 `|` 的源，也自动拆分
  let lines = text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s.charAt(0) !== "#");
  if (lines.length === 1 && lines[0].indexOf("|") >= 0 && lines[0].indexOf(";") >= 0) {
    lines = lines[0]
      .split(";")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }

  const out: Source[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fallback = "源" + (i + 1);
    if (line.indexOf("|") >= 0) {
      const seg = line.split("|").map((s) => s.trim());
      // 兼容「地址|用户名|密码」（首段是 URL）与「名称|地址|用户名|密码」
      if (/^https?:\/\//i.test(seg[0])) {
        out.push(
          normalizeSource(
            { name: fallback, url: seg[0], user: seg[1] || "", pass: seg[2] || "" },
            fallback
          )
        );
      } else {
        out.push(
          normalizeSource(
            {
              name: seg[0] || fallback,
              url: seg[1] || "",
              user: seg[2] || "",
              pass: seg[3] || "",
            },
            fallback
          )
        );
      }
    } else if (/^https?:\/\//i.test(line)) {
      out.push(normalizeSource({ name: fallback, url: line, user: "", pass: "" }, fallback));
    } else if (line.indexOf(":") > 0) {
      const idx = line.indexOf(":");
      out.push(
        normalizeSource(
          {
            name: fallback,
            url: base(),
            user: line.slice(0, idx).trim(),
            pass: line.slice(idx + 1).trim(),
          },
          fallback
        )
      );
    } else {
      throw new Error(
        "第 " + (i + 1) + " 行格式不对，示例：主机|http://10.0.0.2:4321|用户名|密码"
      );
    }
  }
  if (!out.length) throw new Error("没有解析到任何账号");
  return dedupeSourceNames(out);
}

// ---------- 路径、类型与排序工具 ----------

function extOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i >= 0 ? name.slice(i + 1).toLowerCase() : "";
}

function kindOf(ext: string): "video" | "audio" | "image" | "other" {
  if (VIDEO_EXTS.indexOf(ext) >= 0) return "video";
  if (AUDIO_EXTS.indexOf(ext) >= 0) return "audio";
  if (IMAGE_EXTS.indexOf(ext) >= 0) return "image";
  return "other";
}

function urlKindFor(ext: string, kind: "video" | "audio" | "image" | "other"): string {
  if (kind === "audio") {
    if (ext === "mp3" || ext === "aac" || ext === "m4a" || ext === "ogg" || ext === "flac") {
      return ext;
    }
    return "audio";
  }
  if (ext === "flv") return "flv";
  return "mp4";
}

function fullPath(it: EsItem): string {
  const dir = (it.path || "").replace(/\\+$/, "");
  return dir ? dir + "\\" + it.name : it.name;
}

function baseNameOf(full: string): string {
  const clean = full.replace(/\\+$/, "");
  const parts = clean.split("\\");
  return parts[parts.length - 1] || clean;
}

function parentDirOf(full: string): string {
  const clean = full.replace(/\\+$/, "");
  const idx = clean.lastIndexOf("\\");
  return idx > 0 ? clean.slice(0, idx) : "";
}

function parentFolderName(pathStr: string): string {
  const clean = (pathStr || "").replace(/\\+$/, "");
  if (!clean) return "";
  const parts = clean.split("\\");
  return parts[parts.length - 1] || clean;
}

function humanSize(raw: string | undefined): string {
  const n = Number(raw || 0);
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

// Everything 的 date_modified 是 FILETIME（100ns since 1601）
function humanDate(raw: string | undefined): string {
  const n = Number(raw || 0);
  if (!n) return "";
  const ms = n / 10000 - 11644473600000;
  if (!isFinite(ms) || ms <= 0) return "";
  const d = new Date(ms);
  const p = (x: number) => (x < 10 ? "0" + x : String(x));
  return (
    d.getFullYear() +
    "-" +
    p(d.getMonth() + 1) +
    "-" +
    p(d.getDate()) +
    " " +
    p(d.getHours()) +
    ":" +
    p(d.getMinutes())
  );
}

// 纯 JS 自然序比较（如 "2.mp4" < "10.mp4"），不依赖 Intl
function naturalCompare(a: string, b: string): number {
  const sa = String(a || "").toLowerCase();
  const sb = String(b || "").toLowerCase();
  let ia = 0;
  let ib = 0;
  while (ia < sa.length && ib < sb.length) {
    const ca = sa.charCodeAt(ia);
    const cb = sb.charCodeAt(ib);
    const da = ca >= 48 && ca <= 57;
    const db = cb >= 48 && cb <= 57;
    if (da && db) {
      let ea = ia;
      while (ea < sa.length && sa.charCodeAt(ea) >= 48 && sa.charCodeAt(ea) <= 57) ea++;
      let eb = ib;
      while (eb < sb.length && sb.charCodeAt(eb) >= 48 && sb.charCodeAt(eb) <= 57) eb++;
      const na = parseInt(sa.slice(ia, ea), 10);
      const nb = parseInt(sb.slice(ib, eb), 10);
      if (na !== nb) return na < nb ? -1 : 1;
      if (ea - ia !== eb - ib) return ea - ia < eb - ib ? -1 : 1;
      ia = ea;
      ib = eb;
    } else {
      if (ca !== cb) return ca < cb ? -1 : 1;
      ia++;
      ib++;
    }
  }
  return sa.length - sb.length;
}

function urlFor(src: Source, full: string): string {
  const clean = full.replace(/\\/g, "/");
  const encoded = clean
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  return src.url.replace(/\/+$/, "") + "/" + encoded;
}

// 宿主图片加载器只发 GET 不带自定义头，把 Basic 凭据放进 URL userinfo（Go net/http 自动转 Authorization）
function urlWithCreds(src: Source, full: string): string {
  const plain = urlFor(src, full);
  if (!src.user && !src.pass) return plain;
  const i = plain.indexOf("://");
  if (i < 0) return plain;
  const creds = encodeURIComponent(src.user) + ":" + encodeURIComponent(src.pass);
  return plain.slice(0, i + 3) + creds + "@" + plain.slice(i + 3);
}

// ---------- ID 编码（禁止使用 "|"，避免与 MyDouyin Core 的 token|epID 分隔符冲突） ----------

function makeId(kind: IdKind, src: string, full: string): string {
  const prefix = kind === "album" ? "eva" : kind === "dir" ? "evd" : "evf";
  return prefix + "::" + encodeURIComponent(src) + "::" + full;
}

function splitId(id: string): ParsedId {
  const s = String(id || "");
  if (s.indexOf("evf::") === 0 || s.indexOf("evd::") === 0 || s.indexOf("eva::") === 0) {
    const tag = s.slice(0, 3);
    const rest = s.slice(5);
    const sep = rest.indexOf("::");
    if (sep >= 0) {
      let src = rest.slice(0, sep);
      try {
        src = decodeURIComponent(src);
      } catch (_e) {}
      const full = rest.slice(sep + 2);
      const kind: IdKind = tag === "eva" ? "album" : tag === "evd" ? "dir" : "file";
      return { kind: kind, src: src, full: full };
    }
  }
  // 兼容旧版 v0.2 历史记录里的 "src|full" ID
  const pipe = s.indexOf("|");
  if (pipe >= 0) {
    const full = s.slice(pipe + 1);
    return { kind: full.slice(-1) === "\\" ? "dir" : "file", src: s.slice(0, pipe), full: full };
  }
  return { kind: s.slice(-1) === "\\" ? "dir" : "file", src: "", full: s };
}

function itemSrc(srcName: string): Source | null {
  const list = accounts();
  for (let i = 0; i < list.length; i++) {
    if (list[i].name === srcName) return list[i];
  }
  if (list.length === 1) return list[0];
  return null;
}

// ---------- Everything HTTP 查询 ----------

function normalizeSort(raw: string | undefined): "date_modified" | "size" | "name" {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "size") return "size";
  if (s === "name") return "name";
  return "date_modified";
}

function normalizeExtFilter(raw: string | undefined): string[] {
  const s = String(raw || "").trim().toLowerCase().replace(/^\.+/, "");
  if (!s || s === "all" || s === "全部") return [];
  if (s === "jpg" || s === "jpeg") return ["jpg", "jpeg"];
  if (!/^[a-z0-9]+$/.test(s)) return [];
  return [s];
}

function extsForKind(kind: string): string[] {
  if (kind === "audio" || kind === "music") return AUDIO_EXTS;
  if (kind === "image" || kind === "images") return IMAGE_EXTS;
  if (kind === "all" || kind === "") return ALL_MEDIA_EXTS;
  return VIDEO_EXTS;
}

function searchQuery(text: string, kind: string, extFilter?: string): string {
  const parts: string[] = [];
  const customExts = normalizeExtFilter(extFilter);

  if (kind === "dirs" || kind === "folders") {
    const exts = customExts.length ? customExts : DIR_MEDIA_EXTS;
    parts.push("folder:", "<" + exts.map((e) => "child:." + e).join("|") + ">");
  } else if (kind === "albums") {
    const exts = customExts.length ? customExts : DIR_ALBUM_EXTS;
    parts.push("folder:", "<" + exts.map((e) => "child:." + e).join("|") + ">");
  } else {
    const exts = customExts.length ? customExts : extsForKind(kind);
    parts.push("file:", "ext:" + exts.join(";"));
  }

  const t = (text || "").trim();
  if (t) parts.push(t);
  for (let i = 0; i < PATH_EXCLUDES.length; i++) parts.push(PATH_EXCLUDES[i]);
  return parts.join(" ");
}

async function esSearch(
  src: Source,
  query: string,
  opts: { sort?: string; ascending?: boolean; count?: number; offset?: number }
): Promise<EsResult> {
  const params = [
    "search=" + encodeURIComponent(query),
    "json=1",
    "path_column=1",
    "size_column=1",
    "date_modified_column=1",
    "count=" + (opts.count || PAGE_DEFAULT),
    "offset=" + (opts.offset || 0),
    "sort=" + (opts.sort || "date_modified"),
    "ascending=" + (opts.ascending ? 1 : 0),
  ];
  const headers: Record<string, string> = {
    "User-Agent": USER_AGENT,
    Accept: "application/json",
  };
  const auth = authOf(src);
  if (auth) headers.Authorization = auth;

  const res = await fetch(src.url + "/?" + params.join("&"), { headers: headers });
  if (!res.ok) {
    if (res.status === 401) throw new Error(src.name + " 认证失败（用户名或密码不对）");
    throw new Error(src.name + " 返回 HTTP " + res.status);
  }
  const data = (await res.json()) as EsResult;
  return {
    totalResults: Number(data.totalResults || 0),
    results: (data.results || []).filter((it) => it && it.name),
  };
}

// 跨源聚合查询：每个源各取前 offset+count 条，合并排序后切片；全部源均失败时抛出错误提醒用户
async function queryAll(
  text: string,
  kind: string,
  opts: {
    sort?: string;
    ascending?: boolean;
    count?: number;
    offset?: number;
    extFilter?: string;
  }
): Promise<{ items: Item[]; total: number }> {
  const srcs = accounts();
  if (!srcs.length) return { items: [], total: 0 };
  const sort = normalizeSort(opts.sort);
  const ascending = !!opts.ascending;
  const count = opts.count || PAGE_DEFAULT;
  const offset = opts.offset || 0;
  const need = offset + count;
  const q = searchQuery(text, kind, opts.extFilter);

  const settled = await Promise.all(
    srcs.map((s) =>
      esSearch(s, q, { sort: sort, ascending: ascending, count: need, offset: 0 })
        .then((r) => ({ s: s, r: r, err: "" }))
        .catch((e: unknown) => ({
          s: s,
          r: { totalResults: 0, results: [] as EsItem[] },
          err: e instanceof Error ? e.message : String(e || "请求失败"),
        }))
    )
  );

  let okCount = 0;
  let firstErr = "";
  const items: Item[] = [];
  let total = 0;
  for (let i = 0; i < settled.length; i++) {
    if (settled[i].err) {
      if (!firstErr) firstErr = settled[i].err;
      continue;
    }
    okCount++;
    total += settled[i].r.totalResults;
    const list = settled[i].r.results;
    for (let j = 0; j < list.length; j++) {
      items.push({ src: settled[i].s.name, it: list[j] });
    }
  }
  if (okCount === 0 && firstErr) {
    throw new Error(firstErr);
  }

  items.sort((a, b) => {
    let cmp = 0;
    if (sort === "size") {
      cmp = Number(a.it.size || 0) - Number(b.it.size || 0);
    } else if (sort === "name") {
      cmp = naturalCompare(a.it.name, b.it.name);
    } else {
      cmp = Number(a.it.date_modified || 0) - Number(b.it.date_modified || 0);
    }
    if (cmp === 0) cmp = naturalCompare(a.it.name, b.it.name);
    return ascending ? cmp : -cmp;
  });

  return { items: items.slice(offset, offset + count), total: total };
}

async function listDirFiles(
  src: Source,
  dir: string,
  exts: string[],
  cap: number
): Promise<EsResult> {
  const cleanDir = dir.replace(/\\+$/, "");
  if (!cleanDir) return { totalResults: 0, results: [] };
  const extClause = exts.length ? " ext:" + exts.join(";") : "";
  const excl = " " + PATH_EXCLUDES.join(" ");

  // 优先直接子文件（parent:），若无匹配再退回递归目录（path:"...\"）
  const directQuery = 'file: parent:"' + cleanDir + '"' + extClause + excl;
  const direct = await esSearch(src, directQuery, {
    sort: "name",
    ascending: true,
    count: cap,
    offset: 0,
  }).catch(() => ({ totalResults: 0, results: [] as EsItem[] }));

  if (direct.results.length > 0) return direct;

  const deepQuery = 'file: path:"' + cleanDir + '\\"' + extClause + excl;
  return esSearch(src, deepQuery, {
    sort: "name",
    ascending: true,
    count: cap,
    offset: 0,
  }).catch(() => ({ totalResults: 0, results: [] as EsItem[] }));
}

// ---------- 卡片构造 ----------

function cardOf(item: Item, multi: boolean): CatalogCard {
  const it = item.it;
  const full = fullPath(it);
  const ext = extOf(it.name);
  const kind = kindOf(ext);
  const baseName = ext ? it.name.slice(0, -(ext.length + 1)) : it.name;
  const bits: string[] = [];
  if (multi) bits.push(item.src);
  const sz = humanSize(it.size);
  if (sz) bits.push(sz);
  const dm = humanDate(it.date_modified);
  if (dm) bits.push(dm);
  const src = itemSrc(item.src);
  const folder = parentFolderName(it.path);
  return {
    id: makeId("file", item.src, full),
    title: baseName || it.name,
    content_kind: kind === "image" ? "gallery" : kind === "audio" ? "audio" : "",
    area: folder,
    genres: ext ? [ext.toUpperCase()] : [],
    remarks: bits.join(" · "),
    description: full,
    poster_url: kind === "image" && src ? urlWithCreds(src, full) : "",
    playable: kind === "video" || kind === "audio",
  };
}

function folderCard(item: Item, multi: boolean, kind: "dir" | "album"): CatalogCard {
  const it = item.it;
  const dir = fullPath(it) + "\\";
  const bits: string[] = [];
  if (multi) bits.push(item.src);
  bits.push(kind === "album" ? "相册" : "目录");
  const dm = humanDate(it.date_modified);
  if (dm) bits.push(dm);
  const parent = parentFolderName(it.path);
  return {
    id: makeId(kind, item.src, dir),
    title: it.name,
    content_kind: kind === "album" ? "gallery" : "",
    area: parent,
    genres: [kind === "album" ? "相册" : "目录"],
    remarks: bits.join(" · "),
    description: dir,
    poster_url: "",
    playable: kind === "dir",
  };
}

// ---------- 频道定义（与 manifest.json 保持一致） ----------

const SORT_FILTER: FilterGroup = {
  key: "sort",
  label: "排序",
  options: [
    { value: "date_modified", label: "最近修改" },
    { value: "size", label: "文件大小" },
    { value: "name", label: "文件名" },
  ],
};

const DIR_SORT_FILTER: FilterGroup = {
  key: "sort",
  label: "排序",
  options: [
    { value: "date_modified", label: "最近修改" },
    { value: "name", label: "文件夹名" },
  ],
};

// ---------------- 导出的 hook ----------------

export function channels(): ChannelSpec[] {
  return [
    { id: "home", title: "推荐", kind: "shelves" },
    {
      id: "videos",
      title: "视频",
      kind: "grid",
      filters: [
        SORT_FILTER,
        {
          key: "ext",
          label: "格式",
          options: [
            { value: "", label: "全部" },
            { value: "mp4", label: "MP4" },
            { value: "mkv", label: "MKV" },
            { value: "mov", label: "MOV" },
            { value: "avi", label: "AVI" },
            { value: "webm", label: "WebM" },
            { value: "ts", label: "TS" },
          ],
        },
      ],
    },
    {
      id: "music",
      title: "音乐",
      kind: "grid",
      filters: [
        SORT_FILTER,
        {
          key: "ext",
          label: "格式",
          options: [
            { value: "", label: "全部" },
            { value: "flac", label: "FLAC" },
            { value: "mp3", label: "MP3" },
            { value: "m4a", label: "M4A" },
            { value: "wav", label: "WAV" },
            { value: "ogg", label: "OGG" },
            { value: "opus", label: "OPUS" },
          ],
        },
      ],
    },
    {
      id: "images",
      title: "图片",
      kind: "grid",
      filters: [
        SORT_FILTER,
        {
          key: "ext",
          label: "格式",
          options: [
            { value: "", label: "全部" },
            { value: "jpg", label: "JPG" },
            { value: "png", label: "PNG" },
            { value: "webp", label: "WebP" },
            { value: "gif", label: "GIF" },
          ],
        },
      ],
    },
    { id: "dirs", title: "媒体目录", kind: "grid", filters: [DIR_SORT_FILTER] },
    { id: "albums", title: "相册目录", kind: "grid", filters: [DIR_SORT_FILTER] },
  ];
}

export function importCookie(raw: string): void {
  const list = parseAccounts(raw);
  saveAccounts(list);
}

export function logout(): void {
  saveAccounts([]);
}

export function authStatus(): AuthInfo {
  const srcs = accounts();
  if (!srcs.length) {
    return {
      signed_in: false,
      is_guest: true,
      nickname: "未配置源",
    };
  }
  const names = srcs.map((s) => s.name).join(" / ");
  return {
    signed_in: true,
    is_guest: false,
    user_id: srcs[0].url,
    nickname: srcs.length > 1 ? names + " (" + srcs.length + " 源)" : names,
  };
}

export async function homeFeed(_cursor: string): Promise<HomeFeed> {
  const srcs = accounts();
  if (!srcs.length) return { sections: [], next_cursor: "", has_more: false };
  const multi = srcs.length > 1;
  const [recentVideo, recentImage, recentMusic] = await Promise.all([
    queryAll("", "videos", { sort: "date_modified", count: 18 }),
    queryAll("", "images", { sort: "date_modified", count: 12 }),
    queryAll("", "music", { sort: "date_modified", count: 12 }),
  ]);
  const cards = (r: { items: Item[] }) => r.items.map((x) => cardOf(x, multi));
  const srcSub = srcs.length > 1 ? "全部 " + srcs.length + " 个源" : srcs[0].name;
  return {
    sections: [
      { id: "recent-video", title: "最近修改的视频", subtitle: srcSub, cards: cards(recentVideo) },
      { id: "recent-image", title: "最近修改的图片", cards: cards(recentImage) },
      { id: "recent-music", title: "最近修改的音乐", cards: cards(recentMusic) },
    ],
    next_cursor: "",
    has_more: false,
  };
}

export async function browseCatalog(q: BrowseQuery): Promise<BrowsePage> {
  const page = Math.max(1, Number((q && q.page) || 1));
  const limit = Math.min(50, Math.max(1, Number((q && q.limit) || PAGE_DEFAULT)));
  const filters = (q && q.filters) || {};
  const rawKind = String((q && q.kind) || filters.kind || "").trim().toLowerCase();
  const effectiveKind = rawKind || "all";
  const sort = normalizeSort((q && q.sort) || filters.sort);
  const extFilter = String(filters.ext || "").trim();
  const offset = (page - 1) * limit;
  const text = String((q && q.query) || "").trim();
  const srcs = accounts();
  if (!srcs.length) return { cards: [], page: page, has_more: false };
  const multi = srcs.length > 1;

  const isDirs = effectiveKind === "dirs" || effectiveKind === "folders";
  const isAlbums = effectiveKind === "albums";
  const res = await queryAll(text, effectiveKind, {
    sort: sort,
    ascending: sort === "name",
    count: limit,
    offset: offset,
    extFilter: extFilter,
  });
  const cards = res.items.map((x) => {
    if (isDirs) return folderCard(x, multi, "dir");
    if (isAlbums) return folderCard(x, multi, "album");
    return cardOf(x, multi);
  });
  return { cards: cards, page: page, has_more: offset + cards.length < res.total };
}

export async function suggest(prefix: string): Promise<Suggestion[]> {
  const srcs = accounts();
  if (!srcs.length) return [];
  const p = (prefix || "").trim();
  const isHot = !p;
  const res = await queryAll(p, isHot ? "videos" : "all", {
    sort: isHot ? "date_modified" : "name",
    ascending: !isHot,
    count: 8,
  });
  const out: Suggestion[] = [];
  for (let i = 0; i < res.items.length; i++) {
    const x = res.items[i];
    const it = x.it;
    const full = fullPath(it);
    const kind = kindOf(extOf(it.name));
    const playable = kind === "video" || kind === "audio";
    const tail = parentFolderName(it.path);
    const item: Suggestion = {
      label: it.name,
      subtitle: (srcs.length > 1 ? x.src + " · " : "") + tail,
      playable: playable,
    };
    // 仅可播视频/音乐填 variant_id（宿主点击带 variant_id 的建议会直接进播放器而非图集）
    if (playable) {
      item.variant_id = makeId("file", x.src, full);
    }
    out.push(item);
  }
  return out;
}

export async function detail(variantID: string): Promise<WorkDetail> {
  const parts = splitId(variantID);
  const full = parts.full.trim();
  if (!full) throw new Error("缺少文件路径");
  const src = itemSrc(parts.src);

  if (parts.kind === "album") {
    const cleanDir = full.replace(/\\+$/, "");
    const title = baseNameOf(cleanDir);
    const files = src ? await listDirFiles(src, cleanDir, IMAGE_EXTS, MAX_GALLERY_IMAGES) : { totalResults: 0, results: [] };
    const sorted = files.results.slice().sort((a, b) => naturalCompare(a.name, b.name));
    const images: GalleryImage[] = [];
    if (src) {
      for (let i = 0; i < sorted.length && images.length < MAX_GALLERY_IMAGES; i++) {
        images.push({ url: urlWithCreds(src, fullPath(sorted[i])), width: 0, height: 0 });
      }
    }
    const desc = "相册共 " + files.totalResults + " 张图片\n" + cleanDir;
    return {
      card: {
        id: makeId("album", parts.src, cleanDir + "\\"),
        title: title,
        content_kind: "gallery",
        area: parentFolderName(parentDirOf(cleanDir)),
        genres: ["相册"],
        remarks: (parts.src ? parts.src + " · " : "") + images.length + " 张图片",
        description: desc,
        poster_url: images.length ? images[0].url : "",
        playable: false,
      },
      images: images,
      description: desc,
      variants: [],
    };
  }

  if (parts.kind === "dir") {
    const cleanDir = full.replace(/\\+$/, "");
    const title = baseNameOf(cleanDir);
    const files = src ? await listDirFiles(src, cleanDir, ALL_MEDIA_EXTS, MAX_DIR_FILES) : { totalResults: 0, results: [] };
    const list = files.results;
    let nv = 0;
    let ni = 0;
    let na = 0;
    for (let i = 0; i < list.length; i++) {
      const k = kindOf(extOf(list[i].name));
      if (k === "video") nv++;
      else if (k === "image") ni++;
      else if (k === "audio") na++;
    }
    const playableCount = nv + na;
    const summary = "视频 " + nv + " · 音乐 " + na + " · 图片 " + ni + "（共 " + files.totalResults + " 项）";
    const progressText = playableCount > 0 ? "共 " + playableCount + " 个可播文件" : "无视频/音乐";
    return {
      card: {
        id: makeId("dir", parts.src, cleanDir + "\\"),
        title: title,
        area: parentFolderName(parentDirOf(cleanDir)),
        genres: ["目录"],
        remarks: (parts.src ? parts.src + " · " : "") + progressText,
        description: summary,
        poster_url: "",
        playable: playableCount > 0,
      },
      images: [],
      description: summary + "\n" + cleanDir,
      current_episode_count: playableCount,
      total_episode_count: playableCount,
      episode_progress_text: progressText,
      variants: [],
    };
  }

  const name = baseNameOf(full);
  const ext = extOf(name);
  const kind = kindOf(ext);
  const dir = parentDirOf(full);
  const folder = parentFolderName(dir);
  const baseName = ext ? name.slice(0, -(ext.length + 1)) : name;

  if (kind === "image") {
    const images: GalleryImage[] = [];
    let siblingCount = 1;
    if (src) {
      const clickedUrl = urlWithCreds(src, full);
      const siblings = dir
        ? await listDirFiles(src, dir, IMAGE_EXTS, MAX_GALLERY_IMAGES)
        : { totalResults: 0, results: [] };
      const sorted = siblings.results.slice().sort((a, b) => naturalCompare(a.name, b.name));
      let startIdx = -1;
      for (let i = 0; i < sorted.length; i++) {
        if (fullPath(sorted[i]).toLowerCase() === full.toLowerCase()) {
          startIdx = i;
          break;
        }
      }
      if (startIdx >= 0 && sorted.length > 0) {
        siblingCount = sorted.length;
        // 将当前点击的图片放在第 1 张，其余按自然顺序接在后面，方便左右键翻阅整目录图集
        for (let k = 0; k < sorted.length && images.length < MAX_GALLERY_IMAGES; k++) {
          const idx = (startIdx + k) % sorted.length;
          images.push({ url: urlWithCreds(src, fullPath(sorted[idx])), width: 0, height: 0 });
        }
      } else {
        images.push({ url: clickedUrl, width: 0, height: 0 });
      }
    }
    const remarkBits: string[] = [];
    if (parts.src) remarkBits.push(parts.src);
    if (ext) remarkBits.push(ext.toUpperCase());
    if (siblingCount > 1) remarkBits.push("同目录 " + siblingCount + " 张");
    return {
      card: {
        id: makeId("file", parts.src, full),
        title: baseName || name,
        content_kind: "gallery",
        area: folder,
        genres: ext ? [ext.toUpperCase()] : [],
        remarks: remarkBits.join(" · "),
        description: full,
        poster_url: images.length ? images[0].url : "",
        playable: false,
      },
      images: images,
      description: "目录：" + dir + (siblingCount > 1 ? "\n同目录共 " + siblingCount + " 张图片（← / → 切换）" : ""),
      variants: [],
    };
  }

  // 视频 / 音乐：列出同目录下其他可播文件作为 variants，方便直接切换同文件夹其他文件
  const variants: SeasonVariant[] = [];
  if (src && dir && (kind === "video" || kind === "audio")) {
    const peerExts = kind === "audio" ? AUDIO_EXTS : VIDEO_EXTS;
    const peers = await listDirFiles(src, dir, peerExts, MAX_VARIANTS + 1);
    const sortedPeers = peers.results.slice().sort((a, b) => naturalCompare(a.name, b.name));
    if (sortedPeers.length > 1) {
      for (let i = 0; i < sortedPeers.length && variants.length < MAX_VARIANTS; i++) {
        const pFull = fullPath(sortedPeers[i]);
        const pExt = extOf(sortedPeers[i].name);
        const pBase = pExt ? sortedPeers[i].name.slice(0, -(pExt.length + 1)) : sortedPeers[i].name;
        variants.push({
          id: makeId("file", parts.src, pFull),
          title: pBase || sortedPeers[i].name,
          season: "同目录",
          remarks: humanSize(sortedPeers[i].size) || pExt.toUpperCase(),
        });
      }
    }
  }

  return {
    card: {
      id: makeId("file", parts.src, full),
      title: baseName || name,
      content_kind: kind === "audio" ? "audio" : "",
      area: folder,
      genres: ext ? [ext.toUpperCase()] : [],
      remarks: (parts.src ? parts.src + " · " : "") + ext.toUpperCase(),
      description: full,
      poster_url: "",
      playable: kind === "video" || kind === "audio",
    },
    images: [],
    description: "文件：" + name + "\n目录：" + dir,
    current_episode_count: 1,
    total_episode_count: 1,
    variants: variants,
  };
}

async function folderEpisodes(parts: ParsedId): Promise<EpisodeItem[]> {
  const src = itemSrc(parts.src);
  if (!src) return [];
  const cleanDir = parts.full.replace(/\\+$/, "");
  const files = await listDirFiles(src, cleanDir, DIR_MEDIA_EXTS, MAX_DIR_FILES);
  const sorted = files.results.slice().sort((a, b) => naturalCompare(a.name, b.name));
  const eps: EpisodeItem[] = [];
  let num = 0;
  for (let i = 0; i < sorted.length; i++) {
    const it = sorted[i];
    const k = kindOf(extOf(it.name));
    if (k !== "video" && k !== "audio") continue;
    num++;
    const fileId = makeId("file", parts.src, fullPath(it));
    eps.push({
      id: fileId,
      number: num,
      title: it.name,
      token: fileId,
    });
  }
  return eps;
}

export async function episodes(
  variantID: string,
  offset: number,
  limit: number
): Promise<EpisodePage> {
  const id = String(variantID || "").trim();
  const off = Math.max(0, Number(offset || 0));
  const lim = Math.min(200, Math.max(1, Number(limit || 48)));
  if (!id) {
    return { episodes: [], offset: off, limit: lim, total_count: 0, has_more: false };
  }
  const parts = splitId(id);
  if (parts.kind === "dir") {
    const all = await folderEpisodes(parts);
    const slice = all.slice(off, off + lim);
    return {
      episodes: slice,
      offset: off,
      limit: lim,
      total_count: all.length,
      has_more: off + slice.length < all.length,
    };
  }
  if (parts.kind === "album") {
    return { episodes: [], offset: off, limit: lim, total_count: 0, has_more: false };
  }
  if (off > 0) {
    return { episodes: [], offset: off, limit: lim, total_count: 1, has_more: false };
  }
  const normId = makeId("file", parts.src, parts.full);
  const name = baseNameOf(parts.full);
  return {
    episodes: [{ id: normId, number: 1, title: name, token: normId }],
    offset: 0,
    limit: 1,
    total_count: 1,
    has_more: false,
  };
}

export async function allEpisodes(variantID: string): Promise<EpisodeItem[]> {
  const id = String(variantID || "").trim();
  if (!id) return [];
  const parts = splitId(id);
  if (parts.kind === "dir") {
    return folderEpisodes(parts);
  }
  if (parts.kind === "album") {
    return [];
  }
  const normId = makeId("file", parts.src, parts.full);
  return [{ id: normId, number: 1, title: baseNameOf(parts.full), token: normId }];
}

function sourceOf(episodeToken: string): { src: Source; full: string } {
  const parts = splitId(episodeToken);
  const full = parts.full.trim();
  if (!full) throw new Error("缺少文件路径");
  const list = accounts();
  if (!list.length) {
    throw new Error("尚未配置 Everything 源，请先在右上角「会话 / 额度」导入配置");
  }
  let src: Source | null = null;
  for (let i = 0; i < list.length; i++) {
    if (list[i].name === parts.src) {
      src = list[i];
      break;
    }
  }
  if (!src) {
    if (list.length === 1) src = list[0];
    else throw new Error("找不到源「" + parts.src + "」，请重新导入账号配置");
  }
  return { src: src, full: full };
}

export async function resolveEpisode(episodeToken: string): Promise<EpisodeResolve> {
  const sp = sourceOf(episodeToken);
  const name = baseNameOf(sp.full);
  const ext = extOf(name);
  const kind = kindOf(ext);
  const normToken = makeId("file", sp.src.name, sp.full);
  return {
    episode_id: normToken,
    episode_token: normToken,
    display_name: name,
    episode_number: 1,
    lines: [
      {
        id: "local",
        provider_id: "local",
        label: sp.src.name + " 直链",
        url: urlFor(sp.src, sp.full),
        url_kind: urlKindFor(ext, kind),
        resolve_required: false,
        preference_weight: 100,
      },
    ],
  };
}

export async function resolvePlayable(
  episodeToken: string,
  _preferredProviderID: string
): Promise<ResolvedStream> {
  const sp = sourceOf(episodeToken);
  const ep = await resolveEpisode(episodeToken);
  const line = ep.lines[0];
  const headers: Record<string, string> = { "User-Agent": USER_AGENT };
  const auth = authOf(sp.src);
  if (auth) headers.Authorization = auth;
  return {
    stream_url: line.url,
    url_kind: line.url_kind,
    is_live: false,
    provider_id: "local",
    label: line.label,
    headers: headers,
    sniff_container_magic: true,
    episode_id: ep.episode_id,
    episode_token: ep.episode_token,
    display_name: ep.display_name,
    lines: ep.lines,
  };
}
