const selector = '[data-trailer-id]';
const idPattern = /^[A-Za-z0-9_-]{11}$/;
const finePointer = matchMedia('(hover: hover) and (pointer: fine)');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const playerHost = 'https://www.youtube-nocookie.com';
let apiPromise;
let active, player, playerReady, playerMode, surface, dialog, intent, intentCard, idle, failure, stillTimers = [];
let closing = false;
let generation = 0;

function allowedPreview() {
  return /^(?:\/|\/filmes(?:\/.*)?|\/v2\/?(?:filmes)?)$/.test(location.pathname) &&
    !new URLSearchParams(location.search).has('room') && !document.hidden &&
    !document.querySelector('#cinemaRoomView:not(.hidden), #wtRoomStage:not(.hidden), #movieDetailModal:not(.hidden), [data-trailer-suspend="true"]') &&
    ![...document.querySelectorAll('video')].some(video => video.clientWidth && video.clientHeight);
}

function autoAllowed() {
  const connection = navigator.connection;
  return finePointer.matches && !reducedMotion.matches && !connection?.saveData &&
    !['slow-2g','2g','3g'].includes(connection?.effectiveType);
}

function loadAPI() {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (apiPromise) return apiPromise;
  for (const href of [playerHost,'https://i.ytimg.com']) {
    if ([...document.querySelectorAll('link[rel="preconnect"]')].some(link=>link.href===href+'/')) continue;
    const link=document.createElement('link');
    link.rel='preconnect';
    link.href=href;
    document.head.append(link);
  }
  apiPromise=new Promise((resolve,reject)=>{
    const scriptUrl='https://www.youtube.com/iframe_api';
    let script=[...document.scripts].find(item=>item.src===scriptUrl);
    if (!script) {
      script=document.createElement('script');
      script.async=true;
      script.src=scriptUrl;
      document.head.append(script);
    }
    const start=Date.now();
    const timer=setInterval(()=>{
      if (window.YT?.Player) {clearInterval(timer);resolve(window.YT);}
      else if (Date.now()-start>4000) {clearInterval(timer);reject(new Error('iframe_api_timeout'));}
    },30);
  }).catch(error=>{apiPromise=null;throw error;});
  return apiPromise;
}

function decorate(root) {
  const cards = [ ...(root.matches?.(selector)?[root]:[]), ...(root.querySelectorAll?.(selector)||[]) ];
  for(const card of cards){
    if(!idPattern.test(card.dataset.trailerId)||card.dataset.trailerReady)continue;
    card.dataset.trailerReady='1';
    const poster=card.querySelector('.stream-card-poster,.poster-box') || card;
    let slot=card.querySelector('.trailer-slot');
    if(!slot){slot=document.createElement('div');slot.className='trailer-slot';poster.append(slot);}
    const actions=document.createElement('div');
    actions.className='trailer-actions';
    const watch=document.createElement('button');
    watch.type='button';
    watch.textContent='Trailer';
    watch.dataset.trailerWatch='';
    watch.setAttribute('aria-label','Ver trailer de '+(card.dataset.trailerTitle||'filme'));
    actions.append(watch);
    poster.append(actions);
    if (!card.hasAttribute('tabindex')) card.tabIndex=0;
  }
}

function cancelIntent(card) {
  if (card && card!==intentCard) return;
  clearTimeout(intent);
  intent=null;
  intentCard=null;
}

function makeSurface(mode) {
  const container=document.createElement('div');
  container.className='trailer-surface';
  if (mode==='manual') {
    dialog=document.createElement('dialog');
    dialog.className='trailer-dialog';
    dialog.setAttribute('aria-label','Trailer do filme');
    const close=document.createElement('button');
    close.type='button';
    close.textContent='Fechar trailer';
    close.addEventListener('click',()=>stop());
    dialog.append(close,container);
    dialog.addEventListener('cancel',event=>{event.preventDefault();stop();});
    dialog.addEventListener('close',()=>{if(!closing)stop();});
    document.body.append(dialog);
    dialog.showModal();
  } else {
    container.addEventListener('pointerleave',event=>{
      if(active?.mode==='auto' && !active.card.contains(event.relatedTarget))stop();
    });
    const sound=document.createElement('button');
    sound.type='button';
    sound.dataset.trailerSound='';
    sound.textContent='Ativar som';
    sound.setAttribute('aria-pressed','false');
    container.append(sound);
    document.body.append(container);
  }
  return container;
}

function clearFallback(card) {
  for (const timer of stillTimers) clearTimeout(timer);
  stillTimers=[];
  card?.querySelector('.trailer-slot')?.replaceChildren();
}

function destroy() {
  clearTimeout(idle);
  player?.destroy?.();
  player=null;
  playerReady=null;
  playerMode=null;
  surface?.remove();
  surface=null;
}

function stop() {
  cancelIntent();
  const previous=active;
  active=null;
  if(previous)visible.unobserve(previous.card);
  generation++;
  clearTimeout(failure);
  previous?.card.classList.remove('trailer-playing','trailer-fallback','trailer-audible');
  const sound=surface?.querySelector('[data-trailer-sound]');
  sound?.setAttribute('aria-pressed','false');
  if(sound) sound.textContent='Ativar som';
  clearFallback(previous?.card);
  player?.mute?.();
  player?.stopVideo?.();
  surface?.classList.remove('trailer-on');
  if (dialog) {
    closing=true;
    dialog.close();
    dialog.remove();
    dialog=null;
    closing=false;
    destroy();
    previous?.card.querySelector('[data-trailer-watch]')?.focus({preventScroll:true});
  } else if (player) idle=setTimeout(destroy,60_000);
}

function position() {
  if (!active || active.mode==='manual' || !surface) return;
  const box=active.card.querySelector('.trailer-slot')?.getBoundingClientRect();
  if (!box || box.width<1 || box.height<1 || box.bottom<=0 || box.top>=innerHeight) {stop();return;}
  const width=Math.max(200,box.width);
  const height=Math.max(200,box.height);
  const left=box.left-(width-box.width)/2;
  const top=box.top-(height-box.height)/2;
  surface.style.width=width+'px';
  surface.style.height=height+'px';
  surface.style.left=left+'px';
  surface.style.top=top+'px';
  surface.style.clipPath='inset('+[box.top-top,left+width-box.right,top+height-box.bottom,box.left-left]
    .map(value=>Math.max(0,value)+'px').join(' ')+' round 8px)';
}

function report(card) {
  const movieId=card.dataset.trailerMovieId || card.dataset.id;
  if(!movieId)return;
  const endpoint=window.__CINE_ENV__?.useSameOriginProxy===false ? window.__CINE_ENV__.backendOrigin : '';
  void fetch((endpoint||'')+'/api/trailers/report-bad',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({movieId}),keepalive:true}).catch(()=>{});
}

function fallback(card, token) {
  if (active?.token!==token) return;
  if (active.fallback) return;
  const mode=active.mode;
  clearTimeout(failure);
  if (player?.loadVideoById && active.alternatives.length) {
    active.videoId=active.alternatives.shift();
    failure=setTimeout(()=>fallback(card,token),4000);
    player.loadVideoById({videoId:active.videoId,startSeconds:mode==='auto'?Number(card.dataset.start)||5:0,
      ...(mode==='auto'?{endSeconds:Number(card.dataset.end)||35}:{})});
    return;
  }
  player?.mute?.();
  player?.stopVideo?.();
  surface?.classList.remove('trailer-on');
  card.classList.remove('trailer-playing');
  report(card);
  if(mode==='manual'){stop();return;}
  card.classList.add('trailer-fallback');
  active.fallback=true;
  const slot=card.querySelector('.trailer-slot');
  if(!slot)return;
  const images=[1,2,3].map(index=>{
    const image=document.createElement('img');
    image.alt='';
    image.src='https://i.ytimg.com/vi/'+card.dataset.trailerId+'/'+index+'.jpg';
    slot.append(image);
    return image;
  });
  images[0].classList.add('trailer-still-active');
  for(let index=1;index<images.length;index++) stillTimers.push(setTimeout(()=>{
    if(active?.token!==token)return;
    images[index-1].classList.remove('trailer-still-active');
    images[index].classList.add('trailer-still-active');
  },index*1300));
}

async function start(card,mode) {
  if(!allowedPreview() || (mode==='auto' && !autoAllowed()) || !idPattern.test(card.dataset.trailerId))return;
  if(active?.card===card && active.mode===mode)return;
  stop();
  clearTimeout(idle);
  if(playerMode!==mode)destroy();
  const token=++generation;
  active={card,mode,token, videoId:card.dataset.trailerId,
    alternatives:(card.dataset.trailerAlternatives || '').split(',').filter(id=>idPattern.test(id)).slice(0,2)};
  visible.observe(card);
  const startSeconds=Math.max(0,Number(card.dataset.start)||5);
  const endSeconds=Math.min(240,Math.max(startSeconds+1,Number(card.dataset.end)||35));
  try {
    const YT=await loadAPI();
    if(active?.token!==token || !allowedPreview())return;
    if(!player){
      surface=makeSurface(mode);
      playerMode=mode;
      const iframe=document.createElement('iframe');
      const embed=new URL(playerHost+'/embed/'+card.dataset.trailerId);
      embed.search=new URLSearchParams({enablejsapi:'1',origin:location.origin,autoplay:'0',
        mute:mode==='auto'?'1':'0',controls:mode==='manual'?'1':'0',playsinline:'1',
        rel:'0',iv_load_policy:'3',disablekb:mode==='auto'?'1':'0',fs:mode==='auto'?'0':'1',
        start:String(startSeconds),end:String(endSeconds)});
      iframe.src=embed.href;
      iframe.title='Trailer no YouTube';
      iframe.allow='autoplay; encrypted-media; picture-in-picture; fullscreen';
      iframe.allowFullscreen=mode==='manual';
      iframe.referrerPolicy='strict-origin-when-cross-origin';
      iframe.tabIndex=mode==='auto'?-1:0;
      surface.append(iframe);
      playerReady=new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(new Error('player_ready_timeout')),3900);
        player=new YT.Player(iframe,{events:{
          onReady:()=>{clearTimeout(timer);resolve();},
          onError:event=>{if(active && [2,5,100,101,150,153].includes(event.data))fallback(active.card,active.token);},
          onStateChange:event=>{
            if(!active || active.fallback)return;
            if(event.data===1){
              if(player?.getVideoData?.()?.video_id && player.getVideoData().video_id!==active.videoId)return;
              clearTimeout(failure);
              active.card.classList.add('trailer-playing');
              surface?.classList.add('trailer-on');
            }
            if(event.data===0)stop();
          }
        }});
      });
    }
    position();
    await playerReady;
    if(active?.token!==token || active.fallback)return;
    if(mode==='auto')player.mute();else player.unMute();
    player.loadVideoById({videoId:card.dataset.trailerId,startSeconds:mode==='auto'?startSeconds:0,
      ...(mode==='auto'?{endSeconds}:{})});
    try { if(mode==='auto' && localStorage.getItem('cp_trailer_sound')==='1') {
      surface?.querySelector('[data-trailer-sound]')?.setAttribute('title','Você pode ativar o som novamente');
    } } catch { /* storage optional */ }
    clearTimeout(failure);
    if(mode==='auto')failure=setTimeout(()=>fallback(card,token),4000);
  } catch {
    if(active?.token===token){destroy();fallback(card,token);}
  }
}

const visible=new IntersectionObserver(entries=>{
  if(active?.mode==='auto' && entries.some(entry=>entry.target===active.card&&!entry.isIntersecting))stop();
});

function schedule(card,delay) {
  if(intentCard===card || !autoAllowed() || !allowedPreview())return;
  cancelIntent();
  intentCard=card;
  intent=setTimeout(()=>{cancelIntent();if(card.isConnected)void start(card,'auto');},delay);
}

document.addEventListener('pointerover',event=>{
  const card=event.target.closest?.(selector);
  if(card && event.pointerType==='mouse' && !card.contains(event.relatedTarget))schedule(card,600);
});
document.addEventListener('pointerout',event=>{
  const card=event.target.closest?.(selector);
  if(card && !card.contains(event.relatedTarget)) {
    cancelIntent(card);
    if(active?.card===card && active.mode==='auto' && !surface?.contains(event.relatedTarget))stop();
  }
});
document.addEventListener('focusin',event=>{
  const card=event.target.closest?.(selector);
  if(card && event.target.matches(':focus-visible'))schedule(card,800);
});
document.addEventListener('focusout',event=>{
  const card=event.target.closest?.(selector);
  if(card && !card.contains(event.relatedTarget)){
    cancelIntent(card);
    if(active?.mode==='auto'&&active.card===card)stop();
  }
});
document.addEventListener('click',event=>{
  const target=event.target.closest?.('[data-trailer-watch],[data-trailer-sound]');
  if(!target)return;
  const card=target.closest(selector) || (target.hasAttribute('data-trailer-sound') ? active?.card : null);
  if(!card)return;
  event.preventDefault();
  event.stopPropagation();
  if(target.hasAttribute('data-trailer-watch'))void start(card,'manual');
  else if(active?.card===card && player?.isMuted){
    const muted=player.isMuted();
    if(muted)player.unMute();else player.mute();
    target.textContent=muted?'Silenciar':'Ativar som';
    target.setAttribute('aria-pressed',String(muted));
    try {localStorage.setItem('cp_trailer_sound',muted?'1':'0');}catch{ /* storage optional */ }
  }
},true);
document.addEventListener('keydown',event=>{if(event.key==='Escape' && active?.mode==='auto')stop();});
document.addEventListener('visibilitychange',()=>{if(document.hidden)stop();});
window.addEventListener('popstate',stop);
window.addEventListener('pagehide',stop);
window.addEventListener('resize',position);
window.addEventListener('scroll',position,{passive:true,capture:true});
document.addEventListener('play',event=>{if(event.target instanceof HTMLVideoElement)stop();},true);
finePointer.addEventListener('change',()=>{if(!autoAllowed()&&active?.mode==='auto')stop();});
reducedMotion.addEventListener('change',()=>{if(!autoAllowed()&&active?.mode==='auto')stop();});
new MutationObserver(records=>{
  for(const record of records)for(const node of record.addedNodes)if(node.nodeType===1)decorate(node);
  if(active && (!active.card.isConnected || !allowedPreview()))stop();
}).observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['class','hidden','data-trailer-suspend']});
const stylesheet=document.createElement('link');
stylesheet.rel='stylesheet';
stylesheet.href='/ui/trailer-preview.css';
document.head.append(stylesheet);
decorate(document);
