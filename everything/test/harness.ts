// 本地验证：
//   1) 离线完整契约测试（内置模拟 Everything HTTP Server）：
//      node --experimental-strip-types everything/test/harness.ts
//   2) 附加真实服务冒烟测试（不把账号密码写进仓库）：
//      EV_TEST_CONFIG="Windows|http://10.0.0.2:4321|用户名|密码" node --experimental-strip-types everything/test/harness.ts

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as plugin from "../plugin.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "manifest.json"), "utf8"));

// ---------- 模拟 MyDouyin 宿主 Cookie 存储（按 host 隔离） ----------
interface StoredCookie {
  name: string;
  value: string;
  host: string;
}
let cookies: StoredCookie[] = [];
let mockBaseUrl = "http://127.0.0.1:1";

function hostOf(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return "";
  }
}

(globalThis as any).host = {
  config: () => ({ baseUrl: mockBaseUrl, proxyUrl: "", direct: true }),
  getCookieHeader: (rawUrl: string) => {
    const h = hostOf(rawUrl || mockBaseUrl);
    return cookies
      .filter((c) => c.host === h)
      .map((c) => `${c.name}=${c.value}`)
      .join("; ");
  },
  importCookie: (raw: string, targetUrl?: string) => {
    if (/[\r\n]/.test(raw)) throw new Error("plugin: invalid cookie value");
    const h = hostOf(targetUrl || mockBaseUrl);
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

// ---------- 内置模拟 Everything HTTP Server ----------
interface MockEntry {
  type: "file" | "folder";
  path: string;
  name: string;
  size?: string;
  date_modified: string;
}

const MOCK_ITEMS: MockEntry[] = [
  { type: "file", path: "D:\\Movies\\SciFi", name: "Episode 1.mp4", size: "104857600", date_modified: "134100000000000000" },
  { type: "file", path: "D:\\Movies\\SciFi", name: "Episode 2.mkv", size: "209715200", date_modified: "134100001000000000" },
  { type: "file", path: "D:\\Movies\\SciFi", name: "Episode 10.mp4", size: "314572800", date_modified: "134100002000000000" },
  { type: "file", path: "D:\\Music\\Album", name: "01 Track.flac", size: "35000000", date_modified: "134100003000000000" },
  { type: "file", path: "D:\\Music\\Album", name: "02 Track.opus", size: "4500000", date_modified: "134100004000000000" },
  { type: "file", path: "D:\\Music\\Album", name: "03 Track.mp3", size: "8500000", date_modified: "134100005000000000" },
  { type: "file", path: "D:\\Photos\\Trip", name: "IMG_1.jpg", size: "1200000", date_modified: "134100006000000000" },
  { type: "file", path: "D:\\Photos\\Trip", name: "IMG_2.png", size: "1500000", date_modified: "134100007000000000" },
  { type: "file", path: "D:\\Photos\\Trip", name: "IMG_10.jpg", size: "1800000", date_modified: "134100008000000000" },
  { type: "folder", path: "D:\\Movies", name: "SciFi", date_modified: "134100002000000000" },
  { type: "folder", path: "D:\\Music", name: "Album", date_modified: "134100005000000000" },
  { type: "folder", path: "D:\\Photos", name: "Trip", date_modified: "134100008000000000" },
];

const FAKE_MEDIA_BYTES = Buffer.alloc(8192, 0x42);

function matchMockSearch(query: string, items: MockEntry[]): MockEntry[] {
  const isFolder = /\bfolder:/i.test(query);
  const isFile = /\bfile:/i.test(query);
  const extMatch = query.match(/\bext:([^\s]+)/i);
  const allowedExts = extMatch ? extMatch[1].toLowerCase().split(";") : null;
  const parentMatch = query.match(/(?:^|\s)parent:"([^"]+)"/i);
  const pathMatch = query.match(/(?:^|\s)path:"([^"]+)"/i);
  const childExts = Array.from(query.matchAll(/child:\.([a-z0-9]+)/gi)).map((m) => m[1].toLowerCase());

  // 提取自由关键词
  const stripped = query
    .replace(/!path:"[^"]+"/gi, "")
    .replace(/!path:[^\s]+/gi, "")
    .replace(/\bfolder:/gi, "")
    .replace(/\bfile:/gi, "")
    .replace(/\bext:[^\s]+/gi, "")
    .replace(/\bparent:"[^"]+"/gi, "")
    .replace(/\bpath:"[^"]+"/gi, "")
    .replace(/<[^>]+>/g, "")
    .trim()
    .toLowerCase();

  return items.filter((it) => {
    if (isFolder && it.type !== "folder") return false;
    if (isFile && it.type !== "file") return false;
    if (allowedExts) {
      const ext = it.name.split(".").pop()?.toLowerCase() || "";
      if (!allowedExts.includes(ext)) return false;
    }
    if (parentMatch) {
      if (it.path.toLowerCase() !== parentMatch[1].toLowerCase()) return false;
    }
    if (pathMatch) {
      const full = (it.path + "\\" + it.name).toLowerCase();
      if (!full.startsWith(pathMatch[1].toLowerCase())) return false;
    }
    if (childExts.length && it.type === "folder") {
      const dir = (it.path + "\\" + it.name).toLowerCase();
      const hasChild = items.some((c) => {
        if (c.type !== "file" || c.path.toLowerCase() !== dir) return false;
        const ext = c.name.split(".").pop()?.toLowerCase() || "";
        return childExts.includes(ext);
      });
      if (!hasChild) return false;
    }
    if (stripped) {
      const hay = (it.path + "\\" + it.name).toLowerCase();
      if (!hay.includes(stripped)) return false;
    }
    return true;
  });
}

function startMockServer(expectedUser: string, expectedPass: string): Promise<{ server: http.Server; url: string }> {
  const expectedAuth = expectedUser || expectedPass
    ? "Basic " + Buffer.from(`${expectedUser}:${expectedPass}`).toString("base64")
    : "";

  const server = http.createServer((req, res) => {
    if (expectedAuth && req.headers.authorization !== expectedAuth) {
      res.writeHead(401, { "WWW-Authenticate": 'Basic realm="Everything"' });
      res.end("Unauthorized");
      return;
    }
    const u = new URL(req.url || "/", "http://127.0.0.1");
    if (u.searchParams.get("json") === "1") {
      const search = u.searchParams.get("search") || "";
      const sort = u.searchParams.get("sort") || "date_modified";
      const asc = u.searchParams.get("ascending") === "1";
      const count = Number(u.searchParams.get("count") || 24);
      const offset = Number(u.searchParams.get("offset") || 0);
      const matched = matchMockSearch(search, MOCK_ITEMS);
      matched.sort((a, b) => {
        let cmp = 0;
        if (sort === "size") cmp = Number(a.size || 0) - Number(b.size || 0);
        else if (sort === "name") cmp = a.name.localeCompare(b.name);
        else cmp = Number(a.date_modified) - Number(b.date_modified);
        return asc ? cmp : -cmp;
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ totalResults: matched.length, results: matched.slice(offset, offset + count) }));
      return;
    }

    // 文件直链与 Range 206
    const range = req.headers.range;
    if (range) {
      const m = /^bytes=(\d+)-(\d*)$/.exec(range);
      if (m) {
        const start = Number(m[1]);
        const end = m[2] ? Math.min(Number(m[2]), FAKE_MEDIA_BYTES.length - 1) : FAKE_MEDIA_BYTES.length - 1;
        const slice = FAKE_MEDIA_BYTES.subarray(start, end + 1);
        res.writeHead(206, {
          "Content-Type": "application/octet-stream",
          "Content-Range": `bytes ${start}-${end}/${FAKE_MEDIA_BYTES.length}`,
          "Content-Length": String(slice.length),
        });
        res.end(slice);
        return;
      }
    }
    res.writeHead(200, { "Content-Type": "image/jpeg", "Content-Length": String(FAKE_MEDIA_BYTES.length) });
    res.end(FAKE_MEDIA_BYTES);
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
  const { server: srv1, url: url1 } = await startMockServer("alice", "s3cr3t");
  const { server: srv2, url: url2 } = await startMockServer("", "");
  mockBaseUrl = url1;

  try {
    // 0. Manifest 与 channels 一致性
    const chs = plugin.channels();
    assert.equal(chs[0].id, "home");
    assert.equal(chs[0].kind, "shelves");
    assert.equal(manifest.channels[0].id, "home");
    assert.ok(Array.isArray(manifest.catalogFilters) && manifest.catalogFilters.length >= 2, "manifest 必须声明 catalogFilters 以适配桌面端");

    // 1. 未配置源：返回空且不抛错（保证 plugin verify --probe 通过）
    assert.equal(plugin.authStatus().signed_in, false);
    assert.equal((await plugin.homeFeed("")).sections.length, 0);
    assert.equal((await plugin.browseCatalog({ page: 1, limit: 6 })).cards.length, 0);
    assert.deepEqual(await plugin.suggest("Episode"), []);

    // 2. 多种导入格式
    plugin.importCookie("alice:s3cr3t");
    assert.equal(plugin.authStatus().signed_in, true);
    // 确认 Cookie 未挂在 Everything 源域名下（防泄露给服务端）
    assert.equal((globalThis as any).host.getCookieHeader(url1), "");

    // 匿名直链格式
    plugin.importCookie(url2);
    assert.equal(plugin.authStatus().signed_in, true);

    // Web/Companion JSON 对象转 KV 格式
    plugin.importCookie(`name=WebSrc; url=${url1}; user=alice; pass=s3cr3t`);
    assert.equal(plugin.authStatus().nickname, "WebSrc");

    // 多源配置（含匿名源 + 鉴权源 + 同名去重）
    plugin.importCookie([
      `Main|${url1}|alice|s3cr3t`,
      `Anon|${url2}`,
    ].join("\n"));
    assert.equal(plugin.authStatus().signed_in, true);
    assert.match(plugin.authStatus().nickname || "", /Main \/ Anon/);

    // 3. 首页聚合 + 禁止 ID 含 "|"
    const home = await plugin.homeFeed("");
    assert.equal(home.sections.length, 3);
    for (const sec of home.sections) {
      assert.ok(sec.cards.length > 0, `section ${sec.id} should not be empty`);
      for (const c of sec.cards) {
        assert.ok(!c.id.includes("|"), `card id must not contain '|': ${c.id}`);
      }
    }

    // 4. browseCatalog：q.sort、空 kind 全媒体搜索、格式筛选、Core 默认 trending
    const bySize = await plugin.browseCatalog({ kind: "videos", sort: "size", page: 1, limit: 6 });
    assert.equal(bySize.cards[0].title, "Episode 10");

    const byName = await plugin.browseCatalog({ kind: "videos", sort: "name", page: 1, limit: 6 });
    assert.equal(byName.cards[0].title, "Episode 1");
    assert.equal(byName.cards[2].title, "Episode 2"); // 自然序：1 < 2 < 10

    const coreDefaultSort = await plugin.browseCatalog({ kind: "videos", sort: "trending", page: 1, limit: 6 });
    assert.ok(coreDefaultSort.cards.length > 0);

    const searchMusic = await plugin.browseCatalog({ query: "Track", page: 1, limit: 10 });
    assert.ok(searchMusic.cards.some((c) => c.content_kind === "audio"), "空 kind 搜索应能搜到音乐");

    const flacOnly = await plugin.browseCatalog({ kind: "music", filters: { ext: "flac" }, page: 1, limit: 10 });
    assert.ok(flacOnly.cards.length > 0);
    assert.ok(flacOnly.cards.every((c) => c.genres?.[0] === "FLAC"));

    // 5. suggest：全媒体 + 图片不带 variant_id + 空前缀 Hot
    const sugImg = await plugin.suggest("IMG_");
    assert.ok(sugImg.length > 0);
    assert.equal(sugImg[0].variant_id, undefined, "图片建议不设 variant_id，避免误开播放器");
    const sugVid = await plugin.suggest("Episode");
    assert.ok(sugVid[0].variant_id && !sugVid[0].variant_id.includes("|"));
    const hot = await plugin.suggest("");
    assert.ok(hot.length > 0);

    // 6. 单视频详情（同目录 variants）+ 音频精确 url_kind + Range 206
    const vidCard = byName.cards[0];
    const vidDet = await plugin.detail(vidCard.id);
    assert.equal(vidDet.variants?.length, 3, "同目录视频应列出 variants");
    const flacDet = await plugin.detail(flacOnly.cards[0].id);
    assert.equal(flacDet.card.content_kind, "audio");
    const flacStream = await plugin.resolvePlayable(flacOnly.cards[0].id, "local");
    assert.equal(flacStream.url_kind, "flac");

    const opusCards = await plugin.browseCatalog({ kind: "music", filters: { ext: "opus" }, page: 1, limit: 5 });
    const opusStream = await plugin.resolvePlayable(opusCards.cards[0].id, "local");
    assert.equal(opusStream.url_kind, "audio");

    const rangeRes = await fetch(flacStream.stream_url, {
      headers: { ...(flacStream.headers || {}), Range: "bytes=0-1023" },
    });
    assert.equal(rangeRes.status, 206);
    assert.equal((await rangeRes.arrayBuffer()).byteLength, 1024);

    // 7. 单图片详情：自动聚合整个同目录图集且把点击项排在第 1 张
    const imgList = await plugin.browseCatalog({ kind: "images", sort: "name", page: 1, limit: 10 });
    const secondImg = imgList.cards.find((c) => c.title === "IMG_2");
    assert.ok(secondImg);
    const imgDet = await plugin.detail(secondImg.id);
    assert.equal(imgDet.card.content_kind, "gallery");
    assert.equal(imgDet.images?.length, 3);
    assert.match(imgDet.images![0].url, /IMG_2\.png$/);
    assert.match(imgDet.images![1].url, /IMG_10\.jpg$/);
    assert.match(imgDet.images![2].url, /IMG_1\.jpg$/);

    // 8. 媒体目录（dirs）分页选集 + 相册目录（albums）图集
    const dirs = await plugin.browseCatalog({ kind: "dirs", page: 1, limit: 10 });
    assert.ok(dirs.cards.some((c) => c.title === "SciFi"));
    assert.ok(!dirs.cards.some((c) => c.title === "Trip"), "纯图片目录不应混入媒体目录");
    const scifi = dirs.cards.find((c) => c.title === "SciFi")!;
    const dirDet = await plugin.detail(scifi.id);
    assert.equal(dirDet.total_episode_count, 3);
    const epP1 = await plugin.episodes(scifi.id, 0, 2);
    assert.equal(epP1.episodes.length, 2);
    assert.equal(epP1.has_more, true);
    assert.equal(epP1.episodes[0].title, "Episode 1.mp4");
    assert.equal(epP1.episodes[1].title, "Episode 2.mkv");
    const epP2 = await plugin.episodes(scifi.id, 2, 2);
    assert.equal(epP2.episodes.length, 1);
    assert.equal(epP2.has_more, false);
    assert.equal(epP2.episodes[0].title, "Episode 10.mp4");

    const albums = await plugin.browseCatalog({ kind: "albums", page: 1, limit: 10 });
    const trip = albums.cards.find((c) => c.title === "Trip")!;
    assert.ok(trip);
    assert.equal(trip.content_kind, "gallery");
    const albumDet = await plugin.detail(trip.id);
    assert.equal(albumDet.images?.length, 3);
    assert.match(albumDet.images![0].url, /IMG_1\.jpg$/);
    assert.match(albumDet.images![2].url, /IMG_10\.jpg$/);

    // 9. 旧版 v0.2 "src|path" ID 向后兼容
    const legacyId = "Main|D:\\Movies\\SciFi\\Episode 1.mp4";
    const legacyStream = await plugin.resolvePlayable(legacyId, "local");
    assert.ok(!legacyStream.episode_token?.includes("|"));

    // 10. 错误透传：全部源 401 报错，部分源失败仍返回健康源
    plugin.importCookie(`Bad|${url1}|alice|wrongpass`);
    await assert.rejects(() => plugin.homeFeed(""), /认证失败/);

    plugin.importCookie(`Bad|${url1}|alice|wrongpass\nGood|${url2}`);
    const partialHome = await plugin.homeFeed("");
    assert.ok(partialHome.sections[0].cards.length > 0);

    // 11. 退出登录
    plugin.logout();
    assert.equal(plugin.authStatus().signed_in, false);

    console.log("[PASS] 全部 11 组离线规范与契约测试通过");
  } finally {
    srv1.close();
    srv2.close();
  }
}

async function runLiveSmokeIfConfigured() {
  const raw = (process.env.EV_TEST_CONFIG || "").trim();
  if (!raw) return;

  console.log("[LIVE] 开始真实 Everything HTTP Server 冒烟测试…");
  plugin.importCookie(raw);
  const auth = plugin.authStatus();
  console.log("[LIVE auth]", JSON.stringify(auth));

  const t0 = Date.now();
  const home = await plugin.homeFeed("");
  console.log(
    "[LIVE homeFeed]",
    home.sections.map((s) => `${s.title}=${s.cards.length}`).join(" | "),
    `(${Date.now() - t0}ms)`
  );

  const bySize = await plugin.browseCatalog({ kind: "videos", sort: "size", page: 1, limit: 4 });
  console.log("[LIVE videos by size]", bySize.cards.length, "| top:", bySize.cards[0]?.title, "| remarks:", bySize.cards[0]?.remarks);

  const dirs = await plugin.browseCatalog({ kind: "dirs", page: 1, limit: 3 });
  console.log("[LIVE dirs]", dirs.cards.length, "| first:", dirs.cards[0]?.title, "| area:", dirs.cards[0]?.area);
  if (dirs.cards[0]) {
    const dirEps = await plugin.episodes(dirs.cards[0].id, 0, 5);
    console.log("[LIVE dir episodes]", dirEps.total_count, "| first:", dirEps.episodes[0]?.title);
    if (dirEps.episodes[0]) {
      const st = await plugin.resolvePlayable(dirEps.episodes[0].token, "local");
      const r = await fetch(st.stream_url, { headers: { ...(st.headers || {}), Range: "bytes=0-2047" } });
      console.log("[LIVE range]", r.status, r.headers.get("content-range"), "url_kind:", st.url_kind);
      assert.equal(r.status, 206);
    }
  }

  const albums = await plugin.browseCatalog({ kind: "albums", page: 1, limit: 3 });
  console.log("[LIVE albums]", albums.cards.length, "| first:", albums.cards[0]?.title);
  if (albums.cards[0]) {
    const ad = await plugin.detail(albums.cards[0].id);
    console.log("[LIVE album detail] images:", ad.images?.length);
    assert.ok((ad.images?.length || 0) > 0);
  }

  plugin.logout();
  console.log("[PASS] 真实服务冒烟测试通过");
}

await runOfflineContractTests();
await runLiveSmokeIfConfigured();
process.exit(0);
