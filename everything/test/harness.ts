// 本地验证脚本：node --experimental-strip-types test/harness.ts
// 用真实的 Everything HTTP 服务（10.0.0.2:4321）跑一遍插件的全部 hook。
import { homeFeed, browseCatalog, suggest, detail, episodes, resolvePlayable } from "../plugin.ts";

(globalThis as any).host = { config: () => ({ baseUrl: "http://10.0.0.2:4321" }) };

const t0 = Date.now();
const home = await homeFeed("");
console.log("[homeFeed]", home.sections.map((s: any) => `${s.title}=${s.cards.length}`).join(" | "), `(${Date.now() - t0}ms)`);

const page = await browseCatalog({ kind: "videos", query: "", page: 1, limit: 5, filters: { sort: "size" } });
console.log("[browseCatalog big]", page.cards.map((c: any) => `${c.title.slice(0, 24)} (${c.remarks})`).join(" | "));
console.log("[has_more]", page.has_more);

const audio = await browseCatalog({ kind: "music", query: "test", page: 1, limit: 3 });
console.log("[browseCatalog music]", audio.cards.length, "cards");

const sug = await suggest("mp4");
console.log("[suggest]", sug.length, "first:", sug[0]?.label?.slice(0, 30));

const card = page.cards[0];
console.log("[detail]", card?.title, "| playable:", card?.playable);
const d = await detail(card.id);
console.log("[detail hook]", d.card.title.slice(0, 30), "| images:", d.images.length);

const eps = await episodes(card.id, 0, 1);
console.log("[episodes]", eps.episodes.length, "| token len:", eps.episodes[0]?.token?.length);

const stream = await resolvePlayable(eps.episodes[0].token, "local");
console.log("[stream]", stream.url_kind, "| auth header:", stream.headers.Authorization.slice(0, 12) + "...");

// 用返回的 URL + 头验证 Range 拉流真的可用（模拟播放器）
const r = await fetch(stream.stream_url, { headers: { ...stream.headers, Range: "bytes=0-4095" } });
console.log("[range check]", r.status, r.headers.get("content-range"), "bytes:", (await r.arrayBuffer()).byteLength);
