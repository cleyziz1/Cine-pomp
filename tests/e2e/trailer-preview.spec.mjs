import {test,expect} from '@playwright/test';

const base=process.env.TRAILER_E2E_URL || 'http://127.0.0.1:3390';
const trailerHosts=/(?:youtube(?:-nocookie)?\.com|ytimg\.com)/i;
const mockApi="window.trailerTest={created:0,state:-1,muted:true};window.YT={Player:class{constructor(frame,{events}){this.frame=frame;this.events=events;window.trailerTest.created++;setTimeout(()=>events.onReady({target:this}),15)}loadVideoById({videoId}){this.videoId=videoId;if(window.trailerForceError){this.events.onError({data:150});return}window.trailerTest.state=1;this.events.onStateChange({data:1})}getVideoData(){return {video_id:this.videoId}}getPlayerState(){return window.trailerTest.state}mute(){window.trailerTest.muted=true}unMute(){window.trailerTest.muted=false}isMuted(){return window.trailerTest.muted}stopVideo(){window.trailerTest.state=0}destroy(){this.frame.remove()}}};";

test.use({baseURL:base,channel:'chrome',viewport:{width:1360,height:900}});
async function stubYouTube(page){
  await page.route('https://www.youtube.com/iframe_api',route=>route.fulfill({contentType:'application/javascript',body:mockApi}));
  await page.route('https://www.youtube-nocookie.com/**',route=>route.fulfill({
    contentType:'text/html',body:'<!doctype html><title>Fixture do player</title>'
  }));
  await page.route('https://i.ytimg.com/**',route=>route.fulfill({
    contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lWQAAAAASUVORK5CYII=','base64')
  }));
}
const first = page=>page.locator('.stream-card[data-trailer-id]:visible').first();
async function catalogue(page){
  await page.goto('/filmes',{waitUntil:'domcontentloaded'});
  await expect(first(page)).toBeVisible();
}

test('no YouTube before intent; keeps one muted iframe and stops after leaving',async({page})=>{
  const calls=[];
  const errors=[];
  page.on('request',request=>{if(trailerHosts.test(new URL(request.url()).hostname))calls.push(request.url());});
  page.on('console',message=>{if(/content security policy/i.test(message.text()))errors.push(message.text());});
  await stubYouTube(page);
  await catalogue(page);
  expect(calls).toEqual([]);
  await first(page).hover();
  await expect(first(page)).toHaveClass(/trailer-playing/);
  await expect(page.locator('iframe[src*="youtube-nocookie.com"]')).toHaveCount(1);
  expect(await page.evaluate(()=>window.trailerTest)).toMatchObject({state:1,muted:true,created:1});
  await page.mouse.move(3,3);
  await expect(first(page)).not.toHaveClass(/trailer-playing/);
  expect(await page.evaluate(()=>window.trailerTest.state)).toBe(0);
  await page.keyboard.press('Tab');
  await first(page).focus();
  await expect(first(page)).toHaveClass(/trailer-playing/);
  await page.keyboard.press('Escape');
  await expect(first(page)).not.toHaveClass(/trailer-playing/);
  const second=page.locator('.stream-card[data-trailer-id]:visible').nth(1);
  await second.hover();
  await page.mouse.move(5,5);
  await first(page).hover();
  await expect(first(page)).toHaveClass(/trailer-playing/);
  expect(await page.evaluate(()=>window.trailerTest.created)).toBe(1);
  await expect(page.locator('iframe[src*="youtube-nocookie.com"]')).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('save data and touch prevent autoplay; click opens controls',async({page,browser})=>{
  await page.addInitScript(()=>Object.defineProperty(navigator,'connection',{value:{saveData:true,effectiveType:'4g'}}));
  await stubYouTube(page);
  await catalogue(page);
  await first(page).hover();
  await page.waitForTimeout(780);
  await expect(page.locator('iframe[src*="youtube-nocookie.com"]')).toHaveCount(0);
  const mobile=await browser.newContext({hasTouch:true,isMobile:true,viewport:{width:390,height:800},baseURL:base});
  try{
    const handset=await mobile.newPage();
    await stubYouTube(handset);
    await catalogue(handset);
    await expect(handset.locator('iframe[src*="youtube-nocookie.com"]')).toHaveCount(0);
    await first(handset).getByRole('button',{name:/Ver trailer/}).tap();
    await expect(handset.getByRole('dialog')).toBeVisible();
    await expect(handset.getByRole('dialog').locator('iframe')).toHaveAttribute('src',/controls=1/);
  }finally{await mobile.close();}
});

test('error 150 shows trailer stills and reports the catalogue ID',async({page})=>{
  await page.addInitScript(()=>{window.trailerForceError=true;});
  await stubYouTube(page);
  await page.route('**/api/trailers/report-bad',route=>route.fulfill({status:202,json:{ok:true}}));
  await catalogue(page);
  const reported=page.waitForRequest(request=>request.method()==='POST' && request.url().endsWith('/api/trailers/report-bad'));
  await first(page).hover();
  await expect(first(page).locator('.trailer-slot img')).toHaveCount(3);
  expect((await reported).postDataJSON().movieId).toBeTruthy();
  await expect(first(page)).not.toHaveClass(/trailer-playing/);
});
