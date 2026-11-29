# AGENTS.md

このファイルは、このリポジトリで作業するコーディングエージェント向けの指示です。

---

## modern-web-guidance スキルを必ず使う

HTML・CSS・クライアント側のJavaScript/TypeScriptを書く、または直すときは、
作業を始める前に必ず `modern-web-guidance` スキルを使ってください。
対象は `index.html`、`src/` 配下のUIコード、`src/style.css` などのブラウザで動くコードです。

`modern-web-guidance` は Google Chrome チームなどが提供する、モダンなWebプラットフォームの指針集です。

- 入手元: `https://github.com/GoogleChrome/modern-web-guidance`
- ドキュメント: `https://developer.chrome.com/docs/modern-web-guidance`

### スキルの使い方

1. 実装したい機能を英語の短い語句で検索する
2. 検索結果から該当するガイドのIDを選び、ガイドを取得する
3. 取得したガイドの指針とフォールバックに沿って実装する
4. 作業報告やPull Requestの本文に、参照したガイドのIDを書く

検索と取得のコマンドは次のとおりです。

```sh
npx -y modern-web-guidance@latest search "<query>"
npx -y modern-web-guidance@latest retrieve "<id>"
```

コードベース全体の古い書き方を洗い出すときは、次のコマンドを使います。

```sh
npx -y modern-web-guidance@latest legacy-scan src --json
```

### スキルの導入方法

Claude Code では、`.claude/settings.json` に `googlechrome` マーケットプレイスと
`modern-web-guidance@googlechrome` プラグインを登録済みです。
リポジトリを信頼すると、プラグインの導入が提案されます。

Claude Code 以外のエージェントでは、次のどちらかのコマンドで導入してください。

```sh
npx modern-web-guidance@latest install
npx skills add GoogleChrome/modern-web-guidance
```

スキルを導入できない環境でも、上記の `npx` コマンドを直接実行すればガイドを参照できます。

### 使わなくてよい作業

次の作業では `modern-web-guidance` スキルを使わなくてかまいません。

- `pipeline/` や `scripts/` の価格データ処理
- GitHub Actions、Vite、TypeScript、テストの設定
- 文言だけの修正

---

## ブラウザ対応の方針

- 基準は Baseline Widely available とする
- Baseline Widely available の機能は、フォールバックなしで使ってよい
- それ以外の機能は、使えないブラウザでも表示と操作が壊れないようにする
    - 段階的強化として使い、未対応のブラウザでは従来の見た目や動きのままにする
    - 動作に必要なフォールバックは、外部依存を増やさずに20行程度までの自前コードで書く
- 実行時の依存パッケージ(`dependencies`)は増やさない。ポリフィルも同様とする

---

## 作業後の確認

変更したら次のコマンドでテストとビルドを確認してください。

```sh
npm run check
```
