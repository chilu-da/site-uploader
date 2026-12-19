'use strict';
const byId = id => document.getElementById(id);
const MiB = 1024 * 1024;
let chosen = null, uploading = false, maxUpload = null, sites = [], loading = false;
const pending = new Map(), removed = new Map();
function newOwner() { return Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2,'0')).join(''); }
let owner;
try {
  owner = localStorage.getItem('site_uploader_owner');
  if (!/^[a-f0-9]{64}$/.test(owner || '')) { owner = newOwner(); localStorage.setItem('site_uploader_owner', owner); }
} catch { owner = newOwner(); }
const headers = () => ({'X-Uploader-Request':'1', 'X-Uploader-Owner':owner});
const fmtSize = n => n < 1024 ? `${n} B` : n < MiB ? `${(n / 1024).toFixed(1)} KB` : `${(n / MiB).toFixed(1)} MB`;
const date = s => new Intl.DateTimeFormat('ja-JP', {month:'numeric',day:'numeric',year:'numeric',hour:'2-digit',minute:'2-digit'}).format(new Date(s));
function error(message='') { byId('error').textContent = message; byId('error').hidden = !message; }
function validate() {
  const input = byId('days'), n = input.valueAsNumber, valid = Number.isInteger(n) && n >= 1 && n <= 100;
  input.setAttribute('aria-invalid', String(!valid));
  byId('days-hint').textContent = valid ? '1〜100日' : '1〜100の整数で入力';
  byId('publish').disabled = !chosen || !valid || uploading || !maxUpload;
  for (const b of document.querySelectorAll('[data-days]')) b.setAttribute('aria-pressed', String(+b.dataset.days === n));
}
function clearFile() { chosen = null; byId('file').value = ''; byId('selected').hidden = true; validate(); }
function choose(f) {
  if (uploading || !f) return;
  clearFile(); error();
  if (!/\.(html?|zip)$/i.test(f.name)) return error('HTMLまたはZIPファイルを選んでください。');
  if (!f.size) return error('ファイルが空です。内容のあるファイルを選んでください。');
  if (maxUpload && f.size > maxUpload) return error(`ファイルは${fmtSize(maxUpload)}以下にしてください。`);
  chosen = f; byId('filename').textContent = f.name; byId('filesize').textContent = fmtSize(f.size);
  byId('selected').hidden = false; validate();
}
byId('file').onchange = e => {choose(e.target.files[0]); e.target.value = '';};
byId('remove').onclick = () => {clearFile(); error(); byId('file').focus();};
byId('days').oninput = validate;
byId('presets').onclick = e => {const b = e.target.closest('[data-days]'); if (b) {byId('days').value = b.dataset.days; validate();}};
const drop = byId('drop'); let depth = 0;
drop.ondragenter = e => {e.preventDefault(); depth++; if (!uploading) drop.classList.add('dragging');};
drop.ondragover = e => {e.preventDefault(); e.dataTransfer.dropEffect = uploading ? 'none' : 'copy';};
drop.ondragleave = () => {if (--depth <= 0) {depth = 0; drop.classList.remove('dragging');}};
drop.ondrop = e => {
  e.preventDefault(); depth = 0; drop.classList.remove('dragging'); if (uploading) return;
  if (e.dataTransfer.files.length !== 1) {clearFile(); error('ファイルは1つずつ選んでください。'); return;}
  choose(e.dataTransfer.files[0]);
};
for (const evt of ['dragover', 'drop']) document.addEventListener(evt, e => e.preventDefault());
async function api(path, options = {}) {
  const r = await fetch(path, {...options, headers:{...headers(), ...options.headers}});
  const data = await r.json(); if (!r.ok) throw Error(data.error || ''); return data;
}
const copyTimers = new WeakMap();
async function copy(url, button) {
  try {
    let copied = false;
    try { await navigator.clipboard.writeText(url); copied = true; } catch {
      const t = document.createElement('textarea'); t.value = url; t.setAttribute('aria-label','コピーするURL');
      document.body.append(t); t.select();
      try { copied = document.execCommand('copy') === true; } finally { t.remove(); button.focus(); }
    }
    if (!copied) throw Error();
    error(); button.textContent = 'コピー済み'; clearTimeout(copyTimers.get(button));
    copyTimers.set(button, setTimeout(() => {button.textContent='コピー';}, 1600));
  } catch {error('コピーできませんでした。公開URLを選択してコピーしてください。');}
}
function listMessage(text) {const p = document.createElement('p'); p.className = 'empty'; p.textContent = text; byId('list').replaceChildren(p);}
function render() {
  const list = byId('list'); list.replaceChildren(); byId('count').textContent = sites.length + '件';
  if (!sites.length) {listMessage('このブラウザで公開したサイトはありません。'); return;}
  for (const s of sites) {
    const row = byId('site-row-template').content.firstElementChild.cloneNode(true);
    row.querySelector('.site-name').textContent = s.name;
    const link = row.querySelector('.site-url'); link.href = s.url; link.textContent = s.url;
    row.querySelector('.site-meta').textContent = `${fmtSize(s.size)} ・ ${date(s.expires)}まで`;
    const c = row.querySelector('.copy-site'), d = row.querySelector('.delete-site');
    c.setAttribute('aria-label', s.name + 'のURLをコピー'); d.setAttribute('aria-label', s.name + 'を削除');
    c.onclick = () => copy(s.url,c); d.onclick = () => confirmRemoval(s,d); list.append(row);
  }
}
let loadNumber = 0;
async function load() {
  const number = ++loadNumber; byId('list').setAttribute('aria-busy','true'); byId('refresh').disabled = true;
  try {
    const data = await api('/api/sites'); if (number !== loadNumber) return;
    maxUpload = data.maxUpload; const now = Date.now();
    for (const [id,until] of removed) if (now>=until) removed.delete(id);
    sites = data.sites.filter(s => !removed.has(s.id));
    for (const s of sites) pending.delete(s.id);
    for (const [id,entry] of pending) { if (now < entry.until) sites.push(entry.site); else pending.delete(id); }
    sites.sort((a,b) => b.created.localeCompare(a.created));
    byId('size-limit').textContent = `HTML / ZIP ・ 最大${Math.round(maxUpload/MiB)} MB`;
    if (chosen && chosen.size > maxUpload) {clearFile(); error(`ファイルは${fmtSize(maxUpload)}以下にしてください。`);}
    render(); validate();
  } catch {
    if (number === loadNumber) {byId('count').textContent = ''; listMessage('公開したサイトを読み込めませんでした。「更新」で読み込み直してください。');}
  } finally {if (number === loadNumber) {byId('list').removeAttribute('aria-busy'); byId('refresh').disabled = false;}}
}
byId('refresh').onclick = load;
async function confirmRemoval(s, opener) {
  const dialog = byId('confirm'); if (dialog.open) return;
  byId('confirm-text').textContent = `「${s.name}」を削除すると、公開URLから開けなくなります。`;
  dialog.returnValue = 'cancel'; dialog.showModal();
  await new Promise(resolve => dialog.addEventListener('close', resolve, {once:true}));
  if (dialog.returnValue !== 'delete') {opener.focus(); return;}
  opener.disabled = true;
  try {
    await api('/api/sites/' + encodeURIComponent(s.id), {method:'DELETE'});
    pending.delete(s.id); removed.set(s.id,Date.now()+120000); sites = sites.filter(site=>site.id!==s.id); render();
    if (byId('result-url').value === s.url) byId('result').hidden = true;
    byId('refresh').focus(); await load();
  } catch {error('削除結果を確認できませんでした。一覧を更新してください。'); opener.disabled = false;}
}
byId('copy-result').onclick = () => copy(byId('result-url').value,byId('copy-result'));
const publish = byId('publish'), publishLayout = [...publish.childNodes].map(n=>n.cloneNode(true));
function setUploading(value) {
  uploading = value; byId('progress').hidden = !value;
  for (const e of [byId('file'),byId('remove'),byId('days'),byId('spa'),...document.querySelectorAll('[data-days]')]) e.disabled = value;
  if (!value) publish.replaceChildren(...publishLayout.map(n => n.cloneNode(true))); validate();
}
publish.onclick = () => {
  if (publish.disabled || !chosen || uploading) return;
  const f = chosen, query = new URLSearchParams({name:f.name, days:byId('days').value, spa:byId('spa').checked?'1':'0'});
  error(); setUploading(true); publish.textContent = 'アップロード中';
  const x = new XMLHttpRequest(); byId('progress').removeAttribute('aria-valuenow'); byId('progress-bar').style.width='0';
  const uncertain = () => {clearFile(); error('公開結果を確認できませんでした。もう一度送る前に、公開したサイトの「更新」で確認してください。');};
  x.open('POST','/api/sites?'+query);
  for(const [k,v] of Object.entries(headers())) x.setRequestHeader(k,v);
  x.upload.onprogress = e => {if(e.lengthComputable){const pct = Math.round(e.loaded/e.total*100); byId('progress-bar').style.width=pct+'%'; byId('progress').setAttribute('aria-valuenow',String(pct));}};
  x.upload.onload = () => {publish.textContent='公開処理中'; byId('progress').removeAttribute('aria-valuenow');};
  x.onload = async () => {
    try {
      const data = JSON.parse(x.responseText);
      if (x.status!==201) {if(x.status>=400&&x.status<500)error(data.error || 'ファイルを公開できませんでした。');else uncertain();return;}
      const s=data.site; if (!s?.id || !s?.url) {uncertain();return;}
      pending.set(s.id,{site:s,until:Date.now()+120000}); sites=[s,...sites.filter(site=>site.id!==s.id)]; render();
      byId('result-url').value=s.url; byId('open-result').href=s.url; byId('result-expiry').textContent=date(s.expires)+'まで';
      byId('result').hidden=false; clearFile(); await load();
    } catch {uncertain();} finally {setUploading(false);}
  };
  x.onerror = x.ontimeout = x.onabort = () => {uncertain(); setUploading(false);}; x.send(f);
};
load();
