// MyDouyin · SMB 共享插件 v0.1（MyDouyin moejs 插件运行时）
// 通过内置纯 Go SMB2/SMB3 轻量桥接（smb/bridge）接入任意局域网 NAS / Windows / macOS SMB 共享。
//
// 账号配置（MyDouyin 右上角「会话 / 额度」或「设置 → 插件 → SMB 共享 → 导入 Cookie」）：
//   1) 直连 SMB 共享（需本地运行 smb-bridge，默认 http://127.0.0.1:4322）：
//      NAS影音|http://127.0.0.1:4322|smb://用户名:密码@10.0.0.2/Media|可选桥接Token
//      或简写：NAS影音|smb://用户名:密码@10.0.0.2/Media
//      或简写：smb://用户名:密码@10.0.0.2/Media
//   2) 连接已通过 --share 预设共享的远端 smb-bridge（无需在插件填写 SMB 密码）：
//      家庭NAS|http://10.0.0.2:4322|可选桥接Token
//      或简写：http://10.0.0.2:4322
//   3) JSON 数组或对象：
//      [{"name":"NAS","bridge":"http://127.0.0.1:4322","smb":"smb://user:pass@10.0.0.2/Media","token":""}]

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

const DEFAULT_BRIDGE = "http://127.0.0.1:4322";
const USER_AGENT = "Mozilla/5.0 MyDouyin-SMB-Plugin/0.1";
const CFG_COOKIE = "smbcfg";
const CFG_ORIGIN = "https://config.smb.local";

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

const PAGE_DEFAULT = 24;
const MAX_DIR_FILES = 500;
const MAX_GALLERY_IMAGES = 120;
const MAX_VARIANTS = 20;

interface SmbSource {
  name: string;
  bridge: string;
  smb: string;
  shareId: string;
  token: string;
}

interface BridgeItem {
  share_id: string;
  share_name: string;
  type: "file" | "dir";
  path: string;
  dir: string;
  name: string;
  ext?: string;
  media_kind?: "video" | "audio" | "image" | "";
  size?: number;
  mod_time_ms: number;
  video_count?: number;
  audio_count?: number;
  image_count?: number;
}

interface BridgeSearchRes {
  total: number;
  items: BridgeItem[];
  error?: string;
}

interface BridgeListRes {
  total: number;
  dir: string;
  items: BridgeItem[];
  error?: string;
}

interface Item {
  src: SmbSource;
  it: BridgeItem;
}

type IdKind = "file" | "dir" | "album";

interface ParsedId {
  kind: IdKind;
  srcName: string;
  shareId: string;
  relPath: string;
}

const registeredShares: Record<string, string> = {};

function defaultBridge(): string {
  try {
    const cfg = host.config();
    const b = String((cfg && cfg.baseUrl) || "").trim();
    if (b) return b.replace(/\/+$/, "");
  } catch (_e) {}
  return DEFAULT_BRIDGE;
}

function stableDynId(rawSmbUrl: string): string {
  try {
    if (typeof host !== "undefined" && typeof host.sha256Hex === "function") {
      const h = String(host.sha256Hex(rawSmbUrl) || "");
      if (h.length >= 12) return "dyn_" + h.slice(0, 12);
    }
  } catch (_e) {}
  // 纯 JS FNV-1a 兜底，保证无 host.sha256Hex 的离线环境同样稳定
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < rawSmbUrl.length; i++) {
    const c = rawSmbUrl.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  const hex = (n: number) => ("00000000" + n.toString(16)).slice(-8);
  return "dyn_" + (hex(h1) + hex(h2)).slice(0, 12);
}

// ---------- 账号配置（独立域持久化，防泄露给其他 HTTP 主机） ----------

function isShareTargetUrl(s: string): boolean {
  return /^(?:smb|cifs|file):\/\//i.test(s);
}

function isHttpUrl(s: string): boolean {
  return /^https?:\/\//i.test(s);
}

function normalizeSource(raw: Record<string, unknown>, fallbackName: string): SmbSource {
  const name = String((raw && raw.name) || fallbackName || "SMB").trim();
  let bridge = String((raw && (raw.bridge || raw.url)) || "").trim().replace(/\/+$/, "");
  const smb = String((raw && (raw.smb || raw.target)) || "").trim();
  const token = String((raw && raw.token) || "").trim();
  let shareId = String((raw && (raw.shareId || raw.share_id || raw.share)) || "").trim();

  if (!bridge) bridge = defaultBridge();
  if (bridge.indexOf("://") < 0) bridge = "http://" + bridge;
  if (!/^https?:\/\/[^/\s]+/i.test(bridge)) {
    throw new Error("桥接地址格式不对（需要 http:// 或 https://）：" + bridge);
  }
  if (smb && !isShareTargetUrl(smb)) {
    throw new Error("SMB 目标地址格式不对（需要 smb:// 或 file://）：" + smb);
  }
  if (smb && !shareId) {
    shareId = stableDynId(smb);
  }
  return {
    name: name,
    bridge: bridge,
    smb: smb,
    shareId: shareId,
    token: token,
  };
}

function dedupeSourceNames(list: SmbSource[]): SmbSource[] {
  const counts: Record<string, number> = {};
  const out: SmbSource[] = [];
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    const n = (counts[s.name] || 0) + 1;
    counts[s.name] = n;
    out.push({
      name: n === 1 ? s.name : s.name + " #" + n,
      bridge: s.bridge,
      smb: s.smb,
      shareId: s.shareId,
      token: s.token,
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

function decodeSourceList(encodedValue: string): SmbSource[] {
  if (!encodedValue) return [];
  try {
    const list = JSON.parse(decodeURIComponent(encodedValue));
    if (!Array.isArray(list) || !list.length) return [];
    const out: SmbSource[] = [];
    for (let i = 0; i < list.length; i++) {
      out.push(normalizeSource(list[i], "SMB" + (i + 1)));
    }
    return dedupeSourceNames(out);
  } catch (_e) {
    return [];
  }
}

function sources(): SmbSource[] {
  const origins = [CFG_ORIGIN, defaultBridge()];
  for (let i = 0; i < origins.length; i++) {
    let header = "";
    try {
      header = String(host.getCookieHeader(origins[i]) || "");
    } catch (_e) {
      header = "";
    }
    const val = readCookieValue(header, CFG_COOKIE);
    if (val) {
      const parsed = decodeSourceList(val);
      if (parsed.length) return parsed;
    }
  }
  return [];
}

function saveSources(list: SmbSource[]): void {
  try {
    host.clearCookies();
  } catch (_e) {}
  for (const k in registeredShares) {
    delete registeredShares[k];
  }
  if (!list || !list.length) return;
  const clean = dedupeSourceNames(list);
  host.importCookie(CFG_COOKIE + "=" + encodeURIComponent(JSON.stringify(clean)), CFG_ORIGIN);
}

function shareNameFromSmbUrl(u: string, fallback: string): string {
  const idx = u.indexOf("://");
  if (idx < 0) return fallback;
  const rest = u.slice(idx + 3);
  const slash = rest.indexOf("/");
  if (slash < 0) return fallback;
  const segs = rest
    .slice(slash + 1)
    .split("/")
    .filter((x) => x.length > 0);
  if (!segs.length) return fallback;
  try {
    return decodeURIComponent(segs[segs.length - 1]);
  } catch (_e) {
    return segs[segs.length - 1];
  }
}

function parseSources(raw: string): SmbSource[] {
  let text = String(raw || "").trim();
  if (!text) throw new Error("请粘贴 SMB 共享配置");

  if (/^cookie\s*:/i.test(text)) {
    text = text.replace(/^cookie\s*:/i, "").trim();
  }

  const directCfg = readCookieValue(text, CFG_COOKIE);
  if (directCfg) {
    const decoded = decodeSourceList(directCfg);
    if (decoded.length) return decoded;
  }

  if (text.charAt(0) === "[" || text.charAt(0) === "{") {
    const arr = JSON.parse(text);
    const list = Array.isArray(arr) ? arr : [arr];
    const out: SmbSource[] = [];
    for (let i = 0; i < list.length; i++) {
      out.push(normalizeSource(list[i], "SMB" + (i + 1)));
    }
    if (!out.length) throw new Error("JSON 中没有有效的 SMB 配置");
    return dedupeSourceNames(out);
  }

  // Web/Companion 将 JSON 对象转为 "key=value; ..." 的场景
  if (
    text.indexOf("|") < 0 &&
    text.indexOf("\n") < 0 &&
    /(?:^|;\s*)(?:bridge|url|smb)\s*=/i.test(text)
  ) {
    const kv: Record<string, string> = {};
    const segs = text.split(";");
    for (let i = 0; i < segs.length; i++) {
      const p = segs[i].trim();
      const eq = p.indexOf("=");
      if (eq > 0) {
        kv[p.slice(0, eq).trim().toLowerCase()] = p.slice(eq + 1).trim();
      }
    }
    return dedupeSourceNames([normalizeSource(kv, "SMB")]);
  }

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

  const out: SmbSource[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fallback = "SMB" + (i + 1);

    if (line.indexOf("|") >= 0) {
      const seg = line.split("|").map((s) => s.trim());
      if (isHttpUrl(seg[0])) {
        // 桥接地址|smb://...|Token 或 桥接地址|Token
        if (seg[1] && isShareTargetUrl(seg[1])) {
          out.push(
            normalizeSource(
              {
                name: shareNameFromSmbUrl(seg[1], fallback),
                bridge: seg[0],
                smb: seg[1],
                token: seg[2] || "",
              },
              fallback
            )
          );
        } else {
          out.push(normalizeSource({ name: fallback, bridge: seg[0], token: seg[1] || "" }, fallback));
        }
      } else if (isShareTargetUrl(seg[0])) {
        // smb://...|桥接地址或Token
        if (seg[1] && isHttpUrl(seg[1])) {
          out.push(
            normalizeSource(
              {
                name: shareNameFromSmbUrl(seg[0], fallback),
                bridge: seg[1],
                smb: seg[0],
                token: seg[2] || "",
              },
              fallback
            )
          );
        } else {
          out.push(
            normalizeSource(
              {
                name: shareNameFromSmbUrl(seg[0], fallback),
                bridge: defaultBridge(),
                smb: seg[0],
                token: seg[1] || "",
              },
              fallback
            )
          );
        }
      } else if (seg[1] && isShareTargetUrl(seg[1])) {
        // 名称|smb://...|可选Token
        out.push(
          normalizeSource(
            {
              name: seg[0] || fallback,
              bridge: defaultBridge(),
              smb: seg[1],
              token: seg[2] || "",
            },
            fallback
          )
        );
      } else if (seg[2] && isShareTargetUrl(seg[2])) {
        // 名称|桥接地址|smb://...|可选Token
        out.push(
          normalizeSource(
            {
              name: seg[0] || fallback,
              bridge: seg[1] || defaultBridge(),
              smb: seg[2],
              token: seg[3] || "",
            },
            fallback
          )
        );
      } else {
        // 名称|桥接地址|可选Token（服务端 --share 预设共享模式）
        out.push(
          normalizeSource(
            {
              name: seg[0] || fallback,
              bridge: seg[1] || "",
              token: seg[2] || "",
            },
            fallback
          )
        );
      }
    } else if (isShareTargetUrl(line)) {
      out.push(
        normalizeSource(
          {
            name: shareNameFromSmbUrl(line, fallback),
            bridge: defaultBridge(),
            smb: line,
          },
          fallback
        )
      );
    } else if (isHttpUrl(line)) {
      out.push(normalizeSource({ name: fallback, bridge: line }, fallback));
    } else {
      throw new Error(
        "第 " +
          (i + 1) +
          " 行格式不对，示例：NAS|http://127.0.0.1:4322|smb://用户名:密码@10.0.0.2/共享名"
      );
    }
  }
  if (!out.length) throw new Error("没有解析到任何 SMB 共享");
  return dedupeSourceNames(out);
}

// ---------- 桥接通信与动态共享注册 ----------

function bridgeHeaders(src: SmbSource): Record<string, string> {
  const h: Record<string, string> = {
    "User-Agent": USER_AGENT,
    Accept: "application/json",
  };
  if (src.token) h.Authorization = "Bearer " + src.token;
  return h;
}

function rawStreamUrl(src: SmbSource, shareId: string, relPath: string, embedToken: boolean): string {
  let base = src.bridge.replace(/\/+$/, "");
  if (embedToken && src.token) {
    const i = base.indexOf("://");
    if (i >= 0) {
      base = base.slice(0, i + 3) + "_:" + encodeURIComponent(src.token) + "@" + base.slice(i + 3);
    }
  }
  return (
    base +
    "/api/v1/raw?share=" +
    encodeURIComponent(shareId) +
    "&path=" +
    encodeURIComponent(relPath)
  );
}

async function ensureDynamicShare(src: SmbSource, force: boolean): Promise<string> {
  if (!src.smb) return src.shareId;
  const cacheKey = src.bridge + "::" + src.smb;
  if (!force && registeredShares[cacheKey]) {
    return registeredShares[cacheKey];
  }
  const headers = bridgeHeaders(src);
  headers["Content-Type"] = "application/json";
  const res = await fetch(src.bridge + "/api/v1/shares", {
    method: "POST",
    headers: headers,
    body: JSON.stringify({
      id: src.shareId,
      name: src.name,
      url: src.smb,
    }),
  });
  const data = (await res.json().catch(() => ({}))) as { id?: string; error?: string };
  if (!res.ok) {
    if (res.status === 401) throw new Error(src.name + " 桥接认证失败（Token 不对）");
    throw new Error(src.name + " 注册 SMB 共享失败：" + (data.error || "HTTP " + res.status));
  }
  const id = String(data.id || src.shareId);
  registeredShares[cacheKey] = id;
  return id;
}

async function bridgeGetJson<T extends { error?: string }>(
  src: SmbSource,
  pathAndQuery: string,
  allowRetryRegister: boolean
): Promise<T> {
  if (src.smb) {
    await ensureDynamicShare(src, false);
  }
  const res = await fetch(src.bridge + pathAndQuery, { headers: bridgeHeaders(src) });
  const data = (await res.json().catch(() => ({}))) as T;
  if (res.status === 404 && allowRetryRegister && src.smb && data.error === "share_not_found") {
    await ensureDynamicShare(src, true);
    return bridgeGetJson<T>(src, pathAndQuery, false);
  }
  if (!res.ok) {
    if (res.status === 401) throw new Error(src.name + " 桥接认证失败（Token 不对）");
    throw new Error(src.name + " 请求失败：" + (data.error || "HTTP " + res.status));
  }
  return data;
}

// ---------- 格式化与自然序工具 ----------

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

function humanDateMs(ms: number | undefined): string {
  const n = Number(ms || 0);
  if (!isFinite(n) || n <= 0) return "";
  const d = new Date(n);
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

function baseNameOf(relPath: string): string {
  const clean = relPath.replace(/\/+$/, "");
  const parts = clean.split("/");
  return parts[parts.length - 1] || clean;
}

function parentDirOf(relPath: string): string {
  const clean = relPath.replace(/\/+$/, "");
  const idx = clean.lastIndexOf("/");
  return idx > 0 ? clean.slice(0, idx) : "";
}

function lastSegment(dir: string): string {
  const clean = (dir || "").replace(/\/+$/, "");
  if (!clean) return "";
  const parts = clean.split("/");
  return parts[parts.length - 1] || clean;
}

// ---------- 安全 ID 编解码（不含 "|"） ----------

function makeId(kind: IdKind, srcName: string, shareId: string, relPath: string): string {
  const tag = kind === "album" ? "smba" : kind === "dir" ? "smbd" : "smbf";
  return (
    tag +
    "::" +
    encodeURIComponent(srcName) +
    "::" +
    encodeURIComponent(shareId) +
    "::" +
    relPath
  );
}

function splitId(rawId: string): ParsedId {
  const s = String(rawId || "");
  if (s.indexOf("smbf::") === 0 || s.indexOf("smbd::") === 0 || s.indexOf("smba::") === 0) {
    const tag = s.slice(0, 4);
    const rest = s.slice(6);
    const sep1 = rest.indexOf("::");
    if (sep1 >= 0) {
      let srcName = rest.slice(0, sep1);
      try {
        srcName = decodeURIComponent(srcName);
      } catch (_e) {}
      const rest2 = rest.slice(sep1 + 2);
      const sep2 = rest2.indexOf("::");
      if (sep2 >= 0) {
        let shareId = rest2.slice(0, sep2);
        try {
          shareId = decodeURIComponent(shareId);
        } catch (_e) {}
        const relPath = rest2.slice(sep2 + 2);
        const kind: IdKind = tag === "smba" ? "album" : tag === "smbd" ? "dir" : "file";
        return { kind: kind, srcName: srcName, shareId: shareId, relPath: relPath };
      }
    }
  }
  return { kind: "file", srcName: "", shareId: "", relPath: s };
}

function findSource(srcName: string): SmbSource {
  const list = sources();
  if (!list.length) {
    throw new Error("尚未配置 SMB 共享，请先在右上角「会话 / 额度」导入配置");
  }
  for (let i = 0; i < list.length; i++) {
    if (list[i].name === srcName) return list[i];
  }
  if (list.length === 1) return list[0];
  throw new Error("找不到 SMB 源「" + srcName + "」，请重新导入配置");
}

// ---------- 跨源聚合查询 ----------

function normalizeSort(raw: string | undefined): "date_modified" | "size" | "name" {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "size") return "size";
  if (s === "name") return "name";
  return "date_modified";
}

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
  const srcs = sources();
  if (!srcs.length) return { items: [], total: 0 };
  const sort = normalizeSort(opts.sort);
  const asc = !!opts.ascending;
  const count = opts.count || PAGE_DEFAULT;
  const offset = opts.offset || 0;
  const need = offset + count;

  const settled = await Promise.all(
    srcs.map((s) => {
      const params = [
        "kind=" + encodeURIComponent(kind || "all"),
        "sort=" + encodeURIComponent(sort),
        "asc=" + (asc ? "1" : "0"),
        "offset=0",
        "limit=" + need,
      ];
      if (text) params.push("q=" + encodeURIComponent(text));
      if (s.shareId) params.push("share=" + encodeURIComponent(s.shareId));
      if (opts.extFilter) params.push("ext=" + encodeURIComponent(opts.extFilter));
      return bridgeGetJson<BridgeSearchRes>(s, "/api/v1/search?" + params.join("&"), true)
        .then((r) => ({ s: s, r: r, err: "" }))
        .catch((e: unknown) => ({
          s: s,
          r: { total: 0, items: [] as BridgeItem[] },
          err: e instanceof Error ? e.message : String(e || "请求失败"),
        }));
    })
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
    total += Number(settled[i].r.total || 0);
    const list = settled[i].r.items || [];
    for (let j = 0; j < list.length; j++) {
      items.push({ src: settled[i].s, it: list[j] });
    }
  }
  if (okCount === 0 && firstErr) {
    throw new Error(firstErr);
  }

  items.sort((a, b) => {
    let cmp = 0;
    if (sort === "size") cmp = Number(a.it.size || 0) - Number(b.it.size || 0);
    else if (sort === "name") cmp = naturalCompare(a.it.name, b.it.name);
    else cmp = Number(a.it.mod_time_ms || 0) - Number(b.it.mod_time_ms || 0);
    if (cmp === 0) cmp = naturalCompare(a.it.name, b.it.name);
    return asc ? cmp : -cmp;
  });

  return { items: items.slice(offset, offset + count), total: total };
}

// ---------- 卡片构造 ----------

function cardOf(item: Item, multi: boolean): CatalogCard {
  const it = item.it;
  const ext = it.ext || extOf(it.name);
  const kind = it.media_kind || kindOf(ext);
  const baseName = ext ? it.name.slice(0, -(ext.length + 1)) : it.name;
  const bits: string[] = [];
  if (multi) bits.push(it.share_name || item.src.name);
  const sz = humanSize(it.size);
  if (sz) bits.push(sz);
  const dm = humanDateMs(it.mod_time_ms);
  if (dm) bits.push(dm);
  const folder = lastSegment(it.dir) || it.share_name || item.src.name;
  return {
    id: makeId("file", item.src.name, it.share_id, it.path),
    title: baseName || it.name,
    content_kind: kind === "image" ? "gallery" : kind === "audio" ? "audio" : "",
    area: folder,
    genres: ext ? [ext.toUpperCase()] : [],
    remarks: bits.join(" · "),
    description: (it.share_name || item.src.name) + "/" + it.path,
    poster_url: kind === "image" ? rawStreamUrl(item.src, it.share_id, it.path, true) : "",
    playable: kind === "video" || kind === "audio",
  };
}

function folderCard(item: Item, multi: boolean, kind: "dir" | "album"): CatalogCard {
  const it = item.it;
  const bits: string[] = [];
  if (multi) bits.push(it.share_name || item.src.name);
  if (kind === "album") {
    bits.push((it.image_count || 0) + " 张图片");
  } else {
    bits.push((it.video_count || 0) + (it.audio_count || 0) + " 个可播");
  }
  const dm = humanDateMs(it.mod_time_ms);
  if (dm) bits.push(dm);
  const parent = lastSegment(it.dir) || it.share_name || item.src.name;
  return {
    id: makeId(kind, item.src.name, it.share_id, it.path),
    title: it.name,
    content_kind: kind === "album" ? "gallery" : "",
    area: parent,
    genres: [kind === "album" ? "相册" : "目录"],
    remarks: bits.join(" · "),
    description: (it.share_name || item.src.name) + "/" + it.path,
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
  const list = parseSources(raw);
  saveSources(list);
}

export function logout(): void {
  saveSources([]);
}

export function authStatus(): AuthInfo {
  const srcs = sources();
  if (!srcs.length) {
    return {
      signed_in: false,
      is_guest: true,
      nickname: "未配置 SMB 共享",
    };
  }
  const names = srcs.map((s) => s.name).join(" / ");
  return {
    signed_in: true,
    is_guest: false,
    user_id: srcs[0].bridge,
    nickname: srcs.length > 1 ? names + " (" + srcs.length + " 共享)" : names,
  };
}

export async function homeFeed(_cursor: string): Promise<HomeFeed> {
  const srcs = sources();
  if (!srcs.length) return { sections: [], next_cursor: "", has_more: false };
  const multi = srcs.length > 1;
  const [recentVideo, recentImage, recentMusic] = await Promise.all([
    queryAll("", "videos", { sort: "date_modified", count: 18 }),
    queryAll("", "images", { sort: "date_modified", count: 12 }),
    queryAll("", "music", { sort: "date_modified", count: 12 }),
  ]);
  const cards = (r: { items: Item[] }) => r.items.map((x) => cardOf(x, multi));
  const sub = srcs.length > 1 ? "全部 " + srcs.length + " 个共享" : srcs[0].name;
  return {
    sections: [
      { id: "recent-video", title: "最近更新的视频", subtitle: sub, cards: cards(recentVideo) },
      { id: "recent-image", title: "最近更新的图片", cards: cards(recentImage) },
      { id: "recent-music", title: "最近更新的音乐", cards: cards(recentMusic) },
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
  const srcs = sources();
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
  const srcs = sources();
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
    const kind = it.media_kind || kindOf(extOf(it.name));
    const playable = kind === "video" || kind === "audio";
    const tail = lastSegment(it.dir) || it.share_name || x.src.name;
    const sug: Suggestion = {
      label: it.name,
      subtitle: (srcs.length > 1 ? x.src.name + " · " : "") + tail,
      playable: playable,
    };
    if (playable) {
      sug.variant_id = makeId("file", x.src.name, it.share_id, it.path);
    }
    out.push(sug);
  }
  return out;
}

async function listDir(
  src: SmbSource,
  shareId: string,
  dir: string,
  kind: "all" | "playable" | "videos" | "music" | "images",
  limit: number
): Promise<BridgeListRes> {
  const params = [
    "share=" + encodeURIComponent(shareId),
    "dir=" + encodeURIComponent(dir),
    "kind=" + encodeURIComponent(kind),
    "limit=" + limit,
  ];
  return bridgeGetJson<BridgeListRes>(src, "/api/v1/list?" + params.join("&"), true);
}

export async function detail(variantID: string): Promise<WorkDetail> {
  const parts = splitId(variantID);
  const rel = parts.relPath.trim();
  if (!rel && parts.kind === "file") throw new Error("缺少文件路径");
  const src = findSource(parts.srcName);
  const shareId = parts.shareId || (src.smb ? await ensureDynamicShare(src, false) : src.shareId);

  if (parts.kind === "album") {
    const res = await listDir(src, shareId, rel, "images", MAX_GALLERY_IMAGES);
    const images: GalleryImage[] = (res.items || []).map((it) => ({
      url: rawStreamUrl(src, it.share_id || shareId, it.path, true),
      width: 0,
      height: 0,
    }));
    const title = baseNameOf(rel) || src.name;
    const desc = "相册共 " + (res.total || images.length) + " 张图片\n" + src.name + "/" + rel;
    return {
      card: {
        id: makeId("album", src.name, shareId, rel),
        title: title,
        content_kind: "gallery",
        area: lastSegment(parentDirOf(rel)) || src.name,
        genres: ["相册"],
        remarks: src.name + " · " + images.length + " 张图片",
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
    const res = await listDir(src, shareId, rel, "all", MAX_DIR_FILES);
    let nv = 0;
    let na = 0;
    let ni = 0;
    const items = res.items || [];
    for (let i = 0; i < items.length; i++) {
      const k = items[i].media_kind || kindOf(extOf(items[i].name));
      if (k === "video") nv++;
      else if (k === "audio") na++;
      else if (k === "image") ni++;
    }
    const playableCount = nv + na;
    const summary = "视频 " + nv + " · 音乐 " + na + " · 图片 " + ni + "（共 " + (res.total || items.length) + " 项）";
    const progressText = playableCount > 0 ? "共 " + playableCount + " 个可播文件" : "无视频/音乐";
    const title = baseNameOf(rel) || src.name;
    return {
      card: {
        id: makeId("dir", src.name, shareId, rel),
        title: title,
        area: lastSegment(parentDirOf(rel)) || src.name,
        genres: ["目录"],
        remarks: src.name + " · " + progressText,
        description: summary,
        poster_url: "",
        playable: playableCount > 0,
      },
      images: [],
      description: summary + "\n" + src.name + "/" + rel,
      current_episode_count: playableCount,
      total_episode_count: playableCount,
      episode_progress_text: progressText,
      variants: [],
    };
  }

  const name = baseNameOf(rel);
  const ext = extOf(name);
  const kind = kindOf(ext);
  const dir = parentDirOf(rel);
  const baseName = ext ? name.slice(0, -(ext.length + 1)) : name;
  const folder = lastSegment(dir) || src.name;

  if (kind === "image") {
    const clickedUrl = rawStreamUrl(src, shareId, rel, true);
    const images: GalleryImage[] = [];
    let siblingCount = 1;
    const siblings = await listDir(src, shareId, dir, "images", MAX_GALLERY_IMAGES).catch(() => ({
      total: 0,
      dir: dir,
      items: [] as BridgeItem[],
    }));
    const list = siblings.items || [];
    let startIdx = -1;
    for (let i = 0; i < list.length; i++) {
      if (list[i].path.toLowerCase() === rel.toLowerCase()) {
        startIdx = i;
        break;
      }
    }
    if (startIdx >= 0 && list.length > 0) {
      siblingCount = list.length;
      for (let k = 0; k < list.length && images.length < MAX_GALLERY_IMAGES; k++) {
        const idx = (startIdx + k) % list.length;
        images.push({
          url: rawStreamUrl(src, list[idx].share_id || shareId, list[idx].path, true),
          width: 0,
          height: 0,
        });
      }
    } else {
      images.push({ url: clickedUrl, width: 0, height: 0 });
    }
    const remarkBits = [src.name];
    if (ext) remarkBits.push(ext.toUpperCase());
    if (siblingCount > 1) remarkBits.push("同目录 " + siblingCount + " 张");
    return {
      card: {
        id: makeId("file", src.name, shareId, rel),
        title: baseName || name,
        content_kind: "gallery",
        area: folder,
        genres: ext ? [ext.toUpperCase()] : [],
        remarks: remarkBits.join(" · "),
        description: src.name + "/" + rel,
        poster_url: images.length ? images[0].url : "",
        playable: false,
      },
      images: images,
      description:
        "目录：" +
        (dir || "/") +
        (siblingCount > 1 ? "\n同目录共 " + siblingCount + " 张图片（← / → 切换）" : ""),
      variants: [],
    };
  }

  const variants: SeasonVariant[] = [];
  if (kind === "video" || kind === "audio") {
    const peerKind = kind === "audio" ? "music" : "videos";
    const peers = await listDir(src, shareId, dir, peerKind, MAX_VARIANTS + 1).catch(() => ({
      total: 0,
      dir: dir,
      items: [] as BridgeItem[],
    }));
    const list = peers.items || [];
    if (list.length > 1) {
      for (let i = 0; i < list.length && variants.length < MAX_VARIANTS; i++) {
        const pExt = list[i].ext || extOf(list[i].name);
        const pBase = pExt ? list[i].name.slice(0, -(pExt.length + 1)) : list[i].name;
        variants.push({
          id: makeId("file", src.name, list[i].share_id || shareId, list[i].path),
          title: pBase || list[i].name,
          season: "同目录",
          remarks: humanSize(list[i].size) || pExt.toUpperCase(),
        });
      }
    }
  }

  return {
    card: {
      id: makeId("file", src.name, shareId, rel),
      title: baseName || name,
      content_kind: kind === "audio" ? "audio" : "",
      area: folder,
      genres: ext ? [ext.toUpperCase()] : [],
      remarks: src.name + " · " + ext.toUpperCase(),
      description: src.name + "/" + rel,
      poster_url: "",
      playable: kind === "video" || kind === "audio",
    },
    images: [],
    description: "文件：" + name + "\n目录：" + (dir || "/"),
    current_episode_count: 1,
    total_episode_count: 1,
    variants: variants,
  };
}

async function folderEpisodes(parts: ParsedId): Promise<EpisodeItem[]> {
  const src = findSource(parts.srcName);
  const shareId = parts.shareId || (src.smb ? await ensureDynamicShare(src, false) : src.shareId);
  const res = await listDir(src, shareId, parts.relPath, "playable", MAX_DIR_FILES);
  const eps: EpisodeItem[] = [];
  const items = res.items || [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const fileId = makeId("file", src.name, it.share_id || shareId, it.path);
    eps.push({
      id: fileId,
      number: i + 1,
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
  if (parts.kind === "album" || off > 0) {
    return {
      episodes: [],
      offset: off,
      limit: lim,
      total_count: parts.kind === "album" ? 0 : 1,
      has_more: false,
    };
  }
  const name = baseNameOf(parts.relPath);
  return {
    episodes: [{ id: id, number: 1, title: name, token: id }],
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
  if (parts.kind === "dir") return folderEpisodes(parts);
  if (parts.kind === "album") return [];
  return [{ id: id, number: 1, title: baseNameOf(parts.relPath), token: id }];
}

export async function resolveEpisode(episodeToken: string): Promise<EpisodeResolve> {
  const parts = splitId(episodeToken);
  if (!parts.relPath) throw new Error("缺少文件路径");
  const src = findSource(parts.srcName);
  const shareId = src.smb ? await ensureDynamicShare(src, false) : parts.shareId || src.shareId;
  const name = baseNameOf(parts.relPath);
  const ext = extOf(name);
  const kind = kindOf(ext);
  const normToken = makeId("file", src.name, shareId, parts.relPath);
  return {
    episode_id: normToken,
    episode_token: normToken,
    display_name: name,
    episode_number: 1,
    lines: [
      {
        id: "smb",
        provider_id: "smb",
        label: src.name + " 直链",
        url: rawStreamUrl(src, shareId, parts.relPath, false),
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
  const parts = splitId(episodeToken);
  if (!parts.relPath) throw new Error("缺少文件路径");
  const src = findSource(parts.srcName);
  const ep = await resolveEpisode(episodeToken);
  const line = ep.lines[0];
  const headers: Record<string, string> = { "User-Agent": USER_AGENT };
  if (src.token) headers.Authorization = "Bearer " + src.token;
  return {
    stream_url: line.url,
    url_kind: line.url_kind,
    is_live: false,
    provider_id: "smb",
    label: line.label,
    headers: headers,
    sniff_container_magic: true,
    episode_id: ep.episode_id,
    episode_token: ep.episode_token,
    display_name: ep.display_name,
    lines: ep.lines,
  };
}
