// 本地验证：
//   1) 离线完整契约测试（内置模拟 cum.st API 服务）：
//      node --experimental-strip-types cum-st/test/harness.ts
//   2) 附加真实 cum.st 接口 + CDN Range 206 冒烟测试：
//      LIVE_CUM_TEST=1 node --experimental-strip-types cum-st/test/harness.ts

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as plugin from "../plugin.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "manifest.json"), "utf8"));

interface StoredCookie {
  name: string;
  value: string;
  host: string;
}
let cookies: StoredCookie[] = [];
let activeBaseUrl = "https://cum.st";

function hostOf(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return "";
  }
}

(globalThis as any).host = {
  config: () => ({ baseUrl: activeBaseUrl, proxyUrl: "", direct: false }),
  getCookieHeader: (rawUrl: string) => {
    const h = hostOf(rawUrl || activeBaseUrl);
    return cookies
      .filter((c) => c.host === h)
      .map((c) => `${c.name}=${c.value}`)
      .join("; ");
  },
  importCookie: (raw: string, targetUrl?: string) => {
    if (/[\r\n]/.test(raw)) throw new Error("plugin: invalid cookie value");
    const h = hostOf(targetUrl || activeBaseUrl);
    for (const part of raw.split(";")) {
      const p = part.trim();
      const idx = p.indexOf("=");
      if (idx <= 0) continue;
      const name = p.slice(0, idx).trim();
      const value = p.slice(idx + 1).trim();
      cookies = cookies.filter((c) => !(c.name === name && c.host === h));
      cookies.push({ name, value, host: h });
    }
  },
  clearCookies: () => {
    cookies = [];
  },
};

const MOCK_CREATORS = [
  {
    id: "30340311",
    name: "video_star",
    displayName: "Video Star",
    service: "onlyfans",
    updated: 1797415208,
    bookmarked: 4906,
    postCount: 120,
    videoCount: 42,
    imageCount: 300,
    creatorTags: ["cosplay", "solo"],
  },
  {
    id: "6255090",
    name: "WargamePaper",
    displayName: "Wargame Paper",
    service: "patreon",
    updated: 1796977980,
    bookmarked: 12,
    postCount: 149,
    videoCount: 0,
    imageCount: 1490,
    creatorTags: ["art"],
  },
];

const MOCK_POSTS = [
  {
    id: "9001",
    service: "onlyfans",
    creatorId: "30340311",
    creatorName: "video_star",
    title: "Multi-Quality Video Post",
    caption: "<p>Enjoy <strong>4K</strong> &amp; 720p!</p>",
    captionText: "Enjoy 4K & 720p!",
    bookmarked: 88,
    tags: ["hd", "solo"],
    attachments: [
      {
        kind: "video",
        mimeType: "video/mp4",
        storageKey: "sk-vid-1",
        durationMs: 125000,
        originalFilename: "clip1.mp4",
        variants: [
          { name: "original.mp4", bytes: 524288000 },
          { name: "720p.mp4", bytes: 104857600 },
          { name: "240p.mp4", bytes: 31457280 },
        ],
      },
      {
        kind: "gif",
        mimeType: "image/gif",
        storageKey: "sk-gif-mp4",
        durationMs: 4000,
        originalFilename: "loop.mp4",
        variants: [{ name: "original.mp4", bytes: 2048000 }],
      },
    ],
  },
  {
    id: "162296983",
    service: "patreon",
    creatorId: "6255090",
    creatorName: "WargamePaper",
    title: "WargamePaper — Concept Sketches",
    caption: "<p>Two high-res sketches</p>",
    captionText: "Two high-res sketches",
    bookmarked: 5,
    tags: ["sketch"],
    attachments: [
      {
        kind: "image",
        mimeType: "image/png",
        storageKey: "sk-img-1",
        width: 1920,
        height: 1080,
        originalFilename: "sheet1.png",
        variants: [{ name: "original.png", bytes: 2400000 }],
      },
      {
        kind: "image",
        mimeType: "image/jpeg",
        storageKey: "sk-img-2",
        width: 1920,
        height: 1080,
        originalFilename: "sheet2.jpg",
        variants: [{ name: "original.jpg", bytes: 1800000 }],
      },
    ],
  },
];

function startMockCumServer(): Promise<{ server: http.Server; url: string }> {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url || "/", "http://127.0.0.1");
    const p = u.pathname;
    const json = (obj: unknown) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(obj));
    };

    if (p === "/api/v1/creators") {
      const q = (u.searchParams.get("q") || "").toLowerCase();
      const svc = (u.searchParams.get("service") || "").toLowerCase();
      let list = MOCK_CREATORS.slice();
      if (svc) list = list.filter((c) => c.service === svc);
      if (q) list = list.filter((c) => (c.name + " " + c.displayName).toLowerCase().includes(q));
      return json({ total: list.length, creators: list });
    }

    if (p === "/api/v1/posts" || p === "/api/v1/posts/popular") {
      const q = (u.searchParams.get("q") || "").toLowerCase();
      const type = (u.searchParams.get("type") || "").toLowerCase();
      const svc = (u.searchParams.get("service") || "").toLowerCase();
      let list = MOCK_POSTS.slice();
      if (svc) list = list.filter((x) => x.service === svc);
      if (type === "videos") list = list.filter((x) => x.attachments.some((a) => a.kind === "video"));
      if (type === "photos") list = list.filter((x) => x.attachments.every((a) => a.kind === "image"));
      if (q) list = list.filter((x) => (x.title + " " + x.captionText).toLowerCase().includes(q));
      return json({ total: list.length, posts: list });
    }

    let m = p.match(/^\/api\/v1\/([^/]+)\/user\/([^/]+)\/profile$/);
    if (m) {
      const c = MOCK_CREATORS.find((x) => x.service === m![1] && x.id === m![2]);
      if (!c) {
        res.writeHead(404);
        return res.end('{"error":"not found"}');
      }
      return json(c);
    }

    m = p.match(/^\/api\/v1\/([^/]+)\/user\/([^/]+)\/similar$/);
    if (m) {
      return json(MOCK_CREATORS.filter((x) => !(x.service === m![1] && x.id === m![2])));
    }

    m = p.match(/^\/api\/v1\/([^/]+)\/user\/([^/]+)\/posts$/);
    if (m) {
      const type = (u.searchParams.get("type") || "").toLowerCase();
      let list = MOCK_POSTS.filter((x) => x.service === m![1] && x.creatorId === m![2]);
      if (type === "videos") list = list.filter((x) => x.attachments.some((a) => a.kind === "video"));
      if (type === "photos") list = list.filter((x) => x.attachments.some((a) => a.kind === "image"));
      return json({ total: list.length, posts: list });
    }

    m = p.match(/^\/api\/v1\/([^/]+)\/user\/([^/]+)\/post\/([^/]+)$/);
    if (m) {
      const post = MOCK_POSTS.find((x) => x.service === m![1] && x.creatorId === m![2] && x.id === m![3]);
      if (!post) {
        res.writeHead(404);
        return res.end('{"error":"not found"}');
      }
      return json(post);
    }

    res.writeHead(404);
    res.end("Not Found");
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") throw new Error("unexpected address");
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function runOfflineContractTests() {
  const { server, url } = await startMockCumServer();
  activeBaseUrl = url;

  try {
    // 0. Manifest 与 channels 一致性 + imageReferer
    const chs = plugin.channels();
    assert.equal(chs[0].id, "home");
    assert.equal(chs[0].kind, "shelves");
    assert.equal(manifest.network.imageReferer, "https://cum.st/");
    assert.ok(Array.isArray(manifest.catalogFilters) && manifest.catalogFilters.length === 3);

    // 1. 免登录首页（含热门视频、热门创作者、热门图集、最新作品）
    assert.equal(plugin.authStatus().signed_in, false);
    const home = await plugin.homeFeed("");
    assert.ok(home.sections.some((s) => s.id === "popular-videos"));
    assert.ok(home.sections.some((s) => s.id === "popular-creators"));
    for (const sec of home.sections) {
      for (const c of sec.cards) {
        assert.ok(!c.id.includes("|"), `card id must not contain '|': ${c.id}`);
      }
    }

    // 2. 创作者目录：视频创作者 playable=true，纯图集创作者 content_kind="gallery"
    const creators = await plugin.browseCatalog({ kind: "creators", page: 1, limit: 10 });
    assert.equal(creators.cards.length, 2);
    const vidCreator = creators.cards.find((c) => c.title === "Video Star")!;
    const artCreator = creators.cards.find((c) => c.title === "Wargame Paper")!;
    assert.equal(vidCreator.playable, true);
    assert.equal(vidCreator.content_kind, "");
    assert.equal(artCreator.content_kind, "gallery");

    // 3. 视频创作者详情（含相似创作者 variants）+ 选集（含 gif->mp4 识别）
    const vcDetail = await plugin.detail(vidCreator.id);
    assert.equal(vcDetail.variants?.length, 1);
    const vcEps = await plugin.episodes(vidCreator.id, 0, 10);
    assert.equal(vcEps.episodes.length, 2, "视频附件 + mp4-gif 附件都应进入可播选集");

    // 4. 多清晰度切线解析（original / 720p / 240p）
    const stAuto = await plugin.resolvePlayable(vcEps.episodes[0].token, "");
    assert.equal(stAuto.provider_id, "original");
    assert.equal(stAuto.lines?.length, 3);
    assert.equal(stAuto.headers?.Referer, "https://cum.st/");
    const st720 = await plugin.resolvePlayable(vcEps.episodes[0].token, "720p");
    assert.equal(st720.provider_id, "720p");
    assert.match(st720.stream_url, /720p\.mp4$/);

    // 5. 纯图集创作者详情：聚合该创作者的图片到 gallery
    const acDetail = await plugin.detail(artCreator.id);
    assert.equal(acDetail.card.content_kind, "gallery");
    assert.equal(acDetail.images?.length, 2);

    // 6. 单作品图集详情（含创作者主页 variant 跳转）
    const photos = await plugin.browseCatalog({ kind: "photos", page: 1, limit: 10 });
    assert.equal(photos.cards.length, 1);
    assert.equal(photos.cards[0].content_kind, "gallery");
    const photoDet = await plugin.detail(photos.cards[0].id);
    assert.equal(photoDet.images?.length, 2);
    assert.match(photoDet.images![0].url, /original\.png$/);
    assert.equal(photoDet.variants?.[0].season, "创作者主页");

    // 7. 搜创作者链接 / service/id 直达创作者作品，及普通关键词联合搜索
    const directCreator = await plugin.browseCatalog({
      query: "https://cum.st/creators/patreon/6255090",
      page: 1,
      limit: 10,
    });
    assert.equal(directCreator.cards[0].title, "Wargame Paper");
    assert.equal(directCreator.cards.length, 2);

    const kwSearch = await plugin.browseCatalog({ query: "Wargame", page: 1, limit: 10 });
    assert.ok(kwSearch.cards.some((c) => c.id.startsWith("cr::")));
    assert.ok(kwSearch.cards.some((c) => c.id.startsWith("pt::")));

    // 8. suggest（热搜 + 创作者搜索建议 + 链接直达提示）
    assert.ok((await plugin.suggest("")).length > 0);
    const sugVid = await plugin.suggest("Video");
    assert.ok(sugVid[0].variant_id?.startsWith("cr::"));
    const sugArt = await plugin.suggest("Wargame");
    assert.equal(sugArt[0].variant_id, undefined, "纯图集创作者建议不填 variant_id");

    // 9. 订阅创作者（importCookie -> 首页置顶 -> logout）
    plugin.importCookie("Wargame|https://cum.st/creators/patreon/6255090\nonlyfans/30340311");
    assert.equal(plugin.authStatus().signed_in, true);
    assert.equal((globalThis as any).host.getCookieHeader(url), "");
    const subHome = await plugin.homeFeed("");
    assert.equal(subHome.sections[0].id, "subscribed-creators");
    assert.equal(subHome.sections[1].id, "subscribed-posts");

    plugin.logout();
    assert.equal(plugin.authStatus().signed_in, false);

    console.log("[PASS] 全部 9 组 cum-st 离线规范与契约测试通过");
  } finally {
    server.close();
  }
}

async function runLiveSmokeIfEnabled() {
  if (process.env.LIVE_CUM_TEST !== "1") return;
  activeBaseUrl = "https://cum.st";
  console.log("[LIVE] 开始真实 cum.st 冒烟测试…");

  const t0 = Date.now();
  const home = await plugin.homeFeed("");
  console.log(
    "[LIVE homeFeed]",
    home.sections.map((s) => `${s.title}=${s.cards.length}`).join(" | "),
    `(${Date.now() - t0}ms)`
  );
  assert.ok(home.sections.length >= 3);

  // 测试 AcayFlower 默认创作者 patreon/6255090
  const wargame = await plugin.browseCatalog({ query: "patreon/6255090", page: 1, limit: 5 });
  console.log("[LIVE patreon/6255090]", wargame.cards.length, "cards | first:", wargame.cards[0]?.title);
  assert.ok(wargame.cards.length >= 2);
  const galleryDet = await plugin.detail(wargame.cards[1].id);
  console.log("[LIVE gallery detail]", galleryDet.card.title.slice(0, 32), "| images:", galleryDet.images?.length);
  assert.ok((galleryDet.images?.length || 0) > 0);

  // 测试真实热门视频 Range 206 拉流
  const popVids = await plugin.browseCatalog({ kind: "videos", page: 1, limit: 5 });
  assert.ok(popVids.cards.length > 0);
  const eps = await plugin.episodes(popVids.cards[0].id, 0, 5);
  assert.ok(eps.episodes.length > 0);
  const stream = await plugin.resolvePlayable(eps.episodes[0].token, "720p");
  console.log("[LIVE stream]", stream.provider_id, "| label:", stream.label, "| lines:", stream.lines?.length);
  const r = await fetch(stream.stream_url, {
    headers: { ...(stream.headers || {}), Range: "bytes=0-2047" },
  });
  console.log("[LIVE range]", r.status, r.headers.get("content-type"), r.headers.get("content-range"));
  assert.equal(r.status, 206);

  console.log("[PASS] 真实 cum.st 冒烟测试通过");
}

await runOfflineContractTests();
await runLiveSmokeIfEnabled();
process.exit(0);
