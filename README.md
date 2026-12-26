# サイトアップローダー

このwebアプリを共有したいけどGithub PagesやCloudflare Pagesにデプロイするのがめんどくさい...といったときに使える簡易的なwebアプリアップローダーです。
公開期間は1〜100日。リンクのコピー、一覧、手動削除に対応しています。

リンク: https://site-uploader.chilu.workers.dev/

## ローカル

Python 3.10以上で、プロジェクトのフォルダをターミナルで開いて実行します。

```sh
python3 server.py
```

または `起動.command` を開きます。管理画面は http://localhost:8080/ です。配信サーバーは8081番ポートで動き、発行したリンクは同じネットワーク内の端末から開けます。Macの起動中のみ公開できます。管理画面はlocalhostに限定しています。

インターネットからアクセス可能な公開配信サーバーを運用する場合は、下記Cloudflare構成を使用してください。別途、公開配信口だけをリバースプロキシ等で公開する場合は `SITE_PUBLIC_BASE_URL=https://...` を指定できます。管理ポート8080は公開しないでください。

## 対応形式

- HTML / HTM（単体）
- HTML、CSS、JavaScript、画像、フォント、WebAssemblyなどをまとめたZIP
- React / Vue / Svelte / Angular / Solid / Preact / Astro / Nuxt / Next.js / SvelteKit / Gatsbyなどの**静的ビルド出力**
- Hugo、Jekyll、Eleventyなどの生成済みサイト
- Pyodide、PyScriptなど、ブラウザ上で実行できる静的Pythonサイト

`dist`、`build`、`out` などの公開用フォルダをZIP化すると、トップページを自動判定します。ソースだけのプロジェクトは、先にビルドしてください。Next.js / Nuxt / SvelteKitなどは静的出力が必要です。SPAのルーティング用フォールバックはアップロード時に選択可能です。パス配信では相対パスの使用を推奨します。ルート絶対パスのアセットはRefererからサイトを判定してリダイレクトしますが、すべてのルーティング方式との互換性は保証できません。完全なroot配信にはサイトごとにサブドメインを割り当てます。

サーバー側のNode.js / Python / PHP / Ruby等の実行、データベース付きSSR、Tkinter / QtなどのデスクトップGUIは対象外です。アップロードしたプログラムをサーバー上で実行することはしません。

ローカル版: 最大100 MiB、展開後350 MiB、最大12,000ファイル、全体2 GiB。Cloudflare版: 最大20 MiB、展開後40 MiB、公開用ファイル200個、公開中100件。Cloudflareのプランごとの使用量制限も適用されます。プレビューは公開サイト同士で同じオリジンを利用するため、第三者が作成した信用できないファイルを同じ配信ドメインで公開しないでください。管理画面とは別のオリジンです。

## Cloudflare Workersにデプロイ

管理用Workerと公開用Workerの2つを作り、共有KVで保存します。KVキーの有効期限と各リクエストでの期限確認を併用します。アップロードにログインや管理キーは不要です。公開したサイトの一覧と削除操作は、アップロード時のブラウザに保存した識別子で利用者ごとに分離します。ブラウザのサイトデータを消すと、そのブラウザからの手動削除はできなくなりますが、自動期限切れは有効です。無料枠など契約プランの制限を確認して運用してください。KVの反映には遅延があるため、場所によって公開直後・手動削除直後の反映に時間がかかる場合があります。

Wranglerが利用できるログイン済み環境で実行してください。

```sh
npx wrangler kv namespace create site-uploader-sites
# 返されたnamespace IDと公開用Workerの予定URLを指定
python3 cloudflare/configure.py <namespace-id> https://site-uploader-content.<workers-subdomain>.workers.dev
npx wrangler deploy --config cloudflare/wrangler.content.json
npx wrangler deploy --config cloudflare/wrangler.admin.json
```

発行されたアップロード用URLを開いて利用できます。

### chilu.dev へ移行

新しいアカウントで作成済みの共有KV IDを指定して、管理用と公開用のWorkerを別オリジンにデプロイします。旧アカウントのWorkerやKVは削除・上書きしません。旧URLは元のKVを参照するため、既存のアップロードを公開期限まで維持できます。

```sh
python3 cloudflare/configure.py <new-account-kv-id> https://site-uploader-content.chilu.dev --admin-domain site-uploader.chilu.dev --content-domain site-uploader-content.chilu.dev
npx wrangler deploy --config cloudflare/wrangler.content.json
npx wrangler deploy --config cloudflare/wrangler.admin.json
```

管理画面の外観はOSの配色設定に追従します。ライト設定以外はダークを使用し、アプリ内の切替操作はありません。

サイトごとに独立したオリジンを使う場合、配信専用の独自ドメインでワイルドカードDNS・Workerルートを設定し、`configure.py` に `--site-url-template 'https://{id}.sites.example.com'` を追加してください。管理用と配信用のオリジンを同一にしないでください。

## テスト

```sh
python3 -m unittest -v test_uploader.py
node --test cloudflare/worker.test.mjs
```

### デプロイ済み環境のビルド設定

`wrangler.jsonc` が管理用Worker、`cloudflare/content/wrangler.jsonc` が公開配信用Workerの設定です。他のアカウントに複製するときはKV IDと配信用URLを差し替えてください。

### 画面の編集

画面は shadcn/ui（New York）の Button・Input・Card を使い、ビルド時に静的HTMLを生成します。スタイルは Tailwind CSS v4 です。ブラウザでは外部CDNやReactランタイムを読み込みません。

```sh
cd ui
npm ci
npm run build
```

画面構成は `ui/render.tsx`、色とレイアウトは `ui/theme.css`、ブラウザの操作は `web/app.js` で編集します。生成した `web/index.html` と `web/style.css` もコミットすると、Python版とCloudflare版で同じ画面を配信できます。
