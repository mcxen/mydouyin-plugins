// 端到端集成测试（自动编译并拉起真实 Go smb-bridge，跑通 smb/plugin.ts 全部 hook）：
//   node --experimental-strip-types smb/test/harness.ts
//
// 可选：附带真实局域网 SMB 共享冒烟测试（不把密码写进仓库）：
//   SMB_TEST_CONFIG="NAS|http://127.0.0.1:4322|smb://user:pass@10.0.0.2/Share" node --experimental-strip-types smb/test/harness.ts

import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as plugin from "../plugin.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const smbRoot = path.join(__dirname, "..");
const bridgeDir = path.join(smbRoot, "bridge");
const manifest = JSON.parse(fs.readFileSync(path.join(smbRoot, "manifest.json"), "utf8"));

// ---------- 模拟 MyDouyin 宿主运行环境 ----------
interface StoredCookie {
  name: string;
  value: string;
  host: string;
}
let cookies: StoredCookie[] = [];
let mockBaseUrl = "http://127.0.0.1:4322";

function hostOf(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return "";
  }
}

(globalThis as any).host = {
  config: () => ({ baseUrl: mockBaseUrl, proxyUrl: "", direct: true }),
  sha256Hex: (msg: string) => crypto.createHash("sha256").update(msg).digest("hex"),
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

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => {
        if (!addr || typeof addr === "string") reject(new Error("no port"));
        else resolve(addr.port);
      });
    });
    srv.on("error", reject);
  });
}

async function waitReady(url: string, token: string): Promise<void> {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(url + "/api/v1/health", {
        headers: token ? { Authorization: "Bearer " + token } : {},
      });
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("smb-bridge did not become ready at " + url);
}

function startBridgeProcess(binPath: string, port: number, token: string, extraArgs: string[] = []): ChildProcess {
  const args = ["--listen", `127.0.0.1:${port}`, "--allow-dynamic=true", ...extraArgs];
  if (token) args.push("--token", token);
  return spawn(binPath, args, { stdio: ["ignore", "pipe", "pipe"] });
}

async function stopProcess(proc: ChildProcess): Promise<void> {
  if (proc.exitCode !== null) return;
  proc.kill("SIGTERM");
  await new Promise<void>((resolve) => {
    proc.once("exit", () => resolve());
    setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch {}
      resolve();
    }, 2000);
  });
}

async function runEndToEndBridgeTests() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mydouyin-smb-test-"));
  const mediaDir = path.join(tmpDir, "share1");
  const presetDir = path.join(tmpDir, "share2");
  const binPath = path.join(tmpDir, "smb-bridge");

  const writeMedia = (baseDir: string, rel: string, bytes: Buffer) => {
    const full = path.join(baseDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, bytes);
  };

  writeMedia(mediaDir, "Movies/SciFi/Episode 1.mp4", Buffer.alloc(4096, 0x11));
  writeMedia(mediaDir, "Movies/SciFi/Episode 2.mkv", Buffer.alloc(8192, 0x22));
  writeMedia(mediaDir, "Movies/SciFi/Episode 10.mp4", Buffer.alloc(12288, 0x33));
  writeMedia(mediaDir, "Music/HiFi/01 Song.flac", Buffer.alloc(3072, 0x44));
  writeMedia(mediaDir, "Music/HiFi/02 Song.opus", Buffer.alloc(2048, 0x55));
  writeMedia(mediaDir, "Photos/Trip/IMG_1.jpg", Buffer.from("jpeg-1"));
  writeMedia(mediaDir, "Photos/Trip/IMG_2.png", Buffer.from("png-2"));
  writeMedia(mediaDir, "Photos/Trip/IMG_10.jpg", Buffer.from("jpeg-10"));
  writeMedia(mediaDir, "node_modules/junk/hidden.mp4", Buffer.alloc(512, 0x99));

  writeMedia(presetDir, "PresetMovies/Bonus.mp4", Buffer.alloc(6000, 0x77));

  execFileSync("go", ["build", "-o", binPath, "."], { cwd: bridgeDir, stdio: "inherit" });

  const port = await freePort();
  const token = "bridge-secret-123";
  const bridgeUrl = `http://127.0.0.1:${port}`;
  mockBaseUrl = bridgeUrl;

  let proc = startBridgeProcess(binPath, port, token, ["--share", `Preset=file://${presetDir}`]);
  try {
    await waitReady(bridgeUrl, token);

    // 0. Manifest 与 channels 一致性
    const chs = plugin.channels();
    assert.equal(chs[0].id, "home");
    assert.equal(chs[0].kind, "shelves");
    assert.equal(manifest.channels[0].id, "home");
    assert.ok(Array.isArray(manifest.catalogFilters) && manifest.catalogFilters.length >= 2);

    // 1. 未配置源：返回空且不抛错
    assert.equal(plugin.authStatus().signed_in, false);
    assert.equal((await plugin.homeFeed("")).sections.length, 0);
    assert.equal((await plugin.browseCatalog({ page: 1, limit: 6 })).cards.length, 0);
    assert.deepEqual(await plugin.suggest("Episode"), []);

    // 2. 多格式导入：动态目标（file:// 模拟 SMB）+ 预设共享桥接
    const dynUrl = "file://" + mediaDir;
    plugin.importCookie(`NAS|${bridgeUrl}|${dynUrl}|${token}`);
    assert.equal(plugin.authStatus().signed_in, true);
    assert.equal(plugin.authStatus().nickname, "NAS");
    // 确认 Cookie 未挂在桥接域名下（避免泄露）
    assert.equal((globalThis as any).host.getCookieHeader(bridgeUrl), "");

    // 3. 首页聚合 + ID 不含 "|"
    const home = await plugin.homeFeed("");
    assert.equal(home.sections.length, 3);
    for (const sec of home.sections) {
      assert.ok(sec.cards.length > 0, `section ${sec.id} should not be empty`);
      for (const c of sec.cards) {
        assert.ok(!c.id.includes("|"), `card id must not contain '|': ${c.id}`);
      }
    }

    // 4. browseCatalog：q.sort、Core 默认 trending、空 kind 全媒体搜索、ext 筛选
    const bySize = await plugin.browseCatalog({ kind: "videos", sort: "size", page: 1, limit: 6 });
    assert.equal(bySize.cards[0].title, "Episode 10");

    const byName = await plugin.browseCatalog({ kind: "videos", sort: "name", page: 1, limit: 6 });
    assert.equal(byName.cards[0].title, "Episode 1");
    assert.equal(byName.cards[1].title, "Episode 2");
    assert.equal(byName.cards[2].title, "Episode 10");

    const trendingRes = await plugin.browseCatalog({ kind: "videos", sort: "trending", page: 1, limit: 6 });
    assert.equal(trendingRes.cards.length, 3);

    const searchAll = await plugin.browseCatalog({ query: "Song", page: 1, limit: 10 });
    assert.ok(searchAll.cards.some((c) => c.content_kind === "audio"));

    const flacOnly = await plugin.browseCatalog({ kind: "music", filters: { ext: "flac" }, page: 1, limit: 10 });
    assert.equal(flacOnly.cards.length, 1);
    assert.equal(flacOnly.cards[0].genres?.[0], "FLAC");

    // 5. suggest：全媒体 + 图片不设 variant_id + 空前缀 Hot
    const sugImg = await plugin.suggest("IMG_");
    assert.ok(sugImg.length > 0);
    assert.equal(sugImg[0].variant_id, undefined);
    const sugVid = await plugin.suggest("Episode");
    assert.ok(sugVid[0].variant_id && !sugVid[0].variant_id.includes("|"));
    assert.ok((await plugin.suggest("")).length > 0);

    // 6. 单视频同目录 variants + 音频精确 url_kind + Range 206 真实流式读取
    const vidDet = await plugin.detail(byName.cards[0].id);
    assert.equal(vidDet.variants?.length, 3);

    const flacStream = await plugin.resolvePlayable(flacOnly.cards[0].id, "smb");
    assert.equal(flacStream.url_kind, "flac");
    assert.equal(flacStream.headers?.Authorization, "Bearer " + token);

    const rangeRes = await fetch(flacStream.stream_url, {
      headers: { ...(flacStream.headers || {}), Range: "bytes=0-1023" },
    });
    assert.equal(rangeRes.status, 206);
    assert.equal((await rangeRes.arrayBuffer()).byteLength, 1024);

    const opusList = await plugin.browseCatalog({ kind: "music", filters: { ext: "opus" }, page: 1, limit: 5 });
    const opusStream = await plugin.resolvePlayable(opusList.cards[0].id, "smb");
    assert.equal(opusStream.url_kind, "audio");

    // 7. 单图同目录图集（点击项排首位）+ userinfo Basic 图片拉取
    const imgList = await plugin.browseCatalog({ kind: "images", sort: "name", page: 1, limit: 10 });
    const secondImg = imgList.cards.find((c) => c.title === "IMG_2")!;
    const imgDet = await plugin.detail(secondImg.id);
    assert.equal(imgDet.card.content_kind, "gallery");
    assert.equal(imgDet.images?.length, 3);
    assert.match(imgDet.images![0].url, /IMG_2\.png/);
    assert.match(imgDet.images![1].url, /IMG_10\.jpg/);
    assert.match(imgDet.images![2].url, /IMG_1\.jpg/);
    // 模拟 Go 图片客户端把 URL userinfo 转为 Basic Authorization
    {
      const u = new URL(imgDet.images![0].url);
      const basic =
        "Basic " +
        Buffer.from(decodeURIComponent(u.username) + ":" + decodeURIComponent(u.password)).toString("base64");
      u.username = "";
      u.password = "";
      const imgRes = await fetch(u.toString(), { headers: { Authorization: basic } });
      assert.equal(imgRes.status, 200);
      assert.equal(imgRes.headers.get("content-type"), "image/png");
    }

    // 8. 媒体目录分页选集 + 相册目录图集
    const dirs = await plugin.browseCatalog({ kind: "dirs", page: 1, limit: 10 });
    const scifi = dirs.cards.find((c) => c.title === "SciFi")!;
    assert.ok(scifi);
    assert.ok(!dirs.cards.some((c) => c.title === "Trip"));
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
    assert.equal(trip.content_kind, "gallery");
    const albumDet = await plugin.detail(trip.id);
    assert.equal(albumDet.images?.length, 3);

    // 9. 桥接重启自愈：重启 bridge 清空内存共享表后，插件自动重新注册并恢复请求
    await stopProcess(proc);
    proc = startBridgeProcess(binPath, port, token, ["--share", `Preset=file://${presetDir}`]);
    await waitReady(bridgeUrl, token);
    const afterRestart = await plugin.browseCatalog({ kind: "videos", page: 1, limit: 6 });
    assert.equal(afterRestart.cards.length, 3, "桥接重启后应自动重注册动态共享");

    // 10. 预设共享模式（不填 smb://，直接连 bridge 上的 --share）
    plugin.importCookie(`PresetNAS|${bridgeUrl}|${token}`);
    const presetRes = await plugin.browseCatalog({ kind: "videos", page: 1, limit: 10 });
    assert.ok(presetRes.cards.some((c) => c.title === "Bonus"));

    // 11. 401 鉴权错误透传 & logout
    plugin.importCookie(`BadToken|${bridgeUrl}|wrong-token`);
    await assert.rejects(() => plugin.homeFeed(""), /认证失败/);

    plugin.logout();
    assert.equal(plugin.authStatus().signed_in, false);

    console.log("[PASS] 全部 11 组 SMB 插件 + 真实 Go smb-bridge 端到端测试通过");
  } finally {
    await stopProcess(proc);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function runLiveSmbIfConfigured() {
  const raw = (process.env.SMB_TEST_CONFIG || "").trim();
  if (!raw) return;

  console.log("[LIVE] 开始真实 SMB 共享冒烟测试…");
  plugin.importCookie(raw);
  console.log("[LIVE auth]", JSON.stringify(plugin.authStatus()));
  const home = await plugin.homeFeed("");
  console.log("[LIVE homeFeed]", home.sections.map((s) => `${s.title}=${s.cards.length}`).join(" | "));
  plugin.logout();
  console.log("[PASS] 真实 SMB 共享冒烟测试通过");
}

await runEndToEndBridgeTests();
await runLiveSmbIfConfigured();
process.exit(0);
