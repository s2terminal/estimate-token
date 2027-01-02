import { type Model, PLATFORM_LABEL, type PriceData } from "../shared/types.ts";
import { regionLabel } from "../src/lib/models.ts";
import { fmtPct, type GateResult, type PriceChange, type PriceHold } from "./validate.ts";

type ChangeKind = "値上げ" | "値下げ" | "単価が0または欠落";

const FIELD_LABEL: Record<string, string> = {
  input: "入力",
  output: "出力",
  cacheRead: "キャッシュ読み取り",
  cacheWrite: "キャッシュ書き込み",
  cacheWrite1h: "キャッシュ書き込み(1時間)",
  perImage: "画像1枚",
  imageOutput: "画像出力",
};

const kindOf = ({ before, after }: PriceChange): ChangeKind => {
  if (!after) return "単価が0または欠落";
  return after > before ? "値上げ" : "値下げ";
};

function changeText(c: PriceChange): string {
  const field = FIELD_LABEL[c.field] ?? c.field;
  const range = c.minPromptTokens ? `(${c.minPromptTokens / 1000}Kトークン超)` : "";
  const pct = c.after ? `(${fmtPct(((c.after - c.before) / c.before) * 100)})` : "";
  return `${field}${range} $${c.before} → ${c.after === undefined ? "欠落" : `$${c.after}`}${pct}`;
}

function modelLabel(id: string, models: Map<string, Model>): string {
  const m = models.get(id);
  if (!m) return id;
  return `${m.name}(${[PLATFORM_LABEL[m.platform], regionLabel(m.region)].filter(Boolean).join("・")})`;
}

function modelLines(id: string, holds: PriceHold[], models: Map<string, Model>): string[] {
  const kinds = [...new Set(holds.flatMap((h) => h.changes.map(kindOf)))];
  return [
    `- **${modelLabel(id, models)}**: ${kinds.join("・")}`,
    ...holds.map((h) => `    - ${h.tier}: ${h.changes.map(changeText).join("、")}`),
  ];
}

/** 確認用PRの本文に載せる、更新を止めた(価格を保留した)原因。next は取得した新しい価格データ */
export function holdReasonMarkdown(gate: GateResult, next: PriceData): string {
  const models = new Map(next.models.map((m) => [m.id, m]));
  const ids = [...new Set(gate.hold.map((h) => h.id))];
  const lines: string[] = [];
  if (gate.stop.length) lines.push("## 更新を止めた原因", "", ...gate.stop.map((s) => `- ${s}`), "");
  if (ids.length) {
    lines.push(
      gate.stop.length ? "## 大きく変わった価格" : "## 価格を保留した原因",
      "",
      `次の${ids.length}件のモデルで、価格が前回から大きく変わりました。単価はUSドルで、画像1枚あたりの単価を除き100万トークンあたりです。`,
      "",
      ...ids.flatMap((id) => modelLines(id, gate.hold.filter((h) => h.id === id), models)),
      "",
    );
  }
  lines.push(
    gate.stop.length
      ? "今回の価格データは公開していません。内容が正しければ、このPRをマージすると公開されます。"
      : "該当する価格は前回の値のまま公開しています。新しい価格が正しければ、このPRをマージすると公開されます。",
    "",
  );
  return lines.join("\n");
}
