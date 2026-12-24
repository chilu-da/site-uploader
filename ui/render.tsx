import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { writeFileSync } from "node:fs";
import { Button } from "./components/button";
import { Input } from "./components/input";
import { Card } from "./components/card";

import {ArrowRight,File,ArrowClockwise,FileText,CaretDown,Check,ArrowSquareOut,UploadSimple} from "@phosphor-icons/react/ssr";
const icons = {arrow: ArrowRight, file: File, reload: ArrowClockwise, help: FileText, chevron: CaretDown, check: Check, external: ArrowSquareOut};
function Icon({name}:{name:keyof typeof icons}) {
  const Glyph = icons[name];
  return <Glyph size={18} weight="regular" aria-hidden="true"/>;
}
function Page(){return <html lang="ja"><head><meta charSet="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/><meta name="theme-color" content="#ffffff"/><title>サイトアップローダー</title><link rel="icon" type="image/svg+xml" href="/favicon.svg"/><link rel="stylesheet" href="/style.css"/><script src="/app.js" defer/></head><body>
<main className="uploader-shell">
<header className="app-head"><img src="/brand.svg" width="48" height="48" alt=""/><h1>サイトアップローダー</h1></header>
<section aria-label="アップロード"><Card className="gap-0 overflow-hidden py-0 rounded-2xl shadow-none"><div className="upload-layout">
<div id="drop" className="dropzone"><UploadSimple className="drop-icon" size={36} weight="regular" aria-hidden="true"/><strong className="mt-3 text-lg font-semibold">ファイルをドロップ</strong><span id="size-limit" className="mt-1 text-sm text-muted-foreground">HTML / ZIP</span><Button asChild variant="outline" className="picker mt-5 bg-white"><label htmlFor="file">ファイルを選ぶ</label></Button><input className="sr-only" id="file" type="file" accept=".html,.htm,.zip" aria-label="公開するファイルを選ぶ"/></div>
<div className="flex min-w-0 flex-col justify-center gap-6"><div><label htmlFor="days" className="block font-semibold">公開期間</label><div className="mt-3 flex flex-wrap items-center gap-2"><Input id="days" type="number" defaultValue="7" min="1" max="100" inputMode="numeric" className="h-10 w-24 bg-white text-base tabular-nums" aria-describedby="days-hint"/><span>日</span><small id="days-hint" className="text-muted-foreground">1〜100日</small></div>
<div id="presets" className="presets" role="group" aria-label="公開期間の候補">{[1,7,14,30,60,100].map(n=><Button key={n} type="button" data-days={n} aria-pressed={n===7} variant="outline" size="sm">{n}日</Button>)}</div></div>
<div className="border-t pt-5"><label className="flex cursor-pointer items-center gap-2.5 font-medium" htmlFor="spa"><input id="spa" type="checkbox" defaultChecked aria-describedby="spa-hint" className="size-4 accent-primary"/><span>SPAルーティング</span></label><p id="spa-hint" className="mt-1 pl-[1.65rem] text-sm text-muted-foreground">ページが見つからないときはトップページを表示</p></div></div></div>
<div id="selected" className="selected-file" hidden><Icon name="file"/><div className="min-w-0 flex-1"><strong id="filename" className="block wrap-anywhere"/><span id="filesize" className="text-sm text-muted-foreground"/></div><Button id="remove" type="button" variant="ghost" size="sm">選択解除</Button></div>
<div className="px-5 sm:px-7"><p id="error" className="feedback-error" role="alert" hidden/><div id="progress" className="mb-4 h-1.5 overflow-hidden rounded-full bg-secondary" aria-label="ファイルの送信" role="progressbar" hidden><div id="progress-bar" className="h-full bg-primary"/></div></div>
<div className="action-bar"><p className="text-sm text-muted-foreground">公開期間が終わると、URLから開けなくなります。</p><Button id="publish" type="button" size="lg" className="publish" disabled>公開する<Icon name="arrow"/></Button></div></Card></section>
<section id="result" hidden className="result mt-4" aria-live="polite"><div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1"><Icon name="check"/><h2 className="font-semibold">公開しました</h2><span id="result-expiry" className="text-sm text-muted-foreground"/></div><div className="result-link"><Input id="result-url" readOnly aria-label="公開URL" className="bg-white"/><Button id="copy-result" type="button" variant="outline">コピー</Button><Button asChild variant="outline"><a id="open-result" target="_blank" rel="noopener noreferrer">サイトを開く<Icon name="external"/></a></Button></div></section>
<section className="sites-wrap" aria-labelledby="sites-title"><div className="mb-3 flex flex-wrap items-center gap-2"><h2 id="sites-title" className="text-xl font-semibold tracking-tight">公開したサイト</h2><span id="count" className="count"/><Button id="refresh" type="button" variant="ghost" size="sm" className="ml-auto"><Icon name="reload"/>更新</Button></div><Card className="gap-0 rounded-xl py-0 shadow-none"><div id="list" aria-live="polite"><p className="empty">サイト一覧を読み込み中</p></div></Card></section>
<details className="support"><summary><Icon name="help"/>対応ファイルと公開方法<span className="ml-auto"><Icon name="chevron"/></span></summary><div className="space-y-2 pb-4 text-sm leading-relaxed text-muted-foreground"><p>HTMLは1ファイルのまま、画像やCSSを一緒に使うときはZIPにまとめて選びます。</p><p>ReactやVueなどで作ったサイトは、静的ビルド後の dist や out フォルダをZIPにします。</p></div></details>
</main><dialog id="confirm" aria-labelledby="confirm-title" aria-describedby="confirm-text"><form method="dialog"><h2 id="confirm-title" className="text-lg font-semibold">サイトを削除</h2><p id="confirm-text" className="mt-2 wrap-anywhere text-sm leading-relaxed text-muted-foreground"/><div className="mt-6 flex flex-wrap justify-end gap-2"><Button variant="outline" value="cancel" autoFocus>キャンセル</Button><Button variant="destructive" value="delete">削除する</Button></div></form></dialog>
<template id="site-row-template"><article className="site-row"><div className="min-w-0"><strong className="site-name"/><a className="site-url" target="_blank" rel="noopener noreferrer"/><div className="site-meta"/></div><div className="row-actions"><Button className="copy-site" type="button" variant="outline" size="sm">コピー</Button><Button className="delete-site" type="button" variant="ghost" size="sm">削除</Button></div></article></template>
</body></html>}
writeFileSync(new URL("../web/index.html",import.meta.url),"<!doctype html>\n"+renderToStaticMarkup(<Page/>).replace(/></g,">\n<")+"\n");
