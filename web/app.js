const tl = (text, vars = {}) => text.replace(/\{(\w+)\}/g, (_, key) => vars[key] ?? '');
const $ = (id) => document.getElementById(id);
const state = { trips: [], trip: null, days: [], stops: new Map(), legs: new Map(), filter: 'all', selected: null, map: null, layers: null, markers: new Map(), addPin: false, drawer: null, aiDraft: null, theme: document.documentElement.dataset.theme };
const colours = ['#16845b','#3976c7','#bd842e','#b94f68','#8061bb','#238d9b'];
const categories = { attraction:'Attraction', scenic_lookout:'Scenic lookout', beach:'Beach', photography:'Photography', cafe:'Cafe', lunch:'Lunch', dinner:'Dinner', accommodation:'Accommodation', fuel:'Fuel', rest:'Rest stop' };
const iconFor = { attraction:'⌖',scenic_lookout:'◉',beach:'≈',photography:'◎',cafe:'☕',lunch:'◷',dinner:'◷',accommodation:'⌂',fuel:'⛽',rest:'Ⅱ' };
const esc = (s='') => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const api = async (path, options={}) => { const response = await fetch(path, { ...options, headers: { ...(options.body ? {'content-type':'application/json'} : {}), ...options.headers } }); if (!response.ok) { let message = response.statusText, signIn = false; try { const body = await response.json(); message = body.error || message; signIn = body.signIn; } catch {} if (signIn) showAuth('login'); throw new Error(message); } return response.status === 204 ? null : (response.headers.get('content-type')||'').includes('application/json') ? response.json() : response; };
const json = (method, body) => ({method, body:JSON.stringify(body)});
// Personal settings live in this browser only, not with the account; see renderSettings.
const PREF_DEFAULTS = { distance:'km', currency:'$', consumption:'', fuelPrice:'', dayStart:'09:00', visitMinutes:45, photoMinutes:60, maxDrivingHours:5, sealed:true, avoidTolls:true, lunchStart:'11:00', lunchEnd:'14:00', dinnerStart:'17:00', dinnerEnd:'20:00', accent:'' };
function loadPrefs(){ try{ const v=JSON.parse(localStorage.getItem('trip-prefs')||'{}'); return v&&typeof v==='object'&&!Array.isArray(v)?{...PREF_DEFAULTS,...v}:{...PREF_DEFAULTS}; }catch{ return {...PREF_DEFAULTS}; } }
const prefs = loadPrefs();
const fmtDist = (metres, digits=1) => prefs.distance==='mi' ? tl('{n} mi',{n:(metres/1609.344).toFixed(digits)}) : tl('{n} km',{n:(metres/1000).toFixed(digits)});
function toast(message){ $('toast').textContent=tl(message); $('toast').classList.remove('hidden'); clearTimeout(toast.timer); toast.timer=setTimeout(()=>$('toast').classList.add('hidden'),2600); }
function activeDays(){ return state.filter==='all' ? state.days : state.days.filter(d=>d.id===state.filter); }
function colour(day){ return colours[Math.max(0,state.days.findIndex(d=>d.id===day.id))%colours.length]; }
function fmtMinutes(seconds){ const m=Math.round((seconds||0)/60),h=Math.floor(m/60); return h ? (m%60 ? h+'h '+m%60+'m' : h+'h') : m+'m'; }
function totalStats(days){ let metres=0,seconds=0,count=0; for(const day of days){count+=(state.stops.get(day.id)||[]).length; for(const leg of state.legs.get(day.id)||[]){metres+=leg.distanceMetres;seconds+=leg.durationSeconds;}} return {metres,seconds,count}; }
async function loadTrips(){ const data=await api('/api/trips'); state.trips=data.trips||[]; $('trip-select').innerHTML=state.trips.map(t=>'<option value="'+esc(t.id)+'">'+esc(t.name)+'</option>').join(''); if(!state.trips.length){state.trip=null;state.days=[];render();return;} const selected=state.trips.find(t=>t.id===state.trip?.id)||state.trips[0]; await selectTrip(selected.id); }
async function selectTrip(id){ state.trip=state.trips.find(t=>t.id===id)||null; if(!state.trip)return; $('trip-select').value=id; state.filter='all'; state.selected=null; const data=await api('/api/trips/'+encodeURIComponent(id)+'/days'); state.days=data.days||[]; state.stops.clear();state.legs.clear(); await Promise.all(state.days.map(async day=>{const [s,l]=await Promise.all([api('/api/trips/'+encodeURIComponent(id)+'/days/'+encodeURIComponent(day.id)+'/stops'),api('/api/trips/'+encodeURIComponent(id)+'/days/'+encodeURIComponent(day.id)+'/route-legs')]);state.stops.set(day.id,(s.stops||[]).map(x=>({association:x.association,stop:x.stop})));state.legs.set(day.id,l.routeLegs||[]);}));render();fitRoute(); }
function render(){ renderFilters();renderSidebar();renderMap(); }
function renderFilters(){const html=['<button class="day-filter '+(state.filter==='all'?'active':'')+'" data-day="all">All days</button>'];state.days.forEach((d,i)=>html.push('<button class="day-filter '+(state.filter===d.id?'active':'')+'" data-day="'+esc(d.id)+'">Day '+(i+1)+'</button>'));$('day-filters').innerHTML=html.join('');$('day-filters').querySelectorAll('[data-day]').forEach(b=>b.addEventListener('click',()=>{state.filter=b.dataset.day;state.selected=null;render();fitRoute();}));}
function legSummary(leg){const text=fmtDist(leg.distanceMetres)+' · '+fmtMinutes(leg.durationSeconds);return leg.provider==='straight-line'?tl('≈ {estimate} · straight line',{estimate:text}):text;}
// Recalculates driving legs for a day and the next one, which starts where this one ends. Never blocks the edit that caused it.
async function refreshLegs(dayId){const i=state.days.findIndex(d=>d.id===dayId);for(const day of state.days.slice(Math.max(0,i),i+2)){try{await api('/api/trips/'+encodeURIComponent(state.trip.id)+'/days/'+encodeURIComponent(day.id)+'/route-legs/refresh',{method:'POST'});}catch{}}}
function googleMapsStopUrl(stop){
  const url=new URL('https://www.google.com/maps/search/');
  url.searchParams.set('api','1');
  url.searchParams.set('query',stop.location.latitude+','+stop.location.longitude);
  return url.toString();
}
function googleMapsRouteUrls(day){
  const entries=state.stops.get(day.id)||[];
  if(!state.trip)return[];
  const dayIndex=state.days.findIndex(item=>item.id===day.id);
  const previousEntries=dayIndex>0?(state.stops.get(state.days[dayIndex-1].id)||[]):[];
  const start=day.startLocation||(dayIndex===0?state.trip.startLocation:previousEntries[previousEntries.length-1]?.stop.location)||entries[0]?.stop.location||state.trip.startLocation;
  const lastStop=entries.length?entries[entries.length-1].stop:undefined;
  const end=day.endLocation||(dayIndex===state.days.length-1&&state.trip.endLocation?state.trip.endLocation:lastStop?.location);
  if(!start||!end)return[];
  const allPoints=[start,...entries.map(entry=>entry.stop.location),end];
  const points=allPoints.filter((point,index)=>index===0||point.latitude!==allPoints[index-1].latitude||point.longitude!==allPoints[index-1].longitude);
  if(points.length<2)return[];
  const urls=[];
  const maxPoints=5; // origin + up to three mobile-safe waypoints + destination
  for(let first=0;first<points.length-1;){
    const last=Math.min(first+maxPoints-1,points.length-1);
    const segment=points.slice(first,last+1);
    const url=new URL('https://www.google.com/maps/dir/');
    url.searchParams.set('api','1');
    url.searchParams.set('origin',segment[0].latitude+','+segment[0].longitude);
    url.searchParams.set('destination',segment[segment.length-1].latitude+','+segment[segment.length-1].longitude);
    url.searchParams.set('travelmode','driving');
    if(prefs.avoidTolls)url.searchParams.set('avoid','tolls');
    if(segment.length>2)url.searchParams.set('waypoints',segment.slice(1,-1).map(point=>point.latitude+','+point.longitude).join('|'));
    urls.push(url.toString());
    first=last;
  }
  return urls;
}
async function toggleStopVisited(dayId,stopId){
  const entry=(state.stops.get(dayId)||[]).find(item=>item.stop.id===stopId);
  if(!entry||!state.trip)return;
  const visited=!entry.association.visitedAt;
  const result=await api('/api/trips/'+encodeURIComponent(state.trip.id)+'/days/'+encodeURIComponent(dayId)+'/stops/'+encodeURIComponent(stopId)+'/visited',json('PATCH',{visited}));
  entry.association=result.association;
  renderSidebar();renderMap();
  toast(visited?'Stop marked visited':'Visit status cleared');
}
function renderSidebar(){
  const trip=state.trip;
  const days=activeDays();
  const stats=totalStats(days);
  const allEntries=state.days.flatMap(day=>state.stops.get(day.id)||[]);
  const visitedCount=allEntries.filter(entry=>Boolean(entry.association.visitedAt)).length;
  $('duplicate-trip').disabled=!trip;
  $('trip-heading').textContent=trip?.name||'Your trips';
  $('trip-subtitle').textContent=trip?(trip.startLocation?.label||'Trip itinerary')+' · '+state.days.length+' days':'Create a trip to start planning';
  $('trip-stats').innerHTML=trip?'<span class="stat">'+esc(tl('{distance} estimated',{distance:fmtDist(stats.metres,0)}))+'</span><span class="stat">'+fmtMinutes(stats.seconds)+'</span><span class="stat">'+allEntries.length+' stops</span>'+(allEntries.length?'<span class="stat">'+visitedCount+'/'+allEntries.length+' visited</span>':''):'';
  if(!trip){$('stop-list').innerHTML='<div class="empty-state">No trips yet.<br>Create a trip to start planning your route.</div>';return;}
  const query=$('stop-search').value.trim().toLowerCase();
  const html=[];
  for(const day of days){
    const idx=state.days.indexOf(day);
    const entries=state.stops.get(day.id)||[];
    const legs=state.legs.get(day.id)||[];
    const routeUrls=googleMapsRouteUrls(day);
    const routeLinks=routeUrls.map((url,routeIndex)=>'<a class="mini-button maps-link" href="'+esc(url)+'" target="_blank" rel="noopener noreferrer">'+(routeUrls.length>1?'Route '+(routeIndex+1):'Open route')+' in Google Maps</a>').join('');
    html.push('<div class="day-heading"><span class="day-dot" style="--day:'+colour(day)+'"></span>Day '+(idx+1)+'<span class="maps-links">'+routeLinks+'</span></div>');
    entries.forEach((entry,i)=>{
      const s=entry.stop;
      if(query&&!s.name.toLowerCase().includes(query)&&!(s.notes||'').toLowerCase().includes(query))return;
      const incoming=legs.find(leg=>leg.toStopId===s.id);
      if(incoming)html.push('<div class="leg-row"><span>↳ '+legSummary(incoming)+'</span></div>');
      else if(i>0)html.push('<div class="leg-row"><span>↳ Route estimate unavailable</span></div>');
      const selected=state.selected===s.id,visited=Boolean(entry.association.visitedAt);
      html.push('<article class="stop-card '+(selected?'selected ':'')+(visited?'visited':'')+'" data-stop="'+esc(s.id)+'" style="--day:'+colour(day)+'"><span class="stop-number">'+(i+1)+'</span><div class="stop-main"><div class="stop-title"><span>'+esc(iconFor[s.category]||'•')+' '+esc(s.name)+(visited?'<small class="visited-badge">✓ Visited</small>':'')+'</span><span class="muted">'+s.durationMinutes+'m</span></div><div class="stop-meta">'+esc(categories[s.category]||s.category)+' · '+Number(s.location.latitude).toFixed(3)+', '+Number(s.location.longitude).toFixed(3)+'</div>'+(s.notes?'<p class="stop-notes">'+esc(s.notes)+'</p>':'')+'<div class="stop-actions"><button class="mini-button" data-visited="'+esc(s.id)+'" data-day-id="'+esc(day.id)+'" aria-pressed="'+visited+'">'+(visited?'Undo visit':'Mark visited')+'</button><a class="mini-button" href="'+esc(googleMapsStopUrl(s))+'" target="_blank" rel="noopener noreferrer">Open in Maps</a><button class="mini-button" data-edit="'+esc(s.id)+'">Edit</button><button class="mini-button danger" data-delete="'+esc(s.id)+'" data-day-id="'+esc(day.id)+'">Remove</button><button class="mini-button" data-up="'+esc(s.id)+'" data-day-id="'+esc(day.id)+'" '+(i===0?'disabled':'')+'>↑</button><button class="mini-button" data-down="'+esc(s.id)+'" data-day-id="'+esc(day.id)+'" '+(i===entries.length-1?'disabled':'')+'>↓</button></div></div></article>');
    });
    const last=entries[entries.length-1]?.stop;
    const returnLeg=last?legs.find(leg=>leg.fromStopId===last.id&&!leg.toStopId):undefined;
    if(returnLeg)html.push('<div class="leg-row"><span>↳ Return · '+legSummary(returnLeg)+'</span></div>');
  }
  $('stop-list').innerHTML=html.join('')||'<div class="empty-state">No stops match your search, or this day has no stops yet.</div>';
  $('stop-list').querySelectorAll('[data-stop]').forEach(el=>el.addEventListener('click',()=>focusStop(el.dataset.stop)));
  $('stop-list').querySelectorAll('[data-visited]').forEach(b=>b.addEventListener('click',e=>{e.stopPropagation();toggleStopVisited(b.dataset.dayId,b.dataset.visited).catch(err=>toast(err.message))}));
  $('stop-list').querySelectorAll('[data-edit]').forEach(b=>b.addEventListener('click',e=>{e.stopPropagation();editStop(b.dataset.edit)}));
  $('stop-list').querySelectorAll('[data-delete]').forEach(b=>b.addEventListener('click',e=>{e.stopPropagation();removeStop(b.dataset.dayId,b.dataset.delete)}));
  $('stop-list').querySelectorAll('[data-up],[data-down]').forEach(b=>b.addEventListener('click',e=>{e.stopPropagation();moveStop(b.dataset.dayId,b.dataset.up||b.dataset.down,b.hasAttribute('data-up')?-1:1)}));
}
function renderMap(){
  if(!state.map||!state.layers)return;
  state.layers.clearLayers();state.markers.clear();
  const drawLine=(points,day,dashed=false)=>{
    if(!points||points.length<2)return;
    const style={color:colour(day),weight:dashed?3:4,opacity:dashed?.45:.8,className:'route-line'};
    if(dashed)style.dashArray='6 8';
    L.polyline(points,style).addTo(state.layers);
  };
  const locationPoint=location=>{
    if(!location||!Number.isFinite(location.latitude)||!Number.isFinite(location.longitude))return null;
    return [location.latitude,location.longitude];
  };
  for(const day of activeDays()){
    const entries=state.stops.get(day.id)||[];
    const legs=state.legs.get(day.id)||[];
    const coords=entries.map(item=>[item.stop.location.latitude,item.stop.location.longitude]);
    for(const leg of legs){
      const decoded=leg.geometry&&window.decodeTripPolyline?window.decodeTripPolyline(leg.geometry):[];
      if(decoded.length>1){drawLine(decoded,day,false);continue;}
      const from=locationPoint(leg.fromLocation),to=locationPoint(leg.toLocation);
      if(from&&to)drawLine([from,to],day,true);
    }
    entries.forEach((entry,index)=>{
      const stop=entry.stop;
      const hasIncoming=legs.some(leg=>leg.toStopId===stop.id);
      if(!hasIncoming){
        if(index===0){
          const start=locationPoint(state.trip?.startLocation);
          if(start)drawLine([start,coords[index]],day,true);
        }else drawLine([coords[index-1],coords[index]],day,true);
      }
      const active=state.selected===stop.id;
      const icon=L.divIcon({className:'',html:'<div class="map-pin" style="background:'+colour(day)+';transform:scale('+(active?1.18:1)+')">'+(index+1)+'</div>',iconSize:[28,28],iconAnchor:[14,14]});
      const marker=L.marker(coords[index],{icon}).addTo(state.layers);
      marker.bindPopup('<strong>'+esc(stop.name)+'</strong><br><span>'+esc(categories[stop.category]||stop.category)+' · '+stop.durationMinutes+' min'+(entry.association.visitedAt?' · Visited':'')+'</span><br><a href="'+esc(googleMapsStopUrl(stop))+'" target="_blank" rel="noopener noreferrer">Open in Google Maps</a>');
      marker.on('click',()=>{state.selected=stop.id;renderSidebar();});
      state.markers.set(stop.id,marker);
    });
    const last=entries[entries.length-1]?.stop;
    if(last&&state.trip?.endLocation&&!legs.some(leg=>leg.fromStopId===last.id&&!leg.toStopId)){
      const end=locationPoint(state.trip.endLocation);
      if(end)drawLine([coords[coords.length-1],end],day,true);
    }
  }
}
function focusStop(id){state.selected=id;renderSidebar();const marker=state.markers.get(id);if(marker){state.map.flyTo(marker.getLatLng(),Math.max(11,state.map.getZoom()),{duration:.5});marker.openPopup();}}
function fitRoute(){if(!state.map)return;const points=[];for(const d of activeDays())for(const x of state.stops.get(d.id)||[])points.push([x.stop.location.latitude,x.stop.location.longitude]);if(points.length===1)state.map.setView(points[0],11);else if(points.length>1)state.map.fitBounds(points,{padding:[70,70],maxZoom:11});}
function fields(items){return items.map(f=>'<div class="field '+(f.full?'full':'')+'"><label for="f-'+f.name+'">'+tl(f.label)+(f.required?' *':'')+'</label>'+ (f.type==='select'?'<select id="f-'+f.name+'" name="'+f.name+'">'+f.options.map(o=>'<option value="'+esc(o.value)+'" '+(o.value===f.value?'selected':'')+'>'+tl(o.label)+'</option>').join('')+'</select>':f.type==='textarea'?'<textarea id="f-'+f.name+'" name="'+f.name+'">'+esc(f.value||'')+'</textarea>':'<input id="f-'+f.name+'" name="'+f.name+'" type="'+(f.type||'text')+'" '+(f.step?'step="'+f.step+'"':'')+' '+(f.required?'required':'')+' value="'+esc(f.value??'')+'" placeholder="'+esc(f.placeholder||'')+'">')+'</div>').join('');}
function openEditor(title,items,onSave,extraHtml=''){$('editor-title').textContent=tl(title);$('editor-fields').innerHTML=extraHtml+fields(items);$('editor-error').textContent='';$('editor').showModal();$('editor-form').onsubmit=async e=>{e.preventDefault();const values=Object.fromEntries(new FormData(e.currentTarget).entries());try{await onSave(values);$('editor').close();}catch(error){$('editor-error').textContent=error.message;}};}
// accept is the confirm button's label; danger styles it red with the warning icon (DESIGN.md: Removing data).
function askConfirm(title,message,accept='Remove',danger=true){return new Promise(resolve=>{const dialog=$('confirm-dialog'),button=$('confirm-accept');$('confirm-title').textContent=tl(title);$('confirm-message').textContent=message;button.className=danger?'danger-button':'primary-button';button.innerHTML=(danger?'<span aria-label="'+esc(tl('Warning'))+'">⚠</span> ':'')+esc(tl(accept));const finish=value=>{dialog.close();resolve(value);};button.onclick=e=>{e.preventDefault();finish(true);};dialog.querySelectorAll('[data-confirm-cancel]').forEach(b=>b.onclick=()=>finish(false));dialog.oncancel=()=>resolve(false);dialog.showModal();});}
function newTripPreferences(){const max=Math.round(Number(prefs.maxDrivingHours)*60);return {dailyDrivingMaxMinutes:max,dailyDrivingTargetMinutes:Math.min(180,max),roadSurface:prefs.sealed?'sealed_preferred':'any',lunchWindow:{start:prefs.lunchStart,end:prefs.lunchEnd},dinnerWindow:{start:prefs.dinnerStart,end:prefs.dinnerEnd}};}
const ACCENTS=[['','Default'],['#ececec','White'],['#3fb8c9','Teal'],['#3fcf8e','Green'],['#e8b04b','Amber'],['#e8865a','Orange'],['#f2685f','Red'],['#b18cff','Violet']];
// Light accents get dark text so buttons stay readable.
const accentFg=hex=>{const [r,g,b]=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));return 0.299*r+0.587*g+0.114*b>150?'#0b0b0b':'#fff';};
function applyAccent(){const style=document.documentElement.style;if(/^#[0-9a-f]{6}$/i.test(prefs.accent)){style.setProperty('--accent',prefs.accent);style.setProperty('--accent-fg',accentFg(prefs.accent));}else{style.removeProperty('--accent');style.removeProperty('--accent-fg');}}
function themeChoice(){const v=localStorage.getItem('trip-theme');return v==='light'||v==='dark'?v:'system';}
function setTheme(choice){try{localStorage.setItem('trip-theme',choice);}catch{}document.documentElement.dataset.theme=choice==='system'?(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'):choice;state.theme=document.documentElement.dataset.theme;}
function savePref(key,value){prefs[key]=value;try{localStorage.setItem('trip-prefs',JSON.stringify(prefs));}catch{}applyAccent();if(state.trip)renderSidebar();}
// Sign-in (server/auth.ts). setup: the first admin, with the code from the log; claim: a new person, with the code an admin gave them.
const me={user:null,authDisabled:false};
const AUTH_MODES={
  setup:{title:'Create the admin account',hint:'Nobody has an account on this server yet. The setup code is printed in trip\'s log when it starts.',submit:'Create account',fields:[['name','Your name','text','username'],['setupCode','Setup code','text','one-time-code'],['newPassword','Password (at least 10 characters)','password','new-password']]},
  login:{title:'Sign in',hint:'',submit:'Sign in',fields:[['name','Name','text','username'],['password','Password','password','current-password']],other:['claim','I have a setup code']},
  claim:{title:'Set up your account',hint:'Use the name and the setup code an admin gave you, then choose your password.',submit:'Set password and sign in',fields:[['name','Name','text','username'],['setupCode','Setup code','text','one-time-code'],['newPassword','New password (at least 10 characters)','password','new-password']],other:['login','I already have a password']},
};
let authMode='login';
function showAuth(mode){
  authMode=mode;const m=AUTH_MODES[mode];
  $('auth-title').textContent=tl(m.title);$('auth-hint').textContent=m.hint?tl(m.hint):'';$('auth-submit').textContent=tl(m.submit);$('auth-error').textContent='';
  $('auth-fields').innerHTML=m.fields.map(([k,l,t,ac])=>'<label><span class="label">'+esc(tl(l))+'</span><input class="set-field'+(k==='setupCode'?' mono':'')+'" name="'+k+'" type="'+t+'" autocomplete="'+ac+'" required'+(t==='password'&&k==='newPassword'?' minlength="10"':'')+' spellcheck="false"></label>').join('');
  $('auth-switch').classList.toggle('hidden',!m.other);if(m.other)$('auth-switch').textContent=tl(m.other[1]);
  $('auth-view').classList.remove('hidden');$('auth-fields').querySelector('input').focus();
}
async function submitAuth(e){
  e.preventDefault();const form=$('auth-form');
  if(!form.checkValidity()){form.reportValidity();return;}
  const body=Object.fromEntries(new FormData(form));const button=$('auth-submit');button.disabled=true;
  try{const r=await api('/api/auth/'+authMode,json('POST',body));me.user=r.user;$('auth-view').classList.add('hidden');applyMe();await loadTrips();}
  catch(err){$('auth-error').textContent=err.message;}finally{button.disabled=false;}
}
function applyMe(){$('admin-open').classList.toggle('hidden',me.user?.role!=='admin');}
async function signOut(){await api('/api/auth/logout',{method:'POST'});me.user=null;closeSettings();state.trip=null;state.trips=[];showAuth('login');}
async function boot(){
  const r=await api('/api/auth/me');me.user=r.user;me.authDisabled=r.authDisabled;applyMe();
  if(!r.user){showAuth(r.needsSetup?'setup':'login');return;}
  await loadTrips();
}
function accountCard(){
  if(me.authDisabled)return '<section class="set-card"><h3>'+esc(tl('Account'))+'</h3><p class="hint">'+esc(tl('Sign-in is turned off on this server (AUTH_DISABLE), so everyone who can reach it is an admin.'))+'</p></section>';
  if(!me.user)return '';
  return '<section class="set-card"><div class="card-top"><h3>'+esc(tl('Account'))+'</h3><span class="status-pill on">'+esc(me.user.role==='admin'?tl('Admin'):tl('Member'))+'</span></div>'
    +'<div class="set-row"><div>'+esc(tl('Signed in as {name}',{name:me.user.name}))+'</div><button type="button" id="sign-out" class="pill-button">'+esc(tl('Sign out'))+'</button></div>'
    +'<form id="password-form" class="password-form"><h3>'+esc(tl('Change password'))+'</h3><p class="hint">'+esc(tl('Signs you out on every other device.'))+'</p><div class="set-grid"><label><span class="label">'+esc(tl('Current password'))+'</span><input class="set-field" name="currentPassword" type="password" autocomplete="current-password" required></label><label><span class="label">'+esc(tl('New password'))+'</span><input class="set-field" name="newPassword" type="password" autocomplete="new-password" minlength="10" required></label></div><button class="primary-button">'+esc(tl('Change password'))+'</button><p class="form-error" id="password-error"></p></form></section>';
}
function bindAccountCard(){
  $('sign-out')?.addEventListener('click',()=>signOut().catch(err=>toast(err.message)));
  $('password-form')?.addEventListener('submit',async e=>{e.preventDefault();const f=e.target;if(!f.checkValidity()){f.reportValidity();return;}try{await api('/api/auth/password',json('POST',{name:me.user.name,...Object.fromEntries(new FormData(f))}));f.reset();$('password-error').textContent='';toast('Password changed');}catch(err){$('password-error').textContent=err.message;}});
}
function openSettings(){renderSettings();$('settings-view').classList.remove('hidden');$('settings-back').focus();}
function closeSettings(){$('settings-view').classList.add('hidden');$('settings-button').focus();}
function renderSettings(){
  const seg=(key,opts,current,mono)=>'<div class="seg'+(mono?' mono':'')+'" role="radiogroup">'+opts.map(([v,l])=>'<button type="button" role="radio" aria-checked="'+(current===v)+'" data-seg="'+key+'" data-value="'+esc(v)+'">'+esc(tl(l))+'</button>').join('')+'</div>';
  const row=(label,hint,control)=>'<div class="set-row"><div>'+esc(tl(label))+(hint?'<div class="hint">'+esc(tl(hint))+'</div>':'')+'</div>'+control+'</div>';
  const field=(key,label,type,attrs='')=>'<label><span class="label">'+esc(tl(label))+'</span><input class="set-field mono" data-pref="'+key+'" type="'+type+'" value="'+esc(prefs[key])+'" '+attrs+'></label>';
  const toggle=(key,label,hint)=>row(label,hint,'<button type="button" class="switch" role="switch" aria-checked="'+(!!prefs[key])+'" aria-label="'+esc(tl(label))+'" data-toggle="'+key+'"></button>');
  const meal=(label,a,b)=>row(label,'','<div class="time-pair"><input class="set-field mono" data-pref="'+a+'" type="time" required value="'+esc(prefs[a])+'" aria-label="'+esc(tl('{meal} starts',{meal:tl(label)}))+'"><span>–</span><input class="set-field mono" data-pref="'+b+'" type="time" required value="'+esc(prefs[b])+'" aria-label="'+esc(tl('{meal} ends',{meal:tl(label)}))+'"></div>');
  $('settings-body').innerHTML='<div class="set-col">'+accountCard()
    +'<section class="set-card"><h3>'+esc(tl('Units'))+'</h3>'+row('Distance','Routes, legs and daily totals',seg('distance',[['mi','mi'],['km','km']],prefs.distance,true))+row('Currency','Fuel cost estimates',seg('currency',[['$','$'],['€','€'],['£','£']],prefs.currency))+'</section>'
    +'<section class="set-card"><h3>'+esc(tl('Your vehicle'))+'</h3><p class="hint">'+esc(tl('Starting values for a trip\'s fuel estimate. Values you enter on a trip are remembered for that trip.'))+'</p><div class="set-grid">'+field('consumption','Consumption (L/100 km)','number','min="0.1" step="any"')+field('fuelPrice','Fuel price per litre','number','min="0" step="any"')+'</div></section>'
    +'<section class="set-card">'+row('Theme','On this device only. System follows your device\'s light or dark setting.',seg('theme',[['dark','Dark'],['light','Light'],['system','System']],themeChoice()))+'</section>'
    +'</div><div class="set-col">'
    +'<section class="set-card"><h3>'+esc(tl('Planning defaults'))+'</h3><p class="hint">'+esc(tl('Used for new trips and when AI ideas schedule a day.'))+'</p><div class="set-grid">'+field('dayStart','Day starts','time','required')+field('maxDrivingHours','Max driving per day (hours)','number','required min="0.5" max="24" step="0.5"')+field('visitMinutes','Default visit (minutes)','number','required min="0" max="1440" step="5"')+field('photoMinutes','Photography stop (minutes)','number','required min="0" max="1440" step="5"')+'</div>'+toggle('sealed','Prefer sealed roads','New trips prefer sealed roads')+toggle('avoidTolls','Avoid tolls','Google Maps route links skip toll roads')+'</section>'
    +'<section class="set-card"><h3>'+esc(tl('Meal windows'))+'</h3><p class="hint">'+esc(tl('New trips warn when a day has no food stop inside these times.'))+'</p>'+meal('Lunch','lunchStart','lunchEnd')+meal('Dinner','dinnerStart','dinnerEnd')+'</section>'
    +'<section class="set-card"><h3>'+esc(tl('Accent colour'))+'</h3><p class="hint">'+esc(tl('Buttons, highlights and the selected day'))+'</p><div class="dots" role="radiogroup" aria-label="'+esc(tl('Accent colour'))+'">'+ACCENTS.map(([hex,name])=>'<button type="button" class="dot'+(hex?'':' dot-default')+'" role="radio" aria-checked="'+(prefs.accent===hex)+'" aria-label="'+esc(tl(name))+'" title="'+esc(tl(name))+'" data-accent="'+hex+'"'+(hex?' style="background:'+hex+'"':'')+'></button>').join('')+'</div></section>'
    +'</div>';
  const body=$('settings-body');
  bindAccountCard();
  body.querySelectorAll('[data-seg]').forEach(b=>b.addEventListener('click',()=>{if(b.dataset.seg==='theme')setTheme(b.dataset.value);else savePref(b.dataset.seg,b.dataset.value);renderSettings();}));
  body.querySelectorAll('[data-toggle]').forEach(b=>b.addEventListener('click',()=>{savePref(b.dataset.toggle,!prefs[b.dataset.toggle]);renderSettings();}));
  body.querySelectorAll('[data-accent]').forEach(b=>b.addEventListener('click',()=>{savePref('accent',b.dataset.accent);renderSettings();}));
  // Invalid input is reported and not saved, so a bad value never reaches a new trip.
  body.querySelectorAll('[data-pref]').forEach(input=>input.addEventListener('change',()=>{if(!input.checkValidity()){input.reportValidity();return;}savePref(input.dataset.pref,input.type==='number'&&input.value!==''?Number(input.value):input.value);}));
}
// Admin settings (system-wide, saved on the server; the environment wins). Garage layout: section list on the left.
const ADMIN_SECTIONS=[['people','People & roles'],['maps','Maps & places'],['ai','AI ideas']];
const ADMIN_CARDS={maps:[['NOMINATIM_BASE_URL','Location search','Finds start points, destinations and stops by name. Nominatim-compatible.','geocoding'],['OVERPASS_ENDPOINT','Places','Lookouts, beaches, cafés and stays near the route, from OpenStreetMap via Overpass.','places'],['OSRM_BASE_URL','Routing','Driving times, distances and route lines between stops. OSRM-compatible. Off: legs show as straight-line estimates.','routing']]};
const adminState={section:'people',data:null,users:[],newCode:null,tests:{}};
async function openAdmin(){$('settings-view').classList.add('hidden');$('admin-view').classList.remove('hidden');$('admin-back').focus();await loadAdmin();}
function closeAdmin(){$('admin-view').classList.add('hidden');$('settings-button').focus();}
async function loadAdmin(){try{[adminState.data,{users:adminState.users}]=await Promise.all([api('/api/admin/settings'),api('/api/admin/users')]);}catch(err){$('admin-body').innerHTML='<div class="set-card">'+esc(err.message)+'</div>';return;}renderAdmin();}
async function saveAdmin(values,errorEl){try{adminState.data=await api('/api/admin/settings',json('PATCH',{values}));renderAdmin();toast('Saved');}catch(err){if(errorEl)errorEl.textContent=err.message;else toast(err.message);}}
function renderAdmin(){
  const d=adminState.data;if(!d)return;const s=Object.fromEntries(d.settings.map(v=>[v.key,v]));
  const lock=v=>v.locked?'<p class="lock-note">🔒 '+esc(tl('Set by {key}. The environment wins on restart.',{key:v.key}))+'</p>':'';
  const input=(v,label,placeholder)=>'<label class="admin-field"><span class="label">'+esc(tl(label))+'</span><input class="set-field mono" data-admin="'+v.key+'" value="'+esc(v.value||'')+'" placeholder="'+esc(placeholder||'')+'"'+(v.locked?' disabled':'')+' spellcheck="false" autocomplete="off"></label>'+lock(v)+'<p class="form-error" data-error="'+v.key+'"></p>';
  const status=on=>'<span class="status-pill '+(on?'on':'off')+'">'+esc(on?tl('On'):tl('Off'))+'</span>';
  const testLine=key=>{const t=adminState.tests[key];if(!t)return '';return '<p class="hint test-result">'+esc(t.pending?tl('Testing…'):t.ok?tl('Answering · {ms} ms (HTTP {status})',{ms:t.ms,status:t.status}):t.error)+'</p>';};
  const testButton=v=>v.set?'<button type="button" class="pill-button" data-test="'+v.key+'">'+esc(tl('Test connection'))+'</button>':'';
  const card=(title,hint,on,body)=>'<section class="set-card"><div class="card-top"><h3>'+esc(tl(title))+'</h3>'+status(on)+'</div><p class="hint">'+esc(tl(hint))+'</p>'+body+'</section>';
  let html='';
  const problems=(d.problems||[]).filter(p=>adminState.section==='ai'?/^AI_/.test(p):!/^AI_/.test(p));if(problems.length)html+='<div class="set-card warn-card">'+problems.map(p=>esc(tl('Off until this is fixed: {problem}',{problem:p}))).join('<br>')+'</div>';
  if(adminState.section==='people'){
    const c=adminState.newCode;
    if(c)html+='<section class="set-card code-card" role="status"><h3>'+esc(tl('Setup code for {name}',{name:c.name}))+'</h3><p class="setup-code mono">'+esc(c.code)+'</p><p class="hint">'+esc(tl('Give this to {name}. On the sign-in page they choose "I have a setup code", enter their name and this code, and pick a password. It works once, for 7 days, and won\'t be shown again.',{name:c.name}))+'</p></section>';
    html+='<section class="set-card"><h3>'+esc(tl('Add a person'))+'</h3><p class="hint">'+esc(tl('Members plan trips. Admins also change these settings and manage people.'))+'</p><form id="person-add" class="person-add"><input class="set-field" name="name" maxlength="60" required placeholder="'+esc(tl('Name'))+'" aria-label="'+esc(tl('Name'))+'"><select class="set-field" name="role" aria-label="'+esc(tl('Role'))+'"><option value="member">'+esc(tl('Member'))+'</option><option value="admin">'+esc(tl('Admin'))+'</option></select><button class="primary-button">'+esc(tl('Add'))+'</button></form><p class="form-error" id="person-error"></p></section>';
    html+='<section class="set-card"><h3>'+esc(tl('People'))+'</h3>'+adminState.users.map(u=>{const self=u.id===me.user?.id;return '<div class="set-row person-row"><div>'+esc(u.name)+(self?' <span class="hint">'+esc(tl('(you)'))+'</span>':'')+(u.setupPending?'<div class="hint">'+esc(tl('Waiting to set a password'))+'</div>':'')+'</div><div class="person-actions"><select class="set-field" data-role="'+esc(u.id)+'" aria-label="'+esc(tl('Role for {name}',{name:u.name}))+'"'+(self?' disabled':'')+'><option value="member"'+(u.role==='member'?' selected':'')+'>'+esc(tl('Member'))+'</option><option value="admin"'+(u.role==='admin'?' selected':'')+'>'+esc(tl('Admin'))+'</option></select>'+(self?'':'<button type="button" class="pill-button" data-code="'+esc(u.id)+'">'+esc(tl('New setup code'))+'</button><button type="button" class="mini-button danger" data-remove="'+esc(u.id)+'"><span aria-label="'+esc(tl('Warning'))+'">⚠</span> '+esc(tl('Remove'))+'</button>')+'</div></div>';}).join('')+'</section>';
  }else if(adminState.section==='maps'){
    html+=ADMIN_CARDS.maps.map(([key,title,hint,provider])=>card(title,hint,d.providers[provider],input(s[key],'Server address','https://')+testButton(s[key])+testLine(key))).join('');
    html+='<section class="set-card"><h3>'+esc(tl('Identify this app'))+'</h3><p class="hint">'+esc(tl('Nominatim and Overpass ask every app to name itself and give a contact. Required for location search and places.'))+'</p>'+input(s.PROVIDER_USER_AGENT,'User-Agent','trip (you@example.com)')+'</section>';
  }else{
    const keyView=s.AI_API_KEY;
    const keyNote=keyView.locked?lock(keyView):keyView.unreadable?'<p class="lock-note">'+esc(tl('The saved key could not be read with the current APP_SECRET_KEY. Enter it again.'))+'</p>':'';
    html+=card('AI ideas','Drafts itineraries from real place candidates. Any OpenAI-compatible service, including local ones. Needs an address and a model.',d.providers.itinerary,
      input(s.AI_BASE_URL,'Server address','https://api.example.com/v1')+testButton(s.AI_BASE_URL)+testLine('AI_BASE_URL')+'<div class="set-grid">'+'<div>'+input(s.AI_MODEL,'Model','')+'</div><div>'+input(s.AI_PROVIDER_NAME,'Shown as','')+'</div></div>');
    html+='<section class="set-card"><div class="card-top"><h3>'+esc(tl('API key'))+'</h3><span class="status-pill '+(keyView.set?'on':'off')+'">'+esc(keyView.set?tl('Saved'):tl('Not set'))+'</span></div><p class="hint">'+esc(tl('Write-only: it is encrypted and never shown again. Changing the server address removes it, so it is only sent where you saved it. Optional for local services.'))+'</p>'
      +'<div class="secret-row"><input id="ai-key-input" class="set-field mono" type="password" autocomplete="new-password" placeholder="'+esc(keyView.set?tl('Saved. Type a new one to change it'):tl('Paste the key'))+'"'+(keyView.locked?' disabled':'')+' aria-label="'+esc(tl('API key'))+'"><button type="button" id="ai-key-save" class="primary-button"'+(keyView.locked?' disabled':'')+'>'+esc(tl('Save'))+'</button></div>'+keyNote
      +(keyView.set&&!keyView.locked?'<button type="button" id="ai-key-remove" class="mini-button danger"><span aria-label="'+esc(tl('Warning'))+'">⚠</span> '+esc(tl('Remove key'))+'</button>':'')+'<p class="form-error" data-error="AI_API_KEY"></p></section>';
  }
  $('admin-nav').innerHTML=ADMIN_SECTIONS.map(([k,l])=>{const on=k==='people'||(k==='maps'?d.providers.geocoding||d.providers.places||d.providers.routing:d.providers.itinerary);return '<button type="button" role="tab" aria-selected="'+(adminState.section===k)+'" data-section="'+k+'">'+esc(tl(l))+'<i class="'+(on?'dot-on':'dot-off')+'" aria-label="'+esc(on?tl('On'):tl('Off'))+'"></i></button>';}).join('');
  $('admin-body').innerHTML=html;
  $('admin-nav').querySelectorAll('[data-section]').forEach(b=>b.addEventListener('click',()=>{adminState.section=b.dataset.section;adminState.newCode=null;renderAdmin();}));
  $('admin-body').querySelectorAll('[data-admin]').forEach(i=>i.addEventListener('change',()=>saveAdmin({[i.dataset.admin]:i.value.trim()||null},$('admin-body').querySelector('[data-error="'+i.dataset.admin+'"]'))));
  $('admin-body').querySelectorAll('[data-test]').forEach(b=>b.addEventListener('click',async()=>{const key=b.dataset.test;adminState.tests[key]={pending:true};renderAdmin();try{adminState.tests[key]=await api('/api/admin/settings/'+key+'/test',{method:'POST'});}catch(err){adminState.tests[key]={error:err.message};}renderAdmin();}));
  const users=async()=>{({users:adminState.users}=await api('/api/admin/users'));renderAdmin();};
  const personName=id=>adminState.users.find(u=>u.id===id)?.name||'';
  $('person-add')?.addEventListener('submit',async e=>{e.preventDefault();const f=e.target;if(!f.checkValidity()){f.reportValidity();return;}try{const r=await api('/api/admin/users',json('POST',Object.fromEntries(new FormData(f))));adminState.newCode={name:r.user.name,code:r.setupCode};await users();}catch(err){$('person-error').textContent=err.message;}});
  $('admin-body').querySelectorAll('[data-role]').forEach(sel=>sel.addEventListener('change',async()=>{try{await api('/api/admin/users/'+encodeURIComponent(sel.dataset.role),json('PATCH',{role:sel.value}));toast('Saved');}catch(err){toast(err.message);}await users();}));
  $('admin-body').querySelectorAll('[data-code]').forEach(b=>b.addEventListener('click',async()=>{const name=personName(b.dataset.code);if(!await askConfirm('Make a new setup code?',tl('{name} is signed out everywhere and their password stops working until they use the new code.',{name}),'Make code'))return;try{const r=await api('/api/admin/users/'+encodeURIComponent(b.dataset.code),json('PATCH',{newSetupCode:true}));adminState.newCode={name,code:r.setupCode};await users();}catch(err){toast(err.message);}}));
  $('admin-body').querySelectorAll('[data-remove]').forEach(b=>b.addEventListener('click',async()=>{const name=personName(b.dataset.remove);if(!await askConfirm('Remove this person?',tl('{name} can no longer sign in. Trips stay. This can\'t be undone.',{name})))return;try{await api('/api/admin/users/'+encodeURIComponent(b.dataset.remove),{method:'DELETE'});adminState.newCode=null;await users();}catch(err){toast(err.message);}}));
  $('ai-key-save')?.addEventListener('click',()=>{const v=$('ai-key-input').value.trim();if(v)saveAdmin({AI_API_KEY:v},$('admin-body').querySelector('[data-error="AI_API_KEY"]'));});
  $('ai-key-remove')?.addEventListener('click',async()=>{if(await askConfirm('Remove API key?',tl('AI ideas stop working with services that need a key until you add one again. This can\'t be undone.')))saveAdmin({AI_API_KEY:null});});
}
function closeEditor(){if($('editor').open)$('editor').close();}
function openTripSettings(){
  if(!state.trip){showDrawer('Trip settings','<div class="empty-state">Create a trip before editing its settings.</div>');return;}
  const trip=state.trip,p=trip.preferences;
  let selectedStart=null,selectedEnd=null,startLocationChanged=false,endLocationChanged=false;
  const geocodeHtml='<div class="place-search"><label for="geocode-query">Find a location by name or address</label><div class="place-search-row"><select id="geocode-target"><option value="start">Starting location</option><option value="end">Destination</option></select><input id="geocode-query" type="search" placeholder="Town, address or landmark"><button id="geocode-search" type="button" class="secondary-button">Search</button></div><div id="geocode-results" class="place-search-results"></div></div>';
  openEditor('Trip settings',[
    {name:'name',label:'Trip name',required:true,value:trip.name,full:true},
    {name:'startDate',label:'Start date',type:'date',value:trip.startDate||''},
    {name:'endDate',label:'End date',type:'date',value:trip.endDate||''},
    {name:'startLabel',label:'Starting location',required:true,value:trip.startLocation.label,full:true},
    {name:'startLatitude',label:'Start latitude',type:'number',step:'any',required:true,value:trip.startLocation.latitude},
    {name:'startLongitude',label:'Start longitude',type:'number',step:'any',required:true,value:trip.startLocation.longitude},
    {name:'endLabel',label:'Destination (optional)',value:trip.endLocation?.label||'',full:true},
    {name:'endLatitude',label:'Destination latitude',type:'number',step:'any',value:trip.endLocation?.latitude??''},
    {name:'endLongitude',label:'Destination longitude',type:'number',step:'any',value:trip.endLocation?.longitude??''},
    {name:'dailyDrivingTargetMinutes',label:'Daily driving target (minutes)',type:'number',required:true,value:p.dailyDrivingTargetMinutes},
    {name:'dailyDrivingMaxMinutes',label:'Daily driving maximum (minutes)',type:'number',required:true,value:p.dailyDrivingMaxMinutes},
    {name:'roadSurface',label:'Road surface preference',type:'select',value:p.roadSurface,options:[{value:'any',label:'Any road surface'},{value:'sealed_preferred',label:'Prefer sealed roads'},{value:'sealed_only',label:'Sealed roads only'},{value:'unsealed_preferred',label:'Prefer unsealed roads'}]},
    {name:'interests',label:'Interests (comma-separated)',value:p.interests.join(', '),full:true,placeholder:'scenic, photography, coastal'},
    {name:'exclusions',label:'Exclude (one per line)',type:'textarea',value:p.exclusions.join('\n'),full:true},
    {name:'requiredStops',label:'Required stops (one per line)',type:'textarea',value:p.requiredStops.join('\n'),full:true},
    {name:'lunchStart',label:'Lunch window starts',type:'time',required:true,value:p.lunchWindow.start},
    {name:'lunchEnd',label:'Lunch window ends',type:'time',required:true,value:p.lunchWindow.end},
    {name:'dinnerStart',label:'Dinner window starts',type:'time',required:true,value:p.dinnerWindow.start},
    {name:'dinnerEnd',label:'Dinner window ends',type:'time',required:true,value:p.dinnerWindow.end}
  ],async v=>{
    const interests=v.interests.split(',').map(value=>value.trim()).filter(Boolean);
    const allowed=new Set(['scenic','coastal','photography','food','history','nature','architecture','wildlife']);
    const invalid=interests.filter(value=>!allowed.has(value));
    if(invalid.length)throw new Error('Unknown interests: '+invalid.join(', ')+'. Use scenic, coastal, photography, food, history, nature, architecture or wildlife.');
    if(v.startDate&&v.endDate&&v.endDate<v.startDate)throw new Error('End date must not be before start date.');
    const startLatitude=Number(v.startLatitude),startLongitude=Number(v.startLongitude);
    if(!Number.isFinite(startLatitude)||startLatitude < -90||startLatitude>90||!Number.isFinite(startLongitude)||startLongitude < -180||startLongitude>180)throw new Error('Enter valid starting coordinates.');
    const startLocation={label:v.startLabel,latitude:startLatitude,longitude:startLongitude,
      ...(selectedStart?.providerPlaceId?{providerPlaceId:selectedStart.providerPlaceId}:!selectedStart&&!startLocationChanged&&trip.startLocation.providerPlaceId?{providerPlaceId:trip.startLocation.providerPlaceId}:{})};
    let endLocation=null;
    if(v.endLabel.trim()){
      if(!v.endLatitude.trim()||!v.endLongitude.trim())throw new Error('Enter both destination coordinates or leave the destination blank.');
      const latitude=Number(v.endLatitude),longitude=Number(v.endLongitude);
      if(!Number.isFinite(latitude)||latitude < -90||latitude>90||!Number.isFinite(longitude)||longitude < -180||longitude>180)throw new Error('Enter valid destination coordinates.');
      endLocation={label:v.endLabel.trim(),latitude,longitude,
        ...(selectedEnd?.providerPlaceId?{providerPlaceId:selectedEnd.providerPlaceId}:!selectedEnd&&!endLocationChanged&&trip.endLocation?.providerPlaceId?{providerPlaceId:trip.endLocation.providerPlaceId}:{})};
    }
    const splitLines=value=>value.split(/\r?\n/).map(item=>item.trim()).filter(Boolean);
    const body={
      name:v.name,
      startDate:v.startDate||null,
      endDate:v.endDate||null,
      startLocation,
      endLocation,
      preferences:{
        dailyDrivingTargetMinutes:Number(v.dailyDrivingTargetMinutes),
        dailyDrivingMaxMinutes:Number(v.dailyDrivingMaxMinutes),
        roadSurface:v.roadSurface,
        interests,
        exclusions:splitLines(v.exclusions),
        requiredStops:splitLines(v.requiredStops),
        lunchWindow:{start:v.lunchStart,end:v.lunchEnd},
        dinnerWindow:{start:v.dinnerStart,end:v.dinnerEnd}
      }
    };
    await api('/api/trips/'+encodeURIComponent(trip.id),json('PATCH',body));
    await loadTrips();
    toast('Trip settings updated');
  },geocodeHtml);
  const results=$('geocode-results');
  const locationFields={start:['f-startLabel','f-startLatitude','f-startLongitude'],end:['f-endLabel','f-endLatitude','f-endLongitude']};
  for(const [target,ids] of Object.entries(locationFields)){
    for(const id of ids){
      const element=$(id);
      const changed=()=>{if(target==='start'){selectedStart=null;startLocationChanged=true;}else{selectedEnd=null;endLocationChanged=true;}};
      element.addEventListener('input',changed);element.addEventListener('change',changed);
    }
  }
  $('geocode-search').addEventListener('click',async()=>{
    const button=$('geocode-search'),query=$('geocode-query').value.trim();
    if(!query){results.innerHTML='<p class="muted">Enter a town, address or landmark to search.</p>';return;}
    button.disabled=true;button.textContent='Searching…';results.innerHTML='<p class="muted">Searching locations…</p>';
    try{
      const response=await api('/api/providers/geocode',json('POST',{query,limit:10}));
      const locations=response.data||[];
      const byIndex=new Map(locations.map((location,index)=>[String(index),location]));
      results.innerHTML=locations.length?locations.map((location,index)=>'<button type="button" class="place-result" data-geocode-index="'+index+'"><strong>'+esc(location.label)+'</strong><span>'+Number(location.latitude).toFixed(4)+', '+Number(location.longitude).toFixed(4)+'</span></button>').join(''):'<p class="muted">No matching locations found.</p>';
      results.querySelectorAll('[data-geocode-index]').forEach(result=>result.addEventListener('click',()=>{
        const location=byIndex.get(result.dataset.geocodeIndex);if(!location)return;
        const target=$('geocode-target').value,ids=locationFields[target];
        $(ids[0]).value=location.label;$(ids[1]).value=location.latitude;$(ids[2]).value=location.longitude;
        if(target==='start'){selectedStart=location;startLocationChanged=false;}else{selectedEnd=location;endLocationChanged=false;}
        results.querySelectorAll('.place-result').forEach(item=>item.classList.toggle('selected',item===result));
      }));
    }catch(error){results.innerHTML='<p class="form-error">'+esc(error.message)+'</p>';}
    finally{button.disabled=false;button.textContent='Search';}
  });
}
async function duplicateTrip(){if(!state.trip)return;const sourceId=state.trip.id;const result=await api('/api/trips/'+encodeURIComponent(sourceId)+'/duplicate',json('POST',{}));state.trip=result.trip;await loadTrips();toast('Trip duplicated');}
// A place field: search by name with the geocoding service, or type coordinates when it isn't set up or can't find the place.
function placePickerHtml(key,label,required){
  return '<div class="field full place-picker" data-picker="'+key+'"><label for="pp-'+key+'">'+esc(tl(label))+(required?' *':'')+'</label>'
    +'<div class="place-search-row"><input id="pp-'+key+'" type="search" placeholder="'+esc(tl('Town, address or landmark'))+'" autocomplete="off"><button type="button" class="secondary-button" data-pick-search>'+esc(tl('Search'))+'</button></div>'
    +'<div class="place-search-results" data-pick-results></div><p class="pick-chosen" data-pick-chosen></p>'
    +'<details class="pick-manual"><summary>'+esc(tl('Enter coordinates instead'))+'</summary><div class="pick-coords"><input type="number" step="any" min="-90" max="90" data-pick-lat placeholder="'+esc(tl('Latitude'))+'" aria-label="'+esc(tl('Latitude'))+'"><input type="number" step="any" min="-180" max="180" data-pick-lng placeholder="'+esc(tl('Longitude'))+'" aria-label="'+esc(tl('Longitude'))+'"></div></details></div>';
}
/** Wires a picker; returns a function giving the chosen Location, null when empty, or undefined when text was typed but nothing chosen. */
function bindPlacePicker(key){
  const root=document.querySelector('[data-picker="'+key+'"]'),query=$('pp-'+key),button=root.querySelector('[data-pick-search]'),results=root.querySelector('[data-pick-results]'),chosen=root.querySelector('[data-pick-chosen]'),lat=root.querySelector('[data-pick-lat]'),lng=root.querySelector('[data-pick-lng]');
  let picked=null;
  const show=()=>{chosen.textContent=picked?'✓ '+picked.label:'';};
  const search=async()=>{
    const text=query.value.trim();if(!text)return;
    button.disabled=true;results.innerHTML='<p class="muted">'+esc(tl('Searching…'))+'</p>';
    try{
      const locations=(await api('/api/providers/geocode',json('POST',{query:text,limit:6}))).data||[];
      results.innerHTML=locations.length?locations.map((l,i)=>'<button type="button" class="place-result" data-index="'+i+'"><strong>'+esc(l.label)+'</strong><span>'+Number(l.latitude).toFixed(4)+', '+Number(l.longitude).toFixed(4)+'</span></button>').join(''):'<p class="muted">'+esc(tl('No matching places. Try a nearby town, or enter coordinates.'))+'</p>';
      results.querySelectorAll('[data-index]').forEach(b=>b.addEventListener('click',()=>{picked=locations[Number(b.dataset.index)];lat.value='';lng.value='';results.innerHTML='';show();}));
    }catch(err){results.innerHTML='<p class="form-error">'+esc(err.message)+'</p>';root.querySelector('details').open=true;}
    finally{button.disabled=false;}
  };
  button.addEventListener('click',search);
  query.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();search();}});
  for(const input of [lat,lng])input.addEventListener('input',()=>{picked=null;show();});
  return ()=>{
    if(picked)return {label:picked.label,latitude:picked.latitude,longitude:picked.longitude,...(picked.providerPlaceId?{providerPlaceId:picked.providerPlaceId}:{})};
    if(lat.value!==''&&lng.value!=='')return {label:query.value.trim()||tl('Pinned location'),latitude:Number(lat.value),longitude:Number(lng.value)};
    return query.value.trim()?undefined:null;
  };
}
const addDays=(date,n)=>new Date(Date.parse(date+'T00:00:00Z')+n*864e5).toISOString().slice(0,10);
function openNewTrip(){
  const html=fields([{name:'name',label:'Trip name',required:true,placeholder:'Coastal weekend',full:true},{name:'startDate',label:'Start date',type:'date'},{name:'endDate',label:'End date',type:'date'}])+placePickerHtml('start','Starting place',true)+placePickerHtml('end','Destination (optional, leave empty for a loop)',false);
  openEditor('New trip',[],async v=>{
    const startLocation=getStart(),endLocation=getEnd();
    if(!startLocation)throw new Error(tl('Choose the starting place from the search results, or enter its coordinates.'));
    if(endLocation===undefined)throw new Error(tl('Choose the destination from the search results, or clear it.'));
    if(v.startDate&&v.endDate&&v.endDate<v.startDate)throw new Error(tl('The end date is before the start date.'));
    const dates=v.startDate&&v.endDate?Array.from({length:Math.round((Date.parse(v.endDate)-Date.parse(v.startDate))/864e5)+1},(_,i)=>addDays(v.startDate,i)):[v.startDate||undefined];
    if(dates.length>60)throw new Error(tl('Plan up to 60 days at a time.'));
    const {trip}=await api('/api/trips',json('POST',{name:v.name,...(v.startDate?{startDate:v.startDate}:{}),...(v.endDate?{endDate:v.endDate}:{}),startLocation,...(endLocation?{endLocation}:{}),preferences:newTripPreferences()}));
    for(const [i,date] of dates.entries())await api('/api/trips/'+encodeURIComponent(trip.id)+'/days',json('POST',{dayNumber:i+1,...(date?{date}:{}),notes:''}));
    state.trip=trip;await loadTrips();toast('Trip created');
  },html);
  const getStart=bindPlacePicker('start'),getEnd=bindPlacePicker('end');
  $('f-name').focus();
}
function dayForNewStop(){return state.filter==='all'?state.days[0]:state.days.find(d=>d.id===state.filter);}
function openStopEditor(existing,dayId,coords){
  const day=state.days.find(d=>d.id===dayId)||dayForNewStop();
  if(!day){toast('Add a trip day first');return;}
  const s=existing?.stop;
  let selectedPlace=null;
  let clearPlaceReference=false;
  const searchHtml='<div class="place-search"><label for="place-search-query">Find a real place</label><div class="place-search-row"><input id="place-search-query" type="search" placeholder="Search nearby places"><button id="place-search-button" type="button" class="secondary-button">Search</button></div><div id="place-search-results" class="place-search-results"></div></div>';
  openEditor(s?'Edit stop':'Add stop',[
    {name:'name',label:'Stop name',required:true,value:s?.name||''},
    {name:'category',label:'Category',type:'select',value:s?.category||'attraction',options:Object.entries(categories).map(([value,label])=>({value,label}))},
    {name:'durationMinutes',label:'Visit duration (minutes)',type:'number',required:true,value:s?.durationMinutes??45},
    {name:'latitude',label:'Latitude',type:'number',step:'any',required:true,value:s?.location.latitude??coords?.lat??''},
    {name:'longitude',label:'Longitude',type:'number',step:'any',required:true,value:s?.location.longitude??coords?.lng??''},
    {name:'label',label:'Location label',required:true,full:true,value:s?.location.label||''},
    {name:'notes',label:'Notes',type:'textarea',full:true,value:s?.notes||''}
  ],async v=>{
    const body={
      ...(selectedPlace?{placeId:selectedPlace.id}:!clearPlaceReference&&s?.placeId?{placeId:s.placeId}:{}),
      name:v.name,
      category:v.category,
      durationMinutes:Number(v.durationMinutes),
      location:{
        label:v.label||v.name,
        latitude:Number(v.latitude),
        longitude:Number(v.longitude),
        ...(selectedPlace?.location.providerPlaceId?{providerPlaceId:selectedPlace.location.providerPlaceId}:!clearPlaceReference&&s?.location.providerPlaceId?{providerPlaceId:s.location.providerPlaceId}:{})
      },
      ...(selectedPlace?.description?{description:selectedPlace.description}:!clearPlaceReference&&s?.description?{description:s.description}:{}),
      notes:v.notes||''
    };
    if(s){await api('/api/trips/'+encodeURIComponent(state.trip.id)+'/days/'+encodeURIComponent(day.id)+'/stops/'+encodeURIComponent(s.id),json('PATCH',body));}
    else{await api('/api/trips/'+encodeURIComponent(state.trip.id)+'/days/'+encodeURIComponent(day.id)+'/stops',json('POST',body));}
    await refreshLegs(day.id);await selectTrip(state.trip.id);toast(s?'Stop updated':'Stop added');
  },searchHtml);
  const results=$('place-search-results');
  const formFields=['f-name','f-category','f-latitude','f-longitude','f-label'];
  for(const id of formFields){const element=$(id);element.addEventListener('input',()=>{if(!selectedPlace)return;selectedPlace=null;clearPlaceReference=true;});element.addEventListener('change',()=>{if(!selectedPlace)return;selectedPlace=null;clearPlaceReference=true;});}
  $('place-search-button').addEventListener('click',async()=>{
    const button=$('place-search-button');
    button.disabled=true;button.textContent='Searching…';results.innerHTML='<p class="muted">Searching nearby places…</p>';
    try{
      const center=state.map.getCenter();
      const response=await api('/api/providers/places',json('POST',{
        query:$('place-search-query').value.trim(),
        near:{latitude:center.lat,longitude:center.lng},
        radiusMetres:20000,
        interests:state.trip.preferences.interests,
        limit:20
      }));
      const places=response.data||[];
      const byId=new Map(places.map(place=>[place.id,place]));
      results.innerHTML=places.length?places.map(place=>'<button type="button" class="place-result" data-place-id="'+esc(place.id)+'"><strong>'+esc(place.name)+'</strong><span>'+esc(categories[place.category]||place.category)+'</span><small>'+esc(place.address||place.location.label)+'</small></button>').join(''):'<p class="muted">No matching places found in this area.</p>';
      results.querySelectorAll('[data-place-id]').forEach(result=>result.addEventListener('click',()=>{
        const place=byId.get(result.dataset.placeId);if(!place)return;
        selectedPlace=place;clearPlaceReference=false;
        $('f-name').value=place.name;
        $('f-category').value=place.category;
        $('f-latitude').value=place.location.latitude;
        $('f-longitude').value=place.location.longitude;
        $('f-label').value=place.location.label;
        results.querySelectorAll('.place-result').forEach(item=>item.classList.toggle('selected',item===result));
      }));
    }catch(error){results.innerHTML='<p class="form-error">'+esc(error.message)+'</p>';}
    finally{button.disabled=false;button.textContent='Search';}
  });
}
async function removeStop(dayId,id){if(!(await askConfirm('Remove stop?',tl('This removes the stop from this day.'))))return;await api('/api/trips/'+encodeURIComponent(state.trip.id)+'/days/'+encodeURIComponent(dayId)+'/stops/'+encodeURIComponent(id),{method:'DELETE'});await refreshLegs(dayId);await selectTrip(state.trip.id);toast('Stop removed');}
async function moveStop(dayId,id,direction){const entries=state.stops.get(dayId)||[];const ids=entries.map(x=>x.stop.id);const index=ids.indexOf(id),next=index+direction;if(index<0||next<0||next>=ids.length)return;[ids[index],ids[next]]=[ids[next],ids[index]];await api('/api/trips/'+encodeURIComponent(state.trip.id)+'/days/'+encodeURIComponent(dayId)+'/stops',json('PATCH',{orderedStopIds:ids}));await refreshLegs(dayId);await selectTrip(state.trip.id);}
async function addDay(){if(!state.trip)return;const last=state.days[state.days.length-1];await api('/api/trips/'+encodeURIComponent(state.trip.id)+'/days',json('POST',{dayNumber:state.days.length+1,notes:''}));await selectTrip(state.trip.id);if(last){await refreshLegs(last.id);await selectTrip(state.trip.id);}toast('Day added');}
async function openHistory(){if(!state.trip)return;const data=await api('/api/trips/'+encodeURIComponent(state.trip.id)+'/revisions');showDrawer('History', (data.revisions||[]).map(r=>'<div class="history-item"><strong>Revision '+r.revisionNumber+'</strong><p>'+esc(new Date(r.createdAt).toLocaleString())+'</p><p>'+esc(r.reason||'Automatic snapshot')+'</p></div>').join('')||'<div class="empty-state">No saved revisions yet.</div>','<button id="snapshot-button" class="primary-button">＋ Save snapshot</button>');$('snapshot-button').addEventListener('click',async()=>{await api('/api/trips/'+encodeURIComponent(state.trip.id)+'/revisions',json('POST',{reason:'Saved from trip planner'}));await openHistory();toast('Snapshot saved');});}
function showDrawer(title,content,extra=''){state.drawer=title;$('drawer-title').textContent=title;$('drawer-content').innerHTML=extra+content;$('drawer').classList.remove('hidden');}
function openAi(){
  if(!state.trip){showDrawer('AI ideas','<div class="empty-state">Create a trip before asking for itinerary suggestions.</div>');return;}
  state.aiDraft=null;
  showDrawer('AI ideas','<div class="ai-intro"><p>Build a draft from your saved trip, real place candidates and configured providers.</p><p class="muted">Existing stops stay in their current day and order. New stops use the default visit duration below.</p></div><form id="ai-suggest-form" class="ai-controls"><label>Day start time<input id="ai-start-time" type="time" value="'+esc(prefs.dayStart)+'" required></label><label>Default visit duration (minutes)<input id="ai-visit-duration" type="number" min="0" max="1440" step="5" value="'+esc(prefs.visitMinutes)+'" required></label><label>Photography stop duration (minutes)<input id="ai-photo-duration" type="number" min="0" max="1440" step="5" value="'+esc(prefs.photoMinutes)+'" required></label><button id="ai-generate" class="primary-button" type="submit">Generate itinerary</button><p id="ai-error" class="form-error" role="alert"></p></form>');
  $('ai-suggest-form').addEventListener('submit',async event=>{
    event.preventDefault();
    const startTime=$('ai-start-time').value;
    const duration=Number($('ai-visit-duration').value),photoDuration=Number($('ai-photo-duration').value);
    if(!startTime||![duration,photoDuration].every(n=>Number.isInteger(n)&&n>=0&&n<=1440)){$('ai-error').textContent='Enter a valid start time and visit duration.';return;}
    const button=$('ai-generate');button.disabled=true;button.textContent='Generating…';$('ai-error').textContent='';
    try{
      const query=new URLSearchParams({startTime,visitDurationMinutes:String(duration),photographyVisitDurationMinutes:String(photoDuration)});
      const draft=await api('/api/trips/'+encodeURIComponent(state.trip.id)+'/suggest-itinerary?'+query.toString(),{method:'POST'});
      renderAiDraft(draft);
    }catch(error){$('ai-error').textContent=error.message;button.disabled=false;button.textContent='Try again';}
  });
}
function renderAiDraft(data){
  state.aiDraft=data;
  const places=new Map((data.candidates||[]).map(place=>[place.id,place]));
  const scheduleDays=new Map((data.daySchedules?.days||[]).map(day=>[day.dayNumber,day.schedule]));
  const openingChecks=new Map((data.openingHoursChecks?.checks||[]).map(check=>[check.placeId,check]));
  const daysHtml=(data.suggestion?.days||[]).map(day=>{
    const schedule=scheduleDays.get(day.dayNumber);
    const scheduled=new Map((schedule?.stops||[]).map(stop=>[stop.stopId,stop]));
    const stops=(day.placeIds||[]).map((placeId,index)=>{
      const place=places.get(placeId)||{name:placeId,category:'attraction'};
      const time=scheduled.get(placeId);
      const hours=openingChecks.get(placeId);
      const timeLabel=time?esc(time.arrivalTime)+' – '+esc(time.departureTime):'Schedule unavailable';
      const visit=time?time.visitDurationMinutes+' min visit':'Duration not scheduled';
      const hoursLabel=hours?hours.status:'unknown';
      return '<article class="ai-stop"><span class="ai-stop-number">'+(index+1)+'</span><div class="ai-stop-main"><strong>'+esc(place.name)+'</strong><p>'+esc(categories[place.category]||place.category||'Stop')+' · '+visit+'</p><small>'+timeLabel+' · Opening hours: '+esc(hoursLabel)+'</small></div></article>';
    }).join('');
    return '<section class="ai-day"><div class="ai-day-heading"><strong>Day '+day.dayNumber+'</strong>'+(schedule?'<span>'+esc(schedule.startTime)+' – '+esc(schedule.finishTime)+'</span>':'<span>Schedule unavailable</span>')+'</div>'+stops+'</section>';
  }).join('')||'<div class="empty-state">The AI provider did not return any itinerary days.</div>';
  const route=data.routeVerification||{};
  const routeSummary=route.status==='complete'
    ? '<div class="ai-metrics"><strong>'+fmtDist(route.totalDistanceMetres||0)+'</strong><span>'+fmtMinutes(route.totalDrivingSeconds||0)+' driving</span><span>'+(route.withinDailyMax===false?'Over daily limit':'Within daily limit')+'</span></div>'
    : '<p class="ai-warning">Route verification: '+esc(route.status||'unavailable')+'. '+esc((route.warnings||[]).join(' '))+'</p>';
  const warnings=(data.suggestion?.warnings||[]).map(warning=>'<li>'+esc(warning)+'</li>').join('');
  const unresolved=(data.unresolvedRequiredStops||[]);
  const canApply=route.status==='complete'&&data.daySchedules?.status==='complete'&&unresolved.length===0;
  const applyNote=canApply?'Applying creates a revision snapshot and saves generated stops, schedule times and route estimates.':'This draft cannot be applied yet. Complete route estimates and day schedules are required, and all required stops must be matched.';
  showDrawer('AI itinerary draft',
    '<div class="ai-draft-meta"><span>Draft expires in 15 minutes</span><span>'+esc(data.draftId||'')+'</span></div>'+
    routeSummary+
    (unresolved.length?'<div class="ai-warning"><strong>Unresolved required stops</strong><ul>'+unresolved.map(item=>'<li>'+esc(item)+'</li>').join('')+'</ul></div>':'')+
    (warnings?'<div class="ai-warning"><strong>Review these notes</strong><ul>'+warnings+'</ul></div>':'')+
    daysHtml+
    '<p class="ai-apply-note">'+esc(applyNote)+'</p>'+
    '<div class="ai-actions"><button id="ai-regenerate" class="secondary-button" type="button">Regenerate</button><button id="ai-apply" class="primary-button" type="button" '+(canApply?'':'disabled')+'>Apply itinerary</button></div>');
  $('ai-regenerate').addEventListener('click',openAi);
  $('ai-apply').addEventListener('click',()=>applyAiDraft().catch(error=>toast(error.message)));
}
async function applyAiDraft(){
  const draft=state.aiDraft;if(!draft||!state.trip)return;
  const path='/api/trips/'+encodeURIComponent(state.trip.id)+'/apply-suggestion';
  const send=async confirmWarnings=>{
    const response=await fetch(path,{...json('POST',{draftId:draft.draftId,...(confirmWarnings?{confirmWarnings:true}:{})}),headers:{'content-type':'application/json'}});
    let payload={};try{payload=await response.json();}catch{}
    return {response,payload};
  };
  let result=await send(false);
  if(result.response.status===409&&result.payload.confirmationRequired){
    const warnings=(result.payload.warnings||[]).join('\n');
    if(!(await askConfirm('Apply it anyway?',(result.payload.error||tl('This itinerary has warnings.'))+'\n\n'+warnings,'Apply anyway',false)))return;
    result=await send(true);
  }
  if(!result.response.ok)throw new Error(result.payload.error||'Could not apply the itinerary suggestion.');
  const tripId=state.trip.id;
  await selectTrip(tripId);
  $('drawer').classList.add('hidden');
  toast('AI itinerary applied');
}
function openFuelEstimate(){
  if(!state.trip){showDrawer('Fuel estimate','<div class="empty-state">Create a trip before estimating fuel.</div>');return;}
  const tripId=state.trip.id,key='trip-fuel:'+tripId;
  let saved={};
  try{const parsed=JSON.parse(localStorage.getItem(key)||'{}');if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))saved=parsed;}catch{}
  const consumption=Number.isFinite(saved.consumptionLitresPer100Km)?saved.consumptionLitresPer100Km:prefs.consumption;
  const price=Number.isFinite(saved.fuelPricePerLitre)?saved.fuelPricePerLitre:prefs.fuelPrice;
  showDrawer('Fuel estimate','<p class="muted">Enter your vehicle consumption and the fuel price. The estimate uses the saved route distances across all trip days.</p><form id="fuel-estimate-form" class="ai-controls"><label>Vehicle consumption (L/100 km)<input id="fuel-consumption" type="number" min="0.1" step="any" required value="'+esc(consumption)+'" placeholder="e.g. 8.5"></label><label>Fuel price per litre<input id="fuel-price" type="number" min="0" step="any" required value="'+esc(price)+'" placeholder="e.g. 1.85"></label><button id="fuel-estimate-submit" class="primary-button" type="submit">Estimate fuel</button><p id="fuel-estimate-error" class="form-error" role="alert"></p></form><div id="fuel-estimate-result"></div>');
  $('fuel-estimate-form').addEventListener('submit',async event=>{
    event.preventDefault();
    const consumption=Number($('fuel-consumption').value),fuelPrice=Number($('fuel-price').value);
    if(!Number.isFinite(consumption)||consumption<=0||!Number.isFinite(fuelPrice)||fuelPrice<0){$('fuel-estimate-error').textContent='Enter a positive consumption value and a non-negative fuel price.';return;}
    const button=$('fuel-estimate-submit'),errorElement=$('fuel-estimate-error'),resultElement=$('fuel-estimate-result');button.disabled=true;button.textContent='Calculating…';errorElement.textContent='';
    try{
      const result=await api('/api/trips/'+encodeURIComponent(tripId)+'/fuel-estimate',json('POST',{consumptionLitresPer100Km:consumption,fuelPricePerLitre:fuelPrice}));
      try{localStorage.setItem(key,JSON.stringify({consumptionLitresPer100Km:consumption,fuelPricePerLitre:fuelPrice}));}catch{}
      const estimate=result.fuelEstimate;
      resultElement.innerHTML='<div class="history-item"><strong>Estimated trip fuel</strong><p>'+esc(tl('{distance} across {legs} route legs',{distance:fmtDist(Number(estimate.distanceKm)*1000),legs:estimate.routeLegCount}))+'</p><p>'+Number(estimate.estimatedLitres).toFixed(1)+' L estimated fuel</p><p><strong>'+esc(tl('Estimated cost: {cost}',{cost:prefs.currency+Number(estimate.estimatedCost).toFixed(2)}))+'</strong></p><p class="muted">Cost uses the same currency unit as the price entered.</p></div>';
    }catch(error){errorElement.textContent=error.message;}
    finally{button.disabled=false;button.textContent='Estimate fuel';}
  });
}
function exportTrip(){if(!state.trip)return;const day=state.days.find(d=>d.id===state.filter);const query=day?'?days='+day.dayNumber:'';const base='/api/trips/'+encodeURIComponent(state.trip.id)+'/exports/';const formats=[['Google My Maps CSV','Ordered stop pins for import into Google My Maps.','google-maps.csv','Download CSV ↗'],['KML','Trip stops and itinerary structure.','itinerary.kml','Download KML ↗'],['KMZ','Packaged KML itinerary.','itinerary.kmz','Download KMZ ↗'],['GPX','Stops and saved driving routes for GPS apps.','itinerary.gpx','Download GPX ↗'],['iCalendar','Scheduled stops as calendar events.','itinerary.ics','Download iCalendar ↗'],['JSON','Portable copy of the itinerary with routes and visit details.','itinerary.json','Download JSON ↗']];showDrawer('Export itinerary','<p class="muted">'+esc(day?tl('Exporting day {n} only. Choose All days to export the whole trip.',{n:day.dayNumber}):tl('Exporting the whole trip. Choose a day above to export only that day.'))+'</p>'+formats.map(([name,text,file,label])=>'<div class="history-item"><strong>'+esc(tl(name))+'</strong><p>'+esc(tl(text))+'</p><a class="export-link" href="'+base+file+query+'">'+esc(tl(label))+'</a></div>').join(''));}
async function openChecklist(){if(!state.trip){showDrawer('Checklist','<div class="empty-state">'+esc(tl('Create a trip before adding a checklist.'))+'</div>');return;}const base='/api/trips/'+encodeURIComponent(state.trip.id)+'/checklist';const {items}=await api(base);const done=items.filter(i=>i.completedAt).length;showDrawer('Checklist',(items.length?'<p class="muted">'+esc(tl('{done} of {total} done',{done,total:items.length}))+'</p>'+items.map(i=>'<div class="checklist-item"><label><input type="checkbox" data-check-id="'+esc(i.id)+'"'+(i.completedAt?' checked':'')+'> <span>'+esc(i.text)+'</span></label><button class="mini-button danger" data-remove-check="'+esc(i.id)+'" aria-label="'+esc(tl('Remove {item}',{item:i.text}))+'">⚠ '+esc(tl('Remove'))+'</button></div>').join(''):'<div class="empty-state">'+esc(tl('Nothing on the checklist yet.'))+'</div>'),'<form id="checklist-form" class="search-row checklist-form"><input id="checklist-text" maxlength="240" required placeholder="'+esc(tl('Add an item, such as Pack camera batteries'))+'" aria-label="'+esc(tl('New checklist item'))+'"><button class="primary-button">'+esc(tl('＋ Add'))+'</button></form>');
  $('checklist-form').addEventListener('submit',async e=>{e.preventDefault();try{await api(base,json('POST',{text:$('checklist-text').value}));await openChecklist();$('checklist-text').focus();}catch(err){toast(err.message);}});
  document.querySelectorAll('[data-check-id]').forEach(box=>box.addEventListener('change',()=>api(base+'/'+encodeURIComponent(box.dataset.checkId),json('PATCH',{completed:box.checked})).then(openChecklist).catch(err=>toast(err.message))));
  document.querySelectorAll('[data-remove-check]').forEach(b=>b.addEventListener('click',async()=>{try{if(!(await askConfirm('Remove checklist item?',tl('This removes the item from the checklist. It can\'t be undone.'))))return;await api(base+'/'+encodeURIComponent(b.dataset.removeCheck),{method:'DELETE'});await openChecklist();}catch(err){toast(err.message);}}));
}
function initMap(){if(!window.L){$('map').innerHTML='<div class="empty-state">The map library could not be loaded. Check your network connection.</div>';return;}state.map=L.map('map',{zoomControl:false}).setView([-37.8,144.5],7);L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'}).addTo(state.map);state.layers=L.layerGroup().addTo(state.map);state.map.on('click',e=>{if(!state.addPin)return;state.addPin=false;openStopEditor(null,dayForNewStop()?.id,e.latlng);});}
$('trip-select').addEventListener('change',e=>selectTrip(e.target.value).catch(err=>toast(err.message)));
$('new-trip').addEventListener('click',openNewTrip);
$('duplicate-trip').addEventListener('click',()=>duplicateTrip().catch(err=>toast(err.message)));
$('add-day').addEventListener('click',()=>addDay().catch(err=>toast(err.message)));
$('add-stop').addEventListener('click',()=>{if(!state.trip){openNewTrip();return;}state.addPin=true;toast('Click the map to place the stop');});
$('stop-search').addEventListener('input',renderSidebar);
$('history-button').addEventListener('click',()=>openHistory().catch(err=>toast(err.message)));
$('ai-button').addEventListener('click',openAi);
$('trip-settings').addEventListener('click',openTripSettings);
$('export-button').addEventListener('click',exportTrip);
$('fuel-button').addEventListener('click',openFuelEstimate);
$('checklist-button').addEventListener('click',()=>openChecklist().catch(err=>toast(err.message)));
$('close-drawer').addEventListener('click',()=>$('drawer').classList.add('hidden'));
$('collapse-panel').addEventListener('click',()=>{$('itinerary').classList.add('hidden');$('show-panel').classList.remove('hidden');});
$('show-panel').addEventListener('click',()=>{$('itinerary').classList.remove('hidden');$('show-panel').classList.add('hidden');});
$('theme-button').addEventListener('click',()=>setTheme(document.documentElement.dataset.theme==='dark'?'light':'dark'));
$('settings-button').addEventListener('click',openSettings);
$('settings-back').addEventListener('click',closeSettings);
$('admin-open').addEventListener('click',()=>openAdmin().catch(err=>toast(err.message)));
$('admin-back').addEventListener('click',closeAdmin);
matchMedia('(prefers-color-scheme: dark)').addEventListener('change',()=>{if(themeChoice()==='system')setTheme('system');});
applyAccent();
$('zoom-in').addEventListener('click',()=>state.map?.zoomIn());$('zoom-out').addEventListener('click',()=>state.map?.zoomOut());$('fit-route').addEventListener('click',fitRoute);
$('editor').querySelectorAll('[data-close]').forEach(b=>b.addEventListener('click',closeEditor));
$('editor').addEventListener('click',e=>{if(e.target===$('editor'))closeEditor();});
window.addEventListener('keydown',e=>{if(e.key==='Escape'){state.addPin=false;if(!document.querySelector('dialog[open]')){if(!$('admin-view').classList.contains('hidden'))closeAdmin();else if(!$('settings-view').classList.contains('hidden'))closeSettings();}}});
$('auth-form').addEventListener('submit',submitAuth);
$('auth-switch').addEventListener('click',()=>showAuth(AUTH_MODES[authMode].other[0]));
document.addEventListener('DOMContentLoaded',async()=>{initMap();try{await boot();}catch(error){$('stop-list').innerHTML='<div class="empty-state">Could not load trips: '+esc(error.message)+'</div>';}});