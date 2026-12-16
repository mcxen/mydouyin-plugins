// Everything 媒体库插件（MyDouyin / idj1-style 插件运行时）
// 数据源：局域网 Windows 上的 Everything HTTP Server（基本认证）
// 搜索走 Everything 的 JSON 接口，播放走它的文件直链（支持 Range）。

const DEFAULT_BASE = "http://10.0.0.2:4321";
// Everything HTTP Server 的 Basic 认证：用户名 + 密码，按需改这里。
const HTTP_USER = "mcxen";
const HTTP_PASS = "2486";
const USER_AGENT = "Mozilla/5.0 MyDouyin-Everything-Plugin";

const VIDEO_EXTS = ["mp4", "mkv", "avi", "mov", "m4v", "webm", "flv", "ts", "wmv", "rmvb", "mpg", "mpeg", "m2ts"];
const AUDIO_EXTS = ["mp3", "flac", "m4a", "aac", "wav", "ogg", "opus", "wma"];
const IMAGE_EXTS = ["jpg", "jpeg", "png", "webp", "bmp", "gif", "heic"];

const PAGE_DEFAULT = 24;

interface EsItem {
  type?: string;
  name: string;
  path: string;
  size?: string;
  date_modified?: string;
}

interface EsResult {
  totalResults: number;
  results: EsItem[];
}

function base(): string {
  try {
    const cfg = host.config() || {};
    const b = String((cfg as any).baseUrl || "").trim();
    if (b) return b.replace(/\/+$/, "");
  } catch (e) {}
  return DEFAULT_BASE;
}

// 不依赖 btoa：自己写 base64，moejs 里必然可用。
function b64(input: string): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const bytes: number[] = [];
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    if (c < 0x80) bytes.push(c);
    else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    else bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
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

function authHeader(): string {
  return "Basic " + b64(HTTP_USER + ":" + HTTP_PASS);
}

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

function fullPath(it: EsItem): string {
  const dir = (it.path || "").replace(/\\+$/, "");
  return dir ? dir + "\\" + it.name : it.name;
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
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
}

function encodeStreamUrl(full: string): string {
  const clean = full.replace(/\\/g, "/");
  // 逐段编码，保留盘符里的冒号
  return base() + "/" + clean.split("/").map((seg, idx) => (idx === 0 ? encodeURIComponent(seg) : encodeURIComponent(seg))).join("/");
}

async function esSearch(query: string, opts: { sort?: string; ascending?: boolean; count?: number; offset?: number }): Promise<EsResult> {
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
  const url = base() + "/?" + params.join("&");
  const res = await fetch(url, {
    headers: {
      Authorization: authHeader(),
      "User-Agent": USER_AGENT,
      Accept: "application/json",
    },
  });
  if (!res.ok) {
    if (res.status === 401) throw new Error("Everything 认证失败（检查插件里的用户名/密码）");
    throw new Error("Everything 请求失败: HTTP " + res.status);
  }
  const data = (await res.json()) as EsResult;
  return { totalResults: Number(data.totalResults || 0), results: (data.results || []).filter((it) => it && it.name) };
}

function extsFor(kind: string): string[] {
  if (kind === "audio" || kind === "music") return AUDIO_EXTS;
  if (kind === "image" || kind === "images") return IMAGE_EXTS;
  return VIDEO_EXTS;
}

function searchQuery(text: string, kind: string): string {
  const parts = ["file:"];
  const exts = extsFor(kind);
  parts.push("ext:" + exts.join(";"));
  const t = (text || "").trim();
  if (t) parts.push(t);
  // 过滤系统目录 / 缓存
  parts.push("!AppData", "!$Recycle.Bin", '!"C:\\Windows"', "!node_modules");
  return parts.join(" ");
}

function itemToCard(it: EsItem): any {
  const full = fullPath(it);
  const ext = extOf(it.name);
  const kind = kindOf(ext);
  const baseName = ext ? it.name.slice(0, -(ext.length + 1)) : it.name;
  const bits: string[] = [];
  const sz = humanSize(it.size);
  if (sz) bits.push(sz);
  const dm = humanDate(it.date_modified);
  if (dm) bits.push(dm);
  return {
    id: full,
    title: baseName || it.name,
    content_kind: kind === "image" ? "gallery" : "",
    remarks: bits.join(" · "),
    description: full,
    poster_url: "",
    playable: kind === "video" || kind === "audio",
  };
}

// ---------------- 导出的 hook ----------------

export function channels() {
  return [
    { id: "videos", title: "视频", kind: "grid" },
    { id: "music", title: "音乐", kind: "grid" },
  ];
}

export async function homeFeed(_cursor: string) {
  const [recentVideo, bigVideo, recentMusic] = await Promise.all([
    esSearch(searchQuery("", "video"), { sort: "date_modified", count: 18 }),
    esSearch(searchQuery("", "video"), { sort: "size", count: 12 }),
    esSearch(searchQuery("", "audio"), { sort: "date_modified", count: 12 }),
  ]);
  const toCards = (r: EsResult) => r.results.map(itemToCard);
  return {
    sections: [
      { id: "recent-video", title: "最近修改的视频", subtitle: recentVideo.totalResults ? "共 " + recentVideo.totalResults + " 个文件" : "", cards: toCards(recentVideo) },
      { id: "big-video", title: "体积最大的视频", cards: toCards(bigVideo) },
      { id: "recent-music", title: "最近修改的音乐", cards: toCards(recentMusic) },
    ],
    next_cursor: "",
    has_more: false,
  };
}

export async function browseCatalog(q: any) {
  const page = Math.max(1, Number((q && q.page) || 1));
  const limit = Math.min(50, Math.max(1, Number((q && q.limit) || PAGE_DEFAULT)));
  const filters = (q && q.filters) || {};
  const rawKind = String((q && q.kind) || filters.kind || "videos").toLowerCase();
  const sort = String(filters.sort || "date_modified");
  const offset = (page - 1) * limit;
  const text = String((q && q.query) || "").trim();
  const res = await esSearch(searchQuery(text, rawKind), {
    sort,
    ascending: sort === "name",
    count: limit,
    offset,
  });
  const cards = res.results.map(itemToCard);
  return {
    cards,
    page,
    has_more: offset + cards.length < res.totalResults,
  };
}

export async function suggest(prefix: string) {
  const p = (prefix || "").trim();
  if (!p) return [];
  const res = await esSearch(searchQuery(p, "video"), { sort: "name", ascending: true, count: 8 });
  return res.results.map((it) => {
    const full = fullPath(it);
    const ext = extOf(it.name);
    const kind = kindOf(ext);
    return {
      label: it.name,
      subtitle: (it.path || "").split("\\").slice(-1)[0] || "",
      variant_id: full,
      playable: kind === "video" || kind === "audio",
    };
  });
}

export async function detail(variantID: string) {
  const full = String(variantID || "").trim();
  if (!full) throw new Error("缺少文件路径");
  const name = full.split("\\").slice(-1)[0];
  const ext = extOf(name);
  const kind = kindOf(ext);
  const dir = full.slice(0, Math.max(0, full.length - name.length - 1));
  const card = {
    id: full,
    title: name,
    content_kind: kind === "image" ? "gallery" : "",
    remarks: ext.toUpperCase(),
    description: full,
    poster_url: "",
    playable: kind === "video" || kind === "audio",
  };
  const images = kind === "image" ? [{ url: encodeStreamUrl(full), width: 0, height: 0 }] : [];
  return {
    card,
    images,
    description: "目录：" + dir,
    variants: [],
  };
}

export async function episodes(variantID: string, offset: number, _limit: number) {
  const id = String(variantID || "").trim();
  if (!id || offset > 0) {
    return { episodes: [], offset: Math.max(0, offset || 0), limit: 1, total_count: id ? 1 : 0, has_more: false };
  }
  const name = id.split("\\").slice(-1)[0];
  return {
    episodes: [{ id, number: 1, title: name, token: id }],
    offset: 0,
    limit: 1,
    total_count: 1,
    has_more: false,
  };
}

export async function allEpisodes(variantID: string) {
  const ep = await episodes(variantID, 0, 1);
  return ep.episodes;
}

export async function resolveEpisode(episodeToken: string) {
  const full = String(episodeToken || "").trim();
  if (!full) throw new Error("缺少文件路径");
  const name = full.split("\\").slice(-1)[0];
  const kind = kindOf(extOf(name));
  const urlKind = kind === "audio" ? "mp3" : "mp4";
  return {
    episode_id: full,
    episode_token: full,
    display_name: name,
    episode_number: 1,
    lines: [
      {
        id: "local",
        provider_id: "local",
        label: "Everything 直链",
        url: encodeStreamUrl(full),
        url_kind: urlKind,
        resolve_required: false,
        preference_weight: 100,
      },
    ],
  };
}

export async function resolvePlayable(episodeToken: string, _preferredProviderID: string) {
  const ep = await resolveEpisode(episodeToken);
  const line = ep.lines[0];
  return {
    stream_url: line.url,
    url_kind: line.url_kind,
    is_live: false,
    provider_id: "local",
    label: line.label,
    headers: {
      Authorization: authHeader(),
      "User-Agent": USER_AGENT,
    },
    sniff_container_magic: true,
    episode_id: ep.episode_id,
    episode_token: ep.episode_token,
    display_name: ep.display_name,
    lines: ep.lines,
  };
}
