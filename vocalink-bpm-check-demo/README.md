# VOCALINK BPM CHECK（デモ版）

歌い手やMIX師が、曲の音声ファイルからBPMとキーをブラウザで調べるツールです。歌ってみた用のインスト（オフボーカル音源）を探す検索リンクも作れます。

## 使い方

`index.html` をブラウザで開きます。ビルドもサーバーも不要です。音声ファイルがないときは「サンプルで試す」を使えます。

音声ファイル、判定結果、履歴は外部へ送信しません。`index.html` のContent Security Policyで `fetch` などの通信も禁止しています。例外は、利用者が検索リンクなどを押して外部サイトを開いたときだけです。このとき検索語が相手のサイトへ渡ります。

## ファイル

| ファイル | 役割 |
|---|---|
| `index.html` / `style.css` | 画面。`style.css` の先頭にデザイントークンがある |
| `app.js` | 画面の操作、再生、履歴 |
| `analysis.js` | BPMとキーの解析、比較、サンプル生成（ブラウザとNode.jsの両方で動作） |
| `song-tools.js` | 検索リンクの生成、コピー用の文章、CSV、JSON（同上） |
| `analysis.test.js` | 上の2つのテスト |

## テスト

```bash
node --test
```

このフォルダーで実行します。Node.js 22で確認しています。`npm install` は不要です。

## 解析の方法と制限

- BPM: 24の帯域で音の立ち上がりを調べ、自己相関の重なりから40〜220 BPMの候補を選びます。候補どうしが並んだときは、120 BPMに近いほうを優先します。
- キー: 60〜2000 Hzの音の山から12音の強さを求め、Krumhansl-Kesslerのキープロファイルと相関を取ります。曲全体のピッチのずれは補正します。
- 原曲とインストのキーは、12音の強さの並びを半音ずつずらして比べます。キー名の判定が平行調と入れ替わっても、ずれを測れます。
- ％は候補どうしを比べた目安で、正解率ではありません。
- 途中でテンポや調が変わる曲は、1つの値では表せません。範囲を指定して調べてください。
- 開けるファイル形式はブラウザによって違います。1ファイル300MBまでです。
- 履歴は `localStorage` に保存します。音声は保存しません。

設定値は `analysis.js` 先頭の `SETTINGS`、検索先のURLは `song-tools.js` の `SITES` にあります。

## 公開（MWS）

**公開は代表者の承認後に行います。このデモはまだ公開していません。**

SiteGuardはMWS上のNode.jsサイトです（起動ファイル `index.js`、環境変数、SQLiteを使用）。このデモにはサーバー側の処理がないため、同じMWSの「静的サイト」を使います。VOCALINK VOCAL CHECKの最初の版と同じ方法です。

1. このフォルダーの中身を一番上に置いた、専用のリポジトリを用意する。MWSの静的サイトは、`index.html` がリポジトリの一番上にある前提です。
2. MWSで「静的サイト」を作り、そのリポジトリの `main` ブランチを配信元にする。ビルド、起動ファイル、環境変数、データベースは設定しない。
3. サブドメインを割り当てる。SiteGuardは `siteguard.vocalink-team.com`、VOCAL CHECKは `vocal-check.vocalink-team.com` です。このデモのサブドメインは未定です。
4. HTTPSで開き、サンプル2種類の判定と、開発者ツールのネットワーク欄に外部への通信がないことを確認する。
5. 正式に公開するときは、`index.html` の `noindex` を外すか決め、公式サイト、SiteGuard、VOCAL CHECKのサービス切り替えにもリンクを足す。

更新は `main` への反映、取り消しは対象コミットのrevertで行います。

MWSの管理画面の操作、サブフォルダーを配信元にできるか、`.htaccess` を使えるかは、リポジトリの資料では確認できていません。このデモは `.htaccess` を使いません。

このフォルダーを `employee-portal` の `main` に入れると、GitHub Pagesの設定により `portal.vocalink-team.com/vocalink-bpm-check-demo/` で公開される見込みです。承認前にマージしないでください。

## 見た目

- ヘッダー: SiteGuardの `src/views.js`（`layout`、`LOGO`、`SWITCH`）と `public/style.css`（`.top`、`.nav`、`.brand`、`.site-switch`）
- フッターとUI: 公式サイトの `site.css`（`:root`、`.btn`、`.card`、`.kicker`、`.sec-head`、`.footer-grid`）と `index.html`

CSSは読み込まず書き写しているため、元のデザインを変えたときはこちらも直してください。
