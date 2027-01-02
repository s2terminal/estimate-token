/* 日次更新パイプライン: fetch → select → normalize → cross-check → validate → diff
   使い方: npm run pipeline [-- --offline] [-- --force-stop]
   出力: public/data/latest.json(中身が変わったときだけ)、out/report.md(Issue コメント用。Actions では約1000文字)、out/report-full.md、out/gate.json、
   out/hold-reason.md(更新を止めた・価格を保留したときだけ。確認用PRの本文用) */
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { PriceData } from "../shared/types.ts";
import { ROOT, loadCatalog, loadGates, loadModelsDevPolicy } from "./config.ts";
import { assembleModels } from "./assemble.ts";
import { contentHash } from "./content.ts";
import { crossCheck, vendorNotes } from "./crosscheck.ts";
import { diffData, diffMarkdown, fitMarkdown, GITHUB_BODY_LIMIT, ISSUE_COMMENT_LIMIT } from "./diff.ts";
import { fetchAll, readRaw } from "./fetch.ts";
import { holdReasonMarkdown } from "./hold-reason.ts";
import { unsupportedImageModels } from "./image-tokens.ts";
import { applyRecommendations } from "./recommend.ts";
import { applyHolds, checkFx, dropZeroedRetiring, evaluateGates } from "./validate.ts";

const args = new Set(process.argv.slice(2));
const option = (name: string, fallback: string) => process.argv.find(a => a.startsWith(name + "="))?.slice(name.length + 1) ?? fallback;
const DATA_PATH = option("--data", `${ROOT}public/data/latest.json`);
const OUT_DIR = option("--out", `${ROOT}out`);
const RAW_DIR = option("--raw", `${ROOT}raw`);

/** 日次実行は JST の朝なので、スナップショット日は JST の日付にする */
const jstDate = (d: Date) => new Date(d.getTime() + 9 * 3600_000).toISOString().slice(0, 10);

async function main() {
  const now = new Date();
  const today = jstDate(now);
  const catalog = loadCatalog();
  const gates = loadGates();
  const prev: PriceData | null = existsSync(DATA_PATH) ? JSON.parse(readFileSync(DATA_PATH, "utf8")) : null;

  const src = args.has("--offline") ? readRaw(RAW_DIR) : await fetchAll(RAW_DIR, { minSizeRatio: gates.fetch.minSizeRatio, previous: prev?.sources });
  const notes = [...src.warnings];

  const { models, unparsed, frozen, notes: mergeNotes } = assembleModels(src, prev, catalog, loadModelsDevPolicy(), today);
  notes.push(...mergeNotes, ...vendorNotes(models, catalog));
  const cc = src.openrouter
    ? crossCheck(models, src.openrouter.data, { mismatchPct: gates.crosscheck.mismatchPct, recentDays: gates.newModel.openrouterRecentDays, now })
    : { mismatches: [], candidates: [] };

  const prevById = new Map((prev?.models ?? []).map((m) => [m.id, m]));
  for (const m of models) {
    m.firstSeen = prevById.get(m.id)?.firstSeen ?? today;
    if (!src.openrouter && prevById.get(m.id)?.needsReview) m.needsReview = true;
  }
  applyRecommendations(models, catalog.recommendations, today);
  const unsupported = unsupportedImageModels(models, prev?.models);
  notes.push(...unsupported.added.map((m) => `画像トークン換算未対応の新モデル: ${m.id} — ${m.reason}`));

  const fxCheck = checkFx(prev?.sources.fx.rate, src.fx?.rate, gates);
  if (!fxCheck.ok) notes.push(`${fxCheck.reason}。為替は前回値を使用`);
  const fx =
    fxCheck.ok || !prev
      ? { pair: "USDJPY" as const, rate: src.fx?.rate ?? 150, date: src.fx?.date ?? today, ...(src.fx ? {} : { stale: true }) }
      : { ...prev.sources.fx, stale: true };

  const latest: PriceData = {
    schemaVersion: 1,
    snapshot: today,
    generatedAt: now.toISOString(),
    baseline: prev?.baseline ?? today,
    sources: {
      litellm: frozen ? { ...prev!.sources.litellm, stale: true } : {
        commit: src.litellm!.commit, fetchedAt: src.litellm!.fetchedAt, bytes: src.litellm!.bytes,
        records: src.litellm!.records, ...(src.litellm!.stale ? { stale: true } : {}),
      },
      ...((frozen && prev!.sources.modelsDev) ? { modelsDev: { ...prev!.sources.modelsDev!, stale: true } } :
        src.modelsDev ? { modelsDev: {
          url: src.modelsDev.url, fetchedAt: src.modelsDev.fetchedAt, sha256: src.modelsDev.sha256,
          bytes: src.modelsDev.bytes, counts: src.modelsDev.counts,
          ...(src.modelsDev.etag ? { etag: src.modelsDev.etag } : {}),
          ...(src.modelsDev.stale ? { stale: true } : {}),
        } } : {}),
      openrouter: src.openrouter ? { fetchedAt: src.openrouter.fetchedAt, bytes: src.openrouter.bytes, ...(src.openrouter.stale ? { stale: true } : {}) } :
        { ...(prev?.sources.openrouter ?? { fetchedAt: "" }), stale: true },
      fx,
      // 公式割引の取り込みは廃止。前回データを凍結して使う場合だけ、その価格の出典を残す
      ...(frozen && prev!.sources.promotions ? { promotions: prev!.sources.promotions } : {}),
    },
    models,
  };

  notes.push(...dropZeroedRetiring(prev, latest, gates));
  const gate = evaluateGates(prev, latest, gates);
  gate.stop.push(...src.rejected);
  gate.notes.unshift(...notes);
  if (args.has("--force-stop")) gate.stop.push("テスト用の強制フラグ(--force-stop)");

  // 全体を止めない日は、大きく変わった価格だけ前回の値に戻して公開し、新しい値は確認用PRに載せる
  const held = !gate.stop.length && gate.hold.length > 0;
  const next = held ? applyHolds(prev!, latest, gate.hold) : latest;
  if (held) applyRecommendations(next.models, catalog.recommendations, today);

  const changed = !prev || contentHash(prev) !== contentHash(next);
  const report = diffMarkdown(diffData(prev, next), gate, next, {
    mismatches: cc.mismatches.map((id) => `照合の不一致(要確認): ${id}`),
    candidates: cc.candidates.map((c) => `${c.family}(${c.platform})`),
    unparsed,
    unsupportedImages: unsupported.all.map((m) => `${m.id} — ${m.reason}`),
  });

  mkdirSync(OUT_DIR, { recursive: true });
  if (changed) {
    mkdirSync(`${ROOT}public/data`, { recursive: true });
    writeFileSync(DATA_PATH, JSON.stringify(next, null, 1) + "\n");
  }
  // 確認用PRに入れるデータ。保留のときは公開データとの差が保留した価格だけになる
  if (held) writeFileSync(`${OUT_DIR}/review.json`, JSON.stringify(latest, null, 1) + "\n");
  // report.md は Issue コメントに使う。Actions では全文(report-full.md)が artifact に残るので短く切り、
  // artifact のないローカル実行では GitHub の上限まで載せる
  const env = process.env;
  const runUrl = env.GITHUB_RUN_ID ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}` : undefined;
  writeFileSync(`${OUT_DIR}/report.md`, fitMarkdown(report, runUrl, runUrl ? ISSUE_COMMENT_LIMIT : GITHUB_BODY_LIMIT));
  writeFileSync(`${OUT_DIR}/report-full.md`, report);
  if (gate.stop.length || held) writeFileSync(`${OUT_DIR}/hold-reason.md`, fitMarkdown(holdReasonMarkdown(gate, latest), runUrl));
  const status = gate.stop.length ? "stop" : "pass";
  const hasNotes = gate.notes.length + cc.mismatches.length + cc.candidates.length > 0;
  writeFileSync(`${OUT_DIR}/gate.json`, JSON.stringify({ status, changed, hasNotes, ...gate }, null, 2));
  // 止めた理由が同じなら同じ確認用PRを使い回すための鍵
  const stopKey = createHash("sha256").update(JSON.stringify([...gate.stop, ...gate.hold.flatMap((h) => h.reasons)].sort())).digest("hex").slice(0, 12);
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, `status=${status}\nchanged=${changed}\nnotes=${hasNotes}\nheld=${held}\nsnapshot=${today}\nstop_key=${stopKey}\n`);

  console.log(`snapshot=${today} models=${models.length} (review ${cc.mismatches.length}, candidates ${cc.candidates.length}) changed=${changed} status=${status}`);
  for (const s of gate.stop) console.log(`STOP: ${s}`);
  for (const h of gate.hold) for (const s of h.reasons) console.log(`HOLD: ${s}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
