/* Standalone Google photo viewer. No basemap, persistent cache or stored photo names. */
(function(){
  'use strict';
  function mount(root,options={}) {
  const $=id=>root.querySelector('#'+id), params=new URLSearchParams(location.search), id=(options.id||params.get('venue')||'').toLowerCase();
  const image=$('slPhotoImage'),empty=$('slPhotoEmpty'),credits=$('slPhotoCredits'),status=$('slPhotoStatus'),previous=$('slPhotoPrevious'),next=$('slPhotoNext'),retry=$('slPhotoRetry'),figure=root.querySelector('figure');
  let index=0,requestedIndex=0,total=0,generation=0,controller,imageTimer;
  const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  function googleUrl(value){try{if(typeof value!=='string'||!value||value.length>2048||/[\s\x00-\x1f\x7f\\]/.test(value))return null;const u=new URL(value);if(u.protocol!=='https:'||u.username||u.password||u.port)return null;if(u.hostname==='www.google.com'&&/^\/maps(?:\/|$)/.test(u.pathname))return u.href;if(u.hostname==='maps.google.com'&&(u.pathname==='/'&&/^\d+$/.test(u.searchParams.get('cid')||'')||/^\/maps(?:\/|$)/.test(u.pathname)))return u.href;if(u.hostname==='maps.app.goo.gl'&&/^\/[A-Za-z0-9_-]+\/?$/.test(u.pathname))return u.href;return null;}catch(_){return null;}}
  function photoUrl(value){try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.searchParams.has('key')&&(u.hostname==='googleusercontent.com'||u.hostname.endsWith('.googleusercontent.com'))?u.href:null;}catch(_){return null;}}
  function link(label,url){const a=document.createElement('a');a.textContent=label;a.href=url;a.target='_blank';a.rel='noopener noreferrer';return a;}
  function drawControls(busy){previous.disabled=busy||index<=0;next.disabled=busy||index>=total-1;$('slPhotoPosition').textContent=total?'Photo '+(index+1)+' of '+total:'';figure.setAttribute('aria-busy',String(busy));}
  function clearPhoto(){clearTimeout(imageTimer);image.onload=null;image.onerror=null;image.removeAttribute('src');image.hidden=true;credits.replaceChildren();credits.hidden=true;}
  function fail(message){clearPhoto();empty.hidden=false;empty.textContent='Photo unavailable';status.textContent=message;retry.hidden=false;drawControls(false);}
  function validate(data,wanted){
    if(!data||data.venue_id!==id||data.source!=='google_maps'||data.status!=='available'||data.index!==wanted||!Number.isSafeInteger(data.total)||data.total<1||data.total>10||wanted>=data.total||typeof data.name!=='string'||!data.name.trim()||!data.photo||!photoUrl(data.photo.url)||!googleUrl(data.photo.source_url)||!Array.isArray(data.photo.authors)||!Array.isArray(data.attributions))throw Error('The photo response could not be confirmed. Please retry.');
    for(const a of data.photo.authors)if(!a||typeof a.name!=='string'||!a.name.trim()||!googleUrl(a.url)||a.avatar_url&&!photoUrl(a.avatar_url))throw Error('The photo credits could not be confirmed. Please retry.');
    for(const a of data.attributions){if(!a||typeof a.name!=='string'||!a.name.trim())throw Error('Photo attribution unavailable.');const u=new URL(a.url);if(u.protocol!=='https:'||u.username||u.password||u.port)throw Error('Photo attribution unavailable.');}
  }
  function renderCredits(data){
    credits.replaceChildren();const brand=document.createElement('span');brand.className='sl-gallery-google';brand.setAttribute('translate','no');brand.textContent='Google Maps';const source=document.createElement('div');source.className='sl-gallery-credit-line';source.append(brand,document.createTextNode(' · '),link('View original photo',data.photo.source_url));credits.append(source);
    data.photo.authors.forEach(a=>{const row=document.createElement('div');row.className='sl-gallery-credit-line';if(a.avatar_url){const avatar=document.createElement('img');avatar.className='sl-gallery-avatar';avatar.alt='';avatar.src=a.avatar_url;avatar.referrerPolicy='no-referrer';row.append(avatar);}row.append(document.createTextNode('Photo by '),link(a.name,a.url));credits.append(row);});
    data.attributions.forEach(a=>{const row=document.createElement('div');row.className='sl-gallery-credit-line';row.append(link(a.name,a.url));credits.append(row);});
  }
  async function load(wanted){
    const run=++generation;requestedIndex=wanted;if(controller)controller.abort();controller=new AbortController();const own=controller;
    clearPhoto();empty.hidden=false;empty.textContent='Loading venue photo…';retry.hidden=true;status.textContent='Retrieving a fresh photo…';drawControls(true);
    const timer=setTimeout(()=>own.abort(),15000);
    try{
      const response=await fetch('/api/venues/'+encodeURIComponent(id)+'/photos?index='+wanted+'&width=1200',{cache:'no-store',credentials:'same-origin',signal:own.signal});
      const data=await response.json();if(run!==generation)return;
      if(!response.ok){if(data.code==='GOOGLE_PHOTOS_EMPTY'&&wanted>0){requestedIndex=0;index=0;total=0;throw Error('The available photos have changed. Retry to load the first current photo.');}throw Error(typeof data.error==='string'?data.error:'Photos are temporarily unavailable.');}
      validate(data,wanted);index=wanted;total=data.total;if($('slPhotoTitle'))$('slPhotoTitle').textContent=data.name;if(!options.embedded)document.title=data.name+' · Venue photos · SceneLink';
      renderCredits(data);image.alt=data.name+' — contributor photo';
      image.onload=()=>{if(run!==generation)return;clearTimeout(imageTimer);empty.hidden=true;image.hidden=false;credits.hidden=false;status.textContent='Photo loaded from Google Maps.';drawControls(false);};
      image.onerror=()=>{if(run===generation)fail('This photo could not be displayed. Retry to request a fresh image.');};
      imageTimer=setTimeout(()=>{if(run===generation)fail('The image took too long to load. Please retry.');},15000);
      image.src=data.photo.url;
    }catch(error){if(run===generation)fail(error.name==='AbortError'?'The photo request timed out. Please retry.':error.message||'Photos are temporarily unavailable.');}
    finally{clearTimeout(timer);}
  }
  if(!uuid.test(id||'')){empty.textContent='Choose a venue to see its photos.';status.textContent='Open a venue in Explore, then choose View venue photos.';drawControls(false);return;}
  const back=document.getElementById('slPhotoBack');if(back){back.href='/venue?venue='+encodeURIComponent(id);back.textContent='Back to venue';}
  previous.onclick=()=>load(Math.max(0,index-1));next.onclick=()=>load(Math.min(total-1,index+1));retry.onclick=()=>load(requestedIndex);
  const hide=()=>{generation++;if(controller)controller.abort();clearPhoto();};
  const show=event=>{if(event.persisted)load(index);};
  window.addEventListener('pagehide',hide);
  window.addEventListener('pageshow',show);
  load(0);
  return {destroy(){hide();window.removeEventListener('pagehide',hide);window.removeEventListener('pageshow',show);}};
  }
  window.SLPhotoGallery={mount};
  const standalone=document.getElementById('slPhotoGallery');if(standalone)mount(standalone);
})();
