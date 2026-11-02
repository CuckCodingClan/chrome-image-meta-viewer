// Live opt-in verification: node tests/willhaben-live.cjs [listing URL]
// Selectors below were observed in live DOM, not inferred from a fixture.
const {createRequire}=require('node:module');
const {chromium}=createRequire(process.env.PLAYWRIGHT_PACKAGE || '/home/hermes/tools/pw/package.json')('playwright');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const url=process.argv[2] || 'https://www.willhaben.at/iad/kaufen-und-verkaufen/d/sony-65-zoll-rgb-led-tv-i-originalverpackt-i-versiegelt-i-modell-k65xr75m2-i-rechnung-von-sony-vorhanden-2499-i-garantie-bis-28-07-2028-1673872360';
(async()=>{
 const browser=await chromium.launch({headless:true,channel:'chromium'});
 const evidence={url,checkedAt:new Date().toISOString(),mode:'Live Chromium; current scanner injected directly, not extension overlay'};
 try {
  const page=await browser.newPage();
  const response=await page.goto(url,{waitUntil:'domcontentloaded',timeout:60000});
  evidence.httpStatus=response.status();
  await page.locator('img[data-testid="image-0"]').waitFor({timeout:30000});
  await page.waitForTimeout(5000);
  evidence.title=await page.title();
  const scannerPath=path.resolve(__dirname,'../modules/scanner.js');
  const scanner=fs.readFileSync(scannerPath,'utf8');
  evidence.scannerSha256=crypto.createHash('sha256').update(scanner).digest('hex');
  await page.addScriptTag({content:scanner});
  const snapshot=()=>page.evaluate(()=>{
   const images=Array.from(document.querySelectorAll('img[data-testid]')).filter(e=>/^image-\d+$/.test(e.dataset.testid)).map(e=>({testId:e.dataset.testid,alt:e.alt,src:e.getAttribute('src'),lazy:e.getAttribute('data-flickity-lazyload'),currentSrc:e.currentSrc,complete:e.complete,naturalWidth:e.naturalWidth,outerHTML:e.outerHTML}));
   const thumbnails=Array.from(document.querySelectorAll('img[data-testid]')).filter(e=>/^thumbnail-\d+$/.test(e.dataset.testid)).map(e=>e.outerHTML);
   const data=JSON.parse(document.querySelector('#__NEXT_DATA__').textContent);
   return {images,thumbnails,advertImageList:data.props.pageProps.advertDetails.advertImageList,scan:ImageMetaScanner.collectImages()};
  });
  evidence.before=await snapshot();
  evidence.expectedUrls=evidence.before.images.map(e=>e.src || e.lazy);
  assert.ok(evidence.expectedUrls.length>1,'Must be a multi-image listing');
  const missing=s=>evidence.expectedUrls.filter(u=>!s.scan.some(i=>i.src===u));
  evidence.before.missing=missing(evidence.before);
  // Retain failures but continue navigation to distinguish discovery from loading.
  evidence.before.allFullSizeFound=evidence.before.missing.length===0;
  // The live site exposes two Next buttons: main image carousel and thumbnails.
  // Inspect their actual visibility and use the first visible main-carousel control.
  evidence.nextButtons=await page.getByRole('button',{name:'Next',exact:true}).evaluateAll(es=>es.map(e=>e.outerHTML));
  for(let i=0;i<evidence.expectedUrls.length;i++){
   await page.getByRole('button',{name:'Next',exact:true}).first().click();
   await page.waitForTimeout(700);
  }
  evidence.after=await snapshot();
  evidence.after.missing=missing(evidence.after);
  assert.deepEqual(evidence.after.missing,[]);
  assert.ok(evidence.after.images.every(i=>i.naturalWidth>0),'All full-size carousel images must load after navigation');
  evidence.summary={carouselImages:evidence.expectedUrls.length,thumbnailImages:evidence.before.thumbnails.length,initialLazyOnlyImages:evidence.before.images.filter(i=>i.lazy&&!i.src).length,discoveredFullSizeBefore:evidence.expectedUrls.length-evidence.before.missing.length,discoveredFullSizeAfter:evidence.expectedUrls.length-evidence.after.missing.length,scanTotalBefore:evidence.before.scan.length,scanTotalAfter:evidence.after.scan.length,loadedFullSizeAfter:evidence.after.images.filter(i=>i.naturalWidth>0).length};
  evidence.pass=evidence.before.allFullSizeFound;
  if(!evidence.pass){evidence.error='Initial scan omitted full-size carousel URL(s); see before.missing';process.exitCode=1;}
 } catch(e){evidence.pass=false;evidence.error=e.stack;process.exitCode=1;}
 finally {await browser.close();const file=path.join(__dirname,'willhaben-live.json');fs.writeFileSync(file,JSON.stringify(evidence,null,2)+'\n');console.log(JSON.stringify({url,...evidence.summary,pass:evidence.pass,error:evidence.error,evidence:file},null,2));}
})();
