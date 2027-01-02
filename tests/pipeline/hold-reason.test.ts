import { describe, expect, it } from "vitest";
import { loadGates } from "../../pipeline/config.ts";
import { holdReasonMarkdown } from "../../pipeline/hold-reason.ts";
import { evaluateGates } from "../../pipeline/validate.ts";
import { findModel, sampleData } from "../support/fixtures.ts";

const ID = "gpt-6.1-sol@openai:global";
const gates = loadGates();

function withInput(change: (before: number) => number | undefined) {
  const prev = sampleData(), next = structuredClone(prev);
  const model = findModel(next.models, ID);
  const before = model.prices[0].input!;
  const after = change(before);
  model.prices[0].input = after;
  return { prev, next, before, after, name: model.name };
}

describe("確認用PRの本文に載せる停止原因", () => {
  it.each([
    { label: "2倍", factor: 2, kind: "値上げ", pct: "(+100%)" },
    { label: "4分の1", factor: 0.25, kind: "値下げ", pct: "(-75%)" },
  ])("単価が$labelになったら、モデル名と$kindと変化率を書く", ({ factor, kind, pct }) => {
    const { prev, next, before, after, name } = withInput((x) => x * factor);
    const md = holdReasonMarkdown(evaluateGates(prev, next, gates), next);
    expect(md).toContain("## 価格を保留した原因");
    expect(md).toContain(`- **${name}(OpenAI API)**: ${kind}\n    - standard: 入力 $${before} → $${after}${pct}`);
    expect(md).not.toContain("## 更新を止めた原因");
  });

  it("単価が消えたら欠落と書く", () => {
    const { prev, next, before } = withInput(() => undefined);
    const md = holdReasonMarkdown(evaluateGates(prev, next, gates), next);
    expect(md).toContain("単価が0または欠落");
    expect(md).toContain(`入力 $${before} → 欠落`);
  });

  it("全体を止めたら、止めた理由と大きく変わった価格の両方を書く", () => {
    const { prev, next, name } = withInput((x) => x * 2);
    const md = holdReasonMarkdown(evaluateGates(prev, next, { ...gates, hold: { maxModels: 0 } }), next);
    expect(md).toContain("## 更新を止めた原因\n\n- 保留する価格が多すぎる");
    expect(md).toContain(name);
    expect(md).toContain("今回の価格データは公開していません");
  });
});
