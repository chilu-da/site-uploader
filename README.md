# サイトアップローダー

HTMLや静的サイトのZIPをアップロードして、期限付きのURLで公開するツールです。公開期間は1〜100日。リンクのコピー、一覧、手動削除に対応しています。

## Macで起動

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

管理用Workerと公開用Workerの2つを作り、共有KVで保存します。KVキーの有効期限と各リクエストでの期限確認を併用します。管理画面には管理キーが必要で、公開URLには不要です。無料枠など契約プランの制限を確認して運用してください。KVの反映には遅延があるため、場所によって公開直後・手動削除直後の反映に時間がかかる場合があります。

Wranglerが利用できるログイン済み環境で実行してください。

```sh
npx wrangler kv namespace create site-uploader-sites
# 返されたnamespace IDと公開用Workerの予定URLを指定
python3 cloudflare/configure.py <namespace-id> https://site-uploader-content.<workers-subdomain>.workers.dev
npx wrangler deploy --config cloudflare/wrangler.content.json
npx wrangler deploy --config cloudflare/wrangler.admin.json
npx wrangler secret put ADMIN_TOKEN --config cloudflare/wrangler.admin.json
```

管理キーには十分に長いランダムな文字列を指定してください（`python3 -c 'import secrets; print(secrets.token_urlsafe(40))'`）。発行された管理用URLを開き、管理キーを入力します。アップロードしたサイトの閲覧者に管理キーを配布する必要はありません。

サイトごとに独立したオリジンを使う場合、配信専用の独自ドメインでワイルドカードDNS・Workerルートを設定し、`configure.py` に `--site-url-template 'https://{id}.sites.example.com'` を追加してください。管理用と配信用のオリジンを同一にしないでください。

## テスト

```sh
python3 -m unittest -v test_uploader.py
node --test cloudflare/worker.test.mjs
```

### デプロイ済み環境のビルド設定

`wrangler.jsonc` が管理用Worker、`cloudflare/content/wrangler.jsonc` が公開配信用Workerの設定です。管理用Workerにはランダムな管理キーのSHA-256ハッシュのみを保存しています。実際のキーはリポジトリには含めません。他のアカウントに複製するときはKV ID・配信用URL・管理キーのハッシュを差し替えてください。
