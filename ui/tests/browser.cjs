const {chromium}=require(process.env.PLAYWRIGHT_PATH || 'playwright');
const {spawn}=require('node:child_process'), fs=require('node:fs'),os=require('node:os'),path=require('node:path'), assert=require('node:assert/strict');
(async()=>{
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'uploader-ui-fixture-')), admin=process.env.PORT||18487, content=18488, home='http://127.0.0.1:'+admin;
 const srv=spawn('python3',['server.py','--admin-port',''+admin,'--content-port',''+content,'--content-bind','127.0.0.1','--public-base','http://127.0.0.1:'+content,'--data-dir',d],{stdio:'ignore'});
 let browser;
 try {
 for(let i=0;i<80;i++){try{if((await fetch(home)).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
 browser=await chromium.launch({...process.env.CHROME_EXECUTABLE && {executablePath:process.env.CHROME_EXECUTABLE},headless:true});
 const c=await browser.newContext({viewport:{width:1240,height:900},permissions:['clipboard-read','clipboard-write']});
 const page=await c.newPage(); const errors=[]; page.on('pageerror',e=>errors.push(e.message));
 page.setDefaultTimeout(6000);
 const q=s=>page.locator(s), msg=t=>console.log('PASS: '+t);
 await page.goto(home); await page.getByText(/HTML \/ ZIP.*100 MB/).waitFor(); assert.equal(await q('#publish').isDisabled(),true);
 await page.emulateMedia({reducedMotion:'reduce',colorScheme:'light'});
 const buttonStyle=selector=>q(selector).evaluate(el=>{const s=getComputedStyle(el);return [s.color,s.backgroundColor,s.borderTopColor];});
 const primaryStyle=['rgb(31, 32, 33)','rgb(102, 162, 222)','rgb(23, 78, 130)'];
 const luminance=color=>color.match(/\d+/g).slice(0,3).map((v,i)=>{const c=Number(v)/255;return [0.2126,0.7152,0.0722][i]*(c<=0.04045?c/12.92:((c+0.055)/1.055)**2.4);}).reduce((a,b)=>a+b,0);
 const contrast=(a,b)=>{const l=[luminance(a),luminance(b)].sort((x,y)=>y-x);return (l[0]+0.05)/(l[1]+0.05);};
 const verifyPrimary=async(selector,hovered=false)=>{
 const [fg,bg,border]=await buttonStyle(selector);
 assert.deepEqual([fg,bg,border],hovered?[primaryStyle[0],'rgb(139, 185, 230)',primaryStyle[2]]:primaryStyle);
 assert.ok(contrast(fg,bg)>=4.5,'text contrast '+selector);
 assert.ok(contrast(border,'rgb(255, 255, 255)')>=3,'control boundary '+selector);
 };
 // System light/dark changes are immediate, without local-state or UI toggles.
 const bodyColors=()=>page.evaluate(()=>{const s=getComputedStyle(document.body);return [s.color,s.backgroundColor,getComputedStyle(document.documentElement).colorScheme];});
 assert.deepEqual(await bodyColors(),['rgb(31, 32, 33)','rgb(255, 255, 255)','light']);
 await page.emulateMedia({colorScheme:'dark'});
 assert.deepEqual(await bodyColors(),['rgb(255, 255, 255)','rgb(31, 32, 33)','dark']);
 for(const selector of ['#days','.picker','[data-days="7"]']) {
  const [fg,bg]=await buttonStyle(selector);
  assert.ok(contrast(fg,bg)>=4.5,'dark contrast '+selector);
 }
 assert.equal(await page.locator('link[rel="icon"][type="image/svg+xml"]').getAttribute('href'),'/favicon-9a962838b5.svg');
 assert.equal(await page.getByRole('button',{name:/テーマ|外観|モード/}).count(),0);
 await page.emulateMedia({colorScheme:'light'});
 assert.deepEqual(await bodyColors(),['rgb(31, 32, 33)','rgb(255, 255, 255)','light']);
 const title=page.getByRole('heading',{level:1,name:'サイトアップローダー',exact:true});
 assert.equal(await title.count(),1);assert.equal(await title.isVisible(),true);
 const heading=await title.evaluate(el=>{const s=getComputedStyle(el);const r=el.getBoundingClientRect();return {text:el.textContent,parent:el.parentElement.tagName,first:el===el.parentElement.firstElementChild,position:s.position,fontSize:parseFloat(s.fontSize),height:r.height,logo:el.querySelector('img,svg')!==null};});
 assert.deepEqual({text:heading.text,parent:heading.parent,first:heading.first,position:heading.position,logo:heading.logo},{text:'サイトアップローダー',parent:'MAIN',first:true,position:'static',logo:false});
 assert.ok(heading.height>=24&&heading.fontSize>=24);assert.equal(await q('main > header, nav').count(),0);
 for (const scheme of ['dark','light']) {await page.emulateMedia({colorScheme:scheme});const [fg,bg]=await title.evaluate(el=>[getComputedStyle(el).color,getComputedStyle(document.body).backgroundColor]);assert.ok(contrast(fg,bg)>=4.5);}
 msg('single normal-flow visible title, no logo or fixed navigation, readable in both themes');
 msg('automatic dark/light palette, contrast, favicon and no theme switch');
 await verifyPrimary('.picker');await verifyPrimary('[data-days="7"]');
 await q('[data-days="14"]').click();await verifyPrimary('[data-days="14"]',true);
 await page.mouse.move(0,0);await verifyPrimary('[data-days="14"]');
 await q('[data-days="7"]').click();await page.mouse.move(0,0);await verifyPrimary('[data-days="7"]');
 msg('primary actions and selected presets: blue fill, readable dark text, visible boundary, hover contrast');
 assert.equal(await q('[data-slot=button]').count()>8,true); assert.equal(await q('#list').innerText(),'このブラウザで公開したサイトはありません。');msg('empty list, server limit, shadcn controls');
 await q('#file').focus(); const fileChooser=page.waitForEvent('filechooser'); await page.keyboard.press('Enter');
 await (await fileChooser).setFiles({name:'sample.html',mimeType:'text/html',buffer:Buffer.from('<h1>UI fixture</h1>')}); assert.equal(await q('#publish').isEnabled(),true); await verifyPrimary('#publish');
 await q('#file').setInputFiles({name:'x.txt',mimeType:'text/plain',buffer:Buffer.from('x')}); assert.equal(await q('#publish').isDisabled(),true);assert.equal(await q('#selected').isHidden(),true);assert.match(await q('#error').innerText(),/HTML/);msg('keyboard selection; invalid replacement clears old upload');
 await q('#drop').evaluate(el=>{const dt=new DataTransfer();dt.items.add(new File(['<h1>UI fixture</h1>'],'fixture.html',{type:'text/html'}));el.dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:dt}));});
 await q('#days').fill('101');assert.equal(await q('#publish').isDisabled(),true);await q('[data-days="14"]').click();assert.equal(await q('#days').inputValue(),'14');await q('#spa').uncheck();
 const reqPromise=page.waitForRequest(r=>r.method()==='POST');await q('#publish').click(); const req=await reqPromise;assert.match(req.url(),/days=14/);assert.match(req.url(),/spa=0/);
 await q('#result:not([hidden])').waitFor(); const url=await q('#result-url').inputValue();assert.match(url,/127\.0\.0\.1/);
 assert.match(await (await fetch(url)).text(),/UI fixture/); await q('#copy-result').click(); assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),url);
 await page.evaluate(()=>{navigator.clipboard.writeText=async()=>{throw Error('blocked')};document.execCommand=()=>false;});
 await q('.copy-site').click(); await page.getByText(/コピーできませんでした/).waitFor(); assert.equal(await q('.copy-site').innerText(),'コピー');msg('drop, presets, expiry and SPA parameters, real local publish/open/copy');
 await page.reload();await q('.site-name').waitFor();assert.equal(await q('.site-name').innerText(),'fixture.html');
 const c2=await browser.newContext();const p2=await c2.newPage();await p2.goto(home);await p2.getByText('このブラウザで公開したサイトはありません。').waitFor();await c2.close();
 await q('.delete-site').click();await page.keyboard.press('Escape');assert.equal(await q('.site-row').count(),1);
 await q('.delete-site').click();await q('button[value=delete]').click();await page.getByText('このブラウザで公開したサイトはありません。').waitFor();
 const gone=await fetch(url);assert.equal(gone.status,404);assert.match(await gone.text(),/サイトアップローダーに戻る/);msg('persistent owner, browser isolation, cancel and delete, not-found return link');
 await page.route('**/api/sites?**',route=>route.abort('failed'));await q('#file').setInputFiles({name:'network.html',mimeType:'text/html',buffer:Buffer.from('fixture')});await q('#publish').click();await page.getByText(/公開結果を確認できませんでした/).waitFor();assert.equal(await q('#publish').isDisabled(),true);msg('ambiguous request cannot double-submit');
 await page.route('**/api/sites',route=>route.fulfill({status:503,body:'unavailable'}));await q('#refresh').click();await page.getByText(/公開したサイトを読み込めません/).waitFor();msg('list read failure is not an empty result');
 await page.unroute('**/api/sites');await q('#refresh').click();await page.getByText('このブラウザで公開したサイトはありません。').waitFor();
 for(const w of [320,390,820,1280]) {await page.setViewportSize({width:w,height:840}); let ok=await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth);assert.ok(ok,'horizontal scrolling at '+w);assert.equal(await title.isVisible(),true);}
 await page.setViewportSize({width:1200,height:850}); await page.reload(); await page.getByText(/HTML \/ ZIP.*100 MB/).waitFor();await page.screenshot({path:path.join(d,'desktop.png'),fullPage:true});
 assert.deepEqual(errors,[]);msg('320/390/820/1280 px, zero JS errors');
 }finally{if(browser)await browser.close();srv.kill();fs.rmSync(d,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1});
