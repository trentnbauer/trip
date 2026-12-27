const tl = (text, vars = {}) => text.replace(/\{(\w+)\}/g, (_, key) => vars[key] ?? '');
// The page's fixed words go through tl() too, before anything is drawn (lib/i18n.test.ts reads the same text from index.html).
(function translatePage(){
  const walk=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
  for(let n;(n=walk.nextNode());){const t=n.nodeValue.trim();if(/\p{L}/u.test(t)&&!n.parentElement?.closest('script,style'))n.nodeValue=n.nodeValue.replace(t,tl(t));}
  for(const a of ['placeholder','aria-label','title'])document.querySelectorAll('body ['+a+']').forEach(el=>{const t=el.getAttribute(a).trim();if(/\p{L}/u.test(t))el.setAttribute(a,tl(t));});
})();
const $ = (id) => document.getElementById(id);
const state = { trips: [], trip: null, days: [], stops: new Map(), legs: new Map(), mapping: new Map() /* days whose drives are being worked out */, filter: 'all', selected: null, map: null, layers: null, markers: new Map(), tracks: [], weather: new Map(), placePhotos: new Map(), fuel: new Map(), unsealed: new Map(), photos: [], addPin: false /* or {dayId, leg, meal}: where the next map click adds a stop */, drawer: null, aiDraft: null, theme: document.documentElement.dataset.theme };
const colours = ['#16845b','#3976c7','#bd842e','#b94f68','#8061bb','#238d9b'];
const categories = { attraction:'Attraction', scenic_lookout:'Scenic lookout', beach:'Beach', photography:'Photography', cafe:'Cafe', lunch:'Lunch', dinner:'Dinner', accommodation:'Accommodation', fuel:'Fuel', rest:'Rest stop' }; // i18n: labels
const iconFor = { attraction:'⌖',scenic_lookout:'◉',beach:'≈',photography:'◎',cafe:'☕',lunch:'◷',dinner:'◷',accommodation:'⌂',fuel:'⛽',rest:'Ⅱ' };
// Line icons: the symbols at the bottom of index.html.
const icon = name => '<svg class="icon" aria-hidden="true"><use href="#i-'+name+'"/></svg>';
const esc = (s='') => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
// What the server found wrong with a form, by the last part of each problem's path.
const FIELD_LABELS = { name:'Name', category:'Category', durationMinutes:'Visit duration', label:'Address', dayId:'Day', latitude:'Latitude', longitude:'Longitude', notes:'Notes', description:'About', website:'Website', openingHours:'Opening hours', startDate:'Start date', endDate:'End date', date:'Date', startLocation:'Starting place', endLocation:'Destination', location:'Place', dailyDrivingTargetMinutes:'Daily driving target', dailyDrivingMaxMinutes:'Daily driving maximum', maxLegMinutes:'Max drive in 1 go', roadSurface:'Road surface preference', timeZone:'Time zone', interests:'Interests', exclusions:'Exclude', requiredStops:'Required stops', lunchWindow:'Lunch window', dinnerWindow:'Dinner window' }; // i18n: labels
const problemText = body => Array.isArray(body.issues) && body.issues.length ? body.issues.map(({ path, message }) => { const key = String(path).replace(/\[\d+\]$/, '').split('.').pop(); return key ? tl('{field}: {problem}', { field: tl(FIELD_LABELS[key] || key), problem: tl(message) }) : tl(message); }).join(' ') : body.error;
// A service this server doesn't have, or that can't do this, is left out quietly; one that only failed just now says so.
const featureOff = err => err.notConfigured || [403,422].includes(err.status);
const api = async (path, options={}) => { const response = await (window.tripShared?.fetch ?? window.tripDemo?.fetch ?? fetch)(path, { ...options, headers: { ...(options.body ? {'content-type':'application/json'} : {}), ...options.headers } }); if (!response.ok) { let body = {}; try { body = await response.json() || {}; } catch {} if (body.signIn) showAuth('login'); throw Object.assign(new Error(problemText(body) || tl('The server didn’t give a proper answer (error {status}). Try again in a minute.', { status: response.status })), { challenge: body.challenge || '', status: response.status, notConfigured: body.notConfigured === true }); } return response.status === 204 ? null : (response.headers.get('content-type')||'').includes('application/json') ? response.json() : response; };
const json = (method, body) => ({method, body:JSON.stringify(body)});
// Personal settings: kept in this browser and, for ACCOUNT_PREFS, saved to the account so every device has them; see syncPrefs.
const PREF_DEFAULTS = { distance:'km', currency:'$', consumption:'', fuelPrice:'', dayStart:'09:00', visitMinutes:45, photoMinutes:60, maxDrivingHours:5, maxLegHours:2, sealed:true, avoidTolls:true, lunchStart:'11:00', lunchEnd:'14:00', dinnerStart:'17:00', dinnerEnd:'20:00', dueMargin:100, accent:'' };
function loadPrefs(){ try{ const v=JSON.parse(localStorage.getItem('trip-prefs')||'{}'); return v&&typeof v==='object'&&!Array.isArray(v)?{...PREF_DEFAULTS,...v}:{...PREF_DEFAULTS}; }catch{ return {...PREF_DEFAULTS}; } }
const prefs = loadPrefs();
// Vehicles, each with its own fuel economy. The single consumption setting from before becomes the first one.
// The kWh units make a vehicle electric: the same sums give kWh instead of litres, and the planner looks for chargers instead of fuel.
const ECONOMY_UNITS=[['l100','L/100 km'],['mpg_us','MPG (US)'],['mpg_uk','MPG (UK)'],['kwh100','kWh/100 km'],['mi_kwh','mi/kWh']]; // i18n: labels
const MPG_FACTOR={mpg_us:235.214583,mpg_uk:282.480936,mi_kwh:62.1371192};
const isElectric=unit=>unit==='kwh100'||unit==='mi_kwh';
const toLitres=(value,unit)=>MPG_FACTOR[unit]?MPG_FACTOR[unit]/value:value;
const fromLitres=(litres,unit)=>Math.round((MPG_FACTOR[unit]?MPG_FACTOR[unit]/litres:litres)*10)/10;
if(!Array.isArray(prefs.vehicles)){prefs.vehicles=Number(prefs.consumption)>0?[{id:newId(),name:tl('My vehicle'),economy:Number(prefs.consumption),unit:'l100'}]:[];}
// Ranges typed in before tank size replaced them become the tank they imply. One with no economy to work from keeps its range until it can.
for(const v of prefs.vehicles){const tank=tankFromRange(v);if(tank){v.tankLitres=tank;delete v.rangeKm;}}
const vehicleLitres=v=>Number(v?.economy)>0?toLitres(Number(v.economy),v.unit):null;
const fmtDist = (metres, digits=1) => prefs.distance==='mi' ? tl('{n} mi',{n:(metres/1609.344).toFixed(digits)}) : tl('{n} km',{n:(metres/1000).toFixed(digits)});
// undo: what an Undo button on the message does; it stays longer then.
function toast(message,undo){
  $('toast').textContent=tl(message);$('toast').classList.remove('hidden');clearTimeout(toast.timer);toast.timer=setTimeout(()=>$('toast').classList.add('hidden'),undo?15000:2600);
  if(!undo)return;
  const button=document.createElement('button');button.type='button';button.textContent=tl('Undo');
  button.addEventListener('click',()=>{$('toast').classList.add('hidden');undo();});$('toast').append(button);
}
function activeDays(){ return state.filter==='all' ? state.days : state.days.filter(d=>d.id===state.filter); }
function colour(day){ return colours[Math.max(0,state.days.findIndex(d=>d.id===day.id))%colours.length]; }
// Lengths are typed in hours and saved in whole minutes. Two decimals are enough to bring every whole minute back unchanged.
const toHours=minutes=>Math.round(minutes/60*100)/100,toMinutes=hours=>Math.round(Number(hours)*60);
const HOURS_INPUT='type="number" inputmode="decimal" min="0" max="24" step="any"';
function fmtMinutes(seconds){ const m=Math.round((seconds||0)/60),h=Math.floor(m/60); return h ? (m%60 ? h+'h '+m%60+'m' : h+'h') : m+'m'; }
function totalStats(days){ let metres=0,seconds=0,count=0; for(const day of days){count+=(state.stops.get(day.id)||[]).length; for(const leg of state.legs.get(day.id)||[]){metres+=leg.distanceMetres;seconds+=leg.durationSeconds;}} return {metres,seconds,count}; }
// asked: the trip list, when it was already asked for.
async function loadTrips(asked=api('/api/trips')){ const data=await asked; state.trips=data.trips||[]; state.summaries=data.summaries||{}; state.access=data.access||{}; state.garageCars=data.garageCars||{}; state.unowned=data.unowned||[]; state.started=data.started||{}; state.timeZones=data.timeZones||{}; if(!state.trips.length){closeIdeas();state.trip=null;state.days=[];state.stops.clear();state.legs.clear();state.lifecycle=null;state.tracks=[];state.photos=[];state.car=null;$('trip-switch-name').textContent=tl('Trips');render();return;} let last=null;try{last=localStorage.getItem('trip-last');}catch{} const selected=state.trips.find(t=>t.id===state.trip?.id)||tripAt(address())||state.trips.find(t=>t.id===last)||state.trips.find(t=>tripGroup(t)!=='done')||state.trips[0]; await selectTrip(selected.id); if(!$('trip-menu').classList.contains('hidden'))renderTrips(); }
async function selectTrip(id){ if(state.ideas?.tripId!==id)closeIdeas(); state.trip=state.trips.find(t=>t.id===id)||null; if(!state.trip)return; try{await openTrip(id);}catch(err){leaveTrip(id);throw err;} }
// When the trip on screen was opened: undo goes back no further.
let opened={};
async function openTrip(id){ if(opened.id!==id)opened={id,at:Date.now()}; $('trip-switch-name').textContent=state.trip.name;if(!window.tripShared)try{localStorage.setItem('trip-last',id);}catch{} state.filter='all'; state.selected=null; state.phoneView=null; mapped.clear(); const before=unsent(),phase=api('/api/trips/'+encodeURIComponent(id)+'/lifecycle').catch(()=>null),data=await api('/api/trips/'+encodeURIComponent(id)+'/days'),days=data.days||[],stops=new Map(),legs=new Map(); await Promise.all(days.map(async day=>{const [s,l]=await Promise.all([api('/api/trips/'+encodeURIComponent(id)+'/days/'+encodeURIComponent(day.id)+'/stops'),api('/api/trips/'+encodeURIComponent(id)+'/days/'+encodeURIComponent(day.id)+'/route-legs')]);stops.set(day.id,(s.stops||[]).map(x=>({association:x.association,stop:x.stop,visitedBefore:x.visitedBefore})));legs.set(day.id,l.routeLegs||[]);}));const lifecycle=await phase;
  if(state.trip?.id!==id)return; // another trip was opened meanwhile
  for(const [day,found] of mapped)if(legs.has(day))legs.set(day,found); // worked out since the load began
  showUnsentVisits(id,stops,[...before,...unsent()]);
  // A finished trip opens on its page, and so does one that has just been finished.
  const finished=lifecycle?.phase==='completed';if(!finished)state.story=false;else if(state.loaded!==id||state.lifecycle?.phase!=='completed')Object.assign(state,{story:true,storyAll:null,storyTab:null});
  Object.assign(state,{days,stops,legs,lifecycle,loaded:id});for(const day of days)if(state.mapping.has(day.id))guessLegs(day.id);state.tracks=[];state.car=null;state.photos=[];render();if(!state.ideas)fitRoute();addEndLeg();loadTracks().catch(()=>{});loadCar();loadPhotos().catch(()=>{});syncIdeas();if(finished&&(!window.tripShared||tripShared.finished))loadEntries().then(renderStory).catch(()=>{}); }
// A trip that couldn't be loaded is left for the one whose days are still shown, or changes made to those would be saved in the wrong trip.
function leaveTrip(id){
  const back=state.trips.find(t=>t.id===state.loaded);if(state.trip?.id!==id||!back||back.id===id)return;
  state.trip=back;$('trip-switch-name').textContent=back.name;try{localStorage.setItem('trip-last',back.id);}catch{}render();
}
function render(){ renderFilters();renderSidebar();renderMap();renderStory(); }
const localToday=()=>{const d=new Date();return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');};
// A finished trip shows the days it really took and how far it went; null while it's still a plan.
const localDay=iso=>new Date(iso).toLocaleDateString('en-CA');
function actualDates(life){const o=life?.outcome;return o?.actualStartedAt?{start:localDay(o.actualStartedAt),end:localDay(o.actualEndedAt||o.completedAt)}:null;}
// The date a day was really driven: when its stops were visited, else counted from the start; none past the end of the trip.
function drivenDate(day,index,entries,life){
  const actual=actualDates(life);if(!actual)return day.date||'';
  const seen=entries.map(e=>e.association.visitedAt).filter(Boolean).map(localDay).filter(d=>d>=actual.start&&d<=actual.end).sort()[0];
  const counted=new Date(Date.parse(actual.start+'T00:00:00Z')+index*864e5).toISOString().slice(0,10);
  return seen||(counted<=actual.end?counted:'');
}
const dateRange=(start,end)=>end&&end!==start?fmtDate(start)+' – '+fmtDate(end):fmtDate(start);
// Nothing left to drive: every stop is visited, or the last day has passed.
function tripFinished(){
  const stops=state.days.flatMap(d=>state.stops.get(d.id)||[]),last=state.days.at(-1)?.date||state.trip?.endDate;
  return stops.length>0&&stops.every(e=>e.association.visitedAt)||Boolean(last&&last<localToday());
}
// Planned → under way → done, and back again. The left panel shows what to do next: get ready and start, then drive, then the journal.
function renderLifecycle(){
  const box=$('trip-lifecycle'),life=state.lifecycle,trip=state.trip,ro=viewOnly();
  const button=(id,label,kind='secondary-button')=>'<button id="'+id+'" class="'+kind+'">'+esc(tl(label))+'</button>';
  const planned=!life||life.phase==='planned',over=planned&&trip?.endDate&&trip.endDate<localToday();
  $('trip-actions').innerHTML=!trip?'':(ro?'<span class="muted">'+esc(window.tripShared?.drive?tl('Co-driver'):tl('View only'))+'</span>':(life&&planned&&!over?button('lifecycle-start','▶ Start trip','primary-button'):''))+button('maps-export','↗ Google Maps');
  $('get-ready').classList.toggle('hidden',!trip||ro||!planned);
  if(trip&&planned)renderReady();
  const day=iso=>new Date(iso).toLocaleDateString();
  // Get ready holds Trip settings until the trip starts; after that they're here.
  const settings=trip&&!ro?button('lifecycle-settings','Trip settings','text-button'):'';
  let html='';
  if(!trip||life?.phase==='archived'){html=life?'<p>'+esc(tl('This trip is archived.'))+'</p>'+settings:'';}
  else if(life?.phase==='completed'){
    html='<p><strong>'+esc(life.completedAt?tl('Trip done on {date}. It\'s in your journal.',{date:day(life.completedAt)}):tl('Trip done. It\'s in your journal.'))+'</strong></p>'
      +(window.tripShared?'':button('lifecycle-story','See the finished drive','primary-button drive-wide'))+(ro?'':button('lifecycle-reopen','Reopen trip','text-button'))+settings;
  }else if(life?.phase==='underway'||!life){
    // Once there is nothing left to drive, marking the trip done is the main button.
    const finished=Boolean(life)&&!ro&&tripFinished(),done=life&&!ro?button('lifecycle-complete','✓ Mark trip done',(finished?'primary-button':'secondary-button')+' drive-wide'):'';
    html=(finished?done:'')+button('lifecycle-drive','▲ Drive',(finished?'secondary-button':'primary-button')+' drive-wide')+(finished?'':done)
      +(life?'<p>'+esc(tl('Under way since {date}.',{date:day(life.startedAt)}))+' <span class="today-link">'+button('lifecycle-today','Today\'s plan','text-button')+(settings&&' · ')+'</span>'+settings+'</p>':'');
  }else if(over&&!ro)html='<p>'+esc(tl('The dates for this trip have passed. Mark it done to keep a record of the drive.'))+'</p>'+button('lifecycle-complete','✓ Mark trip done','primary-button drive-wide');
  // A driving limit on one of the car's open Garage jobs, until the trip is done.
  renderPhoneView();
  const limits=trip&&!['completed','archived'].includes(life?.phase)?garageList()?.drivingWarnings||[]:[];
  if(limits.length)html+='<button id="car-limit" class="ready-note"'+(ro?' disabled':'')+'>'+limits.map(t=>esc(tl('⚠ {car}: {limit}. Open job in Garage: {job}',{car:state.car.carLabel,limit:driveLimit(t.drivingRestriction),job:t.title}))).join('<br>')+'</button>';
  box.innerHTML=html;box.classList.toggle('hidden',!html);
  $('car-limit')?.addEventListener('click',()=>openChecklist().catch(err=>toast(err.message)));
  $('lifecycle-start')?.addEventListener('click',startTrip);
  $('lifecycle-settings')?.addEventListener('click',openTripSettings);
  $('maps-export')?.addEventListener('click',openGoogleMaps);
  $('lifecycle-complete')?.addEventListener('click',()=>openCompleteTrip().catch(err=>toast(err.message)));
  $('lifecycle-story')?.addEventListener('click',()=>{state.story=true;state.placing=null;pickForPhoto(null);renderStory();});
  $('lifecycle-today')?.addEventListener('click',openToday);
  $('lifecycle-drive')?.addEventListener('click',()=>openDrive().catch(err=>toast(err.message)));
  $('lifecycle-reopen')?.addEventListener('click',()=>reopenTrip().catch(err=>toast(err.message)));
}
// Get ready: the car, checklist, fuel and settings, before the trip starts. Folded away to leave room for the stops.
const ROAD_LABELS={any:'Any roads',sealed_preferred:'Prefer sealed',sealed_only:'Sealed only',unsealed_preferred:'Prefer unsealed'}; // i18n: labels
function renderReady(){
  const trip=state.trip,folded=localStorage.getItem('trip-ready-folded')==='1';
  $('get-ready-toggle').setAttribute('aria-expanded',String(!folded));$('get-ready-body').classList.toggle('hidden',folded);
  $('get-ready-hint').textContent=folded?tl('Car, checklist, fuel and settings ▾'):tl('Hide ▴');
  $('ready-car').textContent=state.car?.linked?state.car.carLabel:tripVehicle()?.name||tl('Not set');
  $('ready-settings').textContent=tl(ROAD_LABELS[trip.preferences?.roadSurface]||'Any roads');
  $('ready-fuel').textContent=tl('Estimate');
  const own=state.checklist?.trip===trip.id?state.checklist:null,g=garageList(),closed=g?.closedTasks.length||0;
  const c=own&&{done:own.done+closed,total:own.total+closed+(g?g.openTasks.filter(tripJob).length+g.dueReminders.length:0)};
  $('ready-checklist').textContent=c?tl('{done} of {total}',{done:c.done,total:c.total}):'';
  $('ready-note').classList.toggle('hidden',!c||!c.total||c.done>=c.total);
  if(c)$('ready-note').textContent=tl('⚠ Checklist: {done} of {total} done. You can still start. Open checklist',{done:c.done,total:c.total});
  if(!c&&state.checklistFor!==trip.id){state.checklistFor=trip.id;api('/api/trips/'+encodeURIComponent(trip.id)+'/checklist').then(({items})=>{state.checklist={trip:trip.id,done:items.filter(i=>i.completedAt).length,total:items.length};if(state.trip?.id===trip.id)renderReady();}).catch(()=>{});}
}
const lifecycleUrl=action=>'/api/trips/'+encodeURIComponent(state.trip.id)+'/'+action;
// The odometer is read when it's in front of you: the start reading when the trip starts, the end reading when it's done.
function startTrip(){
  const car=state.car?.linked?state.car:null;
  openEditor('Start trip',[
    {name:'startOdometer',label:'Odometer now (optional)',type:'number',step:'any'},
    {name:'odometerUnit',label:'Odometer unit',type:'select',value:car?.distanceUnit||'km',options:[{value:'km',label:'Kilometres'},{value:'mi',label:'Miles'}]}],
  async v=>{
    const body=v.startOdometer===''?{}:{startOdometer:Number(v.startOdometer),odometerUnit:v.odometerUnit};
    await api(lifecycleUrl('start'),json('POST',body));
    let said='Trip started. Have a good drive.'; // i18n: labels
    if(car&&v.toGarage&&Number(v.startOdometer)>0){
      const km=Number(v.startOdometer)*(v.odometerUnit==='mi'?1.609344:1),odometer=Math.round(v.odometerUnit===car.distanceUnit?v.startOdometer:car.distanceUnit==='mi'?km/1.609344:km);
      // The trip has started either way: a reading Garage doesn't take can still go when the trip is done.
      try{const {odometerSent}=await api('/api/trips/'+encodeURIComponent(state.trip.id)+'/garage-return',json('POST',{carId:car.carId,fillUpIds:[],odometer}));
        said=odometerSent?tl('Trip started. {car} in Garage now shows {distance}.',{car:car.carLabel,distance:odometer.toLocaleString()+' '+car.distanceUnit}):tl('Trip started. Garage already has this reading or a higher one.');}
      catch(err){said=tl('Trip started, but Garage wasn\'t updated: {reason}',{reason:err.message});}
    }
    await loadTrips();toast(said);
  },'<p class="field full muted">'+esc(tl('Add the odometer reading if you want the distance you actually drove. You\'ll be asked for the end reading when you finish.'))+'</p>'+state.days.filter(drivenSoon).slice(0,1).map(day=>'<div class="field full">'+roadNote(day)+'</div>').join(''));
  if(car)$('editor-fields').insertAdjacentHTML('beforeend','<label class="field full fill-row"><input type="checkbox" name="toGarage" checked> <span>'+esc(tl('Also update {car} in Garage with this reading',{car:car.carLabel}))+'</span></label>');
}
// A stop ticked at the end: when it was visited isn't known, so it goes a moment after the stop before it that day, or the one after it.
function tickedAt(entries,i){
  const beside=[...entries.slice(0,i).reverse(),...entries.slice(i+1)].find(e=>e.association.visitedAt)?.association.visitedAt;
  return beside?new Date(Date.parse(beside)+1).toISOString():new Date().toISOString();
}
const finishPhotos=()=>'<span class="finish-thumbs">'+state.photos.slice(0,4).map(p=>'<img src="'+esc(photoUrl(p))+'" alt="">').join('')+'</span><span class="muted">'+esc(state.photos.length?tl('{n} so far',{n:state.photos.length}):tl('None yet'))+'</span>';
async function openCompleteTrip(){
  await loadLifecycle(); // what was recorded since the trip was opened
  const life=state.lifecycle,hasStart=life?.startOdometer!==undefined,entries=state.days.flatMap(d=>(state.stops.get(d.id)||[]).map((entry,i)=>({day:d.id,i,entry}))),missed=entries.filter(x=>!x.entry.association.visitedAt);
  const said=[entries.length?tl('{visited} of {total} stops visited.',{visited:entries.length-missed.length,total:entries.length}):'',life?.drivenMetres?tl('{distance} driven, from the road Trip recorded.',{distance:fmtDist(life.drivenMetres,0)}):''].filter(Boolean).join(' ');
  openEditor('Finish this trip',hasStart?[{name:'endOdometer',label:tl('Odometer now, in {unit} (optional)',{unit:life.odometerUnit||'km'}),type:'number',step:'any',full:true}]:[],
  async v=>{
    if(hasStart&&v.endOdometer!==''&&Number(v.endOdometer)<life.startOdometer)throw new Error(tl('The reading is lower than the {start} it showed at the start.',{start:life.startOdometer}));
    const body=hasStart&&v.endOdometer!==''?{endOdometer:Number(v.endOdometer)}:{};
    for(const {day,i,entry} of missed)if(v['went-'+entry.stop.id]){
      const visitedAt=tickedAt(state.stops.get(day)||[],i);
      await keepChange({kind:'visit',trip:state.trip.id,day,id:entry.stop.id,visitedAt,name:entry.stop.name});entry.association={...entry.association,visitedAt};
    }
    await pushUnsent(); // a visit still on this device would be recorded as skipped
    await api(lifecycleUrl('complete'),json('POST',body));const hadCar=state.car?.linked;await loadTrips();toast('Trip marked done.');if(hadCar)openGarageReturn().catch(err=>toast(err.message));
  },(said?'<p class="field full">'+esc(said)+'</p>':'')
    +(missed.length?'<fieldset class="field full finish-stops"><legend class="label">'+esc(tl('Not marked visited'))+'</legend>'+missed.map(({entry:{stop}})=>'<label><input type="checkbox" name="went-'+esc(stop.id)+'"><span><strong>'+esc(stop.name)+'</strong><small class="muted">'+esc(tl('Tick it if you did go'))+'</small></span></label>').join('')+'</fieldset>':''));
  $('editor-fields').insertAdjacentHTML('beforeend','<div class="field full"><span class="label">'+esc(tl('Photos'))+'</span><div class="finish-photos"><span id="finish-photos">'+finishPhotos()+'</span>'+photoPicker()+'</div></div><p class="field full muted">'+esc(tl('You can add photos, notes and costs later too.'))+'</p>');
  $('editor-submit').textContent=tl('✓ Mark trip done');$('editor-cancel').textContent=tl('Not yet');$('editor').classList.add('sheet');
}
async function loadLifecycle(){const id=state.trip.id,life=await api('/api/trips/'+encodeURIComponent(id)+'/lifecycle').catch(()=>null);if(life&&state.trip?.id===id)state.lifecycle=life;}
async function reopenTrip(){
  const text=state.lifecycle?.startedAt?tl('It leaves the Journal and goes back to the trip menu as under way, so you can carry on driving. Its visits, photos, notes and costs stay.'):tl('It leaves the Journal and goes back to the trip menu as planned, since it was never started. Its visits, photos, notes and costs stay.');
  if(!(await askConfirm('Reopen this trip?',text+'\n\n'+tl('You don’t need to reopen it to add photos, notes or costs.'),'Reopen trip',false)))return;
  await api(lifecycleUrl('reopen'),json('POST',{}));await loadTrips();toast('Trip reopened.');
}
function renderFilters(){const html=['<button class="day-filter '+(state.filter==='all'?'active':'')+'" data-day="all">'+esc(tl('All days'))+'</button>'];state.days.forEach((d,i)=>html.push('<button class="day-filter '+(state.filter===d.id?'active':'')+'" data-day="'+esc(d.id)+'">'+esc(tl('Day {n}',{n:i+1}))+'</button>'));$('day-filters').innerHTML=html.join('');$('day-filters').querySelectorAll('[data-day]').forEach(b=>b.addEventListener('click',()=>{state.filter=b.dataset.day;state.selected=null;render();fitRoute();}));}
// The vehicle picked for this trip in the fuel estimate, else the first one.
// A vehicle's road needs set the least a trip using it may ask for: a car that needs sealed roads makes its trips avoid unsealed ones.
const SURFACE_RANK={any:0,unsealed_preferred:0,sealed_preferred:1,sealed_only:2};
const strictestSurface=(surface,vehicle)=>(SURFACE_RANK[vehicle?.roads]||0)>(SURFACE_RANK[surface]||0)?vehicle.roads:surface;
const FOOD_STOPS=new Set(['lunch','dinner','cafe']);
// A café is a meal when the visit is this long and its middle is at mealtime; a shorter one is a coffee. The same as in server/trips/schedule.ts.
const CAFE_MEAL_MINUTES=45;
const isMealAt=({category,durationMinutes:length},start,from,to)=>category==='cafe'?length>=CAFE_MEAL_MINUTES&&start+length/2>=from&&start+length/2<=to:FOOD_STOPS.has(category)&&start<=to&&start+length>=from;
// The meals a day is on the road for with no food stop at the time. Times are minutes after midnight; windows is [[meal,start,end],…].
function missingMeals(entries,legs,startMin,windows){
  const times=todayTimes(entries,legs,startMin),last=entries.length-1;
  const finish=last<0?startMin:times[last].planned+entries[last].stop.durationMinutes+legs.filter(l=>!l.toStopId).reduce((n,l)=>n+l.durationSeconds/60,0);
  return windows.filter(([,from,to])=>startMin<to&&finish>from&&!entries.some(({stop},i)=>isMealAt(stop,times[i].planned,from,to)));
}
// Each drive of a day, the one after the last stop included, with when it is planned to leave and arrive. Minutes after midnight.
function driveTimes(entries,legs,startMin){
  const times=todayTimes(entries,legs,startMin);
  return [...entries,null].map((entry,i)=>{
    const next=entry?.stop.id,leg=legs.find(l=>next?l.toStopId===next:!l.toStopId)||(next&&{toStopId:next});
    const leave=i?times[i-1].planned+entries[i-1].stop.durationMinutes:startMin;
    return {leg,leave,arrive:next?times[i].planned:leave+Math.ceil((leg?.durationSeconds||0)/60)};
  });
}
// The drive a meal goes into: the one under way nearest the middle of its window. Without one, it goes last on the day.
function mealDrive(entries,legs,startMin,from,to){
  const middle=(from+to)/2;
  let best={},nearest=Infinity;
  for(const {leg,leave,arrive} of driveTimes(entries,legs,startMin)){
    const off=Math.max(leave-middle,middle-arrive,0);
    // share: how much of that drive is done by then, from 0 to 1.
    if(off<nearest){nearest=off;best={leg,share:arrive>leave?Math.min(1,Math.max(0,(middle-leave)/(arrive-leave))):1};}
  }
  return best;
}
// The place a share of the way along a line of [latitude, longitude] points.
function pointAlong(points,share){
  const at=([latitude,longitude])=>({latitude,longitude}),lengths=points.slice(1).map((p,i)=>metresBetween(at(points[i]),at(p)));
  let left=lengths.reduce((a,b)=>a+b,0)*share;
  for(const [i,length] of lengths.entries()){
    if(left<=length&&length){const [a,b]=[points[i],points[i+1]],f=left/length;return at([a[0]+(b[0]-a[0])*f,a[1]+(b[1]-a[1])*f]);}
    left-=length;
  }
  return at(points.at(-1));
}
// When a day sets off: its own time, else the usual one from Settings. Minutes after midnight.
// A read-only link that leaves a drive out can't say when the day's stops are reached (NaN): the times would give away how long that drive is.
// With a time to arrive at, it sets off early enough for the day's drives and visits, though never before midnight (as startOf in server/trips/store.ts).
const dayStartMin=day=>day.untimed?NaN:day.arriveTime?Math.max(0,hm(day.arriveTime)-routeMinutes(day)):hm(day.startTime||prefs.dayStart)??540;
// From setting off to the end of a day: getting to its last stop, or to where the drive after that one goes.
function routeMinutes(day){
  const drives=driveTimes(state.stops.get(day.id)||[],state.legs.get(day.id)||[],0);
  return (drives.at(-1).leg?drives.at(-1):drives.at(-2))?.arrive||0;
}
// A day's one time, and whether that is when to leave or when to be there.
function dayTimeField(day,n){
  if(day.untimed)return '';
  const at=day.arriveTime;
  if(viewOnly())return '<span class="day-start">'+esc(at?tl('Arrives {time}',{time:fmtHm(hm(at))}):tl('Starts {time}',{time:fmtHm(dayStartMin(day))}))+'</span>';
  const option=(mode,label,on)=>'<button type="button" role="radio" aria-checked="'+on+'" tabindex="'+(on?0:-1)+'" data-day-mode="'+mode+'" data-day-id="'+esc(day.id)+'">'+esc(label)+'</button>';
  return '<span class="day-start"><span class="seg" role="radiogroup" aria-label="'+esc(tl('Day {n}: leave or arrive at this time',{n}))+'">'+option('startTime',tl('Depart at'),!at)+option('arriveTime',tl('Arrive at'),Boolean(at))+'</span>'
    +'<input type="time" required data-day-time="'+esc(day.id)+'" value="'+esc(at||day.startTime||prefs.dayStart)+'" aria-label="'+esc(at?tl('Day {n} arrival time',{n}):tl('Day {n} start time',{n}))+'"></span>';
}
function tooLongNote(day){
  const minutes=day.arriveTime?routeMinutes(day):0;
  return minutes>hm(day.arriveTime)&&!state.lifecycle?.outcome?'<div class="leg-warn day-weather-warn" role="note">⚠ '+esc(tl('Too much for one day: it takes {time}, so even leaving at midnight you arrive after {arrive}.',{time:fmtMinutes(minutes*60),arrive:fmtHm(hm(day.arriveTime))}))+'</div>':'';
}
const mealWindows=({lunchWindow:l,dinnerWindow:d})=>[['lunch',hm(l.start),hm(l.end)],['dinner',hm(d.start),hm(d.end)]];
function addMeal(dayId,meal){
  const [,from,to]=mealWindows(state.trip.preferences).find(w=>w[0]===meal);
  const {leg,share}=mealDrive(state.stops.get(dayId)||[],state.legs.get(dayId)||[],dayStartMin(state.days.find(d=>d.id===dayId)),from,to);
  const shape=leg?.geometry&&window.decodeTripPolyline?decodeTripPolyline(leg.geometry):[],ends=leg?.fromLocation?[leg.fromLocation,leg.toLocation].map(l=>[l.latitude,l.longitude]):[];
  const path=shape.length>1?shape:ends;
  openStopEditor(undefined,dayId,undefined,leg,meal,path.length?pointAlong(path,share):undefined);
}
function mealNote(day){
  const entries=state.stops.get(day.id)||[];
  if(state.lifecycle?.outcome||entries.every(e=>e.association.visitedAt))return '';
  const missing=missingMeals(entries,state.legs.get(day.id)||[],dayStartMin(day),mealWindows(state.trip.preferences));
  return missing.map(([meal,from,to])=>'<div class="leg-warn day-weather-warn" role="note">'+esc(meal==='lunch'?tl('No lunch stop between {from} and {to}.',{from:fmtHm(from),to:fmtHm(to)}):tl('No dinner stop between {from} and {to}.',{from:fmtHm(from),to:fmtHm(to)}))+' <button class="text-button" data-add-stop="'+esc(day.id)+'" data-meal="'+meal+'" aria-label="'+esc(meal==='lunch'?tl('Add a lunch stop'):tl('Add a dinner stop'))+'">'+esc(tl('＋ Add stop'))+'</button></div>').join('');
}
// What's wrong with getting to a stop at this time on this day (minutes after its midnight), going by its opening hours; '' when it's open or they aren't known.
function closedText(stop,day,arrive){
  if(!day.date||!Number.isFinite(arrive)||!stop.details?.openingHours)return '';
  const later=Math.floor(arrive/1440),at=arrive-later*1440,date=new Date(Date.parse(day.date+'T00:00:00Z')+later*864e5).toISOString().slice(0,10),open=openTimes(stop.details.openingHours,date);
  // A place to stay only has to be open when you get there.
  const leave=at+(stop.category==='accommodation'?0:stop.durationMinutes),now=open?.find(([from,to])=>at>=from&&at<to);
  if(!open||now&&leave<=now[1])return '';
  if(!open.length)return tl('Closed all day on {weekday}.',{weekday:new Date(date+'T00:00:00').toLocaleDateString(undefined,{weekday:'long'})});
  if(now)return tl('Closes at {time}, before your visit ends.',{time:fmtHm(now[1])});
  const next=open.find(([from])=>from>at);
  return next?tl('Closed when you get there. It opens at {time}.',{time:fmtHm(next[0])}):tl('Closed when you get there. It closes at {time}.',{time:fmtHm(open.at(-1)[1])});
}
function closedNote({stop,association},day,arrive){
  const text=association.visitedAt||state.lifecycle?.outcome?'':closedText(stop,day,arrive);
  return text?'<span class="leg-warn" role="note">⚠ '+esc(text)+'</span>':'';
}
// "No car for this trip" rules out the Garage ones, so none of them stands in as the default.
function tripVehicle(){if(window.tripShared)return;let id;try{id=JSON.parse(localStorage.getItem('trip-fuel:'+state.trip?.id)||'{}').vehicleId;}catch{}const all=state.car?.declined?prefs.vehicles.filter(v=>!v.garageId):prefs.vehicles;return all.find(v=>v.id===id)||(state.car?.linked&&all.find(v=>v.garageId===state.car.carId))||all[0];}
function rangeWarning(leg){
  const v=tripVehicle(),km=vehicleRangeKm(v);
  return km>0&&leg.distanceMetres>km*1000?'<span class="leg-warn" role="note">⚠ '+esc((isElectric(v.unit)?tl('Longer than the {vehicle}\'s range of {range}. Plan a charging stop on the way.',{vehicle:v.name,range:fmtDist(km*1000,0)}):tl('Longer than the {vehicle}\'s range of {range}. Plan a fuel stop on the way.',{vehicle:v.name,range:fmtDist(km*1000,0)})))+'</span>':'';
}
// A drive longer than the trip's "max drive in 1 go", with how many stops would break it up.
function longDriveNote(leg,day){
  const max=state.trip.preferences.maxLegMinutes*60;
  if(!(leg.durationSeconds>max)||state.lifecycle?.outcome||(state.stops.get(day.id)||[]).some(e=>e.stop.id===leg.toStopId&&e.association.visitedAt))return '';
  const n=Math.ceil(leg.durationSeconds/max)-1,time=fmtMinutes(max);
  return '<span class="leg-warn" role="note">⚠ '+esc(n===1?tl('Longer than {time} in 1 go. Add a stop in between.',{time}):tl('Longer than {time} in 1 go. Add at least {n} stops in between.',{time,n}))
    +(viewOnly()?'':' <button class="text-button" data-break-leg="'+esc(leg.id)+'" data-leg-day="'+esc(day.id)+'">'+esc(featureOn('ai')?tl('✦ Find a stop'):tl('＋ Add stop'))+'</button>')+'</span>';
}
// Offline trip: this trip's API answers, the app and the map tiles along its route go into the cache that web/sw.js falls back to
// when there is no signal. One trip at a time, for the signed-in person; cleared on sign-out.
const OFFLINE='trip-offline';
// OpenFreeMap's limits for one download (openfreemap.org/tos): 3,000 tiles, 50 MB and 4 requests at a time. Bytes are counted unpacked, so a save stays well inside.
const OFFLINE_TILES=2900,OFFLINE_BYTES=48e6,OPENFREEMAP='https://tiles.openfreemap.org';
const offlineInfo=()=>{try{return JSON.parse(localStorage.getItem(OFFLINE)||'null');}catch{return null;}};
async function clearOffline(){
  try{localStorage.removeItem(OFFLINE);}catch{}
  if(window.caches)await caches.delete(OFFLINE).catch(()=>{});
  for(const r of await navigator.serviceWorker?.getRegistrations?.().catch(()=>[])||[])await r.unregister().catch(()=>{});
}
function tileXY(lat,lon,z){const n=2**z,r=lat*Math.PI/180;return [(lon+180)/360*n,(1-Math.log(Math.tan(r)+1/Math.cos(r))/Math.PI)/2*n];}
// Tiles under the route at zooms 4 to 14 (a point every half tile so none is skipped), then 3×3 around each stop at 14, the closest there is: the map draws nearer views from it.
function routeTiles(paths,stops,max){
  const out=new Set(),add=(z,x,y)=>{const n=2**z;if(y>=0&&y<n)out.add(z+'/'+(((Math.floor(x)%n)+n)%n)+'/'+Math.floor(y));};
  for(let z=4;z<=14;z++)for(const path of paths)for(let i=0;i<path.length;i++){
    const [x,y]=tileXY(path[i][0],path[i][1],z);add(z,x,y);
    if(i){const [px,py]=tileXY(path[i-1][0],path[i-1][1],z),steps=Math.ceil(Math.max(Math.abs(x-px),Math.abs(y-py))*2);for(let k=1;k<steps;k++)add(z,px+(x-px)*k/steps,py+(y-py)*k/steps);}
  }
  for(const [lat,lon] of stops){const [x,y]=tileXY(lat,lon,14);for(const dx of [-1,0,1])for(const dy of [-1,0,1])add(14,x+dx,y+dy);}
  return [...out].slice(0,max);
}
// The fonts a style names, as its text-font has them: a list of names, or expressions holding such lists.
function styleFonts(style){
  const lists=v=>!Array.isArray(v)?[]:v.length&&v[0]!=='get'&&v.every(x=>typeof x==='string')?[v.join(',')]:v.flatMap(lists);
  return [...new Set(style.layers.flatMap(l=>lists(l.layout?.['text-font'])))];
}
// What both of the map's looks need besides the tiles: the style, its icons, its place list and the letters of Latin-script names.
async function styleFiles(){
  const files=new Set();
  for(const name of ['liberty','dark']){
    const url=OPENFREEMAP+'/styles/'+name,style=await fetch(url).then(r=>r.json());
    files.add(url);
    for(const sprite of [].concat(style.sprite||[]).map(s=>s.url||s))for(const end of ['.json','.png','@2x.json','@2x.png'])files.add(sprite+end);
    for(const source of Object.values(style.sources))if(source.url)files.add(source.url);
    for(const font of styleFonts(style))for(const range of ['0-255','256-511','8192-8447'])files.add(style.glyphs.replace('{fontstack}',encodeURIComponent(font)).replace('{range}',range));
  }
  return [...files];
}
async function saveOffline(progress){
  if(window.tripDemo)throw new Error(tl('The demo can\'t keep trips offline.'));
  if(!window.caches||!navigator.serviceWorker)throw new Error(tl('This browser can only keep a trip offline when the app is opened over HTTPS.'));
  const trip=state.trip,base='/api/trips/'+encodeURIComponent(trip.id);
  const paths=state.days.flatMap(d=>(state.legs.get(d.id)||[]).map(l=>l.geometry&&window.decodeTripPolyline?decodeTripPolyline(l.geometry):[[l.fromLocation.latitude,l.fromLocation.longitude],[l.toLocation.latitude,l.toLocation.longitude]]));
  const tiles=routeTiles(paths,state.days.flatMap(d=>(state.stops.get(d.id)||[]).map(e=>[e.stop.location.latitude,e.stop.location.longitude])),OFFLINE_TILES);
  await clearOffline();
  await navigator.serviceWorker.register('/sw.js');
  const cache=await caches.open(OFFLINE);
  // Straight from the server, past any older copy the browser still has.
  await cache.addAll(['/','/app.js','/polyline.js','/hours.js','/map.js','/styles.css','/phone.css','/admin-panels.js','/admin-panels.css'].map(path=>new Request(path,{cache:'reload'})));
  await cache.addAll(['https://unpkg.com/maplibre-gl@5.24.1/dist/maplibre-gl.js','https://unpkg.com/maplibre-gl@5.24.1/dist/maplibre-gl.css','/api/auth/me','/api/trips',base+'/days',...state.days.flatMap(d=>[base+'/days/'+encodeURIComponent(d.id)+'/stops',base+'/days/'+encodeURIComponent(d.id)+'/route-legs'])]);
  for(const path of ['/lifecycle','/journal','/costs'])await cache.add(base+path).catch(()=>{});
  let done=0,saved=0,bytes=0;const queue=[...tiles];
  for(const file of await styleFiles())await cache.add(file).catch(()=>{}); // a missing icon or letter doesn't spoil the map
  // "latest" stands for the map's version of the day, which is in each tile's address; web/sw.js looks tiles up the same way.
  await Promise.all([1,2,3,4].map(async()=>{while(queue.length&&bytes<OFFLINE_BYTES){
    const url=OPENFREEMAP+'/planet/latest/'+queue.shift()+'.pbf';
    try{const res=await fetch(url);if(res.ok){bytes+=(await res.clone().blob()).size;await cache.put(url,res);saved++;}}catch(err){if(err.name==='QuotaExceededError')throw err;}
    progress(++done,tiles.length);
  }}));
  try{localStorage.setItem('trip-last',trip.id);localStorage.setItem(OFFLINE,JSON.stringify({user:me.user?.id||'',trip:trip.id,name:trip.name,savedAt:new Date().toISOString(),tiles:saved}));}catch{}
  return saved;
}
function openOffline(){
  const saved=offlineInfo(),here=saved?.trip===state.trip.id;
  showDrawer(tl('Keep offline'),'<p class="muted">'+esc(tl('Keeps this trip and the map along its route on this device, for places with no signal. One trip at a time. Visits, notes and costs you add with no signal are saved once you\'re back in range. Other changes need a signal.'))+'</p>'
    +(saved?'<p class="offline-status">'+esc(here?tl('Saved {date}, with {tiles} map tiles.',{date:new Date(saved.savedAt).toLocaleString(),tiles:saved.tiles}):tl('{trip} is kept offline now. Keeping this trip replaces it.',{trip:saved.name}))+'</p>':'')
    +'<div class="stop-actions"><button class="primary-button" id="offline-save">'+esc(here?tl('Update'):tl('Keep this trip offline'))+'</button>'+(saved?'<button class="secondary-button" id="offline-clear">'+esc(tl('Remove from this device'))+'</button>':'')+'</div><p class="muted" id="offline-progress" role="status"></p>');
  $('offline-save').addEventListener('click',async()=>{
    $('offline-save').disabled=true;
    try{const tiles=await saveOffline((done,total)=>{const p=$('offline-progress');if(p)p.textContent=tl('Map tiles: {done} of {total}',{done,total});});toast(tl('Kept offline, with {tiles} map tiles.',{tiles}));openOffline();}
    catch(err){await clearOffline();toast(tl('Could not keep this trip offline: {error}',{error:err.message}));openOffline();}
  });
  $('offline-clear')?.addEventListener('click',()=>clearOffline().then(()=>{toast(tl('Removed from this device.'));openOffline();}));
}
// Changes made without signal: visits, journal notes and costs are kept on this device first and then sent, so one made out of range
// waits instead of being lost. Each names its own id, so a change sent twice, because the answer never came back, is saved once.
// A co-driver link has a list of its own: the trip's owner may use the same browser.
const UNSENT='trip-unsent'+(window.tripShared?':'+tripShared.drive:'');
const KEPT='No connection to Trip. This is kept on this device and saved when you\'re back in range.'; // i18n: labels
const allUnsent=()=>{try{const list=JSON.parse(localStorage.getItem(UNSENT)||'[]');return Array.isArray(list)?list:[];}catch{return [];}};
// Only the signed-in person's: someone else's on this browser wait for them. A read-only link has nobody's.
const unsent=()=>window.tripShared&&!tripShared.drive?[]:allUnsent().filter(e=>e.user===(me.user?.id||''));
function storeUnsent(list){localStorage.setItem(UNSENT,JSON.stringify(list));renderUnsent();}
// randomUUID is missing when Trip is opened over plain HTTP.
function newId(){return crypto.randomUUID?.()||'10000000-1000-4000-8000-100000000000'.replace(/[018]/g,c=>(c^crypto.getRandomValues(new Uint8Array(1))[0]&15>>c/4).toString(16));}
async function sendUnsent(e){
  const base='/api/trips/'+encodeURIComponent(e.trip),send=async(path,options)=>{
    const answer=await api(base+path,{...options,signal:AbortSignal.timeout(15000)});
    if(typeof answer?.json==='function')throw new Error('Not an answer from Trip'); // such as a Wi-Fi sign-in page: try again later
  };
  if(e.kind==='visit')return send('/days/'+encodeURIComponent(e.day)+'/stops/'+encodeURIComponent(e.id)+'/visited',json('PATCH',e.visitedAt?{visited:true,visitedAt:e.visitedAt}:{visited:false}));
  if(e.remove)return send('/'+e.kind+'/'+encodeURIComponent(e.id),{method:'DELETE'}).catch(err=>{if(err.status!==404)throw err;});
  const save=body=>send('/'+e.kind,json('POST',{...body,id:e.id}));
  // If its day was removed meanwhile, it is kept with the trip, as the day's other notes and costs were.
  return save(e.body).catch(err=>{if(err.status!==400||!e.body.dayId)throw err;const{dayId,...rest}=e.body;return save(rest);});
}
let unsentPush=null,unsentTimer=0;
/** Sends what is waiting, one at a time. What can't be sent now is tried again; what the server refuses is kept with the reason. */
function pushUnsent(){
  return unsentPush||=(async()=>{
    const tried=new Set();
    for(let e;!document.body.classList.contains('signed-out')&&(e=unsent().find(x=>!x.problem&&!tried.has(x.stamp)));){
      tried.add(e.stamp);let problem='';
      try{await sendUnsent(e);}
      catch(err){
        if(!err.status||err.status===401)break;
        if(err.status>=500||[408,429].includes(err.status)||err.challenge)continue;
        problem=err.status===404&&e.kind==='visit'?tl('This stop is no longer on that day.'):err.message;
      }
      storeUnsent(allUnsent().flatMap(x=>x.stamp!==e.stamp?[x]:problem?[{...x,problem}]:[]));
      if(!problem&&window.caches&&offlineInfo()?.trip===e.trip)caches.open(OFFLINE).then(c=>c.add('/api/trips/'+encodeURIComponent(e.trip)+(e.kind==='visit'?'/days/'+encodeURIComponent(e.day)+'/stops':'/'+e.kind))).catch(()=>{});
    }
  })().finally(()=>{unsentPush=null;clearTimeout(unsentTimer);if(unsent().some(e=>!e.problem))unsentTimer=setTimeout(pushUnsent,30000);});
}
/** Saves a visit, note or cost. Resolves to true once the server has it and false while it waits on this device; throws if it is refused. */
async function keepChange(change){
  const entry={...change,user:me.user?.id||'',stamp:newId()},same=e=>e.user===entry.user&&e.trip===entry.trip&&e.kind===entry.kind&&e.id===entry.id&&e.day===entry.day;
  const replaced=allUnsent().filter(same);
  try{storeUnsent([...allUnsent().filter(e=>!same(e)),entry]);}
  catch{await sendUnsent(entry);if(replaced.length)storeUnsent(allUnsent().filter(e=>!same(e)));return true;} // no room in this browser's storage: straight to the server, as nothing can be kept
  await pushUnsent();
  const left=unsent().find(e=>e.stamp===entry.stamp);
  if(left?.problem){storeUnsent([...allUnsent().filter(e=>e.stamp!==entry.stamp),...replaced]);throw new Error(left.problem);}
  return !left;
}
function showUnsentVisits(trip,stops,list){
  for(const e of list)if(e.trip===trip&&e.kind==='visit'&&!e.problem){const entry=(stops.get(e.day)||[]).find(x=>x.stop.id===e.id);if(entry)entry.association={...entry.association,visitedAt:e.visitedAt||undefined};}
}
/** The saved notes or costs of a trip, with what is still waiting on this device. */
function withUnsent(trip,kind,saved,list){
  const all=new Map(saved.map(x=>[x.id,x]));
  for(const e of list)if(e.trip===trip&&e.kind===kind){
    if(!e.remove)all.set(e.id,{...e.body,id:e.id,...(all.get(e.id)?.garageCarId?{garageCarId:all.get(e.id).garageCarId}:{})});
    else if(!e.problem)all.delete(e.id);
  }
  return [...all.values()];
}
const unsentText=e=>!e?'':e.problem?tl('⚠ Not saved: {reason}',{reason:e.problem}):tl('Waiting to be saved');
const unsentMark=id=>'<span class="unsent-mark" data-unsent="'+esc(id)+'">'+esc(unsentText(unsent().find(e=>e.id===id)))+'</span>';
// Photos wait the same way, in IndexedDB as they are too big for localStorage. photoQueue is this person's list, oldest first.
const KEPT_PHOTOS='No connection to Trip. Your photos are kept on this device and upload when you\'re back in range.'; // i18n: labels
let photoQueue=[],photoPush=null,photoTimer=0,photoDbOpen=null;
const photoDb=()=>photoDbOpen||=new Promise((resolve,reject)=>{const open=indexedDB.open('trip-photos',1);open.onupgradeneeded=()=>open.result.createObjectStore('waiting',{keyPath:'id'});open.onsuccess=()=>resolve(open.result);open.onerror=()=>{photoDbOpen=null;reject(open.error);};});
async function photoStore(act,mode='readwrite'){
  const db=await photoDb();
  return new Promise((resolve,reject)=>{const tx=db.transaction('waiting',mode),asked=act(tx.objectStore('waiting'));tx.oncomplete=()=>resolve(asked?.result);tx.onerror=tx.onabort=()=>reject(tx.error);});
}
async function readPhotoQueue(){
  if(window.tripShared||window.tripDemo)return;
  try{photoQueue=(await photoStore(s=>s.getAll(),'readonly')).filter(p=>p.user===(me.user?.id||'')).sort((a,b)=>a.at-b.at);}catch{/* this browser keeps none */}
  renderUnsent();
}
const uploadPhoto=p=>api('/api/trips/'+encodeURIComponent(p.trip)+'/photos',{method:'POST',headers:{'content-type':p.file.type,'x-photo-id':p.id,...(p.day?{'x-trip-day-id':p.day}:{})},body:p.file,signal:AbortSignal.timeout(300000)})
  .then(saved=>{if(saved?.id!==p.id)throw new Error('Not an answer from Trip');}); // such as a Wi-Fi sign-in page: try again later
const dropPhoto=async id=>{await photoStore(s=>{s.delete(id);});photoQueue=photoQueue.filter(p=>p.id!==id);renderUnsent();};
/** Uploads what is waiting, one at a time. A photo Trip refuses stays with the reason until it is discarded. */
function pushPhotos(progress=()=>{}){
  return photoPush||=(async()=>{
    const tried=new Set(),trips=new Set();
    for(let p;!document.body.classList.contains('signed-out')&&(p=photoQueue.find(x=>!x.problem&&!tried.has(x.id)));){
      tried.add(p.id);progress(tried.size);
      try{await uploadPhoto(p);trips.add(p.trip);await dropPhoto(p.id);}
      catch(err){
        if(!err.status||err.status===401)break;
        if(err.status>=500||[408,429].includes(err.status)||err.challenge)continue;
        p.problem=err.message;await photoStore(s=>{s.put(p);}).catch(()=>{});renderUnsent();
      }
    }
    if(trips.has(state.trip?.id))await loadPhotos().catch(()=>{});
  })().finally(()=>{photoPush=null;clearTimeout(photoTimer);if(photoQueue.some(p=>!p.problem))photoTimer=setTimeout(pushPhotos,30000);});
}
/** Keeps the chosen photos on this device, then uploads them, to one day if day is given. Resolves to the ids of the ones on the trip now, and what each refused one was refused for. */
async function addPhotos(files,day=''){
  const trip=state.trip.id,said=n=>n===1?tl('1 photo added.'):tl('{n} photos added.',{n}),failed=[],mine=[],added=[];
  const working=n=>toast(tl('Uploading {n} of {total}…',{n:Math.min(n,files.length),total:files.length}));
  for(const file of files){
    const p={id:newId(),user:me.user?.id||'',trip,name:file.name,at:Date.now(),file,...(day?{day}:{})};
    try{if(window.tripDemo)throw new Error();await photoStore(s=>{s.put(p);});photoQueue.push(p);mine.push(p);}
    catch{ // no room on this device, or a browser that keeps nothing: straight to the server
      working(files.indexOf(file)+1);
      try{await uploadPhoto(p);added.push(p.id);}catch(err){failed.push(tl('{file}: {error}',{file:file.name,error:err.message}));}
    }
  }
  renderUnsent();
  await photoPush;await pushPhotos(working);
  for(const p of mine.filter(p=>p.problem)){failed.push(tl('{file}: {error}',{file:p.name,error:p.problem}));await dropPhoto(p.id).catch(()=>{});}
  added.push(...mine.filter(p=>!p.problem&&!photoQueue.includes(p)).map(p=>p.id));
  const waiting=mine.filter(p=>photoQueue.includes(p)).length,done=said(files.length-failed.length-waiting);
  toast(waiting?KEPT_PHOTOS:failed.length?tl('{done} Not added: {failed}.',{done,failed:failed.length}):done);
  await loadPhotos().catch(()=>{});
  return {added,failed};
}
// A button that picks photos. The file field is inside it, so the whole button opens the picker.
const photoPicker=(kind='secondary-button')=>'<label class="'+kind+' photo-picker">'+icon('photos')+' '+esc(tl('Add photos'))+'<input type="file" accept="'+PHOTO_TYPES+'" multiple data-add-photos></label>';
document.addEventListener('change',e=>{
  if(!e.target.matches?.('[data-add-photos]')||!e.target.files.length)return;
  const files=[...e.target.files];e.target.value='';
  addPhotos(files,e.target.dataset.addPhotos).then(({added,failed})=>{
    if($('finish-photos')&&$('editor').open){$('finish-photos').innerHTML=finishPhotos();$('editor-error').textContent=failed.join(' ');}
    else if(added.length&&storyOpen())showPlaced(added,failed);
    else if(failed.length)openPhotos(failed);else if(!$('drawer').classList.contains('hidden')&&$('photo-list'))openPhotos();
  }).catch(err=>toast(err.message));
});
const waitingPhotos=()=>photoQueue.filter(p=>!p.problem);
function renderUnsent(){
  const list=unsent(),refused=list.filter(e=>e.problem).length,waiting=list.length-refused;
  const photos=waitingPhotos().length,refusedPhotos=photoQueue.length-photos;
  $('unsent').classList.toggle('hidden',!list.length&&!photoQueue.length);
  $('unsent').textContent=[refused?tl('⚠ Changes not saved: {n}',{n:refused}):'',waiting?tl('Changes waiting for signal: {n}',{n:waiting}):'',refusedPhotos?tl('⚠ Photos not added: {n}',{n:refusedPhotos}):'',photos?tl('Photos waiting for signal: {n}',{n:photos}):''].filter(Boolean).join(' · ');
  document.querySelectorAll('[data-unsent]').forEach(el=>{el.textContent=unsentText(list.find(e=>e.id===el.dataset.unsent));});
}
function openUnsent(){
  const list=unsent();
  if(!list.length&&!photoQueue.length){$('drawer').classList.add('hidden');toast('Everything is saved.');return;}
  const what=e=>e.kind==='visit'?(e.visitedAt?tl('Visited: {name}',{name:e.name}):tl('Not visited: {name}',{name:e.name})):e.remove?tl('Remove: {name}',{name:e.name}):e.kind==='journal'?tl('Note: {name}',{name:e.name}):tl('Cost: {name}',{name:e.name});
  const seen=photoQueue.map(p=>URL.createObjectURL(p.file)),photo=(p,i)=>'<figure><img src="'+esc(seen[i])+'" alt="'+esc(p.name)+'"><figcaption>'+esc([state.trips.find(t=>t.id===p.trip)?.name,p.problem?tl('⚠ Not saved: {reason}',{reason:p.problem}):tl('Waiting to be saved')].filter(Boolean).join(' · '))+'<span><button type="button" class="mini-button danger" data-photo-drop="'+esc(p.id)+'">'+esc(tl('Discard'))+'</button></span></figcaption></figure>';
  showDrawer(list.length?'Changes not saved yet':'Waiting for signal',(list.length?'<p class="muted">'+esc(tl('These are kept on this device and saved when Trip can be reached. Keep Trip open, or open it again once you have signal.'))+'</p>':'')
    +list.map(e=>'<div class="history-item"><strong>'+esc(what(e))+'</strong><p>'+esc([state.trips.find(t=>t.id===e.trip)?.name,unsentText(e)].filter(Boolean).join(' · '))+'</p>'+(e.problem?'<button type="button" class="mini-button danger" data-unsent-drop="'+esc(e.stamp)+'">'+esc(tl('Discard'))+'</button>':'')+'</div>').join('')
    +(photoQueue.length?'<p class="muted">'+esc(tl('Photos kept on this device: {n}. They upload by themselves when Trip is open and has signal.',{n:photoQueue.length}))+'</p><div class="photo-grid">'+photoQueue.map(photo).join('')+'</div>':'')
    +'<div class="stop-actions"><button type="button" class="primary-button" id="unsent-send">'+esc(tl('Try now'))+'</button></div>');
  $('unsent-send').addEventListener('click',async()=>{$('unsent-send').disabled=true;const mine=unsent().map(e=>e.stamp);storeUnsent(allUnsent().map(e=>mine.includes(e.stamp)?{...e,problem:undefined}:e));photoQueue.forEach(p=>delete p.problem);await Promise.all([pushUnsent(),pushPhotos()]);if($('unsent-send')?.isConnected)openUnsent();});
  $('drawer-content').querySelectorAll('.photo-grid img').forEach(img=>img.addEventListener('load',()=>URL.revokeObjectURL(img.src)));
  $('drawer-content').querySelectorAll('[data-photo-drop]').forEach(b=>b.addEventListener('click',async()=>{
    if(!await askConfirm('Discard this photo?',tl('Trip never got it, so it is only in your phone\'s own photos, if you saved it there.'),'Discard'))return;
    await dropPhoto(b.dataset.photoDrop).catch(err=>toast(err.message));openUnsent();
  }));
  $('drawer-content').querySelectorAll('[data-unsent-drop]').forEach(b=>b.addEventListener('click',async()=>{
    if(!await askConfirm('Discard this change?',tl('It was never saved, so it is gone from this device too. It can\'t be undone.'),'Discard'))return;
    storeUnsent(allUnsent().filter(e=>e.stamp!==b.dataset.unsentDrop));openUnsent();
  }));
}
$('unsent').addEventListener('click',openUnsent);
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&state.photoPin){state.placing=null;pickForPhoto(null);renderStory();}});
window.addEventListener('online',()=>{pushUnsent();pushPhotos();});
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'){pushUnsent();pushPhotos();}});
// Toll roads a leg uses, from the router's step classes; unknown (no tollMetres) shows nothing.
function tollNote(leg){
  if(!(leg.tollMetres>0))return '';
  const distance=fmtDist(leg.tollMetres);
  return '<span class="leg-warn" role="note">'+esc(prefs.avoidTolls?tl('Uses {distance} of toll road: the routing server found no way around it.',{distance}):tl('Uses {distance} of toll road.',{distance}))+'</span>';
}
// Route alternatives: other ways between a leg's two ends, drawn on the map; picking one saves it as the leg.
const ALT_COLOURS=['#2f63e0','#d9480f','#f2c200'];
// Not while the day's drives are worked out: a choice made then would be replaced.
const altButton=(leg,day)=>'<span class="leg-links"><button class="text-button alt-button" '+(!leg.id||state.mapping.has(day.id)?'disabled ':'')+'data-alt-leg="'+esc(leg.id)+'" data-alt-day="'+esc(day.id)+'">'+esc(tl('Other routes'))+'</button>'+(viewOnly()?'':'<button class="text-button alt-button" '+(leg.id?'':'disabled ')+'data-leg-stop="'+esc(leg.id)+'" data-leg-day="'+esc(day.id)+'" aria-label="'+esc(tl('Add a stop on this drive'))+'">'+esc(tl('＋ Stop'))+'</button>')+'</span>';
// Splits routes where they join or part, so road they share is drawn once, striped in each one's colour. Routing servers give shared road the same points.
function routeRuns(lines){
  const key=(a,b)=>[String(a),String(b)].sort().join('|'),users=new Map(),runs=[];
  lines.forEach((line,i)=>line.slice(1).forEach((p,j)=>{const k=key(line[j],p);users.set(k,(users.get(k)||new Set()).add(i));}));
  lines.forEach((line,i)=>{
    let run=null;
    line.slice(1).forEach((p,j)=>{
      const on=[...users.get(key(line[j],p))];
      if(run&&String(run.routes)===String(on))run.points.push(p);else runs.push(run={points:[line[j],p],routes:on,by:i});
    });
  });
  return runs.filter(run=>run.by===run.routes[0]);
}
// The lines for routes drawn together, each in its own colour. A road they share is striped in all of theirs.
const addStripedRoutes=(group,lines,colourOf,extra={})=>{
  const dash=2.3;
  for(const {points,routes:on} of routeRuns(lines))on.forEach((i,k)=>group.line(points,{colour:colourOf(i),width:6,opacity:.85,grow:1.5,...extra,...(on.length>1?{dash:k?[0,k*dash,dash,(on.length-1-k)*dash]:[dash,(on.length-1)*dash]}:{})}));
};
// The same mark stands on the map, where the toll or unsealed road is, and beside the choice's words for it.
const WARN_MARK='<span class="warn-mark" aria-hidden="true">!</span>';
const addWarnPin=(group,at,title)=>group.pin(at,'<div class="warn-mark map-warn">!</div>',{title,size:[24,24],order:2});
// What a choice in Other routes says about unsealed roads: undefined while asking, false when the check failed.
const altUnsealed=metres=>metres===undefined?esc(tl('Checking for unsealed roads…')):metres===false?esc(tl('Couldn’t check this route for unsealed roads.'))+' <button class="text-button" data-alt-retry>'+esc(tl('Try again'))+'</button>':metres<100?esc(tl('No unsealed roads found.')):'<span class="leg-warn">'+WARN_MARK+esc(tl('About {distance} on unsealed roads.',{distance:fmtDist(metres)}))+'</span>';
// What Other routes found for a drive, by its two ends, so the itinerary can say how the drive compares without asking again. Kept 30 days in this browser.
const COMPARED='trip-compared',driveKey=leg=>[leg.fromLocation,leg.toLocation].map(p=>p.latitude.toFixed(5)+','+p.longitude.toFixed(5)).join('|');
function comparedRoutes(){try{return Object.fromEntries(Object.entries(JSON.parse(localStorage.getItem(COMPARED)||'{}')).filter(([,drive])=>drive.at>Date.now()-30*86400000&&Array.isArray(drive.routes)));}catch{return {};}}
function saveCompared(leg,routes,unsealed){
  try{localStorage.setItem(COMPARED,JSON.stringify({...comparedRoutes(),[driveKey(leg)]:{at:Date.now(),routes:routes.map((r,i)=>({metres:r.distanceMetres,seconds:r.durationSeconds,toll:r.tollMetres>0,unsealed:unsealed[i]}))}}));}catch{}
  renderSidebar();
}
// How a drive compares: its time, and its unsealed road ('least', 'less' when another has less, undefined when not every route could be checked).
function compareDrive(leg,metres){
  const routes=leg.geometry&&comparedRoutes()[driveKey(leg)]?.routes;
  if(!routes?.length)return {};
  const own=routes.find(r=>r.metres===leg.distanceMetres&&r.seconds===leg.durationSeconds)?.unsealed??metres;
  // Under a minute, or 100 m, apart is the same.
  const faster=routes.filter(r=>r.seconds<=leg.durationSeconds-60);
  return {time:!faster.length?'fastest':!(leg.tollMetres>0)&&faster.every(r=>r.toll)?'toll':'faster',
    unsealed:routes.some(r=>r.unsealed<=own-100)?'less':routes.every(r=>Number.isFinite(r.unsealed))?'least':undefined};
}
function routeTag(leg){
  const {time}=compareDrive(leg);
  return time?' <span class="route-tag'+(time==='fastest'?'':' is-faster')+'">'+esc(time==='fastest'?tl('Fastest route'):time==='toll'?tl('Faster route available, with tolls'):tl('Faster route available'))+'</span>':'';
}
function closeAlternatives(){if(!state.alt)return;state.alt.remove();state.altRoads.remove();state.alt=state.altHover=null;state.layers.show(true);}
async function openAlternatives(dayId,legId){
  const legs=state.legs.get(dayId)||[],leg=legs.find(l=>l.id===legId);if(!leg)return;
  const res=await api('/api/providers/route-alternatives',json('POST',{from:leg.fromLocation,to:leg.toLocation,options:{avoidTolls:false,roadSurface:'any'},maxAlternatives:3}));
  const routes=(res?.data||[]).filter(r=>r.geometry);
  if(!routes.length){toast(tl('No other routes were found.'));return;}
  showDrawer(tl('Other routes'),'<p class="muted">'+esc(tl('{from} to {to}. Now: {now}.',{from:leg.fromLocation.label,to:leg.toLocation.label,now:legSummary(leg)}))+'</p>'+routes.map((r,i)=>'<div class="history-item alt-route" data-alt-route="'+i+'" style="--road:'+ALT_COLOURS[i%3]+'"><strong><span class="alt-swatch" style="background:'+ALT_COLOURS[i%3]+'"></span>'+esc(tl('Route {n}',{n:i+1}))+'</strong><p>'+esc(fmtDist(r.distanceMetres)+' · '+fmtMinutes(r.durationSeconds))+(r.geometry===leg.geometry?' · '+esc(tl('the one you have')):'')+'</p>'+(r.tollMetres>0?'<p><span class="leg-warn">'+WARN_MARK+esc(tl('Uses {distance} of toll road.',{distance:fmtDist(r.tollMetres)}))+'</span></p>':'')+(state.unsealedOff||!window.decodeTripPolyline?'':'<p data-alt-unsealed="'+i+'" role="status">'+altUnsealed()+'</p>')+'<div class="stop-actions"><button class="mini-button" data-alt-use="'+i+'"'+(r.geometry===leg.geometry?' disabled':'')+'>'+esc(tl('Use this route'))+'</button></div></div>').join(''));
  if(state.map&&window.decodeTripPolyline){
    closeRoad();
    // Only this drive: its choices and its two ends, in place of the trip.
    closeAlternatives();closeIdeas();state.layers.show(false);state.alt=state.map.group();const roads=state.altRoads=state.map.group();
    const paths=routes.map((r,i)=>{const points=decodeTripPolyline(r.geometry);return {i,points};}),cards=[...document.querySelectorAll('[data-alt-route]')];
    // on: the choices the mouse is over, on the map or in the list, drawn over the others. Every choice at once stands out from nothing.
    let shown='';
    const show=on=>{
      if(on.length===paths.length)on=[];
      if(shown===String(on))return;
      shown=String(on);roads.clear();
      if(on.length)paths.forEach((p,i)=>{if(!on.includes(i))roads.line(p.points,{colour:ALT_COLOURS[i%3],width:6,opacity:.3,grow:1.5});});
      addStripedRoutes(roads,(on.length?on:paths.map(p=>p.i)).map(i=>paths[i].points),i=>ALT_COLOURS[(on.length?on[i]:i)%3],on.length?{width:7,opacity:1}:{});
      cards.forEach((card,i)=>card.classList.toggle('on-road',on.includes(i)));
    };
    addStripedRoutes(roads,paths.map(p=>p.points),i=>ALT_COLOURS[i%3]);
    state.altHover=at=>show(at?roadsAt(at,paths).map(p=>p.i):[]);
    cards.forEach((card,i)=>{for(const [event,on] of [['mouseenter',[i]],['focusin',[i]],['mouseleave',[]],['focusout',[]]])card.addEventListener(event,()=>{if(state.altRoads===roads)show(on);});});
    addEndPin(state.alt,leg.fromLocation,'▶',tl('Start: {place}',{place:shortPlace(leg.fromLocation)}));addEndPin(state.alt,leg.toLocation,'⚑',tl('Destination: {place}',{place:shortPlace(leg.toLocation)}));
    routes.forEach((r,i)=>(r.tollAt||[]).forEach(at=>addWarnPin(state.alt,at,tl('Route {n}: toll road',{n:i+1}))));
    state.map.fit([...roads.points,...state.alt.points],{padding:mapPadding()});
  }
  const drawn=state.alt,unsealed=[];
  // One request for every choice still unknown: a public server turns away several at once.
  let unknown=[...document.querySelectorAll('[data-alt-unsealed]')].map(p=>({p,i:Number(p.dataset.altUnsealed)}));
  const checkUnsealed=async retry=>{
    const asked=unknown;unknown=[];
    if(!asked.length){saveCompared(leg,routes,unsealed);return;}
    asked.forEach(({p})=>{p.innerHTML=altUnsealed();});
    let found=[];
    try{found=await unsealedOn(asked.map(({i})=>decodeTripPolyline(routes[i].geometry)),Math.max(...asked.map(({i})=>routes[i].distanceMetres)));}
    catch(err){if(featureOff(err)){state.unsealedOff=true;asked.forEach(({p})=>p.remove());saveCompared(leg,routes,unsealed);return;}if(retry)toast(err.message);}
    asked.forEach((row,k)=>{
      const {p,i}=row;
      p.innerHTML=altUnsealed(found[k]?sumMetres(found[k]):false);
      if(found[k])unsealed[i]=sumMetres(found[k]);
      if(!found[k]){unknown.push(row);p.querySelector('[data-alt-retry]').addEventListener('click',()=>checkUnsealed(true));return;}
      if(drawn&&drawn===state.alt)found[k].filter(s=>s.metres>=100).forEach(s=>addWarnPin(drawn,s.at,tl('Route {n}: {distance} unsealed',{n:i+1,distance:fmtDist(s.metres)})));
    });
    saveCompared(leg,routes,unsealed);
  };
  checkUnsealed();
  document.querySelectorAll('[data-alt-use]').forEach(b=>b.addEventListener('click',async()=>{
    const r=routes[Number(b.dataset.altUse)],keep=({id,dayId:_d,tripDayId:_t,...rest})=>rest;
    const next=legs.map(l=>l.id===legId?{...keep(l),distanceMetres:r.distanceMetres,durationSeconds:r.durationSeconds,provider:r.provider,calculatedAt:r.calculatedAt,geometry:r.geometry,tollMetres:r.tollMetres}:keep(l));
    try{const out=await api('/api/trips/'+encodeURIComponent(state.trip.id)+'/days/'+encodeURIComponent(dayId)+'/route-legs',json('PUT',{legs:next}));state.legs.set(dayId,out.routeLegs||[]);$('drawer').classList.add('hidden');closeAlternatives();render();toast(tl('Route changed.'));}catch(err){toast(err.message);}
  }));
}
const samePlace=(a,b)=>Boolean(a&&b)&&Math.abs(a.latitude-b.latitude)<1e-6&&Math.abs(a.longitude-b.longitude)<1e-6;
function legSummary(leg){const text=fmtDist(leg.distanceMetres)+' · '+fmtMinutes(leg.durationSeconds);return leg.provider==='straight-line'?tl('≈ {estimate} · straight line',{estimate:text}):text;}
// A day's drives while the routing server works them out: the ones already known between the same two places, and a straight-line guess (pending) for the rest, so times and totals stay close.
// Its points are the ones server/trips/route-refresh.ts uses.
function guessLegs(dayId){
  const {trip,days}=state,idx=days.findIndex(d=>d.id===dayId),day=days[idx],known=[...state.legs.values()].flat().filter(l=>!l.pending);
  const end=day.endLocation||(idx===days.length-1?trip.endLocation||trip.startLocation:null);
  const points=[{at:dayStart(idx)},...(state.stops.get(dayId)||[]).map(({stop})=>({at:stop.location,id:stop.id})),...(end?[{at:end}]:[])];
  state.legs.set(dayId,points.slice(1).flatMap((to,i)=>{
    const from=points[i];if(samePlace(from.at,to.at))return [];
    const metres=metresBetween(from.at,to.at),same=known.find(l=>samePlace(l.fromLocation,from.at)&&samePlace(l.toLocation,to.at));
    return [{...(same||{pending:true,distanceMetres:metres,durationSeconds:metres/(60/3.6),provider:'straight-line',calculatedAt:new Date().toISOString()}),fromStopId:from.id,toStopId:to.id,fromLocation:from.at,toLocation:to.at}];
  }));
}
// Works out the drives again for a day and the ones it leads to: through any days with no stops, up to the next one with some.
// The itinerary shows guesses at once and each day's roads as they come, so nothing needs to wait for this.
function refreshLegs(dayId){
  const i=Math.max(0,state.days.findIndex(d=>d.id===dayId)),next=state.days.findIndex((d,j)=>j>i&&state.stops.get(d.id)?.length);
  for(const day of state.days.slice(i,next<0?undefined:next+1)){state.mapping.set(day.id,{tripId:state.trip.id});guessLegs(day.id);}
  render();
  return mapRun||=mapDays();
}
let mapRun=null;
const mapped=new Map(); // drives worked out since a trip last began to load
async function mapDays(){
  try{while(state.mapping.size){
    // Changes are saved first: the server works from the saved stops.
    let saves;do{saves=stopMoves;await saves;}while(saves!==stopMoves);
    const [[dayId,job]]=state.mapping;let legs;
    try{legs=(await api('/api/trips/'+encodeURIComponent(job.tripId)+'/days/'+encodeURIComponent(dayId)+'/route-legs/refresh'+(prefs.avoidTolls?'':'?tolls=allow'),{method:'POST'})).routeLegs||[];}catch{/* the guesses stay */}
    if(state.mapping.get(dayId)!==job)continue; // changed again meanwhile
    state.mapping.delete(dayId);if(legs)mapped.set(dayId,legs);
    if(state.trip?.id!==job.tripId||!state.days.some(d=>d.id===dayId))continue;
    if(legs)state.legs.set(dayId,legs);
    render();
  }}finally{mapRun=null;}
}
const spinner=()=>'<span class="spinner" role="img" aria-label="'+esc(tl('Working out the route'))+'"></span>';
function legRow(leg,day,to=''){
  const busy=leg.pending&&state.mapping.has(day.id);
  return '<div class="leg-row"><span>↳ '+(to?esc(to)+' · ':'')+(busy?spinner()+' ≈ '+esc(fmtDist(leg.distanceMetres)+' · '+fmtMinutes(leg.durationSeconds)):legSummary(leg))+'</span>'+routeTag(leg)+altButton(leg,day)+(busy?'':longDriveNote(leg,day)+rangeWarning(leg)+tollNote(leg)+unsealedLegNote(leg,day))+'</div>';
}
// The last day ends with the drive to the destination, or home on a loop, even with no stops. New trips, and trips from before that was counted, get it when they're opened.
// So does a day with its own end, such as the night away on a round trip, and a day whose drives don't follow its stops, as in a version saved while they were being worked out.
async function addEndLeg(){
  const trip=state.trip,last=state.days[state.days.length-1];
  if(viewOnly()||state.lifecycle?.outcome)return;
  for(const [i,day] of state.days.entries()){
    const end=day.endLocation||(day===last?trip.endLocation||trip.startLocation:null),legs=(state.legs.get(day.id)||[]).filter(l=>!samePlace(l.fromLocation,l.toLocation));
    const points=[{at:dayStart(i)},...(state.stops.get(day.id)||[]).map(({stop})=>({at:stop.location,id:stop.id})),...(end?[{at:end}]:[])];
    const drives=points.slice(1).map((to,k)=>({from:points[k].at,to})).filter(d=>!samePlace(d.from,d.to.at));
    if(legs.length!==drives.length||drives.some(d=>!legs.some(l=>l.toStopId===d.to.id&&samePlace(l.fromLocation,d.from))))refreshLegs(day.id);
  }
}
function googleMapsStopUrl(stop){
  const url=new URL('https://www.google.com/maps/search/');
  url.searchParams.set('api','1');
  url.searchParams.set('query',stop.location.latitude+','+stop.location.longitude);
  return url.toString();
}
// By name around its position, so Google shows the place itself with its photos, not a bare pin.
const googleMapsPlaceUrl=(name,at)=>'https://www.google.com/maps/search/'+encodeURIComponent(name)+'/@'+at.latitude+','+at.longitude+',15z';
// Where a day sets off: its own start, else where the days before it finished, else the trip's start (as in server/trips/route-refresh.ts).
function dayStart(idx){
  let from=state.days[idx].startLocation;
  for(let i=idx-1;i>=0&&!from;i--)from=state.days[i].endLocation||state.stops.get(state.days[i].id)?.at(-1)?.stop.location;
  return from||state.trip.startLocation;
}
// fromHere: no origin, so Google sets off from where the phone is, to the stops still to visit.
function googleMapsRouteUrls(day,fromHere=false){
  const entries=(state.stops.get(day.id)||[]).filter(e=>!fromHere||!e.association.visitedAt);
  if(!state.trip)return[];
  const dayIndex=state.days.findIndex(item=>item.id===day.id);
  // Unknown on a read-only link that leaves it out: directions then begin at the first stop.
  const from=dayStart(dayIndex),start=from||entries[0]?.stop.location;
  const lastStop=entries.length?entries[entries.length-1].stop:undefined;
  const end=day.endLocation||(dayIndex===state.days.length-1&&state.trip.endLocation?state.trip.endLocation:lastStop?.location);
  if(!start||!end)return[];
  const allPoints=[...(fromHere?[]:[start]),...entries.map(entry=>entry.stop.location),end];
  const points=allPoints.filter((point,index)=>index===0||point.latitude!==allPoints[index-1].latitude||point.longitude!==allPoints[index-1].longitude);
  if(fromHere)points.unshift(null);
  if(points.length<2)return from||!entries.length?[]:[googleMapsStopUrl(entries[0].stop)];
  const urls=[];
  const maxPoints=5; // origin + up to three mobile-safe waypoints + destination
  for(let first=0;first<points.length-1;){
    const last=Math.min(first+maxPoints-1,points.length-1);
    const segment=points.slice(first,last+1);
    const url=new URL('https://www.google.com/maps/dir/');
    url.searchParams.set('api','1');
    if(segment[0])url.searchParams.set('origin',segment[0].latitude+','+segment[0].longitude);
    url.searchParams.set('destination',segment[segment.length-1].latitude+','+segment[segment.length-1].longitude);
    url.searchParams.set('travelmode','driving');
    if(prefs.avoidTolls)url.searchParams.set('avoid','tolls');
    if(segment.length>2)url.searchParams.set('waypoints',segment.slice(1,-1).map(point=>point.latitude+','+point.longitude).join('|'));
    urls.push(url.toString());
    first=last;
  }
  return urls;
}
// Shown at once; sending it can take a while on a weak signal. said: null when the message has been shown already.
async function toggleStopVisited(dayId,stopId,said='Stop marked visited'){
  const entry=(state.stops.get(dayId)||[]).find(item=>item.stop.id===stopId);
  if(!entry||!state.trip)return;
  const before=entry.association,visitedAt=before.visitedAt?null:new Date().toISOString();
  const show=association=>{entry.association=association;renderSidebar();renderMap();};
  show({...before,visitedAt:visitedAt||undefined});
  keepChange({kind:'visit',trip:state.trip.id,day:dayId,id:stopId,visitedAt,name:entry.stop.name})
    .then(saved=>{if(said)toast(!saved?KEPT:visitedAt?said:'Visit status cleared');},err=>{show(before);toast(err.message);});
}
// A place marked visited on another trip, on a stop that isn't marked visited on this one.
const visitedBeforeText=v=>tl('Visited on {date}, on the trip {trip}',{date:new Date(v.visitedAt).toLocaleDateString(),trip:v.tripName});
const visitedBeforeBadge=v=>v?'<span class="visited-badge before" title="'+esc(visitedBeforeText(v))+'">'+esc(tl('Visited before'))+'</span>':'';
// The stop being dragged in the list, if any. on: it has left its place; stale: the list has to be drawn again once it lands.
let stopDrag=null;
function renderSidebar(){
  if(stopDrag?.on){stopDrag.stale=true;return;}
  const trip=state.trip;
  const days=activeDays();
  const stats=totalStats(days);
  const allEntries=state.days.flatMap(day=>state.stops.get(day.id)||[]);
  const visitedCount=allEntries.filter(entry=>Boolean(entry.association.visitedAt)).length;
  $('duplicate-trip').disabled=!trip;renderLifecycle();
  $('trip-heading').textContent=trip?.name||'Your trips';
  document.body.classList.toggle('view-only',viewOnly());
  $('trip-stats').innerHTML=trip?'<span class="stat">'+esc(fmtDist(stats.metres,0))+' · '+fmtMinutes(stats.seconds)+' · '+esc(tl('{n} stops',{n:allEntries.length}))+(allEntries.length&&(!window.tripShared||tripShared.drive)?' · '+esc(tl('{visited}/{total} ✓',{visited:visitedCount,total:allEntries.length})):'')+(days.some(d=>state.mapping.has(d.id))?' '+spinner():'')+'</span>':'';
  if(!trip){$('stop-list').innerHTML='<div class="empty-state">'+esc(tl('No trips yet.'))+'<br>'+esc(tl('Create a trip to start planning your route.'))+'<p><button id="empty-new-trip" class="primary-button">'+esc(tl('＋ New trip'))+'</button></p></div>';$('empty-new-trip').addEventListener('click',openNewTrip);return;}
  const query=$('stop-search').value.trim().toLowerCase();
  const addDayButton='<button id="add-day" class="dashed-button">'+esc(tl('＋ Add day'))+'</button>';
  const html=[],span=daySpan(trip.startDate,trip.endDate);
  if(state.filter==='all'&&span&&state.days.length&&span!==state.days.length&&!viewOnly()&&!state.lifecycle?.outcome)html.push('<div class="leg-warn day-count" role="note">'+esc(tl('Days in this trip: {days}. Days its dates cover: {span}.',{days:state.days.length,span}))+' '+(span>state.days.length?'<button class="text-button" id="add-missing-days">'+esc(tl('Add the missing days'))+'</button>':'<button class="text-button" id="change-dates">'+esc(tl('Change the dates'))+'</button>')+'</div>');
  for(const day of days){
    const idx=state.days.indexOf(day);
    const entries=state.stops.get(day.id)||[];
    const legs=state.legs.get(day.id)||[];
    const removeDayButton=state.days.length>1?'<button class="mini-button danger" data-remove-day="'+esc(day.id)+'" aria-label="'+esc(tl('Remove day {n}',{n:idx+1}))+'">'+esc(tl('Remove day'))+'</button>':'';
    const checks=[]; // checks still running or failed: below the day's stops, out of the way of the plan
    html.push('<div class="day-heading"><span class="day-dot" style="--day:'+colour(day)+'"></span>'+esc(tl('Day {n}',{n:idx+1}))+removeDayButton+dayTimeField(day,idx+1)+'</div>'+tooLongNote(day)+roadNote(day)+dayWeather(day,entries)+fuelGap(day,checks)+unsealedNote(day,checks)+mealNote(day)+dayPhotos(day));
    const times=todayTimes(entries,legs,dayStartMin(day)),ends=dayEnds(idx);
    if(!query)html.push(dayEndRow('▶',day,ends.from,day.untimed?tl('Start'):tl('Start · {time}',{time:fmtHm(dayStartMin(day))})));
    entries.forEach((entry,i)=>{
      const s=entry.stop;
      if(query&&!s.name.toLowerCase().includes(query)&&!(s.notes||'').toLowerCase().includes(query))return;
      const incoming=legs.find(leg=>leg.toStopId===s.id);
      if(incoming)html.push(legRow(incoming,day));
      else if(i>0)html.push('<div class="leg-row"><span>↳ '+esc(tl('Route estimate unavailable'))+'</span></div>');
      const selected=state.selected===s.id,visited=Boolean(entry.association.visitedAt);
      html.push('<article class="stop-card '+(selected?'selected ':'')+(visited?'visited':'')+'" data-stop="'+esc(s.id)+'" data-on-day="'+esc(day.id)+'" style="--day:'+colour(day)+'"><span class="stop-number">'+(i+1)+'</span><div class="stop-main"><div class="stop-title"><span>'+esc(iconFor[s.category]||'•')+' '+esc(s.name)+(visited?'<small class="visited-badge">✓ '+esc(tl('Visited'))+'</small>':'')+'</span><span class="stop-order"><button class="mini-button" data-up="'+esc(s.id)+'" data-day-id="'+esc(day.id)+'" aria-label="'+esc(tl('Move up'))+'" '+(i===0?'disabled':'')+'>↑</button><button class="mini-button" data-down="'+esc(s.id)+'" data-day-id="'+esc(day.id)+'" aria-label="'+esc(tl('Move down'))+'" '+(i===entries.length-1?'disabled':'')+'>↓</button></span></div><div class="stop-meta">'+(plannedStop(times[i].planned,s.durationMinutes)?'<strong class="stop-time">'+esc(plannedStop(times[i].planned,s.durationMinutes))+'</strong> · ':'')+esc(tl(categories[s.category]||s.category))+(s.location.label&&s.location.label!==s.name?' · '+esc(s.location.label):'')+(visited?'':visitedBeforeBadge(entry.visitedBefore))+'</div>'+(bookingText(s)?'<div class="stop-meta">'+esc(bookingText(s))+'</div>':'')+lateNote(entry,times[i].planned)+closedNote(entry,day,times[i].planned)+(s.notes?'<p class="stop-notes">'+esc(s.notes)+'</p>':'')+'<div class="stop-actions"><button class="mini-button" data-visited="'+esc(s.id)+'" data-day-id="'+esc(day.id)+'" aria-pressed="'+visited+'">'+esc(tl(visited?'Undo visit':'Mark visited'))+'</button><button class="mini-button" data-edit="'+esc(s.id)+'">'+esc(tl('Edit'))+'</button><button class="mini-button danger" data-delete="'+esc(s.id)+'" data-day-id="'+esc(day.id)+'">'+esc(tl('Remove'))+'</button></div></div></article>');
    });
    const last=entries[entries.length-1]?.stop;
    // On a day with no stops this is the whole day's drive, from where the day before ended.
    const returnLeg=legs.find(leg=>leg.fromStopId===last?.id&&!leg.toStopId);
    if(returnLeg)html.push(legRow(returnLeg,day,samePlace(returnLeg.toLocation,trip.startLocation)?tl('Return'):tl('To {place}',{place:shortPlace(returnLeg.toLocation)})));
    if(!query)html.push('<div class="list-adds"><button class="dashed-button" data-add-stop="'+esc(day.id)+'">'+esc(tl('＋ Add stop'))+'</button>'+(idx===state.days.length-1?addDayButton:'')+(canReorder([day])?'<button class="dashed-button" data-best-order="'+esc(day.id)+'" aria-label="'+esc(tl('Best order for day {n}',{n:idx+1}))+'">'+esc(tl('⇅ Best order'))+'</button>':'')+'</div>');
    if(!query)html.push(dayEndRow('⚑',day,ends.to,returnLeg&&!day.untimed?tl('End · {time}',{time:fmtHm((last?times.at(-1).planned+last.durationMinutes:dayStartMin(day))+Math.ceil(returnLeg.durationSeconds/60))}):tl('End')));
    if(last&&!query&&state.days.indexOf(day)<state.days.length-1)html.push('<div class="stay-row">'+(last.category==='accommodation'
      ?'🛏 '+esc(tl('Staying at {place}',{place:last.name}))+' <button class="text-button" data-stay="'+esc(day.id)+'">'+esc(tl('Change'))+'</button>'
      :'<button class="text-button" data-stay="'+esc(day.id)+'">🛏 '+esc(tl('Where to stay tonight'))+'</button>')+'</div>');
    html.push(...checks);
  }
  if(state.filter==='all'&&!query&&state.days.length>1&&canReorder(state.days))html.push('<div class="list-adds"><button class="dashed-button" data-best-order="">'+esc(tl('⇅ Best order for the whole trip'))+'</button></div>');
  $('stop-list').innerHTML=(html.join('')||'<div class="empty-state">'+esc(tl('No stops match your search, or this day has no stops yet.'))+'</div>')
    +(state.days.length?'':'<div class="list-adds">'+addDayButton+'</div>');
  $('stop-list').querySelectorAll('[data-add-stop]').forEach(b=>b.addEventListener('click',()=>b.dataset.meal?addMeal(b.dataset.addStop,b.dataset.meal):openStopEditor(undefined,b.dataset.addStop)));
  $('stop-list').querySelectorAll('[data-best-order]').forEach(b=>b.addEventListener('click',async()=>{const label=b.textContent;b.disabled=true;b.textContent=tl('Working it out…');try{await openBestOrder(b.dataset.bestOrder);}catch(err){toast(err.message);}b.disabled=false;b.textContent=label;}));
  $('add-day')?.addEventListener('click',()=>addDay().catch(err=>toast(err.message)));
  $('add-missing-days')?.addEventListener('click',async()=>{try{checkSpan(trip.startDate,trip.endDate);await growDays(span);await loadTrips();toast('Days added');}catch(err){toast(err.message);}});
  $('change-dates')?.addEventListener('click',openTripSettings);
  $('stop-list').querySelectorAll('[data-remove-day]').forEach(b=>b.addEventListener('click',()=>removeDay(b.dataset.removeDay).catch(err=>toast(err.message))));
  $('stop-list').querySelectorAll('[data-day-time]').forEach(input=>input.addEventListener('change',()=>{
    const id=input.dataset.dayTime;
    setDayTime(id,state.days.find(d=>d.id===id)?.arriveTime?'arriveTime':'startTime',input.value).catch(err=>{toast(err.message);renderSidebar();});
  }));
  $('stop-list').querySelectorAll('[data-day-mode]').forEach(b=>{
    b.addEventListener('click',()=>switchDayTime(b.dataset.dayId,b.dataset.dayMode).catch(err=>{toast(err.message);renderSidebar();}));
    b.addEventListener('keydown',e=>{if(!e.key.startsWith('Arrow'))return;e.preventDefault();(b.nextElementSibling||b.previousElementSibling).click();});
  });
  $('stop-list').querySelectorAll('[data-stop]').forEach(el=>el.addEventListener('click',()=>{focusStop(el.dataset.stop);openStopDetails(el.dataset.stop);}));
  $('stop-list').querySelectorAll('[data-open-photos]').forEach(b=>b.addEventListener('click',()=>openPhotos().catch(err=>toast(err.message))));
  $('stop-list').querySelectorAll('[data-retry-check]').forEach(b=>b.addEventListener('click',()=>{state[b.dataset.retryCheck].delete(b.dataset.key);renderSidebar();}));
  $('stop-list').querySelectorAll('[data-stay]').forEach(b=>b.addEventListener('click',()=>openStay(b.dataset.stay).catch(err=>toast(err.message))));
  $('stop-list').querySelectorAll('[data-edit-end]').forEach(b=>b.addEventListener('click',()=>openEndEditor(b.dataset.dayId,b.dataset.editEnd)));
  $('stop-list').querySelectorAll('[data-leg-stop]').forEach(b=>b.addEventListener('click',e=>{e.stopPropagation();openStopEditor(undefined,b.dataset.legDay,undefined,(state.legs.get(b.dataset.legDay)||[]).find(l=>l.id===b.dataset.legStop));}));
  // The Add stop form for that drive, already looking for stops when AI is on.
  $('stop-list').querySelectorAll('[data-break-leg]').forEach(b=>b.addEventListener('click',()=>{openStopEditor(undefined,b.dataset.legDay,undefined,(state.legs.get(b.dataset.legDay)||[]).find(l=>l.id===b.dataset.breakLeg));$('stop-with-ai')?.click();}));
  $('stop-list').querySelectorAll('[data-alt-leg]').forEach(b=>b.addEventListener('click',e=>{e.stopPropagation();openAlternatives(b.dataset.altDay,b.dataset.altLeg).catch(err=>toast(err.message));}));
  $('stop-list').querySelectorAll('[data-visited]').forEach(b=>b.addEventListener('click',e=>{e.stopPropagation();toggleStopVisited(b.dataset.dayId,b.dataset.visited).catch(err=>toast(err.message))}));
  $('stop-list').querySelectorAll('[data-edit]').forEach(b=>b.addEventListener('click',e=>{e.stopPropagation();editStop(b.dataset.edit)}));
  $('stop-list').querySelectorAll('[data-delete]').forEach(b=>b.addEventListener('click',e=>{e.stopPropagation();removeStop(b.dataset.dayId,b.dataset.delete)}));
  $('stop-list').querySelectorAll('[data-up],[data-down]').forEach(b=>b.addEventListener('click',e=>{e.stopPropagation();moveStop(b.dataset.dayId,b.dataset.up||b.dataset.down,b.hasAttribute('data-up')?-1:1)}));
  markRoadStops();
}
// Where a day sets off from and where it finishes, by name. A day that ends at its last stop has no finish of its own.
function dayEnds(idx){
  const day=state.days[idx],place=l=>l?shortPlace(l):'';
  let from=place(day.startLocation);
  for(let i=idx-1;i>=0&&!from;i--)from=place(state.days[i].endLocation)||state.stops.get(state.days[i].id)?.at(-1)?.stop.name||'';
  return {from:from||place(state.trip.startLocation),to:place(day.endLocation||(idx===state.days.length-1?state.trip.endLocation||state.trip.startLocation:null))};
}
function dayEndRow(mark,day,name,detail){const start=mark==='▶';return name?'<div class="day-end" data-day-end="'+esc(day.id+mark)+'"><span class="day-end-mark" aria-hidden="true">'+mark+'</span><div><strong>'+esc(name)+'</strong><small>'+esc(detail)+'</small></div>'+(viewOnly()?'':'<button class="mini-button" data-edit-end="'+(start?'startLocation':'endLocation')+'" data-day-id="'+esc(day.id)+'" aria-label="'+esc(start?tl('Change where day {n} starts',{n:state.days.indexOf(day)+1}):tl('Change where day {n} ends',{n:state.days.indexOf(day)+1}))+'">'+esc(tl('Change'))+'</button>')+'</div>':'';}
// The first day starts where the trip does and the last ends where it does, unless the day has a place of its own.
function openEndEditor(dayId,key){
  const {trip}=state,idx=state.days.findIndex(d=>d.id===dayId),day=state.days[idx],start=key==='startLocation',last=state.days.at(-1);
  const ofTrip=!day[key]&&(start?idx===0:day===last),base='/api/trips/'+encodeURIComponent(trip.id);
  const label=ofTrip?(start?'Starting place':'Destination (optional, leave empty for a loop)'):start?'Starting place (leave empty to start where the day before ended)':'Where the day ends (optional)'; // i18n: labels
  openEditor(start?'Change the start':'Change the end',[],async()=>{
    const place=picked();
    if(place===undefined||(ofTrip&&start&&!place))throw new Error(tl('Choose a place from the search results, or enter its coordinates.'));
    await api(base+(ofTrip?'':'/days/'+encodeURIComponent(dayId)),json('PATCH',{[key]:place}));
    if(!ofTrip)day[key]=place||undefined;
    refreshLegs(dayId);
    // A loop ends where it starts.
    if(ofTrip&&start&&!trip.endLocation&&last!==day)refreshLegs(last.id);
    await loadTrips();toast(start?'Start changed':'End changed');
  },placePickerHtml('end-place',label,ofTrip&&start));
  const picked=bindPlacePicker('end-place',(ofTrip?trip[key]:day[key])||null);
  $('pp-end-place').focus();
}
// Photos: uploaded to the trip, placed on the map from the camera's GPS or pinned by hand, and shown under the day they were taken.
const photoBase=()=>'/api/trips/'+encodeURIComponent(state.trip.id)+'/photos';
const photoUrl=(p,original=false)=>(window.tripShared?tripShared.photos:p.tripId?'/api/trips/'+encodeURIComponent(p.tripId)+'/photos':photoBase())+'/'+encodeURIComponent(p.id)+(original||!p.thumbnailByteLength?'/original':'/thumbnail');
const photoAlt=p=>p.takenAt?tl('Photo taken {date}',{date:new Date(p.takenAt).toLocaleString()}):tl('Trip photo');
// The day a photo belongs to: the one it was added to, else the day driven on the date it was taken (the planned date until the trip is done).
function dayDates(){return state.days.map((d,i)=>drivenDate(d,i,state.stops.get(d.id)||[],state.lifecycle));}
function photoDay(p,dates){return p.dayId||(p.takenAt?state.days[dates.indexOf(p.takenAt.slice(0,10))]?.id:undefined);}
async function loadPhotos(){if(!state.trip)return;const id=state.trip.id,list=await api(photoBase());if(state.trip?.id!==id)return;const had=state.photos.length;state.photos=Array.isArray(list)?list:[];if(had||state.photos.length){renderSidebar();renderMap();renderStory();}}
// The first photos of a stop: those placed on it, or taken within 200 m.
function stopPhotos(stop){
  const list=state.photos.filter(p=>p.stopId?p.stopId===stop.id:Number.isFinite(p.latitude)&&metresBetween(p,stop.location)<200);
  return list.length?'<span class="stop-photos">'+list.slice(0,3).map(p=>'<img src="'+esc(photoUrl(p))+'" alt="'+esc(photoAlt(p))+'" loading="lazy">').join('')+'</span>':'';
}
function dayPhotos(day){
  const dates=dayDates(),list=state.photos.filter(p=>photoDay(p,dates)===day.id);
  if(!list.length)return '';
  return '<button class="day-photos" data-open-photos title="'+esc(tl('Photos'))+'">'+list.slice(0,4).map(p=>'<img src="'+esc(photoUrl(p))+'" alt="'+esc(photoAlt(p))+'" loading="lazy">').join('')+(list.length>4?'<span>+'+(list.length-4)+'</span>':'')+'</button>';
}
// url: the photo the next click on the map is for; none when there isn't one any more.
function pickForPhoto(url){state.photoPin=url;$('map').classList.toggle('picking',!!url);}
function pinOnMap(url){state.addPin=false;pickForPhoto(url);renderStory();$('drawer').classList.add('hidden');showMap();toast(tl('Click the map where this photo was taken.'));}
async function pinPhoto(at){
  const url=state.photoPin;pickForPhoto(null);
  try{await api(url,json('PATCH',{latitude:at.lat,longitude:at.lng}));toast(tl('Photo pinned.'));await loadPhotos();}
  catch(err){toast(err.message);}
  renderStory();const next=state.placing;state.placing=null;next?.(); // on to the other photos just added
}
// failed: what went wrong with each photo of an upload that didn't get through.
async function openPhotos(failed=[]){
  if(!state.trip){showDrawer(tl('Photos'),'<div class="empty-state">'+esc(tl('Create a trip before adding photos.'))+'</div>');return;}
  await loadPhotos();
  const status=p=>Number.isFinite(p.latitude)?(p.placementMethod==='manual'?tl('Pinned by hand'):p.placementMethod==='track'?tl('On the map, by the time it was taken'):tl('On the map, from the camera')):tl('Not on the map yet');
  showDrawer(tl('Photos'),(viewOnly()?'':photoPicker('primary-button')+'<p class="muted" id="photo-list">'+esc(tl('JPEG, PNG or WebP, up to 20 MB each. Photos with GPS go on the map by themselves; pin the others by hand.'))+'</p>'+(failed.length?'<p class="form-error" role="alert">'+failed.map(esc).join('<br>')+'</p>':''))
    +(state.photos.length?'<div class="photo-grid">'+state.photos.map(p=>'<figure><a href="'+esc(photoUrl(p,true))+'" target="_blank" rel="noopener"><img src="'+esc(photoUrl(p))+'" alt="'+esc(photoAlt(p))+'" loading="lazy"></a><figcaption>'+esc(status(p))+(viewOnly()?'':'<span><button class="mini-button" data-pin-photo="'+esc(p.id)+'">'+esc(Number.isFinite(p.latitude)?tl('Move pin'):tl('Pin on map'))+'</button><button class="mini-button danger" data-remove-photo="'+esc(p.id)+'">'+esc(tl('Remove'))+'</button></span>')+'</figcaption></figure>').join('')+'</div>'
      :'<div class="empty-state">'+esc(tl('No photos on this trip yet.'))+'</div>'));
  $('drawer-content').querySelectorAll('[data-pin-photo]').forEach(b=>b.addEventListener('click',()=>{
    state.placing=null;pinOnMap(photoBase()+'/'+encodeURIComponent(b.dataset.pinPhoto));
  }));
  $('drawer-content').querySelectorAll('[data-remove-photo]').forEach(b=>b.addEventListener('click',async()=>{
    if(!await askConfirm('Remove this photo?',tl('The photo is deleted from the trip. It can\'t be undone.')))return;
    try{await api(photoBase()+'/'+encodeURIComponent(b.dataset.removePhoto),{method:'DELETE'});await openPhotos();renderSidebar();renderMap();}catch(err){toast(err.message);}
  }));
}
// Sharing: a trip is seen by its owner, the people they pick (view or edit) and admins. Trips from before sharing are open to everyone.
const viewOnly=()=>state.access?.[state.trip?.id]==='view';
async function openShare(){
  if(!state.trip)return;
  const base='/api/trips/'+encodeURIComponent(state.trip.id),url=base+'/sharing',s=await api(url),title=tl('Who can see this trip');
  const levels=[['',tl('Can’t see it')],['view',tl('Can view')],['edit',tl('Can edit')]];
  const shared=new Map(s.shares.map(x=>[x.userId,x.access]));
  const people=s.signInOff?'<p class="muted">'+esc(tl('Sign-in is off on this server, so everyone who can reach it sees every trip.'))+'</p>'
    :'<p class="muted">'+esc(s.ownerId?tl('Owner: {name}. Admins can see every trip.',{name:s.ownerName}):tl('This trip was made before sharing, so everyone signed in can see and change it. Saving this list makes it private to you and the people you choose.'))+'</p>'
    +(s.canManage
      ?(s.people.length?s.people.map(p=>'<label class="share-row"><span>'+esc(p.name)+'</span><select data-person="'+esc(p.id)+'">'+levels.map(([v,l])=>'<option value="'+v+'"'+((shared.get(p.id)||'')===v?' selected':'')+'>'+esc(l)+'</option>').join('')+'</select></label>').join('')
        +'<button class="primary-button" id="share-save">'+esc(tl('Save'))+'</button>':'<div class="empty-state">'+esc(tl('There is nobody else to share with yet. An admin can add people in Admin settings.'))+'</div>')
      :(s.shares.map(x=>'<div class="share-row"><span>'+esc(x.name)+'</span><span class="muted">'+esc(x.access==='edit'?tl('Can edit'):tl('Can view'))+'</span></div>').join('')+'<p class="muted">'+esc(tl('Only the owner or an admin can change this.'))+'</p>'));
  // Links for someone without an account, each shown for as long as it is on.
  // A finished trip's own link is made in its own window.
  const links=[
    !isDone(state.trip)&&{path:'/share-link',on:s,name:tl('Read-only link'),
      about:s.link?tl('A link is on. Anyone who has it can see the plan: days, stops and routes, but not notes, the journal or photos.'):tl('Make a link that shows the plan to anyone who has it, without an account: days, stops and routes, but not notes, the journal or photos.')},
    {path:'/codriver-link',on:s.coDriver,name:tl('Co-driver link'),
      about:s.coDriver.link?tl('A co-driver link is on. Anyone who has it can see the plan, navigate to its stops and mark them visited, until the trip is done. They can’t change anything else.'):tl('Make a link for someone in the car. Without an account, they can see the plan, navigate to its stops and mark them visited, and change nothing else.')},
  ].filter(Boolean);
  const linkHtml=({path,on,name,about})=>'<section data-share-link="'+path+'"><h3 class="share-heading">'+esc(name)+'</h3><p class="muted">'+esc(about)+'</p>'
    +(on.linkPath?'<div class="share-row"><input class="share-url" readonly aria-label="'+esc(name)+'" value="'+esc(location.origin+on.linkPath)+'"><button class="secondary-button" data-link-copy>'+esc(tl('Copy'))+'</button></div>'
      :on.link?'<p class="muted">'+esc(tl('This link still works, but Trip can’t show it: it was made in an earlier version, or before a backup was restored. Make a new link to see it here.'))+'</p>':'')
    +(on.link?'<p class="muted">'+esc(on.linkShowsHome?tl('It shows exactly where the trip starts and ends.'):tl('It shows only the town where the trip starts and ends.'))+'</p>':'')
    +(on.linkExpiresAt?'<p class="muted">'+esc(tl('It stops working on {date}.',{date:new Date(on.linkExpiresAt).toLocaleString()}))+'</p>':'')
    +'<label class="share-row"><span>'+esc(tl('A new link lasts'))+'</span><select data-link-days>'+'<option value="">'+esc(tl('Until you turn it off'))+'</option>'+[1,7,30,90].map(n=>'<option value="'+n+'">'+esc(tl(n===1?'{n} day':'{n} days',{n}))+'</option>').join('')+'</select></label>'
    +'<label class="share-row"><span>'+esc(tl('Show exactly where the trip starts and ends'))+'</span><input type="checkbox" data-link-home></label><p class="muted">'+esc(tl('Unless you tick this, the link shows the middle of the town instead, and leaves out stops within 300 m of the real place, as it is often home.'))+'</p>'
    +'<div class="share-actions"><button class="secondary-button" data-link-make>'+esc(on.link?tl('Make a new link'):tl('Make a link'))+'</button>'
    +(on.link?'<button class="secondary-button danger-text" data-link-off>'+esc(tl('Turn off the link'))+'</button>':'')+'</div></section>';
  const link=s.canManage||s.signInOff?(isDone(state.trip)?'<h3 class="share-heading">'+esc(tl('Share this drive'))+'</h3><p class="muted">'+esc(tl('A link that shows the finished drive to anyone who has it, without signing in.'))+'</p><button class="secondary-button" id="share-drive">'+esc(tl('Share this drive'))+'</button>':'')+links.map(linkHtml).join(''):'';
  showDrawer(title,people+link);
  $('share-drive')?.addEventListener('click',()=>openShareDrive().catch(err=>toast(err.message)));
  $('share-save')?.addEventListener('click',async e=>{
    e.target.disabled=true;
    const shares=[...$('drawer-content').querySelectorAll('[data-person]')].filter(x=>x.value).map(x=>({userId:x.dataset.person,access:x.value}));
    try{await api(url,json('PUT',{shares}));$('drawer').classList.add('hidden');toast(tl('Sharing saved.'));await loadTrips();}
    catch(err){e.target.disabled=false;toast(err.message);}
  });
  $('drawer-content').querySelectorAll('[data-share-link]').forEach(box=>{
    const find=what=>box.querySelector(what),path=base+box.dataset.shareLink,{on}=links.find(l=>l.path===box.dataset.shareLink);
    find('[data-link-copy]')?.addEventListener('click',()=>{
      copyField(find('.share-url'));
    });
    find('[data-link-make]').addEventListener('click',async()=>{
      if(on.link&&!await askConfirm('Make a new link?',tl('The link you sent before will stop working.'),tl('Make a new link')))return;
      try{
        const days=Number(find('[data-link-days]').value);
        await api(path,json('POST',{...(days?{expiresInDays:days}:{}),showHome:find('[data-link-home]').checked}));
        await openShare();
      }catch(err){toast(err.message);}
    });
    find('[data-link-off]')?.addEventListener('click',async()=>{
      if(!await askConfirm('Turn off the link?',tl('Anyone who has it will no longer see the trip.'),tl('Turn off the link')))return;
      try{await api(path,{method:'DELETE'});toast(tl('The link is off.'));await openShare();}catch(err){toast(err.message);}
    });
  });
}
// Without HTTPS there is no clipboard, so the link is selected to copy by hand.
const copyField=field=>(navigator.clipboard?navigator.clipboard.writeText(field.value):Promise.reject()).then(()=>toast(tl('Link copied.')),()=>field.select());
// The link to a finished drive: what it hides, and what it shows besides the days.
const DRIVE_EXTRAS=[['photos','Photos','Photos taken near home stay hidden. So do ones Trip isn’t sure about: choose their stop or pin them to show them.'],['notes','Notes'],['costs','Costs']]; // i18n: labels
async function openShareDrive(){
  const base='/api/trips/'+encodeURIComponent(state.trip.id),path=base+'/share-link',s=await api(base+'/sharing'),on=s.link&&s.linkDrive,show=on||['photos','notes'],p=(cls,text)=>'<p'+(cls?' class="'+cls+'"':'')+'>'+esc(text)+'</p>';
  if(!s.canManage&&!s.signInOff){openSheet(tl('Share this drive'),p('',tl('Only the owner or an admin can change this.')));return;}
  openSheet(tl('Share this drive'),p('',on?tl('Anyone with this link can see this drive, without signing in. They can’t change anything.'):tl('Make a link that shows this drive to anyone who has it, without signing in. They can’t change anything.'))
    +(s.link&&!on?p('muted',tl('A link to the plan is on, made before this. It stops working when you make this one.')):'')
    +(on&&s.linkPath?'<div class="share-row"><input class="share-url" id="drive-link" readonly aria-label="'+esc(tl('Link to this drive'))+'" value="'+esc(location.origin+s.linkPath)+'"><button type="button" class="primary-button" id="drive-link-copy">'+esc(tl('Copy link'))+'</button></div>'
      :on?p('muted',tl('This link still works, but Trip can’t show it: it was made in an earlier version, or before a backup was restored. Make a new link to see it here.')):'')
    +(on&&s.linkExpiresAt?p('muted',tl('It stops working on {date}.',{date:new Date(s.linkExpiresAt).toLocaleString()})):'')
    +'<div class="share-hidden"><strong>'+esc(tl('Your start and finish are hidden'))+'</strong>'+p('muted',tl('People see only the nearest town. The road you drove near home, exact distances and when you left and got back are left out, and photos lose the location saved in them.'))+'</div>'
    +'<h3>'+esc(tl('Also show'))+'</h3>'+DRIVE_EXTRAS.map(([id,name,about])=>'<label class="share-extra"><input type="checkbox" data-extra="'+id+'"'+(show.includes(id)?' checked':'')+'><span>'+esc(tl(name))+(about?'<small class="muted">'+esc(tl(about))+'</small>':'')+'</span></label>').join('')
    +'<div class="dialog-actions">'+(on?'<button type="button" class="secondary-button" id="drive-link-off">'+esc(tl('Turn the link off'))+'</button>':'')+(on&&s.linkPath?'<button type="button" class="primary-button" data-sheet-close>'+esc(tl('Done'))+'</button>':'<button type="button" class="primary-button" id="drive-link-make">'+esc(on?tl('Make a new link'):tl('Make a link'))+'</button>')+'</div>');
  const box=$('sheet-body'),ticked=()=>[...box.querySelectorAll('[data-extra]:checked')].map(x=>x.dataset.extra),again=()=>openShareDrive();
  const press=(id,run)=>$(id)?.addEventListener('click',async e=>{e.target.disabled=true;try{await run();}catch(err){toast(err.message);}finally{e.target.disabled=false;}});
  press('drive-link-copy',()=>copyField($('drive-link')));
  press('drive-link-make',async()=>{await api(path,json('POST',{drive:ticked()}));await again();});
  press('drive-link-off',async()=>{await api(path,{method:'DELETE'});toast(tl('The link is off.'));await again();});
  if(on)box.querySelectorAll('[data-extra]').forEach(x=>x.addEventListener('change',async()=>{try{await api(path,json('PATCH',{drive:ticked()}));}catch(err){x.checked=!x.checked;toast(err.message);}}));
}
// Overnight: real places to stay near where a day ends, from the places server. Picking one makes it the day's last stop,
// so the next day's route starts there (refreshLegs recalculates both days).
function nearestFirst(places,at,max=12){return places.map(p=>({...p,metres:metresBetween(at,p.location)})).sort((a,b)=>a.metres-b.metres).slice(0,max);}
async function openStay(dayId){
  const day=state.days.find(d=>d.id===dayId),entries=state.stops.get(dayId)||[],lastEntry=entries[entries.length-1];
  if(!day||!lastEntry)return;
  const staying=lastEntry.stop.category==='accommodation'?lastEntry.stop:null;
  const at=(staying?entries[entries.length-2]?.stop:lastEntry.stop)?.location||lastEntry.stop.location;
  const n=state.days.indexOf(day)+1,title=tl('Where to stay after day {n}',{n});
  showDrawer(title,'<p class="muted">'+esc(tl('Searching…'))+'</p>');
  let res;
  // The answer can take a while: leave the panel alone if something else was opened in it meanwhile.
  const waiting=$('drawer-content').firstElementChild,here=()=>waiting.isConnected;
  try{res=await api('/api/providers/places',json('POST',{query:'',near:{latitude:at.latitude,longitude:at.longitude},radiusMetres:20000,categories:['accommodation'],limit:30}));}
  catch(err){if(here()){showDrawer(title,'<p class="form-error" role="alert">'+esc(err.message)+'</p>'+(featureOff(err)?'':'<div class="stop-actions"><button class="secondary-button" id="stay-retry">'+esc(tl('Try again'))+'</button>'+(featureOn('ai')?'<button class="secondary-button" id="stay-ai">'+esc(tl('✦ Find with AI'))+'</button>':'')+'</div>'));$('stay-ai')?.addEventListener('click',()=>findIdeas(state.trip.id,tl('Somewhere to stay the night in {place}',{place:shortPlace(at)})));$('stay-retry')?.addEventListener('click',()=>openStay(dayId).catch(e=>toast(e.message)));}return;}
  if(!here())return;
  const list=nearestFirst((res.data||[]).filter(p=>p.category==='accommodation'&&p.id!==staying?.placeId),at);
  showDrawer(title,'<p class="muted">'+esc(tl('Places to stay within 20 km of where day {n} ends, nearest first. Day {next} starts from the one you pick.',{n,next:n+1}))+'</p>'
    +(list.map((p,i)=>'<div class="history-item"><strong>'+esc(p.name)+'</strong><p>'+esc([fmtDist(p.metres),p.address].filter(Boolean).join(' · '))+'</p><div class="stop-actions"><button class="mini-button" data-stay-pick="'+i+'">'+esc(tl('Stay here'))+'</button>'+(p.website?'<a class="mini-button" href="'+esc(p.website)+'" target="_blank" rel="noopener noreferrer">'+esc(tl('Website'))+'</a>':'')+'</div></div>').join('')
    ||'<div class="empty-state">'+esc(tl('No places to stay were found near here. Add one with + Stop.'))+'</div>'));
  $('drawer-content').querySelectorAll('[data-stay-pick]').forEach(b=>b.addEventListener('click',async()=>{
    const p=list[Number(b.dataset.stayPick)],base='/api/trips/'+encodeURIComponent(state.trip.id)+'/days/'+encodeURIComponent(dayId)+'/stops';
    b.disabled=true;
    try{
      // Add the new place first, then take the old one off, so a failure never leaves the night empty.
      await api(base,json('POST',{placeId:p.id,name:p.name,category:'accommodation',durationMinutes:0,location:p.location,...(p.description?{description:p.description}:{}),notes:'',details:placeDetails(p,res.metadata)}));
      if(staying)await api(base+'/'+encodeURIComponent(staying.id),{method:'DELETE'});
      refreshLegs(dayId);await selectTrip(state.trip.id);
      $('drawer').classList.add('hidden');toast(tl('Staying at {place}. Day {n} starts there.',{place:p.name,n:n+1}));
    }catch(err){b.disabled=false;toast(err.message);}
  }));
}
// Unsealed roads on the route: OpenStreetMap ways marked unpaved (or tracks with no surface) that the day's route runs along.
// A stretch counts when two path points in a row are within `near` metres of one, so a dirt road that only crosses the route does not.
function metresToSegment(p,a,b){
  const k=Math.cos(toRad(p[0]))*111320,x=q=>[(q[1]-p[1])*k,(q[0]-p[0])*110540],[ax,ay]=x(a),[bx,by]=x(b),dx=bx-ax,dy=by-ay;
  const t=dx||dy?Math.max(0,Math.min(1,-(ax*dx+ay*dy)/(dx*dx+dy*dy))):0;
  return Math.hypot(ax+t*dx,ay+t*dy);
}
// Each stretch has its length and its middle point; ones less than 1 km apart count as one stretch.
function unsealedStretches(path,roads,near=30){
  const on=path.map(p=>roads.some(r=>r.points.some((q,i)=>i&&Math.abs(q[0]-p[0])<0.05&&metresToSegment(p,r.points[i-1],q)<=near)));
  const stretches=[];let gap=Infinity;
  for(let i=1;i<path.length;i++){
    const metres=metresBetween(pt(path[i-1]),pt(path[i]));
    if(!on[i]||!on[i-1]){gap+=metres;continue;}
    if(gap>=1000)stretches.push({metres:0,points:[path[i-1]]});
    const last=stretches.at(-1);last.metres+=metres;last.points.push(path[i]);gap=0;
  }
  return stretches.map(({metres,points})=>({metres,at:points[Math.floor(points.length/2)]}));
}
const sumMetres=list=>list.reduce((n,s)=>n+s.metres,0);
// What a route check shows, at the bottom of the day, while it runs and when it failed. Its answers are kept by key: null while asking, false after a failure.
const checkNote=(text,retry,key)=>'<div class="day-weather" role="status">'+esc(text)+(retry?' <button class="text-button" data-retry-check="'+retry+'" data-key="'+esc(key)+'">'+esc(tl('Try again'))+'</button>':'')+'</div>';
// Stretches on unsealed roads (null when it couldn't be checked) for each of these paths, which together are one drive of `length` metres.
async function unsealedOn(paths,length){
  // Each drive is sampled by its own length, never the day's: the server saves its answer by these points. Points 2 km apart leave no road between them over 1 km away.
  const asked=paths.filter(path=>path.length>1),step=path=>Math.max(2000,path.reduce((n,p,i)=>i?n+metresBetween(pt(path[i-1]),pt(p)):0,0)/150);
  const r=await api('/api/providers/unsealed-roads',json('POST',{paths:asked.map(path=>samplePath(path,step(path)).slice(0,200))}));
  return paths.map(path=>{const roads=path.length>1?r.data[asked.indexOf(path)]:[];return roads&&unsealedStretches(samplePath(path,Math.max(100,length/3000)),roads);});
}
// The distance is in the key because every route in one Other routes answer has the same calculatedAt.
const unsealedKey=(day,legs)=>day.id+'|'+legs.map(l=>l.calculatedAt+' '+l.distanceMetres).join();
const wantsSealed=()=>['sealed_preferred','sealed_only'].includes(strictestSurface(state.trip.preferences?.roadSurface,tripVehicle()));
function unsealedNote(day,checks){
  const legs=state.legs.get(day.id)||[];
  if(state.unsealedOff||state.mapping.has(day.id)||!legs.some(l=>l.geometry))return '';
  const key=unsealedKey(day,legs),known=state.unsealed.get(key);
  if(known===undefined){state.unsealed.set(key,null);
    const paths=legs.map(l=>l.geometry&&window.decodeTripPolyline?decodeTripPolyline(l.geometry):[]);
    unsealedOn(paths,legs.reduce((n,l)=>n+l.distanceMetres,0))
      .then(found=>{state.unsealed.set(key,found.map(f=>f&&sumMetres(f)));renderSidebar();})
      .catch(err=>{state.unsealed.set(key,false);if(featureOff(err))state.unsealedOff=true;renderSidebar();});
    checks.push(checkNote(tl('Checking for unsealed roads…')));return '';}
  if(known===null){checks.push(checkNote(tl('Checking for unsealed roads…')));return '';}
  if(known===false){checks.push(checkNote(tl('Couldn’t check this route for unsealed roads.'),'unsealed',key));return '';}
  const metres=known.reduce((n,m)=>n+m,0);
  if(known.includes(null))checks.push(checkNote(tl('Couldn’t check every drive of this day for unsealed roads.'),'unsealed',key));
  if(metres<1000)return '';
  const sealed=wantsSealed(),least=legs.every((l,i)=>!(known[i]>=100)||compareDrive(l,known[i]).unsealed==='least');
  return '<div class="'+(sealed?'leg-warn ':'')+'day-weather-warn day-unsealed" role="note">〰 '+esc(sealed&&least
    ?tl('About {distance} of this day\'s route is on unsealed roads, but this trip prefers sealed roads. The routes you have use the least of those found.',{distance:fmtDist(metres,0)})
    :sealed?tl('About {distance} of this day\'s route is on unsealed roads, but this trip prefers sealed roads. Try Other routes on the drives marked 〰.',{distance:fmtDist(metres,0)})
    :tl('About {distance} of this day\'s route is on unsealed roads.',{distance:fmtDist(metres,0)}))+'</div>';
}
// Which drives those unsealed roads are on, shown on each one whenever the day has its note.
function unsealedLegNote(leg,day){
  const legs=state.legs.get(day.id)||[],known=state.unsealed.get(unsealedKey(day,legs)),metres=known?known[legs.indexOf(leg)]:0;
  if(!(metres>=100)||known.reduce((n,m)=>n+m,0)<1000)return '';
  const {unsealed}=compareDrive(leg,metres),distance=fmtDist(metres);
  return '<span class="'+(wantsSealed()?'leg-warn':'leg-note')+'" role="note">〰 '+esc(unsealed==='least'?tl('About {distance} on unsealed roads, the least of the routes found.',{distance})
    :unsealed==='less'?tl('About {distance} on unsealed roads. Another route has less.',{distance}):tl('About {distance} on unsealed roads.',{distance}))+'</span>';
}
// Fires, floods and closed roads now on the days about to be driven, in Victoria only (server/trips/road-alerts-api.ts).
// Safety information: it never says a way is clear, and anything that couldn't be checked says so. Each note is a [data-road-alerts] box
// that is filled again by itself, wherever it stands (the itinerary, Today's plan, Start trip).
const roadCheck={key:'',at:0,tried:0,data:null,busy:false,off:false};
const ALERT_ICONS={fire:'🔥',flood:'🌊',closed:'⛔'};
const VIC_LINKS=()=>'<a href="https://emergency.vic.gov.au/respond/" target="_blank" rel="noopener noreferrer">VicEmergency ↗</a> · <a href="https://traffic.transport.vic.gov.au/" target="_blank" rel="noopener noreferrer">VicTraffic ↗</a>';
const inAustralia=l=>l.latitude>-44&&l.latitude<-10&&l.longitude>112&&l.longitude<154;
// Whether a day is about to be driven: today's or tomorrow's, or once under way an earlier or undated one with stops left. The server has the last word.
function drivenSoon(day){
  const t=localToday(),next=new Date(Date.parse(t+'T00:00:00Z')+864e5).toISOString().slice(0,10),entries=state.stops.get(day.id)||[];
  return day.date===t||day.date===next||(state.lifecycle?.phase==='underway'&&(!day.date||day.date<t)&&entries.some(e=>!e.association.visitedAt));
}
const wantsRoadCheck=()=>Boolean(state.trip)&&!window.tripShared&&!roadCheck.off&&!state.lifecycle?.outcome&&state.days.some(d=>drivenSoon(d)&&[state.trip.startLocation,...(state.stops.get(d.id)||[]).map(e=>e.stop.location)].some(inAustralia));
const roadCheckKey=()=>[state.trip.id,state.lifecycle?.phase,...state.days.filter(drivenSoon).flatMap(d=>[d.id,...(state.stops.get(d.id)||[]).map(e=>e.stop.location.latitude+' '+e.stop.location.longitude),...(state.legs.get(d.id)||[]).map(l=>l.calculatedAt+' '+l.distanceMetres)])].join('|');
async function checkRoads(){
  if(!wantsRoadCheck()||roadCheck.busy||state.mapping.size)return;
  const key=roadCheckKey(),same=roadCheck.key===key,now=Date.now();
  // Every 10 minutes, or a minute after a failure of either feed.
  if(same&&now-roadCheck.tried<(roadCheck.data&&roadCheck.at===roadCheck.tried&&[roadCheck.data.emergency,roadCheck.data.roads].every(x=>x?.ok!==false)?600000:60000))return;
  if(!same)Object.assign(roadCheck,{key,data:null,at:0});
  roadCheck.tried=now;roadCheck.busy=true;
  try{const data=await api('/api/trips/'+encodeURIComponent(state.trip.id)+'/road-alerts');if(roadCheck.key===key)Object.assign(roadCheck,{data,at:now});}
  catch(err){if(featureOff(err))roadCheck.off=true;}
  roadCheck.busy=false;showRoadNotes();
  if(wantsRoadCheck()&&roadCheckKey()!==key)checkRoads(); // the plan changed meanwhile
}
function showRoadNotes(){document.querySelectorAll('[data-road-alerts]').forEach(box=>{const day=state.days.find(d=>d.id===box.dataset.roadAlerts);box.innerHTML=day?roadNoteHtml(day):'';});}
function roadNote(day){if(!wantsRoadCheck()||!drivenSoon(day))return '';checkRoads();return '<div class="road-alerts" role="note" data-road-alerts="'+esc(day.id)+'">'+roadNoteHtml(day)+'</div>';}
function roadNoteHtml(day){
  if(!wantsRoadCheck()||!drivenSoon(day))return '';
  const line=parts=>'<p class="day-weather">'+parts.join(' ')+'</p>',retry=' <button class="text-button" data-road-retry>'+esc(tl('Try again'))+'</button>';
  const before=esc(tl('Check before you leave:'))+' '+VIC_LINKS();
  // An answer over half an hour old, or for a plan that has changed, says nothing about now.
  const {data}=roadCheck,fresh=data&&roadCheck.key===roadCheckKey()&&Date.now()-roadCheck.at<1800000;
  if(!fresh)return roadCheck.busy||state.mapping.size||roadCheck.key!==roadCheckKey()?line([esc(tl('Checking for fires, floods and closed roads…'))])
    :line([esc(tl('Couldn’t check for fires, floods and closed roads.'))+retry,before]);
  const found=data.days.find(d=>d.dayId===day.id);
  if(!found)return '';
  if(found.inVictoria==='none')return line([esc(tl('Trip only checks for fires, floods and closed roads in Victoria, so this day isn’t checked.'))]);
  const where=a=>a.metres===undefined?tl('Covers all of Victoria.'):a.kind==='closed'?tl('On your route or right beside it.'):a.metres===0?tl('Your route goes through this area.')
    :a.kind==='fire'?tl('About {distance} from your route, measured to the fire’s point on the official map, not its edge.',{distance:fmtDist(a.metres)}):tl('About {distance} from your route.',{distance:fmtDist(a.metres)});
  const alerts=found.alerts.map(a=>'<div class="'+(['advice','info'].includes(a.kind)?'leg-note':'leg-warn')+' road-alert"><strong>'+(ALERT_ICONS[a.kind]||'❗')+' '+esc([a.title,a.place].filter(Boolean).join(': '))+'</strong> '+esc(where(a))+(a.detail?' '+esc(a.detail):'')
    +(a.updated?' '+esc(tl('Updated {time}.',{time:new Date(a.updated).toLocaleString([],{dateStyle:'medium',timeStyle:'short'})})):'')+' <a href="'+esc(a.url)+'" target="_blank" rel="noopener noreferrer">'+esc(tl('Details'))+' ↗</a></div>').join('');
  const {emergency,roads}=data,has=source=>found.alerts.some(a=>(a.kind==='closed')===(source==='roads')),said=[];
  if(!emergency?.ok)said.push(esc(tl('Couldn’t fully check VicEmergency for fires and floods.')));
  else if(!has('emergency'))said.push(esc(tl('No fires or floods listed near this route.')));
  if(!roads)said.push(esc(tl('Closed roads aren’t checked on this server.')));
  else if(!roads.ok)said.push(esc(tl('Couldn’t fully check for closed roads.')));
  else if(!has('roads'))said.push(esc(tl('No closed roads listed on this route.')));
  if(found.inVictoria==='part')said.push(esc(tl('Anything outside Victoria isn’t checked.')));
  if(found.unmapped)said.push(esc(tl('Drives shown as a straight line are only checked at each end.')));
  const oldest=[emergency,roads].flatMap(x=>x?.ok?x.checkedAt:[]).sort()[0];
  if(oldest)said.push(esc(tl('Checked {time}. The official lists can be late or miss something, so this doesn’t mean the way is open.',{time:new Date(oldest).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})})));
  if(!emergency?.ok||roads?.ok===false)said.push(retry);
  return alerts+line(said)+line([before+' · <a href="https://www.emv.vic.gov.au/responsibilities/victorias-warning-system/emergency-data" target="_blank" rel="noopener noreferrer">'+esc(tl('Data: State of Victoria, Australia'))+'</a>']);
}
document.addEventListener('click',e=>{if(!e.target.closest('[data-road-retry]')||roadCheck.busy)return;roadCheck.tried=0;checkRoads();showRoadNotes();});
setInterval(()=>{if(!document.hidden&&wantsRoadCheck()){checkRoads();if(roadCheck.data&&Date.now()-roadCheck.at>1800000)showRoadNotes();}},60000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&wantsRoadCheck()){checkRoads();showRoadNotes();}});
// Weather per day, at the day's first stop. Off (and not asked again) when the server has no weather provider.
const OUTDOOR=new Set(['photography','scenic_lookout','beach']);
function weatherText(code){
  return code===0?['☀',tl('Clear')]:code<=2?['⛅',tl('Partly cloudy')]:code===3?['☁',tl('Cloudy')]:code<=48?['🌫',tl('Fog')]:code<=57?['🌦',tl('Drizzle')]:code<=67?['🌧',tl('Rain')]:code<=77?['🌨',tl('Snow')]:code<=82?['🌦',tl('Showers')]:code<=86?['🌨',tl('Snow showers')]:['⛈',tl('Thunderstorms')];
}
const wet=w=>(w.rainChance??0)>=50||(w.code>=51&&w.code<=67)||w.code>=80;
const temp=c=>prefs.distance==='mi'?Math.round(c*9/5+32)+'°F':Math.round(c)+'°C';
function dayWeather(day,entries){
  const at=entries[0]?.stop.location;
  if(!day.date||!at||state.weatherOff)return '';
  const key=day.date+'|'+at.latitude.toFixed(2)+','+at.longitude.toFixed(2),known=state.weather.get(key);
  if(known===undefined){state.weather.set(key,null);
    api('/api/providers/weather',json('POST',{latitude:at.latitude,longitude:at.longitude,date:day.date}))
      .then(r=>{state.weather.set(key,r.data||false);renderSidebar();})
      .catch(err=>{if(featureOff(err))state.weatherOff=true;else state.weather.set(key,false);});
    return '';}
  if(!known)return '';
  const [icon,label]=weatherText(known.code),parts=[label];
  if(known.maxC!==undefined&&known.minC!==undefined)parts.push(tl('{high} / {low}',{high:temp(known.maxC),low:temp(known.minC)}));
  if(known.rainChance!==undefined)parts.push(tl('{n}% chance of rain',{n:known.rainChance}));
  const outdoor=entries.filter(e=>OUTDOOR.has(e.stop.category)).map(e=>e.stop.name);
  return '<div class="day-weather" title="'+esc(tl('Weather data by Open-Meteo.com'))+'"><span aria-hidden="true">'+icon+'</span> '+esc(parts.join(' · '))+'</div>'
    +(wet(known)&&outdoor.length?'<div class="leg-warn day-weather-warn">'+esc(tl('Rain likely at outdoor stops: {stops}.',{stops:outdoor.join(', ')}))+'</div>':'');
}
// No fuel nearby: the longest stretch of a day's route with no fuel station within 3 km (OpenStreetMap, through the places server).
const FUEL_GAP_METRES=150000;
const pt=([latitude,longitude])=>({latitude,longitude});
// Points along a path at most about `step` metres apart (long straight pieces are filled in), the first and last included.
function samplePath(path,step){
  if(path.length<2)return path;
  const out=[path[0]];let run=0;
  for(let i=1;i<path.length;i++){
    const a=path[i-1],b=path[i],d=metresBetween(pt(a),pt(b));
    if(d>step){const n=Math.ceil(d/step);for(let k=1;k<n;k++)out.push([a[0]+(b[0]-a[0])*k/n,a[1]+(b[1]-a[1])*k/n]);out.push(b);run=0;continue;}
    run+=d;if(run>=step||i===path.length-1){out.push(b);run=0;}
  }
  return out;
}
// Metres between points of the path that have a station within `near`; the start and end of the path close a stretch too.
function longestFuelGap(path,stations,near=3000){
  let longest=0,run=0;
  for(let i=0;i<path.length;i++){
    if(i)run+=metresBetween(pt(path[i-1]),pt(path[i]));
    if(stations.some(s=>Math.abs(s[0]-path[i][0])<0.05&&metresBetween(pt(s),pt(path[i]))<=near)){longest=Math.max(longest,run);run=0;}
  }
  return Math.max(longest,run);
}
function fuelGap(day,checks){
  const legs=state.legs.get(day.id)||[];
  if(state.fuelOff||state.mapping.has(day.id)||!legs.length)return '';
  const v=tripVehicle(),ev=isElectric(v?.unit),range=vehicleRangeKm(v)*1000;
  const key=day.id+'|'+(ev?'charging|':'')+legs.map(l=>l.calculatedAt).join(),known=state.fuel.get(key);
  const checking=checkNote(ev?tl('Checking for charging stations…'):tl('Checking for fuel stations…'));
  if(known===undefined){state.fuel.set(key,null);
    const path=legs.flatMap(l=>l.geometry&&window.decodeTripPolyline?decodeTripPolyline(l.geometry):[[l.fromLocation.latitude,l.fromLocation.longitude],[l.toLocation.latitude,l.toLocation.longitude]]);
    const length=legs.reduce((n,l)=>n+l.distanceMetres,0);
    if(length<FUEL_GAP_METRES/2){state.fuel.set(key,0);return '';}
    api('/api/providers/fuel-stations',json('POST',{path:samplePath(path,Math.max(2000,length/170)).slice(0,200),...(ev?{kind:'charging'}:{})}))
      .then(r=>{state.fuel.set(key,longestFuelGap(samplePath(path,Math.max(500,length/2000)),r.data||[]));renderSidebar();})
      .catch(err=>{state.fuel.set(key,false);if(featureOff(err))state.fuelOff=true;renderSidebar();});
    checks.push(checking);return '';}
  if(known===null){checks.push(checking);return '';}
  if(known===false){checks.push(checkNote(ev?tl('Couldn’t check for charging stations on this route.'):tl('Couldn’t check for fuel stations on this route.'),'fuel',key));return '';}
  if(known<Math.min(FUEL_GAP_METRES,range>0?range*0.8:Infinity))return '';
  if(ev)return '<div class="leg-warn day-weather-warn" role="note">🔌 '+esc(range>0&&known>range*0.8
    ?tl('Up to {distance} of this day\'s drive has no charging station near the road, close to the {vehicle}\'s range of {range}. Charge before it.',{distance:fmtDist(known,0),vehicle:v.name,range:fmtDist(range,0)})
    :tl('Up to {distance} of this day\'s drive has no charging station near the road. Charge before it.',{distance:fmtDist(known,0)}))+'</div>';
  return '<div class="leg-warn day-weather-warn" role="note">⛽ '+esc(range>0&&known>range*0.8
    ?tl('Up to {distance} of this day\'s drive has no fuel station near the road, close to the {vehicle}\'s range of {range}. Fill up before it.',{distance:fmtDist(known,0),vehicle:v.name,range:fmtDist(range,0)})
    :tl('Up to {distance} of this day\'s drive has no fuel station near the road. Fill up before it.',{distance:fmtDist(known,0)}))+'</div>';
}
// Photos close together on screen share one framed pin: the newest, with a count. Regrouped on every zoom.
// at: where a photo goes. part: the road or stop of a finished trip it belongs to, whose colour frames it.
function photoPins(map,layer,photos,{padding,at=p=>[p.latitude,p.longitude],part=()=>undefined}){
  const small=map.gl.getZoom()<8,cell=small?48:64,groups=new Map();
  for(const p of photos){
    const {x,y}=map.flat(at(p)),key=Math.round(x/cell)+':'+Math.round(y/cell);
    (groups.get(key)||groups.set(key,[]).get(key)).push(p);
  }
  for(const list of groups.values()){
    list.sort((a,b)=>String(b.takenAt||b.createdAt||'').localeCompare(String(a.takenAt||a.createdAt||'')));
    const p=list[0],w=small?44:58,h=small?58:76,mark=part(p),apart=list.some(x=>metresBetween(pt(at(x)),pt(at(p)))>30);
    const look=x=>'<a href="'+esc(photoUrl(x,true))+'" target="_blank" rel="noopener"><img class="photo-pop" src="'+esc(photoUrl(x))+'" alt="'+esc(photoAlt(x))+'"></a>';
    layer.pin(at(p),'<span class="photo-frame"'+(mark?' style="--part:'+mark.colour+'"':'')+'><img src="'+esc(photoUrl(p))+'" alt=""></span>'+(list.length>1?'<span class="photo-count">'+list.length+'</span>':''),{
      className:'photo-pin'+(small?' small':''),size:[w,h+11],anchor:'bottom',order:3,title:list.length>1?tl('{n} photos here',{n:list.length}):photoAlt(p),
      ...(apart?{click:()=>map.fit(list.map(at),{padding:padding(),maxZoom:Math.max(map.gl.getZoom()+2,14)})}
        :{popup:(mark?'<strong>'+esc(mark.name)+'</strong>':'')+'<div class="photo-pops">'+list.map(look).join('')+'</div>'})});
  }
}
function renderPhotoPins(){
  if(!state.photoLayer)return;
  state.photoLayer.clear();
  const dates=dayDates();
  photoPins(state.map,state.photoLayer,state.photos.filter(p=>Number.isFinite(p.latitude)&&Number.isFinite(p.longitude)&&(state.filter==='all'||photoDay(p,dates)===state.filter)),{padding:mapPadding});
}
function addEndPin(layer,location,mark,title){
  if(!Number.isFinite(location?.latitude)||!Number.isFinite(location?.longitude))return;
  layer.pin([location.latitude,location.longitude],'<div class="map-pin end-pin'+(mark.length>1?' loop-pin':'')+'">'+mark+'</div>',{title,order:0});
}
// A drive by road, and a straight line standing in for one.
const ROAD_LINE={width:4,edge:true},GUESS_LINE={width:3,dash:[2,2.7]};
// A stop's popup on the map, with the same planned times as the itinerary, worked out when it opens.
function stopPopup(day,index,photos){
  const entries=state.stops.get(day.id)||[],entry=entries[index],stop=entry.stop;
  const {planned}=todayTimes(entries,state.legs.get(day.id)||[],dayStartMin(day))[index];
  const place=stopPlace(stop),google=photos&&googleOn();
  const looking=photos&&!google&&featureOn('photos')&&!state.placePhotos.get(photoKey(place)),ids='="'+esc(stop.id)+'" data-day-id="'+esc(day.id)+'">';
  if(looking)findPhotos(place);
  return '<div class="stop-popup"><strong>'+esc(stop.name)+'</strong><br><span>'+esc(tl('Day {n}',{n:state.days.indexOf(day)+1})+(plannedStop(planned,stop.durationMinutes)?' · '+plannedStop(planned,stop.durationMinutes):''))+'</span><br><span>'+esc(categories[stop.category]||stop.category)+(entry.association.visitedAt?' · '+esc(tl('Visited')):entry.visitedBefore?' · '+esc(tl('Visited before')):'')+'</span>'+closedNote(entry,day,planned)
    +(google?googleSmall(place):photos?'<div class="ai-photos'+(looking?' loading':'')+'" data-place-photos="'+esc(stop.id)+'">'+placePhotosHtml(place)+'</div>':'')
    +'<div class="popup-actions"><a href="'+esc(googleMapsStopUrl(stop))+'" target="_blank" rel="noopener noreferrer">'+esc(tl('Open in Google Maps'))+'</a>'+(viewOnly()?'':'<button type="button" class="mini-button" data-popup-edit'+ids+esc(tl('Edit'))+'</button><button type="button" class="mini-button danger" data-popup-remove'+ids+esc(tl('Remove'))+'</button>')+'</div></div>';
}
// What a stop is looked up as. "Lunch in Daylesford" is pictured by the town, which is its address.
function stopPlace(stop){const label=stop.location.label;return {id:stop.id,name:label&&['lunch','dinner'].includes(stop.category)&&stop.name.includes(label)?label:stop.name,location:stop.location};}
function renderMap(){
  if(!state.map||!state.layers)return;
  closeRoad();state.drives=[];
  state.layers.clear();state.markers.clear();
  renderPhotoPins();
  for(const t of state.tracks)for(const line of t.points)state.layers.line(line,{colour:'--track',opacity:.9,tip:tl('Driven: {distance}',{distance:fmtDist(t.distanceMetres)})});
  const drawLine=(points,day,dashed,drive)=>{
    if(!points||points.length<2)return;
    state.drives.push({day,points,...drive});
    state.layers.line(points,dashed?{...GUESS_LINE,colour:colour(day),opacity:.6}:{...ROAD_LINE,colour:colour(day)});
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
      const drive={leg,fromStopId:leg.fromStopId,toStopId:leg.toStopId,from:leg.fromLocation,to:leg.toLocation};
      const decoded=leg.geometry&&window.decodeTripPolyline?window.decodeTripPolyline(leg.geometry):[];
      if(decoded.length>1){drawLine(decoded,day,false,drive);continue;}
      const from=locationPoint(leg.fromLocation),to=locationPoint(leg.toLocation);
      if(from&&to)drawLine([from,to],day,true,drive);
    }
    entries.forEach((entry,index)=>{
      const stop=entry.stop;
      const hasIncoming=legs.some(leg=>leg.toStopId===stop.id);
      if(!hasIncoming){
        if(index===0){
          const from=dayStart(state.days.indexOf(day)),start=locationPoint(from);
          if(start)drawLine([start,coords[index]],day,true,{toStopId:stop.id,from});
        }else drawLine([coords[index-1],coords[index]],day,true,{fromStopId:entries[index-1].stop.id,toStopId:stop.id});
      }
      const active=state.selected===stop.id;
      state.markers.set(stop.id,state.layers.pin(coords[index],'<div class="map-pin" style="background:'+colour(day)+';transform:scale('+(active?1.18:1)+')">'+(index+1)+'</div>',{title:stop.name,click:()=>{state.selected=stop.id;renderSidebar();if(phone.matches&&googleOn())tripSheet.snap('peek');},popup:pan=>stopPopup(day,index,pan!==false||!phone.matches&&!googleOn()),
        padding:cardPadding}));
    });
    // The trip's last stop still shows the way to the destination when no leg for it was saved.
    if(entries.length&&!state.days.slice(state.days.indexOf(day)+1).some(d=>state.stops.get(d.id)?.length)&&!(state.legs.get(state.days[state.days.length-1].id)||[]).some(leg=>!leg.toStopId)){
      const end=locationPoint(state.trip?.endLocation);
      if(end)drawLine([coords[coords.length-1],end],day,true,{fromStopId:entries.at(-1).stop.id,to:state.trip.endLocation});
    }
  }
  // Where the trip starts and ends, under the stops. A loop has one pin; a single day shows them only if it is the first or last.
  const {startLocation:from,endLocation:to}=state.trip||{},loop=!to||samePlace(from,to),shows=day=>state.filter==='all'||state.filter===day?.id;
  const endPin=(location,mark,title)=>addEndPin(state.layers,location,mark,title);
  if(shows(state.days[0])||(loop&&shows(state.days[state.days.length-1])))endPin(from,loop?'▶⚑':'▶',loop?tl('Start and end: {place}',{place:shortPlace(from)}):tl('Start: {place}',{place:shortPlace(from)}));
  if(!loop&&shows(state.days[state.days.length-1]))endPin(to,'⚑',tl('Destination: {place}',{place:shortPlace(to)}));
}
// The drives whose road passes a point on the map: the nearest, and any others on the same road. Their lines are placed once, when first
// asked about, at zoom 0 (flat), since this runs each time the mouse moves; scale turns distances there into pixels on screen.
const flatLine=points=>points.map(p=>state.map.flat(p,0));
function drivesAt(point,drives,reach,scale=1){
  // How far p is from the straight line between a and b.
  const apart=(p,a,b)=>{const dx=b.x-a.x,dy=b.y-a.y,t=Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.y-a.y)*dy)/(dx*dx+dy*dy||1)));return Math.hypot(p.x-a.x-t*dx,p.y-a.y-t*dy);};
  const near=drives.map(drive=>{
    let away=Infinity;const flat=drive.flat||=flatLine(drive.points);
    for(let i=1;i<flat.length;i++)away=Math.min(away,apart(point,flat[i-1],flat[i])*scale);
    return {drive,away};
  });
  const nearest=Math.min(...near.map(n=>n.away));
  return nearest>reach?[]:near.filter(n=>n.away<=nearest+3).map(n=>n.drive);
}
const ROAD_COLOURS=[...ALT_COLOURS,'#8061bb','#238d9b'],roadColour=i=>ROAD_COLOURS[i%ROAD_COLOURS.length];
const roadsAt=(at,drives)=>drivesAt(state.map.flat(at,0),drives,window.matchMedia('(pointer:coarse)').matches?16:8,2**state.map.gl.getZoom());
// Draws these drives over the rest of the trip and marks their stops in the itinerary.
function showRoad(found){
  state.roadOff?.();
  const lines=state.map.group();addStripedRoutes(lines,found.map(d=>d.points),roadColour,{width:7,opacity:1});
  state.road=found;state.layers.fade(true);markRoadStops();
  state.roadOff=()=>{lines.remove();state.road=state.roadOff=null;state.layers.fade(false);markRoadStops();};
}
function closeRoad(){state.roadPopup?.remove();state.roadOff?.();}
// The road under the mouse stands out until the mouse leaves it; one that was selected stays. True over a road that can be selected.
function hoverRoad(at){
  if(state.altHover){state.altHover(at);return false;}
  const found=at?roadsAt(at,state.drives||[]):[];
  if(!state.roadPopup&&!(found.length===(state.road?.length||0)&&found.every((d,i)=>d===state.road[i]))){if(found.length)showRoad(found);else state.roadOff?.();}
  return found.length>0;
}
// Selecting a road on the map picks out every drive that uses it, here and in the itinerary, until its popup closes.
function selectRoad(at){
  if(state.alt)return;
  const found=roadsAt(at,state.drives||[]);
  if(!found.length){askAround(at);return;}
  const name=(id,location)=>{
    for(const day of state.days){const list=state.stops.get(day.id)||[],i=list.findIndex(x=>x.stop.id===id);if(i>=0)return (i+1)+'. '+list[i].stop.name;}
    return shortPlace(location);
  };
  // The planned times, as in the itinerary. A drive with no route worked out has no length to go by.
  const when=({day,leg})=>{
    const time=leg&&!day.untimed&&driveTimes(state.stops.get(day.id)||[],state.legs.get(day.id)||[],dayStartMin(day)).find(t=>t.leg===leg);
    return time?' · '+fmtHm(time.leave)+' – '+fmtHm(time.arrive):'';
  };
  const canAsk=featureOn('ai')&&!viewOnly();
  const rows=found.map((d,i)=>'<div class="road-drive"><span class="alt-swatch" style="background:'+roadColour(i)+'"></span><div><strong>'+esc(tl('{from} → {to}',{from:name(d.fromStopId,d.from),to:name(d.toStopId,d.to)}))+'</strong><small>'+esc(tl('Day {n}',{n:state.days.indexOf(d.day)+1})+when(d))+'</small>'+(d.leg?'<small>'+esc(legSummary(d.leg))+'</small>':'')+(d.leg&&canAsk?'<button type="button" class="text-button" data-road-find="'+i+'">'+esc(tl('✦ Find stops on this drive'))+'</button>':'')+'</div></div>');
  state.map.closePopup(); // a road picked before clears itself first
  showRoad(found);
  state.roadPopup=state.map.popup(at,rows.join('')+(canAsk?'<div class="road-drive"><span class="alt-swatch" style="visibility:hidden"></span><button type="button" class="text-button" data-road-around>'+esc(tl('✦ Find places around here'))+'</button></div>':''),{padding:phone.matches?mapPadding():{top:90,left:400,bottom:20,right:20},
    onClose:()=>{state.roadPopup=null;state.roadOff?.();}});
  const popup=state.roadPopup;
  popup.getElement().querySelectorAll('[data-road-find]').forEach(b=>b.addEventListener('click',()=>{
    const d=found[b.dataset.roadFind],box=popup.getElement().querySelector('.maplibregl-popup-content');
    box.querySelectorAll('[data-road-find],.road-drive:has([data-road-around])').forEach(x=>x.remove());
    box.insertAdjacentHTML('beforeend',stopAskHtml(tl('Stops between {from} and {to}, on the way or a short detour.',{from:name(d.fromStopId,d.from),to:name(d.toStopId,d.to)})));
    popup.setLngLat(popup.getLngLat()); // it grew, so it is placed again
    bindStopAsk(prompt=>pickAiStops(d.day.id,d.leg,prompt));
    $('stop-ask-prompt').focus({preventScroll:true});
  }));
  popup.getElement().querySelector('[data-road-around]')?.addEventListener('click',()=>{popup.remove();askAround(at);});
  $('stop-list').querySelector('.on-road')?.scrollIntoView({block:'center',behavior:'smooth'});
}
// Selecting the map away from any road or pin offers to ask the AI what is around there. With a popup open, it only closes that.
function askAround(at){
  if(!state.trip||!featureOn('ai')||viewOnly()||$('map').querySelector('.maplibregl-popup:not(.map-tip)'))return;
  const metres=aroundMetres(at);
  state.roadPopup=state.map.popup(at,stopAskHtml(tl('✦ Ask AI what is within about {distance} of here.',{distance:fmtDist(metres).replace(/[.,]0(?= )/,'')}),tl('What are you looking for? (optional)'),tl('Find places'),tl('Waterfalls, a café, a playground')),{padding:phone.matches?mapPadding():{top:90,left:400,bottom:20,right:20},onClose:()=>{state.roadPopup=null;}});
  bindStopAsk(prompt=>lookForIdeas(openIdeas({tripId:state.trip.id,prompt,params:{radiusMetres:String(metres)},around:{latitude:at[0],longitude:at[1]}})));
  if(!window.matchMedia('(pointer:coarse)').matches)$('stop-ask-prompt').focus({preventScroll:true}); // on a phone the keyboard would cover the map
}
// How far around a spot to look: about what the map shows, from 5 km for a town to the 20 km one search reaches.
function aroundMetres([latitude]){
  const box=$('map'),pixel=40075016*Math.cos(latitude*Math.PI/180)/(512*2**state.map.gl.getZoom());
  return Math.round(Math.min(20,Math.max(5,Math.min(box.clientWidth,box.clientHeight)/2*pixel/1000)))*1000;
}
// Outlines both ends of each picked drive in the itinerary, in that drive's colour. An end that isn't a stop, or is on a day not shown, is the day's own start or end row.
function markRoadStops(){
  const list=$('stop-list');
  list.querySelectorAll('.on-road').forEach(el=>el.classList.remove('on-road'));
  (state.road||[]).forEach((d,i)=>[[d.fromStopId,'▶'],[d.toStopId,'⚑']].forEach(([id,mark])=>{
    const el=(id&&list.querySelector('[data-stop="'+CSS.escape(id)+'"]'))||list.querySelector('[data-day-end="'+CSS.escape(d.day.id+mark)+'"]');
    if(!el||el.classList.contains('on-road'))return;
    el.classList.add('on-road');el.style.setProperty('--road',roadColour(i));
  }));
}
// On a phone the stop sits a little below the middle of what the sheet leaves, so its popup clears the top bar.
function focusStop(id){state.selected=id;renderSidebar();const marker=state.markers.get(id);if(marker){const [lat,lng]=marker.at;state.map.gl.easeTo({center:[lng,lat],zoom:Math.max(prefs.buildings3d?15:10,state.map.gl.getZoom()),pitch:prefs.buildings3d?55:0,offset:[0,phone.matches?44-(drawerSheet.height('half')-SHEET_TOP)/2:0],duration:500});marker.open(false);}}
function fitRoute(){if(!state.map)return;const points=[];for(const d of activeDays())for(const x of state.stops.get(d.id)||[])points.push([x.stop.location.latitude,x.stop.location.longitude]);
  // The whole trip takes in its start and destination; one day with no stops shows its drive.
  const ends=state.filter==='all'?[state.trip?.startLocation,state.trip?.endLocation]:points.length?[]:activeDays().flatMap(d=>(state.legs.get(d.id)||[]).flatMap(l=>[l.fromLocation,l.toLocation]));
  for(const l of ends)if(l)points.push([l.latitude,l.longitude]);
  state.map.fit(points,{padding:mapPadding(),maxZoom:10});}
function fields(items){return items.map(f=>f.type==='checks'?'<fieldset class="field full checks"><legend>'+esc(tl(f.label))+'</legend>'+f.options.map(o=>'<label><input type="checkbox" name="'+f.name+'-'+o.value+'"'+(f.value.includes(o.value)?' checked':'')+'> '+esc(tl(o.label))+'</label>').join('')+'</fieldset>':'<div class="field '+(f.full?'full':'')+'"><label for="f-'+f.name+'">'+esc(tl(f.label))+(f.required?' *':'')+'</label>'+ (f.type==='select'?'<select id="f-'+f.name+'" name="'+f.name+'">'+f.options.map(o=>'<option value="'+esc(o.value)+'" '+(o.value===f.value?'selected':'')+'>'+esc(tl(o.label))+'</option>').join('')+'</select>':f.type==='textarea'?'<textarea id="f-'+f.name+'" name="'+f.name+'">'+esc(f.value||'')+'</textarea>':'<input id="f-'+f.name+'" name="'+f.name+'" '+(f.type==='hours'?HOURS_INPUT:'type="'+(f.type||'text')+'"')+' '+(f.step?'step="'+f.step+'"':'')+' '+(f.required?'required':'')+' value="'+esc(f.value??'')+'" placeholder="'+esc(f.placeholder||'')+'">')+'</div>').join('');}
// One save at a time: pressing Save again while the first is on its way does nothing, and a slow save never touches a form opened since.
function openEditor(title,items,onSave,extraHtml=''){const form=$('editor-form'),button=$('editor-submit');let saving=false;button.disabled=false;button.textContent=tl('Save');$('editor-cancel').textContent=tl('Cancel');$('editor').classList.remove('sheet');$('editor-title').textContent=tl(title);$('stop-with-ai')?.remove();$('editor-fields').innerHTML=extraHtml+fields(items);$('editor-error').textContent='';$('editor').showModal();const submit=form.onsubmit=async e=>{e.preventDefault();if(saving)return;saving=true;button.disabled=true;const values=Object.fromEntries(new FormData(form).entries());let problem='';try{await onSave(values);}catch(error){problem=error.message;}saving=false;if(form.onsubmit!==submit)return;button.disabled=false;if(problem)$('editor-error').textContent=problem;else $('editor').close();};}
// accept is the confirm button's label; danger styles it red with the warning icon (DESIGN.md: Removing data).
function askConfirm(title,message,accept='Remove',danger=true,refuse='Cancel'){return new Promise(resolve=>{const dialog=$('confirm-dialog'),button=$('confirm-accept');dialog.querySelector('.dialog-actions [data-confirm-cancel]').textContent=tl(refuse);$('confirm-title').textContent=tl(title);$('confirm-message').textContent=message;button.className=danger?'danger-button':'primary-button';button.innerHTML=(danger?'<span aria-label="'+esc(tl('Warning'))+'">⚠</span> ':'')+esc(tl(accept));const finish=value=>{dialog.close();resolve(value);};button.onclick=e=>{e.preventDefault();finish(true);};dialog.querySelectorAll('[data-confirm-cancel]').forEach(b=>b.onclick=()=>finish(false));dialog.oncancel=()=>resolve(false);dialog.showModal();});}
function newTripPreferences(){const max=Math.round(Number(prefs.maxDrivingHours)*60);return {dailyDrivingMaxMinutes:max,maxLegMinutes:toMinutes(prefs.maxLegHours)||undefined,dailyDrivingTargetMinutes:Math.min(180,max),roadSurface:strictestSurface(prefs.sealed?'sealed_preferred':'any',prefs.vehicles[0]),lunchWindow:{start:prefs.lunchStart,end:prefs.lunchEnd},dinnerWindow:{start:prefs.dinnerStart,end:prefs.dinnerEnd}};}
const ACCENTS=[['','Default'],['#ececec','White'],['#3fb8c9','Teal'],['#3fcf8e','Green'],['#e8b04b','Amber'],['#e8865a','Orange'],['#f2685f','Red'],['#b18cff','Violet']];
// Light accents get dark text so buttons stay readable.
const accentFg=hex=>{const [r,g,b]=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));return 0.299*r+0.587*g+0.114*b>150?'#0b0b0b':'#fff';};
function applyAccent(){const style=document.documentElement.style;if(/^#[0-9a-f]{6}$/i.test(prefs.accent)){style.setProperty('--accent',prefs.accent);style.setProperty('--accent-fg',accentFg(prefs.accent));}else{style.removeProperty('--accent');style.removeProperty('--accent-fg');}}
function themeChoice(){const v=localStorage.getItem('trip-theme');return v==='light'||v==='dark'?v:'system';}
function setTheme(choice){try{localStorage.setItem('trip-theme',choice);}catch{}document.documentElement.dataset.theme=choice==='system'?(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'):choice;state.theme=document.documentElement.dataset.theme;}
function savePref(key,value){prefs[key]=value;prefsEdits++;try{localStorage.setItem('trip-prefs',JSON.stringify(prefs));}catch{}applyAccent();if(state.trip)renderSidebar();
  if(accountPrefs()&&ACCOUNT_PREFS.includes(key)){if(!prefsSync.unsent.includes(key))prefsSync.unsent.push(key);keepPrefsSync();pushPrefs();}}
// Settings saved to the account. How driving mode looks, and the theme, stay with each device.
const ACCOUNT_PREFS=['distance','currency','accent','fuelPrice','dueMargin','dayStart','visitMinutes','photoMinutes','maxDrivingHours','maxLegHours','sealed','avoidTolls','lunchStart','lunchEnd','dinnerStart','dinnerEnd','garageUnits','home','vehicles','packingLists','packingHidden','savedPlaces'];
// user: whose settings this browser holds; unsent: changes the account hasn't got yet, such as those made with no signal.
const prefsSync={user:'',unsent:[]};
try{const v=JSON.parse(localStorage.getItem('trip-prefs-sync')||'{}');if(typeof v.user==='string'&&Array.isArray(v.unsent))Object.assign(prefsSync,{user:v.user,unsent:v.unsent.filter(k=>ACCOUNT_PREFS.includes(k))});}catch{}
const accountPrefs=()=>Boolean(me.user)&&!me.authDisabled;
function keepPrefsSync(){try{localStorage.setItem('trip-prefs-sync',JSON.stringify(prefsSync));}catch{}}
// What a browser held before settings were saved to the account goes in with what is already there, so nothing is lost:
// lists are joined, and a single value fills a gap. renamed: vehicles that were in both, by the id this browser used.
function mergePrefs(local,saved){
  const merged={...saved},renamed={},same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  for(const key of ACCOUNT_PREFS){
    const mine=local[key];
    if(mine==null||same(mine,PREF_DEFAULTS[key])||(Array.isArray(mine)&&!mine.length))continue;
    if(saved[key]==null){merged[key]=mine;continue;}
    if(!Array.isArray(mine))continue;
    if(key==='packingHidden'){merged[key]=[...new Set([...saved[key],...mine])];continue;}
    const all=saved[key].map(x=>({...x}));
    for(const item of mine){
      if(key==='packingLists'){const twin=all.find(x=>x.name===item.name);if(twin)twin.items=[...new Set([...twin.items,...item.items])];else all.push(item);continue;}
      const twin=all.find(x=>x.id===item.id||(item.garageId?x.garageId===item.garageId:!x.garageId&&same({...x,id:''},{...item,id:''})));
      if(!twin){all.push(item);continue;}
      for(const [k,v] of Object.entries(item))if(twin[k]===undefined||twin[k]==='')twin[k]=v;
      if(twin.id!==item.id)renamed[item.id]=twin.id;
    }
    merged[key]=all;
  }
  return {merged,renamed,unsent:ACCOUNT_PREFS.filter(k=>k in merged&&!same(merged[k],saved[k]))};
}
let prefsEdits=0,prefsPush=null;
/** Brings this browser's settings in line with the account's. Returns whether any changed. */
async function syncPrefs(){
  if(!accountPrefs())return false;
  // Someone else's settings, home address included, are never shown to or saved for the next person on this browser.
  if(prefsSync.user&&prefsSync.user!==me.user.id){for(const k of ACCOUNT_PREFS){if(k in PREF_DEFAULTS)prefs[k]=PREF_DEFAULTS[k];else delete prefs[k];}prefs.vehicles=[];Object.assign(prefsSync,{user:me.user.id,unsent:[]});storePrefs();}
  const user=me.user.id,edits=prefsEdits,before=JSON.stringify(prefs),{preferences:saved}=await api('/api/me/preferences');
  // Changed while the answer was on its way, or someone else signed in: the answer may be out of date.
  if(edits!==prefsEdits||me.user?.id!==user)return false;
  if(prefsSync.user===user){for(const k of ACCOUNT_PREFS)if(k in saved&&!prefsSync.unsent.includes(k))prefs[k]=saved[k];}
  else{
    const {merged,renamed,unsent}=mergePrefs(prefs,saved);
    // Single values changed here since signing in are newer than the account's.
    for(const k of prefsSync.unsent)if(!Array.isArray(prefs[k])){merged[k]=prefs[k];if(!unsent.includes(k))unsent.push(k);}
    Object.assign(prefs,merged);Object.assign(prefsSync,{user,unsent});
    try{for(const k of Object.keys(localStorage))if(k.startsWith('trip-fuel:')){const v=JSON.parse(localStorage.getItem(k));if(renamed[v?.vehicleId])localStorage.setItem(k,JSON.stringify({...v,vehicleId:renamed[v.vehicleId]}));}}catch{}
  }
  storePrefs();pushPrefs();
  return JSON.stringify(prefs)!==before;
}
function storePrefs(){try{localStorage.setItem('trip-prefs',JSON.stringify(prefs));}catch{}keepPrefsSync();applyAccent();}
// Sends unsent changes one at a time. One that can't be sent now waits for the next change, sync or signal.
function pushPrefs(){return prefsPush||=(async()=>{
  while(accountPrefs()&&prefsSync.user===me.user.id&&prefsSync.unsent.length){
    const key=prefsSync.unsent[0],value=JSON.stringify(prefs[key]??null);
    try{await api('/api/me/preferences',json('PATCH',{[key]:JSON.parse(value)}));}
    catch(err){if(![400,413].includes(err.status))return;toast(err.message);}
    if(JSON.stringify(prefs[key]??null)===value){prefsSync.unsent=prefsSync.unsent.filter(k=>k!==key);keepPrefsSync();}
  }
})().finally(()=>{prefsPush=null;});}
window.addEventListener('online',()=>pushPrefs());
// Sign-in (server/auth.ts). setup: the first admin, with the code from the log; claim: a new person, with the code an admin gave them.
const me={user:null,authDisabled:false};
const AUTH_MODES={
  setup:{title:'Create the admin account',hint:'Nobody has an account on this server yet. You will be its admin.',submit:'Create account',fields:[['name','Email address','email','username'],['displayName','Display name (optional)','text','name',true],['newPassword','Password (at least 10 characters)','password','new-password']]},
  login:{title:'Sign in',hint:'',submit:'Sign in',fields:[['name','Email address','text','username'],['password','Password','password','current-password']],other:['claim','I have a setup code']},
  claim:{title:'Set up your account',hint:'Use your email address and the setup code an admin gave you, then choose your password.',submit:'Set password and sign in',fields:[['name','Email address','text','username'],['setupCode','Setup code','text','one-time-code'],['newPassword','New password (at least 10 characters)','password','new-password']],other:['login','I already have a password']},
  forgot:{title:'Forgot your password?',hint:'Enter your email address and Trip emails you a code to choose a new one.',submit:'Email me a code',fields:[['name','Email address','text','username']],other:['login','Back to sign in']},
  reset:{path:'claim',title:'Choose a new password',hint:'Enter the code from the email, then your new password.',submit:'Set password and sign in',fields:[['name','Email address','text','username'],['setupCode','Setup code','text','one-time-code'],['newPassword','New password (at least 10 characters)','password','new-password']],other:['login','Back to sign in']},
};
let authMode='login',mailOn=false,ssoName='',accessEmail='',turnstileSiteKey='',turnstileToken='',turnstileWidget=null,turnstileScriptPromise=null;
function loadTurnstile(){if(window.turnstile)return Promise.resolve();if(!turnstileScriptPromise)turnstileScriptPromise=new Promise((resolve,reject)=>{const s=document.createElement('script');s.src='https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';s.async=true;s.defer=true;s.onload=resolve;s.onerror=()=>reject(new Error('Could not load Cloudflare Turnstile.'));document.head.appendChild(s);});return turnstileScriptPromise;}
async function renderTurnstile(siteKey){turnstileSiteKey=siteKey;turnstileToken='';const box=$('turnstile-widget');box.classList.remove('hidden');box.innerHTML='';try{await loadTurnstile();turnstileWidget=window.turnstile.render(box,{sitekey:siteKey,callback:token=>{turnstileToken=token;},'expired-callback':()=>{turnstileToken='';},'error-callback':()=>{turnstileToken='';$('auth-error').textContent=tl('Cloudflare could not complete the check. Try again.');}});}catch(error){$('auth-error').textContent=error.message;}}
function clearTurnstile(){turnstileToken='';if(turnstileWidget!==null&&window.turnstile)window.turnstile.remove(turnstileWidget);turnstileWidget=null;$('turnstile-widget').classList.add('hidden');$('turnstile-widget').innerHTML='';}
function showAuth(mode,values={}){
  authMode=mode;clearTurnstile();const m=AUTH_MODES[mode];
  $('auth-title').textContent=tl(m.title);$('auth-hint').textContent=m.hint?tl(m.hint):'';$('auth-submit').textContent=tl(m.submit);$('auth-error').textContent='';
  $('auth-fields').innerHTML=m.fields.map(([k,l,t,ac,optional])=>'<label><span class="label">'+esc(tl(l))+'</span><input class="set-field'+(k==='setupCode'?' mono':'')+'" name="'+k+'" type="'+t+'" autocomplete="'+ac+'" value="'+esc(values[k]||'')+'"'+(optional?'':' required')+(t==='password'&&k==='newPassword'?' minlength="10"':'')+' spellcheck="false"></label>').join('');
  $('auth-switch').classList.toggle('hidden',!m.other);if(m.other)$('auth-switch').textContent=tl(m.other[1]);
  $('auth-forgot').classList.toggle('hidden',!mailOn||mode!=='login');
  $('auth-sso').classList.toggle('hidden',!ssoName||mode!=='login');$('auth-sso').disabled=false;$('auth-sso').textContent=tl('Continue with {name}',{name:ssoName});
  $('auth-access').classList.toggle('hidden',!accessEmail||mode!=='login');$('auth-access').disabled=false;$('auth-access').textContent=tl('Continue as {email}',{email:accessEmail});
  document.body.classList.add('signed-out');$('auth-view').classList.remove('hidden');const inputs=[...$('auth-fields').querySelectorAll('input')];(inputs.find(i=>!i.value)||inputs[0]).focus();
}
// Sign-in through the provider Garage uses too. The codes come from server/oidc.ts.
const SSO_FAILED={off:'That way of signing in is off.',expired:'That sign-in took too long, or began in another browser. Try again.',refused:'The sign-in provider turned that sign-in down.',failed:'The sign-in provider can\'t be used right now. Sign in with your password, or ask an admin to check it.','no-email':'The sign-in provider didn\'t share your email address. Ask an admin to check its settings.',unverified:'The sign-in provider doesn\'t say your email address is verified. Ask an admin to check its settings.',unknown:'Nobody in Trip has that email address. Ask an admin to add you.'}; // i18n: labels
async function startSso(){
  const button=$('auth-sso');button.disabled=true;
  try{location.assign((await api('/api/auth/sso',json('POST',{to:location.pathname+location.search}))).url);}
  catch(err){$('auth-error').textContent=err.message;button.disabled=false;}
}
// Cloudflare Access already asked who this is, and the server has checked its word for it (server/access.ts).
async function startAccess(){
  const button=$('auth-access');button.disabled=true;
  try{await api('/api/auth/access',json('POST',{}));$('auth-view').classList.add('hidden');await boot();}
  catch(err){$('auth-error').textContent=err.message;button.disabled=false;}
}
// A link from an invite or password reset email has the email address and code after the #, which never reaches a server. It is taken out of the address at once.
function codeFromLink(){
  const link=new URLSearchParams(location.hash.slice(1)),reset=link.get('reset'),setupCode=reset||link.get('setup');
  if(!setupCode||!link.get('email'))return null;
  history.replaceState(null,'',location.pathname+location.search);
  return {mode:reset?'reset':'claim',values:{name:link.get('email'),setupCode}};
}
// Signed out: say why the provider's sign-in failed, or, on a link from Garage, go straight to it, once.
function signedOut(){
  const query=new URLSearchParams(location.search),failed=query.get('sso');
  showAuth('login');
  if(failed){query.delete('sso');history.replaceState(null,'',location.pathname+(query.size?'?'+query:''));$('auth-error').textContent=tl(Object.hasOwn(SSO_FAILED,failed)?SSO_FAILED[failed]:SSO_FAILED.failed);return;}
  // Someone Cloudflare let in goes straight through, once: after signing out, or a refusal, the button is there instead.
  if(accessEmail){try{if(!sessionStorage.getItem('trip-access')){sessionStorage.setItem('trip-access','1');startAccess();return;}}catch{}}
  if(!ssoName||location.pathname!=='/journal')return;
  try{if(sessionStorage.getItem('trip-sso'))return;sessionStorage.setItem('trip-sso','1');}catch{return;}
  startSso();
}
async function submitAuth(e){
  e.preventDefault();const form=$('auth-form');
  if(!form.checkValidity()){form.reportValidity();return;}
  const body=Object.fromEntries(new FormData(form));if(turnstileToken)body.turnstileToken=turnstileToken;const button=$('auth-submit');button.disabled=true;
  try{
    const r=await api('/api/auth/'+(AUTH_MODES[authMode].path||authMode),json('POST',body));
    if(authMode==='forgot'){showAuth('reset',{name:body.name});$('auth-hint').textContent=tl('If {email} has an account here, a code is on its way. It works for 1 hour. Nothing after a few minutes? Check your spam folder, or ask an admin.',{email:body.name});return;}
    if(me.user&&me.user.id!==r.user.id){location.reload();return;} // an emailed link used while someone else was signed in: start clean as the new person
    me.user=r.user;$('auth-view').classList.add('hidden');document.body.classList.remove('signed-out');applyMe();loadAppInfo();await syncPrefs().catch(()=>{});renderUnsent();pushUnsent();readPhotoQueue().then(()=>pushPhotos());await loadTrips();await openAddress();}
  catch(err){$('auth-error').textContent=err.message;if(err.challenge)await renderTurnstile(err.challenge);}finally{button.disabled=false;}
}
function applyMe(){$('admin-open').classList.toggle('hidden',me.user?.role!=='admin');}
async function signOut(){await pushPrefs();await pushUnsent();await pushPhotos();const left=unsent().length+photoQueue.length;
  if(left&&!await askConfirm('Sign out and lose changes?',tl('Changes and photos not saved yet: {n}. Signing out removes them from this device. It can\'t be undone.',{n:left}),'Sign out'))return;
  await api('/api/auth/logout',{method:'POST'});for(const p of [...photoQueue])await dropPhoto(p.id).catch(()=>{});try{sessionStorage.setItem('trip-access','1');sessionStorage.setItem('trip-sso','1');}catch{}await clearOffline();try{const mine=unsent().map(e=>e.stamp);storeUnsent(allUnsent().filter(e=>!mine.includes(e.stamp)));for(const k of Object.keys(localStorage))if(k===COMPARED||k.startsWith(REC_PREFIX)||k.startsWith(REC_CHOICE))localStorage.removeItem(k);}catch{}drive.rec=null;history.replaceState(null,'',ADDRESS_BASE+'/');location.reload();} // a fresh page: nothing of this person's trips is left for the next one
// Trips are grouped by where they stand: under way means started, whatever the dates say; done means marked done (status completed or archived).
const today=()=>new Date().toLocaleDateString('en-CA');
function tripGroup(t){const now=today(),end=t.endDate||t.startDate;if(t.status==='completed'||t.status==='archived')return 'done';if(state.started?.[t.id])return 'now';if(!t.startDate)return 'undated';return end>=now?'upcoming':'past';}
const TRIP_GROUPS=[['now','Under way'],['upcoming','Upcoming'],['undated','Not dated yet'],['past','Past']]; // i18n: labels
const fmtDate=d=>new Date(d+'T00:00:00').toLocaleDateString(undefined,{day:'numeric',month:'short',year:'numeric'});
const shortPlace=l=>(l?.label||'').split(',')[0].trim();
function tripRow(t){
  const g=tripGroup(t),dates=t.startDate?dateRange(t.startDate,t.endDate):tl('No dates yet');
  return '<button type="button" role="menuitem" class="trip-row'+(t.id===state.trip?.id?' current':'')+'" data-trip="'+esc(t.id)+'"><span class="trip-row-name">'+esc(t.name)+'</span><span class="trip-row-meta">'+esc(dates)+'</span></button>';
}
// The trip dropdown: every trip not done yet (those are in the journal), grouped by time, soonest first for what's ahead and most recent first for what's behind.
function renderTrips(){
  const groups=new Map(TRIP_GROUPS.map(([k])=>[k,[]])),done=state.trips.filter(isDone).length;
  for(const t of state.trips)groups.get(tripGroup(t))?.push(t);
  const by=(a,b)=>(a.startDate||'').localeCompare(b.startDate||'')||a.name.localeCompare(b.name);
  groups.get('upcoming').sort(by);groups.get('now').sort(by);groups.get('undated').sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
  groups.get('past').sort((a,b)=>by(b,a));
  $('trip-menu').innerHTML=([...groups.values()].some(list=>list.length)?TRIP_GROUPS.filter(([k])=>groups.get(k).length).map(([k,label])=>'<div class="trip-menu-group"><div class="label">'+esc(tl(label))+'</div>'+groups.get(k).map(tripRow).join('')+'</div>').join(''):'<p class="muted trip-menu-empty">'+esc(state.trips.length?tl('No trips to plan or drive. Finished trips are in the Journal.'):tl('No trips yet.'))+'</p>')
    +(done?'<button type="button" role="menuitem" class="trip-row trip-menu-new" id="trip-menu-journal"><span>'+icon('journal')+' '+esc(tl(done===1?'{n} finished drive in the Journal':'{n} finished drives in the Journal',{n:done}))+'</span></button>':'')
    +'<button type="button" role="menuitem" class="trip-row trip-menu-new" id="trip-menu-new">'+esc(tl('＋ New trip'))+'</button>'
    +(state.trip&&!viewOnly()&&!isDone(state.trip)?'<button type="button" role="menuitem" class="trip-row trip-menu-new phone-only" id="trip-menu-duplicate">'+icon('copy')+' '+esc(tl('Duplicate this trip'))+'</button>':'');
  $('trip-menu-journal')?.addEventListener('click',()=>{closeTrips();openJournal().catch(err=>toast(err.message));});
  $('trip-menu-duplicate')?.addEventListener('click',()=>{closeTrips();duplicateTrip().catch(err=>toast(err.message));});
  $('trip-menu-new').addEventListener('click',()=>{closeTrips();openNewTrip();});
  $('trip-menu').querySelectorAll('[data-trip]').forEach(b=>b.addEventListener('click',async()=>{closeTrips();try{await selectTrip(b.dataset.trip);}catch(err){toast(err.message);}}));
}
// Totals change with every edit, so the list is fetched fresh each time the menu opens.
async function openTrips(){renderTrips();$('trip-menu').classList.remove('hidden');$('trip-switch').setAttribute('aria-expanded','true');try{const d=await api('/api/trips');state.trips=d.trips||[];state.summaries=d.summaries||{};state.access=d.access||{};state.started=d.started||{};renderTrips();}catch(err){toast(err.message);}}
function closeTrips(){$('trip-menu').classList.add('hidden');$('trip-switch').setAttribute('aria-expanded','false');}
// The Journal: finished trips on the right, all of them drawn on the map, each opening on a page of its own.
// The notes and costs of the open trip, with what still waits on this device.
async function loadEntries(){
  const base='/api/trips/'+encodeURIComponent(state.trip.id),id=state.trip.id,before=unsent(),last=state.journalOf===id?state:{};
  // With no signal, what was last loaded is shown rather than nothing.
  const [notes,costs]=await Promise.all([api(base+'/journal').catch(()=>last.journal),api(base+'/costs').catch(()=>last.costs)]);
  if(state.trip?.id!==id)return;
  const waiting=[...before,...unsent()];
  state.journalOf=id;state.journal=withUnsent(id,'journal',Array.isArray(notes)?notes:[],waiting);state.costs=withUnsent(id,'costs',Array.isArray(costs)?costs:[],waiting);
}
const clockTime=iso=>new Date(iso).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'});
// date: the day it stands under, so a note from that day needs only its time.
const noteBlock=(n,date)=>'<div class="jt-note">'+(n.title?'<strong>'+esc(n.title)+'</strong>':'')+'<p>'+esc(n.body)+'</p><span class="muted">'+esc(date&&localDay(n.occurredAt)===date?clockTime(n.occurredAt):new Date(n.occurredAt).toLocaleString())+'</span>'+unsentMark(n.id)
  +(viewOnly()?'':'<span class="jt-note-actions"><button class="mini-button" data-note-edit="'+esc(n.id)+'">'+esc(tl('Edit'))+'</button><button class="mini-button danger" data-note-remove="'+esc(n.id)+'">'+esc(tl('Remove'))+'</button></span>')+'</div>';
// The journal of a trip still being planned or driven, day by day.
async function openTripJournal(){
  const id=state.trip.id;
  await Promise.all([loadEntries(),loadPhotos().catch(()=>{})]);
  if(state.trip?.id!==id)return;
  const photoGrid=list=>list.length?'<div class="journal-photos">'+list.map(p=>photoTile(p)).join('')+'</div>':'';
  const add=dayId=>viewOnly()?'':'<button class="text-button" data-note-add="'+esc(dayId||'')+'">'+esc(tl('＋ Write a note'))+'</button>';
  const dates=dayDates();
  const days=state.days.map((day,i)=>{
    const entries=state.stops.get(day.id)||[],legs=state.legs.get(day.id)||[],date=dates[i];
    const metres=legs.reduce((n,l)=>n+l.distanceMetres,0),seconds=legs.reduce((n,l)=>n+l.durationSeconds,0);
    return '<section class="jt-day"><h3>'+esc(tl('Day {n}',{n:i+1}))+(date?' <span class="muted">'+esc(fmtDate(date))+'</span>':'')+'</h3>'
      +(legs.length?'<p class="muted">'+esc(tl('{distance} driving, {time}',{distance:fmtDist(metres),time:fmtMinutes(seconds)}))+'</p>':'')
      +(entries.length?'<ol class="jt-stops">'+entries.map(({stop,association})=>'<li class="'+(association.visitedAt?'visited':'')+'">'+esc(stop.name)+(association.visitedAt?' <span class="muted">'+esc(tl('visited {time}',{time:clockTime(association.visitedAt)}))+'</span>':'')+'</li>').join('')+'</ol>':'')
      +photoGrid(state.photos.filter(p=>photoDay(p,dates)===day.id))
      +state.journal.filter(n=>n.dayId===day.id).map(n=>noteBlock(n,date)).join('')+costLines(state.costs.filter(c=>c.dayId===day.id))+add(day.id)+addCost(day.id)+'</section>';
  }).join('');
  const {photos,notes,costs}=dayless(dates);
  showDrawer('This trip’s journal',(state.trips.some(isDone)?'<button type="button" class="pill-button" id="whole-journal">‹ '+esc(tl('Finished drives'))+'</button>':'')
    +'<div class="journal-tools"><button id="photos-button" class="pill-button">'+icon('photos')+' '+esc(tl('Photos'))+'</button><button id="track-button" class="pill-button" title="'+esc(tl('Recorded tracks: the route you actually drove'))+'">'+icon('tracks')+' '+esc(tl('Tracks'))+'</button></div>'
    +costTotals(state.costs)+(days||'<p class="muted">'+esc(tl('No days planned yet.'))+'</p>')
    +(photos.length?'<section class="jt-day"><h3>'+esc(tl('Other photos'))+'</h3><p class="muted">'+esc(tl('With no date, or taken on a date that isn\'t one of the trip\'s days.'))+'</p>'+photoGrid(photos)+'</section>':'')
    +'<section class="jt-day"><h3>'+esc(tl('Other notes'))+'</h3>'+notes.map(n=>noteBlock(n)).join('')+costLines(costs)+add('')+addCost('')+'</section>'
    +'<p class="muted jt-download">'+esc(tl('Keep or send this journal as one page; print it to save a PDF.'))+'<br>'+copyLinks()+'</p>');
  $('whole-journal')?.addEventListener('click',()=>openJournal().catch(err=>toast(err.message)));
  $('photos-button').addEventListener('click',()=>openPhotos().catch(err=>toast(err.message)));
  $('track-button').addEventListener('click',()=>openTracks().catch(err=>toast(err.message)));
}
// What belongs to the trip but to none of its days.
function dayless(dates){
  const loose=x=>!x.dayId||!state.days.some(d=>d.id===x.dayId);
  return {photos:state.photos.filter(p=>!state.days.some(d=>d.id===photoDay(p,dates))),notes:state.journal.filter(loose),costs:state.costs.filter(loose)};
}
// Plain links: the server sends the page as a download, and the demo stops /api/ links itself.
const copyUrl=()=>'/api/trips/'+encodeURIComponent(state.trip.id)+'/journal/export.html';
const copyLinks=()=>'<a class="export-link" href="'+esc(copyUrl())+'?home=hide">'+esc(tl('Download a copy'))+'</a> '+esc(tl('(leaves out where the trip starts and ends)'))+' · <a class="export-link" href="'+esc(copyUrl())+'">'+esc(tl('Download with them'))+'</a>';
const partFrame=part=>part?' style="--part:'+part.colour+'" title="'+esc(part.name)+'"':'';
const photoTile=(p,cls='',part)=>'<a'+(cls?' class="'+cls+'"':'')+partFrame(part)+' href="'+esc(photoUrl(p,true))+'" target="_blank" rel="noopener"><img loading="lazy" src="'+esc(photoUrl(p))+'" alt="'+esc([part?.name,photoAlt(p)].filter(Boolean).join('. '))+'"></a>';
// Trip costs: money spent, by day, totalled for the trip. Amounts are in the person's currency, shown with their symbol.
const COST_LABELS={fuel:'Fuel',food:'Food',accommodation:'Accommodation',entry:'Entry fees',other:'Other'}; // i18n: labels
const money=n=>prefs.currency+Number(n).toFixed(2);
function costLines(list){
  if(!list.length)return '';
  return '<ul class="jt-costs">'+list.map(c=>'<li><span>'+esc(tl(COST_LABELS[c.category]))+(c.note?' <span class="muted">'+esc(c.note)+'</span>':'')+(c.fillUp?' <span class="muted">'+esc(fillText(c.fillUp.volume,c.fillUp.odometer,...c.fillUp.units.split(':').reverse()))+'</span>':'')+unsentMark(c.id)+'</span><span>'+esc(money(c.amount))+(viewOnly()?'':' <button class="mini-button" data-cost-edit="'+esc(c.id)+'">'+esc(tl('Edit'))+'</button> <button class="mini-button danger" data-cost-remove="'+esc(c.id)+'" aria-label="'+esc(tl('Remove cost'))+'">×</button>')+'</span></li>').join('')+'</ul>';
}
const addCost=dayId=>viewOnly()?'':'<button class="text-button" data-cost-add="'+esc(dayId||'')+'">'+esc(tl('＋ Add a cost'))+'</button>';
function costTotals(list,heading=total=>tl('Spent on this trip: {total}',{total})){
  if(!list.length)return '';
  const by=Object.keys(COST_LABELS).map(k=>[k,list.filter(c=>c.category===k).reduce((n,c)=>n+c.amount,0)]).filter(([,n])=>n>0);
  return '<p class="muted jt-spent"><strong>'+esc(heading(money(list.reduce((n,c)=>n+c.amount,0))))+'</strong><br>'+esc(by.map(([k,n])=>tl('{category} {amount}',{category:tl(COST_LABELS[k]),amount:money(n)})).join(' · '))+'</p>';
}
const volumeName=unit=>unit==='L'?tl('L'):tl('gal');
const fillText=(volume,odometer,volumeUnit,distanceUnit)=>tl('{volume} at {odometer}',{volume:Number(volume).toLocaleString()+' '+volumeName(volumeUnit),odometer:Number(odometer).toLocaleString()+' '+distanceUnit});
const costName=c=>tl(COST_LABELS[c.category])+' '+money(c.amount);
// The form closes as soon as the note or cost is safe, without waiting for the journal to load.
function showKept(saved){if(!saved)toast(KEPT);(isDone(state.trip)?loadEntries().then(renderStory):openTripJournal()).catch(err=>toast(err.message));}
// With a Garage car on the trip, a fuel cost can also be logged as a fill-up, to send to Garage when the trip is done.
function costEditor(dayId,existing){
  // A fill-up already logged keeps the units it was read in, whatever car the trip has now.
  const was=existing?.fillUp,[distanceUnit,volumeUnit]=was?.units.split(':')||[];
  const car=was?{distanceUnit,volumeUnit}:state.car?.linked&&state.car.volumeUnit?state.car:null,planned=state.days.find(d=>d.id===dayId)?.date,now=localToday(),trip=state.trip.id,id=existing?.id||newId();
  const fill=car?[{name:'volume',label:tl('Fuel added, {unit} (optional)',{unit:volumeName(car.volumeUnit)}),type:'number',step:'any',value:was?.volume},{name:'odometer',label:tl('Odometer at the pump, {unit}',{unit:car.distanceUnit}),type:'number',step:'1',value:was?.odometer},{name:'fillDate',label:'Filled on',type:'date',value:was?.date||(planned&&planned<now?planned:now)},{name:'full',label:'Filled to the top',type:'select',value:was&&!was.full?'no':'yes',options:[{value:'yes',label:'Yes'},{value:'no',label:'No, only part'}]}]:[];
  // The stops of its day, or of the whole trip when it isn't on one yet.
  const places=state.days.flatMap((d,i)=>dayId&&d.id!==dayId?[]:(state.stops.get(d.id)||[]).map(({stop})=>({day:d.id,stop,name:dayId?stop.name:tl('Day {n}: {stop}',{n:i+1,stop:stop.name})})));
  openEditor(existing?'Edit cost':'Add a cost',[{name:'category',label:'What for',type:'select',value:existing?.category||'fuel',options:Object.entries(COST_LABELS).map(([value,label])=>({value,label}))},{name:'amount',label:'Amount',type:'number',step:'0.01',required:true,value:existing?.amount},{name:'note',label:'Note (optional)',full:true,placeholder:'Shell, Torquay',value:existing?.note},{name:'stop',label:'Where (optional)',type:'select',full:true,value:existing?.stopId||'',options:[{value:'',label:'No stop'},...places.map(x=>({value:x.stop.id,label:x.name}))]},...fill],async v=>{
    const amount=Number(v.amount);
    if(!(amount>=0))throw new Error(tl('Enter an amount of 0 or more.'));
    const isFill=car&&v.category==='fuel'&&(v.volume!==''||v.odometer!=='');
    if(isFill&&!(Number(v.volume)>0&&Number(v.odometer)>0))throw new Error(tl('Enter both the fuel added and the odometer, or neither.'));
    if(isFill&&(!v.fillDate||v.fillDate>localToday()))throw new Error(tl('Enter the day you filled up, not one in the future.'));
    const at=places.find(x=>x.stop.id===v.stop);
    const saved=await keepChange({kind:'costs',trip,id,name:costName({category:v.category,amount}),body:{category:v.category,amount,...(isFill?{fillUp:{date:v.fillDate,odometer:Number(v.odometer),volume:Number(v.volume),units:car.distanceUnit+':'+car.volumeUnit,full:v.full==='yes'}}:{}),...(at?{dayId:at.day,stopId:at.stop.id}:dayId?{dayId}:{}),...(v.note?.trim()?{note:v.note.trim()}:{})}});
    showKept(saved);
  },fill.length?'<p class="field full muted">'+esc(existing?.garageCarId?tl('This fill-up is already in Garage. Changes here don\'t reach it, so change it there too.'):tl('Add the fuel and odometer to log a fill-up you can send to Garage when the trip is done.'))+'</p>':'');
  if(existing){$('editor-fields').insertAdjacentHTML('beforeend','<button type="button" class="text-button danger-text" id="cost-remove">'+esc(tl('Remove cost'))+'</button>');$('cost-remove').addEventListener('click',()=>removeCost(existing.id));}
  const show=()=>fill.forEach(f=>$('f-'+f.name).closest('.field').classList.toggle('hidden',$('f-category').value!=='fuel'));
  $('f-category').addEventListener('change',show);show();
}
const noteName=n=>n.title||n.body.slice(0,80);
function noteEditor(existing,dayId){
  const trip=state.trip.id,id=existing?.id||newId();
  openEditor(existing?'Edit note':'Write a note',[{name:'title',label:'Title',value:existing?.title||'',full:true},{name:'body',label:'Note',type:'textarea',value:existing?.body||'',full:true}],async values=>{
    if(!String(values.body||'').trim())throw new Error(tl('Write something first.'));
    const body={title:String(values.title||''),body:String(values.body),occurredAt:existing?.occurredAt||new Date().toISOString(),...((existing?existing.dayId:dayId)?{dayId:existing?existing.dayId:dayId}:{})};
    showKept(await keepChange({kind:'journal',trip,id,name:noteName(body),body}));
  });
}
async function removeCost(id){
  if(!await askConfirm('Remove this cost?',tl('It comes off the trip total. It can\'t be undone.')))return;
  const cost=state.costs.find(c=>c.id===id);closeEditor();
  try{showKept(await keepChange({kind:'costs',trip:state.trip.id,id,name:costName(cost),remove:true}));}catch(err){toast(err.message);}
}
async function removeNote(id){
  if(!await askConfirm('Remove this note?',tl('The note is deleted from the journal. It can\'t be undone.')))return;
  const note=state.journal.find(n=>n.id===id);
  try{showKept(await keepChange({kind:'journal',trip:state.trip.id,id,name:noteName(note),remove:true}));}catch(err){toast(err.message);}
}
// The buttons on notes and costs, in the drawer and on a finished trip's page.
function entryClick(e){
  const b=e.target.closest('button');if(!b)return;
  const {noteAdd,noteEdit,noteRemove,costAdd,costEdit,costRemove}=b.dataset;
  if(noteAdd!==undefined)noteEditor(null,noteAdd);
  else if(costAdd!==undefined)costEditor(costAdd);
  else if(noteEdit)noteEditor(state.journal.find(n=>n.id===noteEdit));
  else if(costEdit){const cost=state.costs.find(c=>c.id===costEdit);costEditor(cost.dayId||'',cost);}
  else if(noteRemove)removeNote(noteRemove);
  else if(costRemove)removeCost(costRemove);
}
// Everything kept about a finished trip, for the list and the map: photos, notes, and its days with their stops.
async function pastTrip(t){
  const base='/api/trips/'+encodeURIComponent(t.id),[photos,notes,d,costs,life]=await Promise.all([api(base+'/photos').catch(()=>[]),api(base+'/journal').catch(()=>[]),api(base+'/days').catch(()=>({days:[]})),api(base+'/costs').catch(()=>[]),api(base+'/lifecycle').catch(()=>null)]);
  // shortcut: two requests per day of every finished trip (its stops here, its road in drawPast); add a summary route if people keep dozens of long trips.
  const days=await Promise.all((d.days||[]).map(async day=>({day,stops:(await api(base+'/days/'+encodeURIComponent(day.id)+'/stops').catch(()=>({stops:[]}))).stops||[]})));
  return {trip:t,photos:Array.isArray(photos)?photos:[],notes:Array.isArray(notes)?notes:[],days,life,costs:Array.isArray(costs)?costs:[]};
}
// Where a finished trip went: the stops marked visited, or every stop if none were marked.
function pastPlaces(p){const all=p.days.flatMap(d=>d.stops),seen=all.filter(x=>x.association.visitedAt);return (seen.length?seen:all).map(x=>x.stop);}
const pastMetres=p=>p.life?.outcome?.distanceMetres??state.summaries?.[p.trip.id]?.distanceMetres??0;
const pastDates=p=>actualDates(p.life)||{start:p.trip.startDate||'',end:p.trip.endDate||p.trip.startDate||''};
function pastTotals(past){
  const n=(key,count,more)=>tl(count===1?key:more,{n:count}),sum=of=>past.reduce((total,p)=>total+of(p),0),metres=sum(pastMetres),spent=sum(p=>p.costs.reduce((m,c)=>m+c.amount,0));
  return '<div class="past-totals">'+[n('{n} drive',past.length,'{n} drives'),metres?fmtDist(metres,0):'',n('{n} day',sum(p=>p.days.length),'{n} days'),n('{n} place',sum(p=>pastPlaces(p).length),'{n} places'),spent?money(spent):''].filter(Boolean).map(x=>'<span class="stat">'+esc(x)+'</span>').join('')+'</div>';
}
function onThisDay(past){
  const md=today().slice(5),year=today().slice(0,4);
  return past.flatMap(p=>p.days.map((d,i)=>({p,d,date:drivenDate(d.day,i,d.stops,p.life)})).filter(({date})=>date.slice(5)===md&&date.slice(0,4)<year)).map(({p,d,date})=>
    '<button type="button" class="jt-note jt-hit" data-trip="'+esc(p.trip.id)+'"><strong>'+esc(tl('On this day in {year}',{year:date.slice(0,4)}))+'</strong><p>'+esc(tl('Day {n} of {trip}',{n:d.day.dayNumber,trip:p.trip.name}))+'</p></button>').join('');
}
const thumbOrIcon=p=>p?'<img loading="lazy" src="'+esc(photoUrl(p))+'" alt="">':'<span class="past-blank">'+icon('scenic')+'</span>';
function pastRow(p){
  const {start,end}=pastDates(p),metres=pastMetres(p),stops=pastPlaces(p).length,photos=p.photos.length;
  const facts=[metres?fmtDist(metres,0):'',tl(stops===1?'{n} stop':'{n} stops',{n:stops}),photos?tl(photos===1?'{n} photo':'{n} photos',{n:photos}):''].filter(Boolean).join(' · ');
  return '<button type="button" class="past-row'+(p.trip.id===state.trip?.id?' current':'')+'" data-trip="'+esc(p.trip.id)+'">'+thumbOrIcon(p.photos[0])+'<span><span class="past-dates">'+esc(start?dateRange(start,end):tl('No dates yet'))+'</span><strong>'+esc(p.trip.name)+'</strong><span class="muted">'+esc(facts)+'</span><span class="past-hit muted"></span></span></button>';
}
// The last month's drives come first with no heading, then the rest of the year, then a heading for each year.
function pastGroups(past){
  const recent=new Date(Date.now()-31*864e5).toLocaleDateString('en-CA'),year=today().slice(0,4),groups=new Map();
  for(const p of past){
    const {end}=pastDates(p),name=end>=recent?'':!end?tl('No dates yet'):end.slice(0,4)===year?tl('Earlier in {year}',{year}):end.slice(0,4);
    groups.set(name,[...(groups.get(name)||[]),p]);
  }
  return [...groups].map(([name,list])=>'<section class="past-group">'+(name?'<h3 class="eyebrow">'+esc(name)+'</h3>':'')+list.map(pastRow).join('')+'</section>').join('');
}
// Shows the drives whose name or notes hold every word, with the note that matched.
function searchPast(past,query){
  const words=query.trim().toLowerCase().split(/\s+/).filter(Boolean),has=text=>words.every(w=>text.toLowerCase().includes(w));let found=0;
  for(const p of past){
    const row=$('drawer-content').querySelector('.past-row[data-trip="'+CSS.escape(p.trip.id)+'"]'),note=words.length&&p.notes.find(n=>has((n.title||'')+' '+n.body)),on=has(p.trip.name)||Boolean(note);
    const text=note?(has(note.title||'')?note.title:note.body):'';
    row.classList.toggle('hidden',!on);row.querySelector('.past-hit').textContent=text.length>120?text.slice(0,120)+'…':text;found+=on;
  }
  $('drawer-content').querySelectorAll('.past-group').forEach(g=>g.classList.toggle('hidden',!g.querySelector('.past-row:not(.hidden)')));
  $('journal-none').classList.toggle('hidden',found>0);
}
// The Journal closes, so the finished trip can be seen.
function openPastTrip(id){
  $('drawer').classList.add('hidden');state.story=true;
  if(state.trip?.id===id&&state.loaded===id){leavePast();return;}
  selectTrip(id).catch(err=>toast(err.message));
}
// carId: only the finished trips made with that Garage car, as opened from the car's page in Garage.
async function openJournal(carId=''){
  const newest=p=>{const {start,end}=pastDates(p);return end||start||p.trip.updatedAt;};
  const done=state.trips.filter(t=>isDone(t)&&(!carId||state.garageCars?.[t.id]?.id===carId));
  if(!done.length&&!carId&&state.trip)return openTripJournal();
  const turn=state.journalTurn=(state.journalTurn||0)+1,past=(await Promise.all(done.map(pastTrip))).sort((a,b)=>newest(b).localeCompare(newest(a)));
  if(turn!==state.journalTurn)return;
  const whole=carId?'<p class="eyebrow">'+esc(done.length?tl('Trips with {car}',{car:state.garageCars[done[0].id].label}):tl('Trips with this car'))+'</p><button type="button" class="mini-button" id="whole-journal">'+esc(tl('Show the whole journal'))+'</button>':'';
  // The open trip's own notes, photos and costs, while it isn't finished.
  const own=!carId&&state.trip&&!isDone(state.trip)?'<button type="button" class="past-own" id="own-journal"><span>'+esc(tl('Notes, photos and costs for {trip}',{trip:state.trip.name}))+'</span><span aria-hidden="true">›</span></button>':'';
  state.journalCar=carId;
  showDrawer('Journal',whole+(done.length?pastTotals(past)+'<div class="search-row jt-search"><input id="journal-search" type="search" placeholder="'+esc(tl('Search names and notes'))+'" aria-label="'+esc(tl('Search names and notes'))+'"></div>'+own+onThisDay(past)+pastGroups(past)+'<p class="muted hidden" id="journal-none">'+esc(tl('No drives match.'))+'</p>'
    :'<div class="empty-state">'+esc(carId?tl('No finished trips with this car yet. Choose it under Get ready › Car on a trip, and mark the trip done when you get home.'):tl('Finished trips show here, with their photos. Mark a trip done when you get home.'))+'</div>'));
  $('whole-journal')?.addEventListener('click',()=>openJournal().catch(err=>toast(err.message)));
  $('own-journal')?.addEventListener('click',()=>openTripJournal().catch(err=>toast(err.message)));
  $('journal-search')?.addEventListener('input',e=>searchPast(past,e.target.value));
  $('drawer-content').querySelectorAll('[data-trip]').forEach(b=>b.addEventListener('click',()=>openPastTrip(b.dataset.trip)));
  if(done.length)drawPast(past);
}
// Every finished drive on the map while the list is open, in place of the open trip; the plan on the left folds away.
function drawPast(past){
  state.past?.group?.remove();
  const folded=state.past?state.past.folded:!phone.matches&&!$('itinerary').classList.contains('hidden');
  if(folded&&!state.past)foldPlan(true);
  const group=state.map?.group(),shown=state.past={group,folded};
  document.querySelector('.app-shell').classList.add('past');renderStory();
  if(!group)return;
  state.layers.show(false);state.photoLayer.show(false);closeRoad();
  const from=l=>[l.latitude,l.longitude];
  for(const p of past){
    const places=pastPlaces(p).filter(s=>Number.isFinite(s.location?.latitude)),home=p.trip.startLocation;
    // The name stands at the stop furthest from home, where drives from one home are apart.
    const far=places.reduce((best,s)=>{const away=home?metresBetween(s.location,home):0;return !best||away>best.away?{at:from(s.location),away}:best;},null);
    const current=p.trip.id===state.trip?.id,open=()=>openPastTrip(p.trip.id);
    if(far)group.pin(far.at,'<span class="past-name'+(current?' current':'')+'">'+esc(p.trip.name)+'</span>',{title:p.trip.name,size:[0,0],click:open,order:current?3:2});
    for(const {day} of p.days)api('/api/trips/'+encodeURIComponent(p.trip.id)+'/days/'+encodeURIComponent(day.id)+'/route-legs').then(({routeLegs=[]})=>{
      if(state.past!==shown)return;
      for(const leg of routeLegs){
        const road=leg.geometry&&window.decodeTripPolyline?window.decodeTripPolyline(leg.geometry):[];
        const line=road.length>1?road:leg.fromLocation&&leg.toLocation?[from(leg.fromLocation),from(leg.toLocation)]:[];
        if(line.length>1)group.line(line,{colour:'--accent',width:current?5:3,opacity:current?1:.55,click:open,...(road.length>1?{}:{dash:[2,2]})});
      }
    }).catch(()=>{});
  }
  state.map.fit(past.flatMap(p=>[...pastPlaces(p).map(s=>s.location),p.trip.startLocation]).filter(l=>Number.isFinite(l?.latitude)).map(from),{padding:mapPadding(),maxZoom:10});
}
function foldPlan(on){$('itinerary').classList.toggle('hidden',on);$('show-panel').classList.toggle('hidden',!on);}
function leavePast(){
  const past=state.past;state.journalTurn=(state.journalTurn||0)+1;
  if(past){
    state.past=null;past.group?.remove();document.querySelector('.app-shell').classList.remove('past');
    state.layers?.show(true);state.photoLayer?.show(true);if(past.folded)foldPlan(false);fitRoute();
  }
  renderStory();
}
// A finished trip's own page, over the map. state.story: it is wanted; the Journal's map and choosing where a photo was taken go before it.
const isDone=t=>Boolean(t)&&tripGroup(t)==='done';
const storyOpen=()=>Boolean(state.story&&(!window.tripShared||tripShared.finished)&&isDone(state.trip)&&state.loaded===state.trip.id&&!state.past&&!state.photoPin);
// How far a day was driven and between which times, from the tracks recorded that day; where two cover the same time the longer one counts.
function dayDrive(date){
  const at=Date.parse,kept=[];
  for(const t of state.tracks.filter(t=>t.startedAt&&t.endedAt&&localDay(t.startedAt)===date).sort((a,b)=>b.distanceMetres-a.distanceMetres))
    if(!kept.some(k=>at(t.startedAt)<at(k.endedAt)&&at(k.startedAt)<at(t.endedAt)))kept.push(t);
  kept.sort((a,b)=>at(a.startedAt)-at(b.startedAt));
  return kept.length?{metres:kept.reduce((n,t)=>n+t.distanceMetres,0),start:kept[0].startedAt,end:kept.at(-1).endedAt}:null;
}
// A stop ticked when the trip was finished has the time of the stop beside it plus a moment (tickedAt), so its own time isn't known.
const visitTimeKnown=(entry,entries)=>!entries.some(o=>{const after=Date.parse(entry.association.visitedAt)-Date.parse(o.association.visitedAt||'');return o!==entry&&after>0&&after<1000;});
// The roads and stops of a finished trip, each in its own colour, in the order they were driven. After twelve they start again;
// neighbours are always far apart. White numbers can be read on all of them, and they stand out on the light and the dark map.
const PART_COLOURS=['#ce0a23','#11846e','#b403bf','#727b04','#2053fc','#b55e06','#05727b','#e00c86','#04781f','#8e4afe','#836202','#0d7dad'];
// Where a line passes closest to a place. within: only the first time it comes that near, looking from segment `from` on.
function closestOn(line,place,{from=0,within}={}){
  const [lat,lon]=place,k=Math.cos(toRad(lat));let best;
  for(let i=from;i<line.length-1;i++){
    const [aLat,aLon]=line[i],dy=line[i+1][0]-aLat,dx=(line[i+1][1]-aLon)*k,t=Math.max(0,Math.min(1,((lat-aLat)*dy+(lon-aLon)*k*dx)/(dy*dy+dx*dx||1)));
    const point=[aLat+dy*t,aLon+(line[i+1][1]-aLon)*t],metres=metresBetween(pt(point),pt(place));
    if(within&&metres>within){if(best)break;continue;}
    if(!best||metres<best.metres)best={metres,point,i};
  }
  return best;
}
// What a finished trip's page colours: days (a day's id to its roads and stops) and photos (a photo's id to its road or stop).
// A road leads to a stop that was visited, or home from the last one. lines: what was recorded, else the plan (guess).
function tripParts(dates){
  const days=new Map(),all=state.days.flatMap(d=>state.stops.get(d.id)||[]),any=all.some(e=>e.association.visitedAt),tracks=state.tracks.filter(t=>t.points.length);
  let n=0,before='';
  const next=()=>PART_COLOURS[n++%PART_COLOURS.length],at=l=>[l.latitude,l.longitude];
  for(const [d,day] of state.days.entries()){
    const entries=state.stops.get(day.id)||[],reached=entries.filter(e=>!any||e.association.visitedAt),plans=[],driven=[];
    let stop=0;
    for(const leg of state.legs.get(day.id)||[]){
      const road=leg.geometry&&window.decodeTripPolyline?window.decodeTripPolyline(leg.geometry):[],line=road.length>1?road:leg.fromLocation&&leg.toLocation?[at(leg.fromLocation),at(leg.toLocation)]:[];
      const k=leg.toLocation?entries.findIndex((e,i)=>i>=stop&&metresBetween(e.stop.location,leg.toLocation)<1):-1;
      stop=k<0?entries.length:k;
      const to=entries.slice(stop).map(e=>reached.indexOf(e)).find(i=>i>=0)??reached.length;
      if(line.length>1)(plans[to]??=[]).push(line);
    }
    // A recorded track is cut where it first passes each stop, in the order they were visited.
    let k=0;
    for(const t of tracks.filter(t=>t.startedAt&&localDay(t.startedAt)===dates[d]).sort((a,b)=>a.startedAt.localeCompare(b.startedAt)).flatMap(t=>t.points)){
      let start=t[0],from=0;
      for(let i=k;i<reached.length;i++){
        const hit=closestOn(t,at(reached[i].stop.location),{from,within:500});
        if(!hit)continue;
        (driven[i]??=[]).push([start,...t.slice(from+1,hit.i+1),hit.point]);start=hit.point;from=hit.i;k=i+1;
      }
      // Recording often stops a little after the last stop, which isn't a drive of its own.
      const rest=[start,...t.slice(from+1)];
      if(k<reached.length||rest.some(p=>metresBetween(pt(p),pt(start))>1000))(driven[k]??=[]).push(rest);
    }
    const roads=[],stops=new Map();
    for(let i=0;i<=reached.length;i++){
      const to=reached[i],name=to?.stop.name;
      if(to||plans[i]||driven[i])roads.push({colour:next(),to,lines:driven[i]||plans[i]||[],guess:!driven[i]&&tracks.length>0,name:to?tl('On the way to {place}',{place:name}):before?tl('On the way from {place}',{place:before}):tl('On the road')});
      if(to){stops.set(to.stop.id,{colour:next(),name});before=name;}
    }
    days.set(day.id,{roads,stops,reached});
  }
  const photos=new Map();
  for(const p of state.photos){const part=photoPart(p,days,dates);if(part)photos.set(p.id,part);}
  return {days,photos};
}
// The stop a photo was put at, else the road it was taken on: the closest one, and by its time where two run side by side or it has no location.
function photoPart(p,days,dates){
  const day=days.get(photoDay(p,dates)),within=day?[day]:[...days.values()];
  if(p.stopId)return within.map(d=>d.stops.get(p.stopId)).find(Boolean);
  const taken=Date.parse(p.takenAt||''),known=r=>r.to?.association.visitedAt&&visitTimeKnown(r.to,day.reached);
  const byTime=roads=>day&&taken&&roads.some(known)?roads.find(r=>known(r)&&Date.parse(r.to.association.visitedAt)>=taken)??roads.find(r=>!r.to):undefined;
  if(!Number.isFinite(p.latitude))return byTime(day?.roads||[]);
  const near=within.flatMap(d=>d.roads).flatMap(road=>{const hits=road.lines.map(l=>closestOn(l,[p.latitude,p.longitude])).filter(Boolean).sort((a,b)=>a.metres-b.metres);return hits.length?[{road,...hits[0]}]:[];}).sort((a,b)=>a.metres-b.metres);
  if(!near.length)return byTime(day?.roads||[]);
  const beside=near.filter(x=>x.metres<=near[0].metres+200),road=byTime(beside.map(x=>x.road))||near[0].road;
  return {...road,point:near.find(x=>x.road===road).point};
}
let storyParts={days:new Map(),photos:new Map()};
// A day shows five photos, or four on a phone, with the number left on the last one, until all are asked for.
function storyPhotos(list,dayId){
  if(!list.length)return '';
  const all=state.storyAll===dayId,part=p=>storyParts.photos.get(p.id),tile=(p,cls)=>photoTile(p,cls,part(p));
  const rest=(p,shown,cls)=>'<button type="button" class="'+cls+'"'+partFrame(part(p))+' data-story-photos="'+esc(dayId)+'" aria-label="'+esc(tl('Show all {n} photos',{n:list.length}))+'"><img loading="lazy" src="'+esc(photoUrl(p))+'" alt=""><span>+'+(list.length-shown+1)+'</span></button>';
  return '<div class="story-photos" data-n="'+(all?'all':Math.min(5,list.length))+'">'+(all?list.map(p=>tile(p)):list.slice(0,5).map((p,i)=>i===3&&list.length>4?tile(p,'t3 wide-only')+rest(p,4,'t3 phone-tile'):i===4?(list.length>5?rest(p,5,'t4 wide-only'):tile(p,'t4 wide-only')):tile(p,'t'+i))).join('')+'</div>';
}
function storyDay(day,i,date,dates){
  const entries=state.stops.get(day.id)||[],legs=state.legs.get(day.id)||[],drive=date&&dayDrive(date),n=state.journalOf===state.trip.id;
  const metres=legs.reduce((m,l)=>m+l.distanceMetres,0),seconds=legs.reduce((m,l)=>m+l.durationSeconds,0),costs=n?state.costs:[],here=entries.map(e=>e.stop.id);
  // A link to a finished drive has rounded distances, no times of leaving and arriving, and only the stops that were visited.
  const pub=window.tripShared,first=pub&&!i&&shortPlace(state.trip.startLocation),last=pub&&i===state.days.length-1&&shortPlace(state.trip.endLocation);
  const parts=storyParts.days.get(day.id),road=to=>parts?.roads.find(r=>r.to===to)?.colour;
  const townRow=text=>'<li><span class="story-town">'+icon('pin')+'</span><div>'+esc(text)+'</div></li>';
  const cost=c=>viewOnly()?'<span>'+esc(costName(c))+'</span>':'<button type="button" class="stop-cost" data-cost-edit="'+esc(c.id)+'">'+esc(costName(c))+'</button>';
  return '<section class="story-day"><header><h2>'+esc(tl('Day {n}',{n:i+1}))+'</h2>'+(date?'<span class="muted">'+esc(new Date(date+'T00:00:00').toLocaleDateString(undefined,{weekday:'short',day:'numeric',month:'short'}))+'</span>':'')+'</header>'
    +(pub?day.about?'<p class="muted">'+esc(tl('About {distance}',{distance:fmtDist(day.about,0)}))+'</p>':'':drive?'<p class="muted">'+esc(tl('{distance} driven, {from} to {to}',{distance:fmtDist(drive.metres,0),from:clockTime(drive.start),to:clockTime(drive.end)}))+'</p>':metres?'<p class="muted">'+esc(tl('Planned route: {distance}, {time}',{distance:fmtDist(metres,0),time:fmtMinutes(seconds)}))+'</p>':'')
    +storyPhotos(state.photos.filter(p=>photoDay(p,dates)===day.id).sort((a,b)=>(a.takenAt||'~').localeCompare(b.takenAt||'~')),day.id)
    +(n?state.journal.filter(x=>x.dayId===day.id).map(x=>noteBlock(x,date)).join(''):'')
    +(entries.length||first||last?'<ol class="story-stops">'+(first?townRow(tl('From {place}',{place:first})):'')+entries.map((entry,k)=>{
      const {stop,association}=entry,spent=costs.filter(c=>c.stopId===stop.id);
      const part=parts?.stops.get(stop.id),to=parts?.reached.find(e=>entries.indexOf(e)>=k),home=k===entries.length-1&&road(undefined);
      return '<li class="'+(part?'':'missed')+'"'+' style="'+(part?'--part:'+part.colour+';':'')+(road(to)?'--road:'+road(to)+';':'')+(part&&home?'--home:'+home:'')+'"><span class="story-pin">'+(k+1)+'</span><div><strong>'+esc(stop.name)+'</strong>'+(spent.length?'<div class="stop-costs">'+spent.map(cost).join(' · ')+'</div>':'')+'</div><span class="muted">'+esc(!association.visitedAt?pub?'':tl('Not visited'):visitTimeKnown(entry,entries)?clockTime(association.visitedAt):tl('Visited'))+'</span></li>';
    }).join('')+(last?townRow(last===shortPlace(state.trip.startLocation)?tl('Back to {place}',{place:last}):tl('To {place}',{place:last})):'')+'</ol>':'')
    +costLines(costs.filter(c=>c.dayId===day.id&&!here.includes(c.stopId)))
    +(viewOnly()?'':'<div class="story-adds">'+storyAdds(day.id)+'</div>')+'</section>';
}
const storyAdds=dayId=>'<button type="button" class="text-button" data-note-add="'+esc(dayId)+'">'+esc(tl('＋ Note'))+'</button><button type="button" class="text-button" data-cost-add="'+esc(dayId)+'">'+esc(tl('＋ Cost'))+'</button><label class="text-button photo-picker">'+esc(tl('＋ Photos'))+'<input type="file" accept="'+PHOTO_TYPES+'" multiple data-add-photos="'+esc(dayId)+'"></label>';
// Where the distance came from, and the plan's beside it.
const STORY_DISTANCE={recorded_track:'Distance from the road Trip recorded.',odometer:'Distance from the odometer readings.',planned_route:'Nothing was recorded, so the distance is the planned one.'}; // i18n: labels
function storyHtml(){
  const trip=state.trip,life=state.lifecycle,o=life?.outcome,dates=dayDates(),{start,end}=pastDates({trip,life}),ro=viewOnly(),mine=state.journalOf===trip.id,costs=mine?state.costs:[];
  const entries=state.days.flatMap(d=>state.stops.get(d.id)||[]),visited=entries.filter(e=>e.association.visitedAt).length,plan=totalStats(state.days).metres,spent=costs.reduce((n,c)=>n+c.amount,0);
  const loose=mine?dayless(dates):{photos:[],notes:[],costs:[]},cover=state.photos[0],pub=window.tripShared,far=o?.distanceMetres!==undefined&&fmtDist(o.distanceMetres,0);
  const from=shortPlace(trip.startLocation),to=shortPlace(trip.endLocation);
  const facts=[far&&[pub?tl('About {distance}',{distance:far}):far,o.distanceSource==='planned_route'?tl('planned'):tl('driven')],[state.days.length,state.days.length===1?tl('day'):tl('days')],entries.length&&[pub||visited===entries.length?entries.length:tl('{visited} of {total}',{visited,total:entries.length}),entries.length===1?tl('stop'):tl('stops')],state.photos.length&&[state.photos.length,state.photos.length===1?tl('photo'):tl('photos')],spent&&[money(spent),tl('spent')]].filter(Boolean);
  const by=Object.keys(COST_LABELS).map(k=>[COST_LABELS[k],costs.filter(c=>c.category===k).reduce((n,c)=>n+c.amount,0)]).filter(([,n])=>n>0);
  return '<header class="story-cover'+(cover?'':' plain')+'"'+(cover?' style="background-image:'+esc((phone.matches?'':'url("'+photoUrl(cover,true)+'"),')+'url("'+photoUrl(cover)+'")')+'"':'')+'><div class="story-wrap">'+(pub?'':'<button type="button" class="pill-button story-back" id="story-back">‹ '+esc(tl('Journal'))+'</button><button type="button" class="pill-button story-more phone-only" data-story-more aria-label="'+esc(tl('More'))+'">⋯</button>')
    +(start?'<p class="story-dates">'+esc(dateRange(start,end))+'</p>':'')+'<h1 id="story-title">'+esc(trip.name)+'</h1></div></header>'
    +'<div class="story-wrap"><div class="story-top"><dl class="story-facts">'+facts.map(([n,label])=>'<div><dd>'+esc(n)+'</dd><dt>'+esc(label)+'</dt></div>').join('')+'</dl>'+(pub?'':'<div class="story-actions">'
    +(ro?'':photoPicker('primary-button')+'<button type="button" class="secondary-button" data-note-add="">'+icon('note')+' '+esc(tl('Note'))+'</button><button type="button" class="secondary-button" data-cost-add="">'+icon('cost')+' '+esc(tl('Cost'))+'</button>')
    +'<button type="button" class="secondary-button story-more" data-story-more aria-label="'+esc(tl('More'))+'">⋯</button></div>')+'</div>'
    +'<div class="seg story-tabs" role="radiogroup" aria-label="'+esc(tl('View'))+'">'+[['',tl('Timeline')],['map',tl('Map')]].map(([id,name])=>'<button type="button" role="radio" aria-checked="'+((state.storyTab||'')===id)+'" data-story-tab="'+id+'">'+esc(name)+'</button>').join('')+'</div>'
    +(state.storyTab==='map'?'<div id="story-map" class="story-map" role="region" aria-label="'+esc(tl('Map of the drive'))+'"></div><div class="story-map-note">'+(pub?from?'<p class="muted">'+esc(!to?tl('Starts in {place}.',{place:from}):to===from?tl('Starts and ends in {place}.',{place:from}):tl('Starts in {from} and ends in {to}.',{from,to}))+'</p>':'':STORY_DISTANCE[o?.distanceSource]?'<p class="muted">'+esc(tl(STORY_DISTANCE[o.distanceSource])+(o.distanceSource!=='planned_route'&&plan?' '+tl('The plan was {distance}.',{distance:fmtDist(plan,0)}):''))+'</p>':'')+'</div></div>':storyTimeline(dates,loose,by,spent));
}
function storyTimeline(dates,loose,by,spent){
  const pub=window.tripShared;
  return '<div class="story-grid">'
    +'<div class="story-days">'+state.days.map((day,i)=>storyDay(day,i,dates[i],dates)).join('')
    +(loose.photos.length||loose.notes.length||loose.costs.length?'<section class="story-day"><header><h2>'+esc(tl('Not on a day'))+'</h2></header>'+storyPhotos(loose.photos,'none')+loose.notes.map(n=>noteBlock(n)).join('')+costLines(loose.costs)+'</section>':'')+'</div>'
    +'<aside class="story-side">'+(by.length?'<div class="story-spent"><h2>'+esc(tl('Spent'))+'</h2>'+by.map(([label,n])=>'<p><span class="muted">'+esc(tl(label))+'</span><span>'+esc(money(n))+'</span></p>').join('')+'<p class="story-total"><strong>'+esc(tl('Total'))+'</strong><strong>'+esc(money(spent))+'</strong></p></div>':'')
    +(pub?'':'<a class="secondary-button story-copy" href="'+esc(copyUrl())+'?home=hide">'+icon('download')+' '+esc(tl('Download a copy'))+'</a><p class="muted">'+esc(tl('One page to keep, print or send. It leaves out where the trip starts and ends.'))+' <a class="export-link" href="'+esc(copyUrl())+'">'+esc(tl('Download with them'))+'</a></p>')+'</aside></div></div>';
}
let storyDrawn='',storyMap=null,storyFit='';
function renderStory(){
  syncSoon();
  const on=storyOpen(),shell=document.querySelector('.app-shell'),opened=on&&!shell.classList.contains('story');
  $('story-view').classList.toggle('hidden',!on);shell.classList.toggle('story',on);
  if(state.trip)$('trip-switch-name').textContent=on||state.past&&isDone(state.trip)?tl('Trips'):state.trip.name;
  if(!on)return;
  storyParts=tripParts(dayDates());
  const html=storyHtml(),box=storyMap?.gl.getContainer();
  if(html!==storyDrawn){$('story-view').innerHTML=storyDrawn=html;if(box)$('story-map')?.append(box);}
  if(opened)$('story-view').scrollTop=0;
  if(state.storyTab==='map')drawStoryMap();
}
// The Map tab: every road and stop in its own colour, the plan dashed in grey beside what was recorded, and the photos where they were taken.
function drawStoryMap(){
  if(!storyMap){
    const box=document.createElement('div');$('story-map').append(box);storyMap=window.tripMap?.(box,{center:[-25,134],zoom:3});if(!storyMap){box.remove();return;}
    storyMap.gl.addControl(new maplibregl.NavigationControl({showCompass:false}));
    storyMap.lines=storyMap.group();storyMap.photos=storyMap.group();storyMap.gl.on('zoomend',drawStoryPhotos);
  }
  const group=storyMap.lines,recorded=state.tracks.some(t=>t.points.length),dates=dayDates();
  group.clear();
  if(recorded)for(const day of state.days)for(const leg of state.legs.get(day.id)||[])if(leg.geometry&&window.decodeTripPolyline)group.line(window.decodeTripPolyline(leg.geometry),{colour:'#808080',width:2,dash:[1.5,1.5]});
  for(const t of state.tracks)if(!(t.startedAt&&dates.includes(localDay(t.startedAt))))for(const line of t.points)group.line(line,{colour:'--track'});
  for(const {roads} of storyParts.days.values())for(const r of roads)for(const line of r.lines)group.line(line,{colour:r.colour,width:5,tip:r.name,...(r.guess&&{dash:[2,1.5]})});
  for(const day of state.days)(state.stops.get(day.id)||[]).forEach(({stop},i)=>{const part=storyParts.days.get(day.id).stops.get(stop.id);group.pin([stop.location.latitude,stop.location.longitude],'<div class="map-pin'+(part?'" style="background:'+part.colour+'"':' missed"')+'>'+(i+1)+'</div>',{title:stop.name,order:part?2:1});});
  const key=state.trip.id+':'+state.tracks.length+':'+state.days.length;
  if(key!==storyFit&&group.points.length){storyFit=key;storyMap.gl.resize();storyMap.fit(group.points,{padding:STORY_PADDING,maxZoom:13});}
  drawStoryPhotos();
}
const STORY_PADDING={top:90,bottom:40,left:50,right:50};
function drawStoryPhotos(){
  storyMap.photos.clear();
  // A link gives no exact positions, so there a photo is put on its road.
  const part=p=>storyParts.photos.get(p.id),at=p=>window.tripShared&&part(p)?.point||[p.latitude,p.longitude];
  photoPins(storyMap,storyMap.photos,state.photos.filter(p=>Number.isFinite(p.latitude)),{padding:()=>STORY_PADDING,at,part});
}
// The rest of what a finished trip can do, behind ⋯. Each row: its id, icon, name and what it does.
function openStoryMore(){
  const ro=viewOnly(),rows=[
    ['again','copy',tl('Drive it again'),tl('Copies the plan into a new trip'),()=>driveAgain()],
    !ro&&['share','share',tl('Share this drive'),tl('A link anyone can open, with home hidden'),()=>openShareDrive()],
    !ro&&['reopen','undo',tl('Reopen trip'),tl('Not finished after all? Carry on driving'),()=>reopenTrip()],
    ['photos','photos',tl('All photos'),ro?tl('Everything taken on this trip'):tl('Move one on the map, or remove it'),()=>openPhotos()],
    !ro&&['tracks','tracks',tl('Recorded tracks'),tl('The road you drove, from Trip or a GPX file'),()=>openTracks()],
    ['plan','scenic',tl('Plan on the map'),tl('Every day, stop and drive as planned'),()=>showStoryPlan()],
    !ro&&state.car?.linked&&['garage','car',tl('Send to Garage'),tl('Fill-ups and the odometer'),()=>openGarageReturn()],
    ['copy','download',tl('Download a copy'),tl('One page to keep, print or send'),()=>{const a=document.createElement('a');a.href=copyUrl()+'?home=hide';a.download='';/* not a page to open: this panel closing goes back in the history, which would cancel that */document.body.append(a);a.click();a.remove();}],
    !ro&&['settings','settings',tl('Trip settings'),tl('Name, dates and time zone'),()=>openTripSettings()],
    !ro&&['delete','delete',tl('Delete trip'),tl('With its photos, notes and costs'),()=>deleteTrip()],
  ].filter(Boolean);
  openSheet(state.trip.name,'<div class="more-list">'+rows.map(([id,mark,name,about])=>'<button type="button" class="more-row'+(id==='delete'?' danger-text':'')+'" data-more="'+id+'">'+icon(mark)+'<span><strong>'+(id==='delete'?'⚠ ':'')+esc(name)+'</strong><span class="muted">'+esc(about)+'</span></span></button>').join('')+'</div>');
  $('sheet-body').querySelectorAll('[data-more]').forEach(b=>b.addEventListener('click',()=>{$('sheet-dialog').close();Promise.resolve(rows.find(([id])=>id===b.dataset.more)[4]()).catch(err=>toast(err.message));}));
}
function openSheet(title,html){$('sheet-title').textContent=title;$('sheet-body').innerHTML=html;if(!$('sheet-dialog').open)$('sheet-dialog').showModal();}
function showStoryPlan(){state.story=false;renderStory();foldPlan(false);if(phone.matches)tripSheet.snap('half');fitRoute();}
// The copy has no dates, as the ones it was driven on have passed.
async function driveAgain(){
  const from=state.trip,{trip}=await api('/api/trips/'+encodeURIComponent(from.id)+'/duplicate',json('POST',{}));
  await api('/api/trips/'+encodeURIComponent(trip.id),json('PATCH',{name:from.name,startDate:null,endDate:null}));
  state.trip=trip;await loadTrips();toast(tl('The plan is copied into a new trip. Set its dates in Trip settings.'));
}
$('story-view').addEventListener('click',e=>{
  const b=e.target.closest('button');
  if(b?.id==='story-back')openJournal().catch(err=>toast(err.message));
  else if(b?.dataset.storyTab!==undefined){state.storyTab=b.dataset.storyTab||null;renderStory();$('story-view').querySelector('[data-story-tab][aria-checked=true]').focus();}
  else if(b?.dataset.storyMore!==undefined)openStoryMore();
  else if(b?.dataset.storyPhotos){state.storyAll=b.dataset.storyPhotos;renderStory();}
  else entryClick(e);
});
$('drawer-content').addEventListener('click',entryClick);
$('sheet-dialog').addEventListener('click',e=>{if(e.target===$('sheet-dialog')||e.target.closest('[data-sheet-close]'))$('sheet-dialog').close();});
// Where the photos just added went, asking about the ones Trip can't place. leave: the ones left off the map.
function showPlaced(ids,failed=[],leave=[]){
  const list=state.photos.filter(p=>ids.includes(p.id)),dates=dayDates(),onMap=p=>Number.isFinite(p.latitude);
  const atStop=list.filter(p=>p.stopId),road=list.filter(p=>!p.stopId&&onMap(p)),lost=list.filter(p=>!p.stopId&&!onMap(p)&&!leave.includes(p.id)),byDay=list.filter(p=>leave.includes(p.id)&&photoDay(p,dates));
  const placed=list.length-lost.length-leave.length,again=(more=[])=>showPlaced(ids,failed,[...leave,...more]),close=()=>$('sheet-dialog').close();
  const group=(name,about,of)=>of.length?'<h3>'+esc(name)+' <span class="muted">'+esc(about)+'</span></h3><div class="placed-photos">'+of.slice(0,6).map((p,i)=>'<span><img src="'+esc(photoUrl(p))+'" alt="'+esc(photoAlt(p))+'">'+(i===5&&of.length>6?'<b>+'+(of.length-5)+'</b>':'')+'</span>').join('')+'</div>':'';
  const stops=state.days.map((d,i)=>'<optgroup label="'+esc(tl('Day {n}',{n:i+1}))+'">'+(state.stops.get(d.id)||[]).map(({stop})=>'<option value="'+esc(d.id+' '+stop.id)+'">'+esc(stop.name)+'</option>').join('')+'</optgroup>').join('');
  openSheet(list.length===1?tl('1 photo added'):tl('{n} photos added',{n:list.length}),
    (failed.length?'<p class="form-error" role="alert">'+failed.map(esc).join('<br>')+'</p>':'')
    +(lost.length?'<p>'+esc(tl('{placed} of {n} found their place by themselves.',{placed,n:list.length}))+'</p>':'')
    +group(tl('Added to stops'),tl('By where or when they were taken'),atStop)+group(tl('Along the road'),tl('By their location, or the time on the recorded drive'),road)+group(tl('On their day'),tl('With no spot on the map'),byDay)
    +lost.map(p=>'<div class="placed-ask" data-photo="'+esc(p.id)+'"><img src="'+esc(photoUrl(p))+'" alt="'+esc(photoAlt(p))+'"><div><p>'+esc(p.takenAt?tl('This photo has a time but no location, and Trip can’t tell where you were then. Where was it?'):tl('This photo has no location or time in it. Phones and photo apps sometimes take them out. Where was it?'))+'</p><div class="stop-actions"><select aria-label="'+esc(tl('Choose a stop'))+'"><option value="">'+esc(tl('Choose a stop'))+'</option>'+stops+'</select><button type="button" class="secondary-button" data-place="pin">'+esc(tl('Pin on map'))+'</button><button type="button" class="secondary-button" data-place="leave">'+esc(tl('Leave it off the map'))+'</button></div></div></div>').join('')
    +'<div class="dialog-actions">'+photoPicker()+'<button type="button" class="primary-button" data-sheet-close>'+esc(tl('Done'))+'</button></div>');
  $('sheet-body').querySelectorAll('[data-photo]').forEach(row=>{
    const id=row.dataset.photo,url=photoBase()+'/'+encodeURIComponent(id);
    row.querySelector('select').addEventListener('change',async e=>{
      const [dayId,stopId]=e.target.value.split(' '),at=(state.stops.get(dayId)||[]).find(x=>x.stop.id===stopId)?.stop.location;if(!at)return;
      try{await api(url,json('PATCH',{latitude:at.latitude,longitude:at.longitude,dayId,stopId}));await loadPhotos();again();}catch(err){toast(err.message);}
    });
    row.querySelector('[data-place=leave]').addEventListener('click',()=>again([id]));
    row.querySelector('[data-place=pin]').addEventListener('click',()=>{close();state.placing=again;pinOnMap(url);});
  });
}
// A read-only or co-driver link: nobody signs in, and the page already holds the trip (web/shared.js).
async function bootShared(){for(const [k,v] of Object.entries(tripShared.units||{}))prefs[k]=v;$('trip-switch').disabled=true;$('save-status').textContent=tripShared.note;document.body.classList.toggle('co-driver',!!tripShared.drive);document.body.classList.remove('signed-out');renderUnsent();pushUnsent();readPhotoQueue().then(()=>pushPhotos());await loadTrips();nav.on=true;syncPage();}
async function boot(){
  const r=await api('/api/auth/me');me.user=r.user;me.authDisabled=r.authDisabled;turnstileSiteKey=r.turnstileSiteKey||'';ssoName=r.sso||'';accessEmail=r.access||'';mailOn=!!r.mail;applyMe();
  const kept=offlineInfo();if(kept&&kept.user!==(r.user?.id||''))await clearOffline();
  const link=r.authDisabled||r.needsSetup?null:codeFromLink();if(link){showAuth(link.mode,link.values);return;}
  if(!r.user){if(r.needsSetup)showAuth('setup');else signedOut();return;}
  try{sessionStorage.removeItem('trip-sso');}catch{}
  document.body.classList.remove('signed-out');
  loadAppInfo();
  const trips=api('/api/trips');trips.catch(()=>{}); // asked for alongside the settings; loadTrips says what went wrong
  // With no signal, this browser's own copy is used.
  await syncPrefs().catch(()=>{});
  renderUnsent();pushUnsent();readPhotoQueue().then(()=>pushPhotos());
  await loadTrips(trips);
  await openAddress();
}
// Every page has an address, so a reload returns to it and Back goes to the one before: /trips/<id>, /trips/<id>/drive, /journal
// (?car=<id> from a car's page in Garage), /journal/<id> (a finished drive), /journal/<id>/map, /journal/<id>/plan, /settings and /admin/<section>.
// A panel, menu or dialog has none, but it adds a step to the browser's history, so Back closes it.
// Screens open and close as before and syncPage brings the address after them. A new page needs a line in pageNow, openPage and server/pages.ts.
// The demo is a single file on GitHub Pages, so its addresses come after a #.
const ADDRESS_BASE=window.tripDemo?location.pathname+'#':'';
const address=()=>window.tripDemo?(location.hash.startsWith('#/')?location.hash.slice(1):'/'):location.pathname+location.search;
// A trip goes by its short id there. A trip kept for offline use before short ids came has only its long one.
const tripIn=page=>/^\/(?:trips|journal)\/([^/?]+)/.exec(page)?.[1],tripName=t=>t.shortId||t.id;
const tripAt=page=>{const name=tripIn(page);return name&&state.trips.find(t=>t.shortId===name||t.id===name);};
// on: the first page is open. busy: a page is being opened from its address. quiet: the next popstate is of our own making. n: how many steps in we are.
const nav={on:false,busy:0,quiet:false,n:0,timer:0};
const shown=id=>!$(id).classList.contains('hidden');
// What can stand over a page, and how Back closes it, the lowest first.
const OVERLAYS=[
  ['drive',()=>Boolean(window.tripShared)&&shown('drive-view'),()=>closeDrive()], // a shared link has one address
  ['ahead',()=>shown('drive-ahead'),()=>showAhead(false)],
  ['drawer',()=>shown('drawer')&&(state.drawer!=='Journal'||Boolean(window.tripShared)),()=>$('close-drawer').click()],
  ['menu',()=>Boolean(document.querySelector('.trip-menu:not(.hidden)')),()=>{closeTrips();closeToolMenus();}],
  ...['editor','sheet-dialog','releases-dialog','ai-log-dialog','confirm-dialog'].map(id=>[id,()=>$(id).open,()=>{if($(id).dispatchEvent(new Event('cancel',{cancelable:true})))$(id).close();}]),
];
const openOverlays=()=>OVERLAYS.filter(([,open])=>open()).map(([id])=>id);
// The address of the page now showing, or null while a trip is loading.
function pageNow(){
  if(window.tripShared)return location.pathname;
  if(shown('admin-view')){const tab=$('admin-nav').querySelector('[aria-selected=true]')?.dataset,section=tab?.extraSection||tab?.section||adminState.section;return '/admin'+(section==='people'?'':'/'+section);}
  if(shown('settings-view'))return '/settings';
  const trip=state.trip;if(trip&&state.loaded!==trip.id)return null;
  if(trip&&shown('drive-view'))return '/trips/'+tripName(trip)+'/drive';
  if(shown('drawer')&&state.drawer==='Journal')return '/journal'+(state.journalCar?'?car='+encodeURIComponent(state.journalCar):'');
  if(!trip)return '/';
  return isDone(trip)?'/journal/'+tripName(trip)+(!storyOpen()?'/plan':state.storyTab==='map'?'/map':''):'/trips/'+tripName(trip);
}
// Where an address leads by now: a trip can have been finished, reopened or deleted (null) since.
function pageFor(page){
  if(!tripIn(page))return page;
  const trip=tripAt(page);if(!trip)return null;
  return isDone(trip)===page.startsWith('/journal/')?page:(isDone(trip)?'/journal/':'/trips/')+tripName(trip);
}
const viewKey=({page,over})=>[page,...over].join(' ');
// Pages and panels that are opened over another page: closing one goes back rather than on.
const closes=key=>/ |^\/(settings|admin)(\/|$)|\/drive$/.test(key);
// The two tabs of a finished drive, like the sections of Admin, are one step.
const oneStep=(a,b)=>a.startsWith('/admin')&&b.startsWith('/admin')||/^\/journal\/[^/]+(\/map)?$/.test(b)&&a.replace(/\/map$/,'')===b.replace(/\/map$/,'');
// What the history needs when the view goes from was to now: 'push', 'replace', a number of steps back, or null for nothing.
function historyStep(was,now){
  if(!was)return 'replace';
  const key=viewKey(now);if(key===viewKey(was))return null;
  for(let i=was.trail.length-1;i>=0;i--){if(was.trail[i]===key)return i-was.trail.length;if(!closes(was.trail[i]))break;}
  if(was.page===now.page)return now.over.length>was.over.length?'push':'replace';
  return was.page==='/'||was.over.some(o=>!now.over.includes(o)) // the menu or panel it was opened from has closed
    ||closes(was.page)&&!closes(now.page)||oneStep(was.page,now.page)
    ||pageFor(was.page)!==was.page?'replace':'push';
}
function syncPage(){
  clearTimeout(nav.timer);nav.timer=0;
  if(!nav.on||nav.busy||nav.quiet||document.body.classList.contains('signed-out'))return;
  const page=pageNow();if(!page)return;
  const now={page,over:openOverlays()},was=history.state?.trail?history.state:null,step=historyStep(was,now);
  if(step===null)return;
  if(typeof step==='number'){nav.quiet=true;history.go(step);return;}
  // A page and a panel over it that came together, such as driving mode and its question, are two steps.
  if(page!==was?.page){now.over=now.over.filter(o=>was?.over.includes(o));syncSoon();}
  const push=step==='push',trail=push?[...was.trail,viewKey(was)].slice(-20):was?.trail||[];
  nav.n=(was?.n||0)+(push?1:0);
  history[push?'pushState':'replaceState']({...now,trail,n:nav.n},'',ADDRESS_BASE+page);
}
// Once everything a press changes has changed.
function syncSoon(){nav.timer||=setTimeout(syncPage);}
{
  const watch=new MutationObserver(syncSoon);
  for(const el of [...['drawer','settings-view','admin-view','drive-view','drive-ahead','story-view'].map($),...document.querySelectorAll('.trip-menu,dialog')])watch.observe(el,{attributes:true,attributeFilter:['class','open']});
  watch.observe($('admin-nav'),{subtree:true,childList:true,attributes:true,attributeFilter:['aria-selected']});
}
window.addEventListener('popstate',e=>{
  const to=e.state?.trail?e.state:null,back=to&&to.n<nav.n;if(to)nav.n=to.n;
  if(nav.quiet){nav.quiet=false;syncPage();return;}
  if(!nav.on)return;
  const open=openOverlays(),page=to&&pageFor(to.page);
  // A panel can't be opened again from the history, and a step that would change nothing looks like a dead button: pass both by.
  if(to&&(!page||to.over.some(o=>!open.includes(o))||viewKey({page,over:to.over})===viewKey({page:pageNow(),over:open}))){
    if(!back){nav.quiet=true;history.go(-1);return;}
    if(to.n){history.go(-1);return;}
  }
  for(const [id,isOpen,close] of [...OVERLAYS].reverse())if(isOpen()&&!to?.over.includes(id))close();
  showPage(to?to.page:address()).catch(err=>toast(err.message));
});
// Opens an address, then puts right what the address says if it led somewhere else.
async function showPage(page){
  const turn=++nav.busy;
  try{await openPage(page);}
  finally{if(nav.busy===turn){nav.busy=0;nav.on=true;syncPage();}}
}
async function openPage(page){
  if(window.tripShared)return;
  const url=new URL(page,location.origin),[,kind,name,sub]=url.pathname.split('/');
  const admin=kind==='admin'&&me.user?.role==='admin';
  if(!admin&&shown('admin-view'))closeAdmin();
  if(admin){
    if(!shown('admin-view'))await openAdmin();
    await new Promise(done=>setTimeout(done)); // web/src/admin-panels.js adds its tabs after the others
    [...$('admin-nav').querySelectorAll('[role=tab]')].find(b=>(b.dataset.extraSection||b.dataset.section)===(name||'people'))?.click();
    return;
  }
  if(kind==='settings'){if(!shown('settings-view'))openSettings();return;}
  if(shown('settings-view'))closeSettings();
  if(page===pageNow())return;
  if(shown('drive-view'))closeDrive();
  if(kind==='journal'&&!name)return openJournal(url.searchParams.get('car')||'');
  if(!name)return;
  const id=tripAt(page)?.id;
  if(!id){toast(tl('That trip isn’t here any more, or isn’t shared with you.'));return;}
  if(state.drawer==='Journal')$('drawer').classList.add('hidden');
  if(state.past)leavePast();
  state.placing=null;pickForPhoto(null);
  if(state.loaded!==id||state.trip?.id!==id)await selectTrip(id);
  if(state.trip?.id!==id)return; // another trip was opened meanwhile
  if(!isDone(state.trip)){if(sub==='drive')openDrive().catch(err=>toast(err.message));return;} // not waited for: it may ask whether to record
  if(sub==='plan')showStoryPlan();else{state.story=true;state.storyTab=sub==='map'?'map':null;renderStory();}
}
async function openAddress(){
  nav.n=history.state?.n||0;
  await showPage(address());
}
// TEMPLATE.md §5: the version and What's new, and one reload when the server is updated under an open page.
let appInfo=null,appInfoAt=0;
async function loadAppInfo(){
  appInfoAt=Date.now();
  try{
    const info=await api('/api/releases');
    if(appInfo&&info.current!==appInfo.current&&sessionStorage.getItem('trip-reloaded-for')!==info.current){sessionStorage.setItem('trip-reloaded-for',info.current);location.reload();return;}
    const had=featureOn('garage');appInfo=info;
    $('ai-button').classList.toggle('hidden',!featureOn('ai'));
    if(state.trip&&had!==featureOn('garage'))loadCar();
  }catch{}
}
// AI ideas and Garage are optional: their buttons go when this server has them off. Until it has said so, they stay.
// Google is asked without a press, so only once the server has said it is set up, and not again for a while after it failed.
const googleSet=()=>!window.tripShared&&appInfo?.features?.google===true,googleOn=()=>googleSet()&&Date.now()>=googlePause.until;
let googlePause={until:0};
function featureOn(name){return !window.tripShared&&appInfo?.features?.[name]!==false;}
document.addEventListener('visibilitychange',()=>{if(appInfo&&document.visibilityState==='visible'&&Date.now()-appInfoAt>600000)loadAppInfo();});
function showReleases(){
  const info=appInfo||{current:'',releases:[],all:[]},newer=new Set(info.releases.map(r=>r.url)),now=String(info.current).replace(/^v/,'');
  $('releases-title').textContent=tl('What\'s new');
  $('releases-close').setAttribute('aria-label',tl('Close'));
  $('releases-list').innerHTML=info.all.length?info.all.map(r=>'<article class="release"><div class="card-top"><h3><a href="'+esc(r.url)+'" target="_blank" rel="noopener">'+esc(r.name)+'</a></h3>'
      +(r.name.replace(/^v/,'')===now?'<span class="status-pill">'+esc(tl('This version'))+'</span>':newer.has(r.url)?'<span class="status-pill on">'+esc(tl('Newer'))+'</span>':'')+'</div>'
      +'<p class="hint">'+esc(r.date)+'</p><ul>'+r.items.map(i=>'<li>'+esc(i)+'</li>').join('')+'</ul></article>').join('')
    :'<p class="hint">'+esc(tl('Trip couldn\'t reach GitHub to list its releases. Try again later.'))+'</p>';
  $('releases-dialog').showModal();
}
/** What the AI answered lately, and what became of each place it named. */
async function showAiLog(){
  let entries;try{({entries}=await api('/api/admin/ai-log'));}catch(err){toast(err.message);return;}
  // The answer inside the service's envelope, or the whole of it when it isn't the usual shape.
  const answer=e=>{try{return JSON.parse(e.response).choices[0].message.content||e.response;}catch{return e.response||e.error||'';}};
  const when=e=>new Date(e.at).toLocaleString();
  $('ai-log-title').textContent=tl('AI log');
  $('ai-log-close').setAttribute('aria-label',tl('Close'));
  $('ai-log-list').innerHTML=entries.length?'<p class="hint">'+esc(tl('Newest first. Each search is followed by the AI’s own answers for it.'))+'</p><button type="button" id="ai-log-copy" class="pill-button">'+esc(tl('Copy all'))+'</button>'+entries.map(e=>e.type==='result'
    ?'<article class="release"><h3>'+esc(e.request||tl('No words typed'))+'</h3><p class="hint">'+esc(when(e)+' · '+tl('{from} to {to}',{from:e.from,to:e.to}))+'</p>'+(e.error?'<p>'+esc(e.error)+'</p>':'')
      +(e.suggestions.length?'<ul>'+e.suggestions.map(x=>'<li><strong>'+esc(x.name)+'</strong> · '+esc(x.outcome)+'</li>').join('')+'</ul>':'<p class="hint">'+esc(tl('No places were suggested.'))+'</p>')+e.notes.map(n=>'<p class="hint">'+esc(n)+'</p>').join('')+'</article>'
    :'<details class="ai-log-entry"><summary>'+esc(tl('{when}: answer from {model} in {seconds} s',{when:when(e),model:e.model,seconds:Math.round(e.ms/1000)})+(e.error||e.status!==200?' ⚠':''))+'</summary><p class="hint">'+esc(tl('Answer'))+'</p><pre>'+esc(answer(e))+'</pre><p class="hint">'+esc(tl('Asked'))+'</p><pre>'+esc(e.request)+'</pre></details>').join('')
    :'<p class="hint">'+esc(tl('Nothing is logged yet. With the switch on, ask the AI for ideas and look here again.'))+'</p>';
  $('ai-log-copy')?.addEventListener('click',()=>(navigator.clipboard?navigator.clipboard.writeText(JSON.stringify(entries,null,1)):Promise.reject()).then(()=>toast(tl('AI log copied.')),()=>toast(tl('Couldn’t copy. Select the text and copy it by hand.'))));
  $('ai-log-dialog').showModal();
}
function accountCard(){
  if(me.authDisabled)return '<section class="set-card"><h3>'+esc(tl('Account'))+'</h3><p class="hint">'+esc(tl('Sign-in is turned off on this server (AUTH_DISABLE), so everyone who can reach it is an admin.'))+'</p></section>';
  if(!me.user)return '';
  return '<section class="set-card"><div class="card-top"><h3>'+esc(tl('Account'))+'</h3><span class="status-pill on">'+esc(me.user.role==='admin'?tl('Admin'):tl('Member'))+'</span></div>'
    +'<div class="set-row"><div>'+esc(tl('Signed in as {name}',{name:me.user.name}))+'</div><button type="button" id="sign-out" class="pill-button">'+esc(tl('Sign out'))+'</button></div>'
    +'<form id="profile-form" class="password-form"><div class="set-grid"><label><span class="label">'+esc(tl('Display name'))+'</span><input class="set-field" name="displayName" maxlength="60" autocomplete="name" value="'+esc(me.user.displayName||'')+'" placeholder="'+esc(me.user.name)+'"></label>'
      +'<label><span class="label">'+esc(tl('Email'))+'</span><input class="set-field" name="email" type="email" maxlength="254" autocomplete="email" value="'+esc(me.user.email||'')+'"'+(me.user.role==='admin'?'':' disabled')+'></label></div>'
      +'<p class="hint">'+esc(me.user.role==='admin'?tl('With the Cloudflare tunnel letting in Trip’s users, everyone’s email is on its allow list.'):tl('Ask an admin to change your email.'))+'</p><button class="pill-button">'+esc(tl('Save'))+'</button><p class="form-error" id="profile-error"></p></form>'
    +'<form id="password-form" class="password-form"><h3>'+esc(tl('Change password'))+'</h3><p class="hint">'+esc(tl('Signs you out on every other device.'))+'</p><div class="set-grid"><label><span class="label">'+esc(tl('Current password'))+'</span><input class="set-field" name="currentPassword" type="password" autocomplete="current-password" required></label><label><span class="label">'+esc(tl('New password'))+'</span><input class="set-field" name="newPassword" type="password" autocomplete="new-password" minlength="10" required></label></div><button class="primary-button">'+esc(tl('Change password'))+'</button><p class="form-error" id="password-error"></p></form></section>';
}
function bindAccountCard(){
  $('sign-out')?.addEventListener('click',()=>signOut().catch(err=>toast(err.message)));
  $('profile-form')?.addEventListener('submit',async e=>{e.preventDefault();const f=e.target;if(!f.checkValidity()){f.reportValidity();return;}try{const r=await api('/api/me/profile',json('PATCH',Object.fromEntries(new FormData(f))));me.user={...me.user,...r.user};$('profile-error').textContent='';toast(tl('Saved'));renderSettings();}catch(err){$('profile-error').textContent=err.message;}});
  $('password-form')?.addEventListener('submit',async e=>{e.preventDefault();const f=e.target;if(!f.checkValidity()){f.reportValidity();return;}try{await api('/api/auth/password',json('POST',{name:me.user.name,...Object.fromEntries(new FormData(f))}));f.reset();$('password-error').textContent='';toast('Password changed');}catch(err){$('password-error').textContent=err.message;}});
}
function openSettings(){renderSettings();syncPrefs().then(changed=>{if(changed){renderSettings();if(state.trip)render();}}).catch(()=>{});$('settings-view').classList.remove('hidden');$('settings-back').focus();}
function closeSettings(){$('settings-view').classList.add('hidden');$('settings-button').focus();}
function renderSettings(){
  const seg=(key,opts,current,mono)=>'<div class="seg'+(mono?' mono':'')+'" role="radiogroup">'+opts.map(([v,l])=>'<button type="button" role="radio" aria-checked="'+(current===v)+'" data-seg="'+key+'" data-value="'+esc(v)+'">'+esc(tl(l))+'</button>').join('')+'</div>';
  const row=(label,hint,control)=>'<div class="set-row"><div>'+esc(tl(label))+(hint?'<div class="hint">'+esc(tl(hint))+'</div>':'')+'</div>'+control+'</div>';
  const field=(key,label,type,attrs='')=>'<label><span class="label">'+esc(tl(label))+'</span><input class="set-field mono" data-pref="'+key+'" type="'+type+'" value="'+esc(prefs[key])+'" '+attrs+'></label>';
  const hoursField=(key,label)=>'<label><span class="label">'+esc(tl(label))+'</span><input class="set-field mono" data-pref="'+key+'" data-hours '+HOURS_INPUT+' required value="'+toHours(prefs[key])+'"></label>';
  const toggle=(key,label,hint)=>row(label,hint,'<button type="button" class="switch" role="switch" aria-checked="'+(!!prefs[key])+'" aria-label="'+esc(tl(label))+'" data-toggle="'+key+'"></button>');
  const meal=(label,a,b)=>row(label,'','<div class="time-pair"><input class="set-field mono" data-pref="'+a+'" type="time" required value="'+esc(prefs[a])+'" aria-label="'+esc(tl('{meal} starts',{meal:tl(label)}))+'"><span>–</span><input class="set-field mono" data-pref="'+b+'" type="time" required value="'+esc(prefs[b])+'" aria-label="'+esc(tl('{meal} ends',{meal:tl(label)}))+'"></div>');
  $('settings-body').innerHTML='<div class="set-col">'+accountCard()
    +'<section class="set-card"><h3>'+esc(tl('Units'))+'</h3>'+row('Distance','Routes, legs and daily totals',seg('distance',[['mi','mi'],['km','km']],prefs.distance,true))+row('Currency','Fuel cost estimates',seg('currency',[['$','$'],['€','€'],['£','£']],prefs.currency))+'</section>'
    +'<section class="set-card"><h3>'+esc(tl('Your vehicles'))+'</h3><p class="hint">'+esc(tl('Each vehicle has its own economy and, if you add it, its fuel tank or battery size. Trip works out its range from the two, so the planner can warn about legs that are too long. Choose a kWh unit for an electric car: the planner then looks for chargers instead of fuel. A vehicle that needs sealed roads keeps the trips it\'s used on to them. Pick a trip\'s vehicle in its Trip settings or fuel estimate; the first is used by default.'))+'</p>'
      +(prefs.vehicles.length?'<div class="vehicle-list">'+prefs.vehicles.map((v,i)=>'<div class="vehicle-row" data-vehicle="'+i+'"><div class="vehicle-text"><strong>'+esc(v.name)+'</strong><span class="muted">'+esc(vehicleSummary(v))+'</span>'+(v.garageId?'<span class="vehicle-source">'+esc(tl('From Garage'))+'</span>':'')+'</div><button type="button" class="pill-button" data-vedit="'+i+'">'+esc(tl('Edit'))+'</button><button type="button" class="mini-button danger" data-vremove="'+i+'" aria-label="'+esc(tl('Remove {name}',{name:v.name}))+'">✕</button>'
      +'</div>').join('')+'</div>':'<p class="muted">'+esc(tl('No vehicles yet.'))+'</p>')
      +'<div class="person-actions"><button type="button" class="pill-button" id="vehicle-add">'+esc(tl('＋ Add vehicle'))+'</button>'+(featureOn('garage')?'<button type="button" class="pill-button" id="vehicle-garage">'+esc(tl('Import from Garage'))+'</button>':'')+'</div>'
      +'<div class="set-grid">'+'<label><span class="label">'+esc(priceLabel(priceUnit()))+'</span><input class="set-field mono" data-pref="fuelPrice" type="number" value="'+esc(pricePer(prefs.fuelPrice,priceUnit()))+'" min="0" step="any"></label>'+(featureOn('garage')?field('dueMargin',prefs.distance==='mi'?'Show Garage reminders due within (mi after a trip)':'Show Garage reminders due within (km after a trip)','number','required min="0" max="5000" step="any"'):'')+'</div></section>'
    +'<section class="set-card">'+row('Theme','On this device only. System follows your device\'s light or dark setting.',seg('theme',[['dark','Dark'],['light','Light'],['system','System']],themeChoice()))
      +row('Driving mode','Auto turns dark from sunset to sunrise where you are, and in tunnels on phones with a light sensor.',seg('driveLight',[['auto','Auto'],['light','Light'],['dark','Dark']],prefs.driveLight||'auto'))+'</section>'
    +'</div><div class="set-col">'
    +'<section class="set-card"><h3>'+esc(tl('Home'))+'</h3><p class="hint">'+esc(accountPrefs()?tl('New trips start here. Saved to your account, for you only.'):tl('New trips start here. On this device only.'))+'</p>'+placePickerHtml('home','Where you live',false)
      +'<div class="person-actions"><button type="button" class="pill-button" id="home-save">'+esc(tl('Save home'))+'</button></div><p class="form-error" id="home-error" role="alert"></p></section>'
    +'<section class="set-card"><h3>'+esc(tl('Planning defaults'))+'</h3><p class="hint">'+esc(tl('Used for new trips, new stops and when AI ideas schedule a day.'))+'</p><div class="set-grid">'+field('dayStart','Day starts','time','required')+field('maxDrivingHours','Max driving per day (hours)','number','required min="0.5" max="24" step="any"')+field('maxLegHours','Max drive in 1 go (hours)','number','min="0" max="24" step="any" placeholder="'+esc(tl('No limit'))+'"')+hoursField('visitMinutes','Default visit (hours)')+hoursField('photoMinutes','Photography stop (hours)')+'</div>'+toggle('sealed','Prefer sealed roads','New trips prefer sealed roads')+toggle('avoidTolls','Avoid tolls','Routes and Google Maps links skip toll roads where the routing server can')+'</section>'
    +'<section class="set-card" id="templates-card"><h3>'+esc(tl('Checklist templates'))+'</h3><p class="hint">'+esc(tl('Lists you can add to any trip\'s checklist. Changing one here leaves checklists you already made as they are.'))+'</p>'
      +(templates().length?'<div class="vehicle-list">'+templates().map((t,i)=>'<div class="vehicle-row"><div class="vehicle-text"><strong>'+esc(t.name)+'</strong><span class="muted">'+esc(t.items.length===1?tl('1 item'):tl('{n} items',{n:t.items.length}))+'</span></div><button type="button" class="pill-button" data-tedit="'+i+'" aria-label="'+esc(tl('Edit {name}',{name:t.name}))+'">'+esc(tl('Edit'))+'</button><button type="button" class="mini-button danger" data-tremove="'+i+'" aria-label="'+esc(tl('Remove {name}',{name:t.name}))+'">✕</button></div>').join('')+'</div>':'<p class="muted">'+esc(tl('No templates yet.'))+'</p>')
      +'<div class="person-actions"><button type="button" class="pill-button" id="template-add">'+esc(tl('＋ Add template'))+'</button></div></section>'
    +'<section class="set-card"><h3>'+esc(tl('Meal windows'))+'</h3><p class="hint">'+esc(tl('New trips warn when a day has no lunch or dinner stop inside these times. A café counts when you stay 45 minutes or more.'))+'</p>'+meal('Lunch','lunchStart','lunchEnd')+meal('Dinner','dinnerStart','dinnerEnd')+'</section>'
    +(me.user&&!me.authDisabled?'<section class="set-card" id="api-keys-card"><h3>'+esc(tl('API keys'))+'</h3><p class="hint">'+esc(tl('For scripts and other apps, such as Home Assistant or a phone shortcut. A key acts as you on your trips through /api/v1; one that can only read can\'t change anything. Each key is shown once.'))+'</p><div id="api-keys-list"></div><div class="person-actions"><button type="button" class="pill-button" id="api-key-add">'+esc(tl('＋ Make a key'))+'</button></div></section>':'')
    +'<section class="set-card"><h3>'+esc(tl('Accent colour'))+'</h3><p class="hint">'+esc(tl('Buttons, highlights and the selected day'))+'</p><div class="dots" role="radiogroup" aria-label="'+esc(tl('Accent colour'))+'">'+ACCENTS.map(([hex,name])=>'<button type="button" class="dot'+(hex?'':' dot-default')+'" role="radio" aria-checked="'+(prefs.accent===hex)+'" aria-label="'+esc(tl(name))+'" title="'+esc(tl(name))+'" data-accent="'+hex+'"'+(hex?' style="background:'+hex+'"':'')+'></button>').join('')+'</div></section>'
    +'<section class="set-card"><div class="card-top"><h3>'+esc(tl('Trip {version}',{version:appInfo?.current||'…'}))+'</h3>'+(appInfo?.releases.length?'<span class="status-pill on">'+esc(tl('Update available'))+'</span>':'')+'</div><p class="hint">'+esc(tl('The version this server runs, and what changed in each release.'))+'</p><div class="person-actions"><button type="button" class="pill-button" id="whats-new">'+esc(tl('What\'s new'))+'</button></div></section>'
    +'</div>';
  const body=$('settings-body');
  bindAccountCard();
  const getHome=bindPlacePicker('home',prefs.home||null);
  $('home-save').addEventListener('click',()=>{const home=getHome();if(home===undefined){$('home-error').textContent=tl('Choose your home from the search results, or clear it.');return;}savePref('home',home);toast(home?tl('Home saved'):tl('Home cleared'));renderSettings();});
  body.querySelectorAll('[data-seg]').forEach(b=>b.addEventListener('click',()=>{if(b.dataset.seg==='theme')setTheme(b.dataset.value);else savePref(b.dataset.seg,b.dataset.value);renderSettings();}));
  body.querySelectorAll('[data-toggle]').forEach(b=>b.addEventListener('click',()=>{savePref(b.dataset.toggle,!prefs[b.dataset.toggle]);renderSettings();}));
  body.querySelectorAll('[data-accent]').forEach(b=>b.addEventListener('click',()=>{savePref('accent',b.dataset.accent);renderSettings();}));
  // Invalid input is reported and not saved, so a bad value never reaches a new trip.
  body.querySelectorAll('[data-pref]').forEach(input=>input.addEventListener('change',()=>{if(!input.checkValidity()){input.reportValidity();return;}const value=input.type==='number'&&input.value!==''?Number(input.value):input.value;savePref(input.dataset.pref,input.dataset.pref==='fuelPrice'&&value!==''?priceLitre(value,priceUnit()):'hours' in input.dataset?toMinutes(value):value);}));
  body.querySelectorAll('[data-vedit]').forEach(b=>b.addEventListener('click',()=>editVehicle(prefs.vehicles[Number(b.dataset.vedit)])));
  body.querySelectorAll('[data-vremove]').forEach(b=>b.addEventListener('click',async()=>{const v=prefs.vehicles[Number(b.dataset.vremove)];if(!await askConfirm('Remove this vehicle?',accountPrefs()?tl('{name} is removed from your account, on every device.',{name:v.name}):tl('{name} is removed from this browser.',{name:v.name})))return;savePref('vehicles',prefs.vehicles.filter(x=>x.id!==v.id));renderSettings();}));
  body.querySelectorAll('[data-tedit]').forEach(b=>b.addEventListener('click',()=>editTemplate(templates()[Number(b.dataset.tedit)])));
  body.querySelectorAll('[data-tremove]').forEach(b=>b.addEventListener('click',async()=>{const t=templates()[Number(b.dataset.tremove)];if(!await askConfirm('Delete this template?',tl('{name} is deleted from your templates. Items already on a checklist stay. It can\'t be undone.',{name:t.name}),'Delete'))return;saveTemplate(t,null);renderSettings();}));
  $('template-add').addEventListener('click',()=>editTemplate(null));
  $('vehicle-add').addEventListener('click',()=>editVehicle(null));
  $('vehicle-garage')?.addEventListener('click',()=>importGarageVehicles().catch(err=>toast(err.message)));
  $('whats-new').addEventListener('click',showReleases);
  if($('api-keys-card')){loadApiKeys();$('api-key-add').addEventListener('click',makeApiKey);}
}
async function loadApiKeys(shown){
  const list=$('api-keys-list');if(!list)return;
  try{
    const {keys}=await api('/api/me/api-keys');
    const when=v=>v?new Date(v).toLocaleString():tl('Never');
    list.innerHTML=(shown?'<div class="api-key-new"><p>'+esc(tl('Copy this key now. It won\'t be shown again.'))+'</p><code class="mono">'+esc(shown)+'</code><button type="button" class="pill-button" id="api-key-copy">'+esc(tl('Copy'))+'</button></div>':'')
      +(keys.length?keys.map(k=>'<div class="set-row"><div>'+esc(k.name)+'<div class="hint">'+esc(k.scope==='write'?tl('Can read and change'):tl('Read only'))+' · '+esc(tl('Last used: {when}',{when:when(k.lastUsedAt)}))+'</div></div><button type="button" class="mini-button danger" data-key-remove="'+esc(k.id)+'" data-key-name="'+esc(k.name)+'">'+esc(tl('Remove'))+'</button></div>').join(''):'<p class="hint">'+esc(tl('No API keys yet.'))+'</p>');
    $('api-key-copy')?.addEventListener('click',()=>navigator.clipboard.writeText(shown).then(()=>toast(tl('Key copied.')),()=>{}));
    list.querySelectorAll('[data-key-remove]').forEach(b=>b.addEventListener('click',async()=>{
      if(!await askConfirm('Remove API key',tl('Anything using "{name}" stops working straight away.',{name:b.dataset.keyName})))return;
      try{await api('/api/me/api-keys/'+encodeURIComponent(b.dataset.keyRemove),{method:'DELETE'});loadApiKeys();}catch(err){toast(err.message);}
    }));
  }catch(err){list.innerHTML='<p class="hint">'+esc(err.message)+'</p>';}
}
function makeApiKey(){
  openEditor('Make an API key',[{name:'name',label:'Name',required:true,full:true,maxlength:60,placeholder:tl('Home Assistant')},{name:'scope',label:'It can',type:'select',full:true,value:'read',options:[{value:'read',label:'Only read'},{value:'write',label:'Read and make changes'}]}],
    async v=>{const r=await api('/api/me/api-keys',json('POST',{name:v.name,scope:v.scope}));loadApiKeys(r.secret);});
}
// With town and highway economy, a trip's economy weighs each leg by its average speed: under 60 km/h counts as town.
function vehicleEconomy(v,legs=[...state.legs.values()].flat()){
  const t=Number(v?.townEconomy),h=Number(v?.highwayEconomy);
  if(!(t>0&&h>0))return v?.economy??'';
  let town=0,road=0;
  for(const l of legs)if(l.distanceMetres>0){if(l.durationSeconds>0&&l.distanceMetres/l.durationSeconds*3.6<60)town+=l.distanceMetres;else road+=l.distanceMetres;}
  if(!town&&!road)return v.economy||h;
  return fromLitres((town*toLitres(t,v.unit)+road*toLitres(h,v.unit))/(town+road),v.unit);
}
// tankLitres is litres, or kWh of battery for an electric vehicle, so range is the same sum for both. 0 when it isn't known.
function vehicleRangeKm(v,legs){
  const economy=Number(vehicleEconomy(v,legs)),tank=Number(v?.tankLitres);
  return tank>0&&economy>0?tank/toLitres(economy,v.unit)*100:Number(v?.rangeKm)||0;
}
function tankFromRange(v){
  const economy=Number(vehicleEconomy(v,[])),range=Number(v?.rangeKm);
  return range>0&&economy>0&&!v.tankLitres?Math.round(range*toLitres(economy,v.unit)/10)/10:0;
}
// Tanks are shown in US gallons beside US MPG, and in litres otherwise: cars rated in UK MPG still list their tank in litres.
const tankUnit=unit=>isElectric(unit)?'kWh':unit==='mpg_us'?'gal':'L';
const tankShown=(litres,unit)=>Math.round((unit==='mpg_us'?litres/3.785411784:litres)*10)/10;
const tankLitres=(shown,unit)=>unit==='mpg_us'?shown*3.785411784:shown;
// Prices are kept per litre (or per kWh), and shown and typed per US gallon beside US MPG.
const pricePer=(perLitre,unit)=>perLitre===''?'':Math.round((unit==='mpg_us'?perLitre*3.785411784:perLitre)*1e4)/1e4;
const priceLitre=(shown,unit)=>unit==='mpg_us'?shown/3.785411784:shown;
const priceLabel=unit=>isElectric(unit)?tl('Electricity price per kWh'):unit==='mpg_us'?tl('Fuel price per US gallon'):tl('Fuel price per litre');
// The unit the fuel price in Settings is in: the first vehicle that takes fuel.
const priceUnit=()=>prefs.vehicles.find(v=>!isElectric(v.unit))?.unit;
// Each vehicle is edited in its own dialog; the settings page lists them one line each.
const ROADS=[['any','Any road'],['sealed_preferred','Sealed roads where it can'],['sealed_only','Sealed roads only']]; // i18n: labels
function vehicleSummary(v){
  const range=vehicleRangeKm(v,[]),unit=ECONOMY_UNITS.find(([k])=>k===v.unit)?.[1]||'',road=(ROADS.find(([k])=>k===(v.roads||'any'))||ROADS[0])[1];
  return [v.townEconomy&&v.highwayEconomy?tl('{town} in town, {highway} on the highway',{town:v.townEconomy+' '+tl(unit),highway:v.highwayEconomy+' '+tl(unit)}):v.economy?v.economy+' '+tl(unit):tl('No economy yet'),v.tankLitres?isElectric(v.unit)?tl('{size} kWh battery',{size:tankShown(v.tankLitres,v.unit)}):tl('{size} {unit} tank',{size:tankShown(v.tankLitres,v.unit),unit:tankUnit(v.unit)}):'',range?tl('{distance} range',{distance:fmtDist(range*1000,0)}):'',tl(road),v.offRoad?tl('Off-road capable'):''].filter(Boolean).join(' · ');
}
function editVehicle(v){
  const unit=v?.unit||(prefs.distance==='mi'?'mpg_us':'l100');
  const tankLabel=u=>({kWh:tl('Battery size (kWh)'),gal:tl('Fuel tank size (US gallons)'),L:tl('Fuel tank size (litres)')})[tankUnit(u)];
  openEditor(v?'Edit vehicle':'Add vehicle',[
    {name:'name',label:'Name',required:true,full:true,value:v?.name||''},
    {name:'unit',label:'Economy unit',type:'select',value:unit,options:ECONOMY_UNITS.map(([value,label])=>({value,label}))},
    {name:'economy',label:'Fuel economy, combined',type:'number',step:'any',value:v?.economy??''},
    {name:'townEconomy',label:'In town',type:'number',step:'any',value:v?.townEconomy??''},
    {name:'highwayEconomy',label:'Highway',type:'number',step:'any',value:v?.highwayEconomy??''},
    {name:'tank',label:tankLabel(unit),type:'number',step:'any',value:v?.tankLitres?tankShown(v.tankLitres,unit):''},
    {name:'roads',label:'Roads it can use',type:'select',value:v?.roads||'any',options:ROADS.map(([value,label])=>({value,label}))},
    {name:'offRoad',label:'Off-road',type:'select',full:true,value:v?.offRoad?'yes':'no',options:[{value:'no',label:'Not off-road capable'},{value:'yes',label:'Off-road capable'}]}
  ],async f=>{
    const num=x=>x===''?'':Number(x),economy=num(f.economy),town=num(f.townEconomy),highway=num(f.highwayEconomy),tank=num(f.tank);
    if([town,highway].some(x=>x!==''&&!(x>0)))throw new Error(tl('Town and highway economy must be more than 0.'));
    if((town==='')!==(highway===''))throw new Error(tl('Enter both town and highway economy, or neither.'));
    if(!f.name.trim())throw new Error(tl('Give the vehicle a name.'));
    if(economy!==''&&!(economy>0))throw new Error(tl('Fuel economy must be more than 0.'));
    if(tank!==''&&!(tank>0))throw new Error(tl('Tank or battery size must be more than 0.'));
    const next={...(v||{id:newId()}),name:f.name.trim().slice(0,80),economy,townEconomy:town,highwayEconomy:highway,unit:f.unit,tankLitres:tank===''?'':tankLitres(tank,f.unit),roads:f.roads,offRoad:f.offRoad==='yes'};
    if(tank!=='')delete next.rangeKm;
    const at=prefs.vehicles.findIndex(x=>x.id===next.id);
    if(at<0)prefs.vehicles.push(next);else prefs.vehicles[at]=next;
    savePref('vehicles',prefs.vehicles);renderSettings();
  },v?.garageId?'<p class="field full muted">'+esc(v.economy?tl('From Garage. Importing again updates its name, economy and tank size.'):tl('From Garage, no fill-ups recorded yet'))+'</p>':'');
  // Changing the economy unit changes what the tank is measured in: a tank is converted, and a battery isn't a tank.
  const form=$('editor-form'),tank=form.elements.tank;let shown=unit;
  form.elements.unit.addEventListener('change',e=>{
    const next=e.target.value;
    if(tank.value!=='')tank.value=isElectric(next)!==isElectric(shown)?'':tankUnit(next)===tankUnit(shown)?tank.value:tankShown(tankLitres(Number(tank.value),shown),next);
    shown=next;tank.closest('.field').querySelector('label').textContent=tankLabel(next);
  });
}
// The units Garage may record in, and the one to start from. Garage says km or miles but not which gallon; older versions say nothing.
async function garageUnits(chosen){
  const {units}=await api('/api/garage/units').catch(()=>({units:null}));
  const options=[{value:'km:L',label:'Kilometres and litres'},{value:'mi:us_gal',label:'Miles and US gallons'},{value:'mi:imp_gal',label:'Miles and UK gallons'}].filter(o=>!units||o.value.startsWith(units+':'));
  const value=[chosen,prefs.garageUnits,prefs.distance==='mi'?'mi:us_gal':'km:L'].find(v=>options.some(o=>o.value===v))||options[0].value;
  return {options,value};
}
async function importGarageVehicles(){
  const {options,value}=await garageUnits();
  openEditor('Import from Garage',[{name:'units',label:'Garage records distance and fuel in',type:'select',full:true,value,options}],
  async v=>{
    const [units,volume]=v.units.split(':');
    const {vehicles}=await api('/api/garage/vehicles?units='+units+'&volume='+volume);
    const unit=volume==='us_gal'?'mpg_us':volume==='imp_gal'?'mpg_uk':'l100';
    let added=0;
    for(const car of vehicles){
      const economy=car.consumptionLitresPer100Km?fromLitres(car.consumptionLitresPer100Km,unit):'';
      let mine=prefs.vehicles.find(x=>x.garageId===car.id);
      if(mine){mine.name=car.label;if(economy){mine.economy=economy;mine.unit=unit;}}
      else{mine={id:newId(),garageId:car.id,name:car.label,economy,unit};prefs.vehicles.push(mine);added++;}
      if(car.tankLitres&&!isElectric(mine.unit)){mine.tankLitres=car.tankLitres;delete mine.rangeKm;}
    }
    savePref('garageUnits',v.units);savePref('vehicles',prefs.vehicles);renderSettings();
    toast(vehicles.length?tl('{added} added and {updated} updated from Garage.',{added,updated:vehicles.length-added}):tl('Garage has no cars yet.'));
  },'<p class="field full muted">'+esc(tl('Adds each Garage car with the fuel economy from its fill-ups and the fuel tank size from its specs. Importing again updates them.'))+'</p>');
}
// Admin settings (system-wide, saved on the server; the environment wins). Garage layout: section list on the left.
// Each AI has a box of its own, with variables that begin like this. at: how a saved address is recognised. Addresses checked December 2026.
const AI_NAMES=['AI','AI_BACKUP','AI_3','AI_4','AI_5'];
const aiPresets=()=>({
  openai:{label:'OpenAI',at:/^https:\/\/api\.openai\.com\//,base:'https://api.openai.com/v1',model:'gpt-6.2-sol',hint:tl('Needs an API key from OpenAI.')},
  gemini:{label:'Google Gemini',at:/^https:\/\/generativelanguage\.googleapis\.com\//,base:'https://generativelanguage.googleapis.com/v1beta/openai/',model:'gemini-3.8-flash, gemini-3.5-flash-lite',hint:tl('Needs an API key from Google AI Studio.')},
  openrouter:{label:'OpenRouter',at:/^https:\/\/openrouter\.ai\//,base:'https://openrouter.ai/api/v1',hint:tl('Needs an API key, and a model name from the provider\'s own list.')},
  groq:{label:'Groq',at:/^https:\/\/api\.groq\.com\//,base:'https://api.groq.com/openai/v1',hint:tl('Needs an API key, and a model name from the provider\'s own list.')},
  ollama:{label:tl('Ollama (local)'),at:/:11434\b/,base:'http://localhost:11434/v1',model:'llama3.1',hint:tl('A model running on your own network. Nothing leaves the house. In Docker, use the address of the machine running Ollama instead of localhost.')},
  lmstudio:{label:tl('LM Studio (local)'),at:/:1234\b/,base:'http://localhost:1234/v1',hint:tl('A model running on your own network. Nothing leaves the house. In Docker, use the address of the machine running LM Studio instead of localhost.')},
  other:{label:tl('Other'),hint:tl('Any other OpenAI-compatible service. Enter its address, which often ends in /v1.')},
});
// Mail providers' own published SMTP settings, checked December 2026. Picking one fills in its server, port and encryption.
const mailPresets=()=>({
  gmail:{label:'Gmail',host:'smtp.gmail.com',port:'587',security:'starttls',hint:tl('The username is your full Gmail address. The password is an app password, not your normal one: turn on 2-Step Verification in your Google account, then make one under App passwords.')},
  icloud:{label:'iCloud',host:'smtp.mail.me.com',port:'587',security:'starttls',hint:tl('The username is your full iCloud Mail address. The password is an app-specific password, made at account.apple.com.')},
  yahoo:{label:'Yahoo',host:'smtp.mail.yahoo.com',port:'465',security:'ssl',hint:tl('The username is your full Yahoo address. The password is an app password, made in your Yahoo account\'s security settings.')},
  fastmail:{label:'Fastmail',host:'smtp.fastmail.com',port:'465',security:'ssl',hint:tl('The username is your full Fastmail address. The password is an app password. Fastmail\'s Basic plan can\'t send this way.')},
  microsoft:{label:tl('Microsoft 365 (work or school)'),host:'smtp.office365.com',port:'587',security:'starttls',hint:tl('Authenticated SMTP must be allowed for the mailbox in the Microsoft 365 admin centre. Microsoft is turning password sign-in for it off by default at the end of December 2026, so an admin may have to allow it again. Personal Outlook.com and Hotmail addresses don\'t work: Microsoft no longer lets apps sign in to them with a password.')},
  sendgrid:{label:'SendGrid',host:'smtp.sendgrid.net',port:'587',security:'starttls',user:'apikey',hint:tl('The username is the word apikey, and the password is a SendGrid API key that may send mail. Send from an address you verified there.')},
  brevo:{label:'Brevo',host:'smtp-relay.brevo.com',port:'587',security:'starttls',hint:tl('The username and password are the login and SMTP key from SMTP & API in Brevo, not an API key. Send from an address you verified there.')},
  other:{label:tl('Other'),hint:tl('Your provider\'s help pages list these under SMTP or outgoing mail server.')},
});
// Public servers filled in, where empty and not set by the environment, when the app is first identified: as AI presets do.
const MAP_DEFAULTS={NOMINATIM_BASE_URL:'https://nominatim.openstreetmap.org',OVERPASS_ENDPOINT:'https://overpass-api.de/api/interpreter',WEATHER_BASE_URL:'https://api.open-meteo.com'};
const mapDefaults=()=>{const views=Object.fromEntries((adminState.data?.settings||[]).map(v=>[v.key,v]));return Object.fromEntries(Object.entries(MAP_DEFAULTS).filter(([k])=>!views[k]?.set&&!views[k]?.locked));};
const ADMIN_SECTIONS=[['people','People & roles'],['signin','Sign-in'],['maps','Maps & places'],['ai','AI ideas'],['email','Email'],['security','Security'],['tunnel','Cloudflare Tunnel'],['garage','Garage'],['env','Env file']]; // i18n: labels
const ADMIN_CARDS={maps:[['NOMINATIM_BASE_URL','Location search','Finds start points, destinations and stops by name. Nominatim-compatible.','geocoding'],['OVERPASS_ENDPOINT','Places','Lookouts, beaches, cafés and stays near the route, from OpenStreetMap via Overpass.','places'],['VALHALLA_BASE_URL','Routing (Valhalla)','Driving times and route lines that can leave out unpaved roads for "Sealed roads only", such as https://valhalla1.openstreetmap.de. Used before the OSRM servers below.','routing'],['OSRM_BASE_URL','Routing','Driving times, distances and route lines between stops. OSRM-compatible. Used when no Valhalla server answers. Off: legs show as straight-line estimates.','routing'],['WEATHER_BASE_URL','Weather','A forecast for each dated day, with a warning when rain is likely at outdoor stops. Open-Meteo-compatible, such as https://api.open-meteo.com (no key). Off: no forecast.','weather']]}; // i18n: labels
const adminState={serverDrafts:{},aiOpen:new Set(),aiAdded:new Set(),aiOther:new Set(),section:'people',data:null,users:[],newCode:null,tests:{},security:null,securityTest:null,tunnel:null,env:null,garage:null};
async function loadGarage(){try{adminState.garage=await api('/api/admin/garage/status');}catch{adminState.garage=null;}renderAdmin();}
async function loadEmail(){adminState.email=await api('/api/admin/email').catch(()=>null);mailOn=!!adminState.email?.enabled;renderAdmin();}
async function openAdmin(){$('settings-view').classList.add('hidden');$('admin-view').classList.remove('hidden');$('admin-back').focus();await loadAdmin();}
function closeAdmin(){$('admin-view').classList.add('hidden');$('settings-button').focus();}
async function loadAdmin(){try{[adminState.data,{users:adminState.users},adminState.security,adminState.tunnel,adminState.env]=await Promise.all([api('/api/admin/settings'),api('/api/admin/users'),api('/api/admin/security/status'),api('/api/admin/tunnel'),api('/api/admin/env')]);[adminState.google,adminState.garage,adminState.sso,adminState.email]=await Promise.all([api('/api/google-maps').catch(()=>null),api('/api/admin/garage/status').catch(()=>null),api('/api/admin/sso').catch(()=>null),api('/api/admin/email').catch(()=>null)]);}catch(err){$('admin-body').innerHTML='<div class="set-card">'+esc(err.message)+'</div>';return;}renderAdmin();}
async function saveAdmin(values,errorEl){try{adminState.data=await api('/api/admin/settings',json('PATCH',{values}));renderAdmin();if(Object.keys(values).some(k=>/^(TURNSTILE|CROWDSEC|FAIL2BAN)_/.test(k))){adminState.security=await api('/api/admin/security/status');renderAdmin();}if(Object.keys(values).some(k=>k.startsWith('GARAGE_')))loadGarage();if(Object.keys(values).some(k=>/^(AI|GARAGE|OVERPASS|COMMONS|GOOGLE)_|^PROVIDER_/.test(k)))loadAppInfo();if(Object.keys(values).some(k=>/^(OAUTH|ACCESS)_/.test(k))){adminState.sso=await api('/api/admin/sso').catch(()=>null);renderAdmin();}if(Object.keys(values).some(k=>/^(SMTP|APP)_/.test(k)))await loadEmail();toast('Saved');return true;}catch(err){if(errorEl)errorEl.textContent=err.message;else toast(err.message);return false;}}
function renderAdmin(){
  const d=adminState.data;if(!d)return;const s=Object.fromEntries(d.settings.map(v=>[v.key,v]));
  const lock=v=>v.locked?'<p class="lock-note">🔒 '+esc(tl('Set by {key}. The environment wins on restart.',{key:v.key}))+'</p>':'';
  const input=(v,label,placeholder)=>'<label class="admin-field"><span class="label">'+esc(tl(label))+'</span><input class="set-field mono" data-admin="'+v.key+'" value="'+esc(v.value||'')+'" placeholder="'+esc(placeholder||'')+'"'+(v.locked?' disabled':'')+' spellcheck="false" autocomplete="off"></label>'+lock(v)+'<p class="form-error" data-error="'+v.key+'"></p>';
  const status=on=>'<span class="status-pill '+(on?'on':'off')+'">'+esc(on?tl('On'):tl('Off'))+'</span>';
  const testText=t=>t.ok?tl('Answering · {ms} ms (HTTP {status})',{ms:t.ms,status:t.status})+(t.unpaved===false?' · '+tl('can\'t avoid unpaved roads'):t.unpaved?' · '+tl('can avoid unpaved roads'):'')+(t.tolls===false?' · '+tl('can\'t avoid toll roads'):t.tolls==='soft'?' · '+tl('avoids toll roads where it can'):t.tolls?' · '+tl('can avoid toll roads'):''):t.error;
  const testLine=key=>{const t=adminState.tests[key];if(!t)return '';if(t.servers?.length>1)return '<ul class="hint test-result server-tests">'+t.servers.map(x=>'<li><span class="mono">'+esc(x.url)+'</span> · '+esc(testText(x))+'</li>').join('')+'</ul>';return '<p class="hint test-result">'+esc(t.pending?tl('Testing…'):testText(t))+'</p>';};
  // Map servers: one row each, tried in order until one answers. A new row stays here until it has an address.
  const serverRow=(v,url,i)=>{const t=adminState.tests[v.key],r=t?.servers?.find(x=>x.url===url)||(t&&!t.servers&&i===0?t:null);
    return '<div class="server-row"><input class="set-field mono" data-server="'+v.key+'" data-index="'+i+'" value="'+esc(url)+'" placeholder="https://" aria-label="'+esc(tl('Server {n}',{n:i+1}))+'"'+(v.locked?' disabled':'')+' spellcheck="false" autocomplete="off">'
      +(url&&v.set?'<button type="button" class="pill-button" data-test="'+v.key+'">'+esc(tl('Test'))+'</button>':'')
      +(v.locked?'':'<button type="button" class="mini-button danger" data-server-remove="'+v.key+'" data-index="'+i+'" aria-label="'+esc(tl('Remove server {n}',{n:i+1}))+'">✕</button>')
      +(t?.pending?'<p class="hint test-result">'+esc(tl('Testing…'))+'</p>':r?'<p class="hint test-result">'+esc(testText(r))+'</p>':'')+'</div>';};
  const serverList=v=>{const list=adminState.serverDrafts[v.key]??(v.value?v.value.split(','):[]);
    return '<span class="label">'+esc(tl('Servers, tried in order. The next is used when one doesn\'t answer.'))+'</span><div class="server-rows">'+(list.length?list.map((u,i)=>serverRow(v,u,i)).join(''):'<p class="muted">'+esc(tl('No servers yet.'))+'</p>')+'</div>'
      +(v.locked?'':'<button type="button" class="pill-button" data-server-add="'+v.key+'">'+esc(tl('＋ Add server'))+'</button>')+lock(v)+'<p class="form-error" data-error="'+v.key+'"></p>';};
  const testButton=v=>v.set?'<button type="button" class="pill-button" data-test="'+v.key+'">'+esc(tl('Test connection'))+'</button>':'';
  // A feature's switch. Its variable turns it off (X_DISABLE), so a feature is on as soon as what it needs is saved.
  const switchFor=(key,title,ready)=>'<button type="button" class="switch" role="switch" aria-checked="'+(ready&&s[key].value?.toLowerCase()!=='true')+'" aria-label="'+esc(tl(title))+'" data-switch="'+key+'"'+(!ready||s[key].locked?' disabled':'')+'></button>';
  const card=(title,hint,key,ready,body)=>'<section class="set-card"><div class="card-top"><h3>'+esc(tl(title))+'</h3>'+switchFor(key,title,ready)+'</div><p class="hint">'+esc(tl(hint))+'</p>'+(ready?'':'<p class="hint">'+esc(tl('Fill in the details below to turn it on.'))+'</p>')+lock(s[key])+body+'</section>';
  const pick=(v,label,options)=>'<label class="admin-field"><span class="label">'+esc(tl(label))+'</span><select class="set-field" data-admin="'+v.key+'"'+(v.locked?' disabled':'')+'>'+options.map(([value,text])=>'<option value="'+value+'"'+((v.value||options[0][0])===value?' selected':'')+'>'+esc(tl(text))+'</option>').join('')+'</select></label>'+lock(v)+'<p class="form-error" data-error="'+v.key+'"></p>';
  const keyField=(v,hint,label='API key')=>{const note=v.locked?lock(v):v.unreadable?'<p class="lock-note">'+esc(tl('The saved key could not be read with the current APP_SECRET_KEY. Enter it again.'))+'</p>':'';
    return '<div class="admin-field"><span class="label">'+esc(tl(label))+'</span><div class="secret-row"><input class="set-field mono" data-key-input="'+v.key+'" type="password" autocomplete="new-password" placeholder="'+esc(v.set?tl('Saved. Type a new one to change it'):tl('Paste the key'))+'"'+(v.locked?' disabled':'')+' aria-label="'+esc(tl(label))+'"><button type="button" class="primary-button" data-key-save="'+v.key+'"'+(v.locked?' disabled':'')+'>'+esc(tl('Save'))+'</button></div><span class="hint">'+esc(tl(hint))+'</span></div>'+note
      +(v.set&&!v.locked?'<div><button type="button" class="mini-button danger" data-key-remove="'+v.key+'"><span aria-label="'+esc(tl('Warning'))+'">⚠</span> '+esc(tl('Remove key'))+'</button></div>':'')+'<p class="form-error" data-error="'+v.key+'"></p>';};
  let html='';
  const problems=(d.problems||[]).filter(p=>adminState.section==='ai'?/^AI_/.test(p):!/^AI_/.test(p));if(problems.length)html+='<div class="set-card warn-card">'+problems.map(p=>esc(tl('Off until this is fixed: {problem}',{problem:p}))).join('<br>')+'</div>';
  if(adminState.section==='people'){
    const c=adminState.newCode;
    if(c)html+='<section class="set-card code-card" role="status"><h3>'+esc(tl('Setup code for {name}',{name:c.name}))+'</h3><p class="setup-code mono">'+esc(c.code)+'</p>'+(c.email?'<p class="'+(c.email.ok?'hint':'form-error')+'">'+esc(c.email.ok?tl('Emailed to {email}, with a link that fills it in.',{email:c.email.to}):tl('The email to {email} wasn\'t sent: {error} Pass the code on yourself.',{email:c.email.to,error:c.email.error}))+'</p>':'')+'<p class="hint">'+esc(tl('Give this to {name}. On the sign-in page they choose "I have a setup code", enter their email address and this code, and pick a password. It works once, for 7 days, and won\'t be shown again.',{name:c.name}))+'</p></section>';
    html+='<section class="set-card"><h3>'+esc(tl('Add a person'))+'</h3><p class="hint">'+esc(tl('Members plan trips. Admins also change these settings and manage people.'))+'</p><form id="person-add" class="person-add"><input class="set-field" name="email" type="email" maxlength="254" required placeholder="'+esc(tl('Email address'))+'" aria-label="'+esc(tl('Email address'))+'"><input class="set-field" name="displayName" maxlength="60" placeholder="'+esc(tl('Display name (optional)'))+'" aria-label="'+esc(tl('Display name'))+'"><select class="set-field" name="role" aria-label="'+esc(tl('Role'))+'"><option value="member">'+esc(tl('Member'))+'</option><option value="admin">'+esc(tl('Admin'))+'</option></select><button class="primary-button">'+esc(tl('Add'))+'</button></form><p class="form-error" id="person-error"></p></section>';
    html+='<section class="set-card"><h3>'+esc(tl('People'))+'</h3>'+adminState.users.map(u=>{const self=u.id===me.user?.id;return '<div class="set-row person-row"><div>'+esc(u.displayName||u.email||u.name)+(self?' <span class="hint">'+esc(tl('(you)'))+'</span>':'')+'<div class="hint">'+esc([u.displayName?u.email:'',u.name!==u.email&&u.name!==u.displayName?u.name:'',u.email?'':tl('No email')].filter(Boolean).join(' · '))+'</div>'+(u.setupPending?'<div class="hint">'+esc(tl('Waiting to set a password'))+'</div>':'')+'</div><div class="person-actions"><button type="button" class="pill-button" data-person-edit="'+esc(u.id)+'">'+esc(tl('Edit'))+'</button><select class="set-field" data-role="'+esc(u.id)+'" aria-label="'+esc(tl('Role for {name}',{name:u.name}))+'"'+(self?' disabled':'')+'><option value="member"'+(u.role==='member'?' selected':'')+'>'+esc(tl('Member'))+'</option><option value="admin"'+(u.role==='admin'?' selected':'')+'>'+esc(tl('Admin'))+'</option></select>'+(self?'':'<button type="button" class="pill-button" data-code="'+esc(u.id)+'">'+esc(tl('New setup code'))+'</button><button type="button" class="mini-button danger" data-remove="'+esc(u.id)+'"><span aria-label="'+esc(tl('Warning'))+'">⚠</span> '+esc(tl('Remove'))+'</button>')+'</div></div>';}).join('')+'</section>';
  }else if(adminState.section==='signin'){
    const g=adminState.sso||{},when=t=>new Date(t).toLocaleString();
    html+=card('Single sign-on','Optional. People sign in with your identity provider (OpenID Connect), such as Authentik, Authelia, Keycloak or Google. Use the same one in Garage and one sign-in covers both. Only people added under People & roles get in, matched by email, and passwords keep working.','OAUTH_DISABLE',s.OAUTH_ISSUER.set&&s.OAUTH_CLIENT_ID.set&&s.OAUTH_CLIENT_SECRET.set, // i18n: labels
      input(s.OAUTH_ISSUER,'Issuer address','https://auth.example.com')+testButton(s.OAUTH_ISSUER)+testLine('OAUTH_ISSUER') // i18n: labels
      +'<div class="set-grid"><div>'+input(s.OAUTH_CLIENT_ID,'Client ID')+'</div><div>'+input(s.OAUTH_NAME,'Name on the button','SSO')+'</div></div>' // i18n: labels
      +keyField(s.OAUTH_CLIENT_SECRET,'From the provider, with the client ID. Write-only: it is encrypted and never shown again, and changing the issuer address removes it.','Client secret') // i18n: labels
      +pick(s.OAUTH_TRUST_EMAIL,'If the provider doesn\'t say an email is verified',[['false','Refuse the sign-in'],['true','Trust the email anyway']]) // i18n: labels
      +'<p class="hint">'+esc(tl('Only trust it when nobody can type any email address they like into the provider: the email decides whose account opens.'))+'</p>'
      +'<label class="admin-field"><span class="label">'+esc(tl('Redirect address, to register with the provider'))+'</span><input class="set-field mono" readonly value="'+esc(location.origin+'/api/auth/sso/callback')+'"></label>'
      +(g.enabled?'<div class="set-row"><div><strong>'+esc(tl('Last sign-in'))+'</strong><div class="hint">'+esc(g.lastOkAt?when(g.lastOkAt):tl('Not since Trip started'))+'</div></div></div>':'')
      +(g.lastError?'<div class="set-row"><div><strong>'+esc(tl('Last problem'))+'</strong><div class="hint">'+esc(tl('The provider {problem} ({date})',{problem:g.lastError.message.replace(/\.$/,''),date:when(g.lastError.at)}))+'</div></div></div>':''));
    // Trip knows the audience tag of an Access application it made itself, so it only asks for one it didn't.
    const a=g.access||{},managed=adminState.tunnel?.mode==='api'&&adminState.tunnel.enabled,missing={public:'Cloudflare isn\'t asking anyone who they are. Under Cloudflare Tunnel, set Allowed users to Trip\'s users.',tunnel:'The tunnel isn\'t set up in Cloudflare yet. See Cloudflare Tunnel.'}[a.problem]; // i18n: labels
    html+=card('Cloudflare sign-in','Optional. People who signed in to Cloudflare Access to reach Trip are signed in to Trip too, without a password. Only people added under People & roles get in, matched by email, and passwords keep working.','ACCESS_SIGNIN_DISABLE',!!g.access&&!a.problem, // i18n: labels
      (missing?'<p class="hint">'+esc(tl(missing))+'</p>':'')
      +input(s.ACCESS_TEAM_DOMAIN,'Team domain','team.cloudflareaccess.com')+'<p class="hint">'+esc(tl('The address of the Cloudflare page that asks people to sign in.'))+'</p>' // i18n: labels
      +(managed?'':input(s.ACCESS_AUD,'Application audience (AUD) tag','')+'<p class="hint">'+esc(tl('In Cloudflare, open the Access application in front of Trip and copy it from Additional settings. Not needed when Trip sets up the tunnel with an API token.'))+'</p>') // i18n: labels
      +(a.enabled?'<div class="set-row"><div><strong>'+esc(tl('Your visit now'))+'</strong><div class="hint">'+esc(a.visitor?tl('Cloudflare says you are {email}.',{email:a.visitor}):tl('Didn\'t come through Cloudflare Access. Open this page at Trip\'s public address to check it.'))+'</div></div>'+status(!!a.visitor)+'</div>'
        +'<div class="set-row"><div><strong>'+esc(tl('Last sign-in'))+'</strong><div class="hint">'+esc(a.lastOkAt?when(a.lastOkAt):tl('Not since Trip started'))+'</div></div></div>'
        +(a.lastError?'<div class="set-row"><div><strong>'+esc(tl('Last problem'))+'</strong><div class="hint">'+esc(tl('{message} ({date})',{message:a.lastError.message,date:when(a.lastError.at)}))+'</div></div></div>':''):''));
  }else if(adminState.section==='maps'){
    html+=ADMIN_CARDS.maps.map(([key,title,hint,provider])=>card(title,hint,key.split('_')[0]+'_DISABLE',s[key].set&&(!['geocoding','places'].includes(provider)||s.PROVIDER_USER_AGENT.set),serverList(s[key]))).join('');
    html+=card('Place photos','Up to three photos of each stop, on the map and with AI ideas, from Wikimedia Commons (free, no key). The names and positions of the stops are sent there, and each person\'s browser loads the photos from it. Needs Identify this app below.','COMMONS_DISABLE',s.PROVIDER_USER_AGENT.set,''); // i18n: labels
    // The key is used by each person's browser, so only a browser can test it: "Try it" opens the same card a stop gets.
    const google=s.GOOGLE_MAPS_API_KEY,link=(href,text)=>'<a href="'+href+'" target="_blank" rel="noopener">'+esc(tl(text))+'</a>';
    html+=card('Google Maps','Optional. Shows Google\'s photos, rating, reviews and opening hours for each stop you open, on the map and in its details. Wikimedia\'s photos are the backup. Needs a key from a Google Cloud project with billing on.','GOOGLE_MAPS_DISABLE',google.set, // i18n: labels
      '<div class="tunnel-sec"><details class="tunnel-help"'+(google.set?'':' open')+'><summary>'+esc(tl('How to get the API key'))+'</summary><ol class="hint">'
        +'<li>'+link('https://console.cloud.google.com/projectcreate','Create a Google Cloud project')+' '+esc(tl('and link a billing account to it. Google asks for a card even if you stay within the free amount.'))+'</li>' // i18n: labels
        +'<li>'+link('https://console.cloud.google.com/google/maps-apis/api-list','Open the list of Google Maps APIs')+' '+esc(tl('and enable these two: Maps JavaScript API and Places UI Kit.'))+'</li>' // i18n: labels
        +'<li>'+link('https://console.cloud.google.com/google/maps-apis/credentials','Open Keys & Credentials')+' '+esc(tl('and choose Create credentials, then API key.'))+'</li>' // i18n: labels
        +'<li>'+esc(tl('Restrict the key, because everyone signed in to Trip can see it in their browser. Use the two restrictions below.'))+'</li>'
        +'<li>'+link('https://console.cloud.google.com/google/maps-apis/quotas','Open Quotas')+' '+esc(tl('and lower the Places UI Kit limit to 300 requests a day. That keeps a month under Google\'s free 10,000.'))+'</li>' // i18n: labels
        +'<li>'+esc(tl('Paste the key below, save it, then press Try it. A new key can take a few minutes to work.'))+'</li></ol>'
        +'<div class="perm-table"><div class="perm-head">'+esc(tl('Key restrictions'))+'</div><div class="perm-row two"><span>'+esc(tl('Websites'))+'</span><span class="mono">'+esc(location.origin)+'/*</span><p class="hint">'+esc(tl('Add every address you open Trip at.'))+'</p></div><div class="perm-row two"><span>'+esc(tl('APIs'))+'</span><span>Maps JavaScript API, Places UI Kit</span></div></div></details>'
      +keyField(google,'Encrypted when saved and left out of backups. Unlike Trip\'s other keys it is sent to the browser of everyone signed in, because Google\'s card runs there.')+'</div>' // i18n: labels
      +'<p class="hint">'+esc(tl('Google gives 10,000 requests a month free. Trip counts its own and stops at that, then shows Wikimedia\'s photos until the 1st. A stop takes 2 requests the first time it is opened, and 1 after that: Google lets Trip save which place it is, but not its photos or reviews. The name and position of each stop someone opens go to Google.'))+'</p>'
      +(adminState.google?'<div class="set-row"><div><strong>'+esc(tl('Used this month'))+'</strong><div class="hint">'+esc(tl('{used} of {limit} free requests',{used:adminState.google.used.toLocaleString(),limit:adminState.google.limit.toLocaleString()}))+'</div></div></div>':'')
      +(google.set&&s.GOOGLE_MAPS_DISABLE.value?.toLowerCase()!=='true'?'<div><button type="button" class="pill-button" id="google-test">'+esc(tl('Try it'))+'</button></div><div id="google-test-card"></div>':''));
    const roadsKey=s.VICTORIA_ROADS_API_KEY;
    html+=card('Fires, floods and closed roads','Warns on today\'s and tomorrow\'s drives, in Victoria only, from the State of Victoria\'s own feeds. They aren\'t told where your trips go. Fires and floods need no key. Closed roads need the free key below.','ROAD_ALERTS_DISABLE',true, // i18n: labels
      '<p class="hint">'+link('https://opendata.transport.vic.gov.au/','Make an account on Transport Victoria\'s open data site')+' '+esc(tl('and copy the API key from your profile there.'))+'</p>' // i18n: labels
      +keyField(roadsKey,'Encrypted when saved, never shown again and left out of backups.')+testButton(roadsKey)+testLine('VICTORIA_ROADS_API_KEY')); // i18n: labels
    html+='<section class="set-card"><h3>'+esc(tl('Identify this app'))+'</h3><p class="hint">'+esc(tl('Nominatim, Overpass and Wikimedia ask every app to name itself and give a contact. Required for location search, places and place photos. Saving it fills in the public servers for any card that is empty.'))+'</p>'+input(s.PROVIDER_USER_AGENT,'User-Agent','trip (you@example.com)')+'</section>';
  }else if(adminState.section==='security'){
     const sec=adminState.security||{provider:'off'},crowd=sec.provider==='crowdsec',fail=sec.provider==='fail2ban',setUp=crowd||fail?sec.provider:sec.available;
     const when=value=>value?new Date(value).toLocaleString():'—';
     html+='<section class="set-card"><div class="card-top"><h3>'+esc(tl('Intrusion prevention'))+'</h3>'+switchFor(setUp==='fail2ban'?'FAIL2BAN_DISABLE':'CROWDSEC_DISABLE','Intrusion prevention',!!setUp)+'</div><p class="hint">'+esc(tl('Trip can use one of two optional server-side protections. They are configured with the matching Docker Compose file and environment variables.'))+'</p>'+(setUp?lock(s[setUp==='fail2ban'?'FAIL2BAN_DISABLE':'CROWDSEC_DISABLE']):'');
     if(!crowd&&!fail&&setUp){
       html+='<p class="hint">'+esc(tl('{name} is set up but switched off, so nothing is blocked.',{name:setUp==='crowdsec'?'CrowdSec':'Fail2Ban'}))+'</p>';
     }else if(!crowd&&!fail){
       html+='<p>'+esc(tl('No protection sidecar is enabled.'))+'</p><p class="hint">'+esc(tl('Deploy compose-crowdsec.yaml or compose-fail2ban.yaml, then restart Trip. Use only one.'))+'</p>';
     }else if(crowd){
       html+='<div class="set-row"><div><strong>CrowdSec LAPI</strong><div class="hint">'+esc(sec.engineError||tl('The bouncer can reach the engine.'))+'</div></div>'+status(!sec.engineError)+'</div>';
       html+='<div class="set-row"><div><strong>'+esc(tl('Machine login'))+'</strong><div class="hint">'+esc(sec.machineError||tl('The machine login is accepted.'))+'</div></div>'+status(!sec.machineError)+'</div>';
       html+='<div class="set-row"><div><strong>'+esc(tl('Auth event log'))+'</strong><div class="hint">'+esc(sec.lastEvent?tl('Last event: {time}',{time:when(sec.lastEvent.timestamp)}):sec.logExists?tl('No failed sign-in has been logged yet.'):sec.logSet===false?tl('CROWDSEC_LOG_FILE is not set. Use the latest compose-crowdsec.yaml, which sets it.'):tl('The shared log file is missing. Restart Trip to create it.'))+'</div></div>'+status(!!sec.logExists)+'</div>';
       html+='<div class="set-row"><div><strong>'+esc(tl('Last CrowdSec ban'))+'</strong><div class="hint">'+esc(sec.lastBan?sec.lastBan.ip+' · '+when(sec.lastBan.at):tl('No ban alert is available yet.'))+'</div></div></div>';
       html+='<div class="person-actions"><button type="button" class="pill-button" id="security-test">'+esc(tl('Test connection'))+'</button><button type="button" class="pill-button" id="security-refresh">'+esc(tl('Refresh'))+'</button></div>';
       if(adminState.securityTest)html+='<p class="hint test-result">'+esc(adminState.securityTest.engineError||adminState.securityTest.machineError||tl('CrowdSec connection and machine login are working.'))+'</p>';
       const decisions=sec.decisions||[];
       html+='<section class="set-card"><h3>'+esc(tl('CrowdSec blocklist'))+'</h3><p class="hint">'+esc(tl('Active local decisions from this engine. Community and imported lists are not shown.'))+'</p>';
       html+=decisions.length?decisions.map(d=>'<div class="set-row"><div><strong class="mono">'+esc(d.value)+'</strong><div class="hint">'+esc((d.reason||d.origin||'')+' · '+(d.duration||''))+'</div></div><button type="button" class="mini-button danger" data-security-unban="'+esc(d.id)+'">'+esc(tl('Unblock'))+'</button></div>').join(''):'<p class="hint">'+esc(tl('No active local bans.'))+'</p>';
       html+='<form id="security-ban-form" class="person-add"><input class="set-field mono" name="ip" required placeholder="203.0.113.10" aria-label="'+esc(tl('IP address'))+'"><select class="set-field" name="duration" aria-label="'+esc(tl('Ban duration'))+'"><option value="4h">4 hours</option><option value="24h" selected>1 day</option><option value="168h">1 week</option><option value="720h">30 days</option><option value="8760h">1 year</option></select><input class="set-field" name="reason" maxlength="100" placeholder="'+esc(tl('Reason (optional)'))+'"><button class="primary-button">'+esc(tl('Block IP'))+'</button></form><p class="form-error" id="security-error"></p></section>';
     }else{
       const bans=sec.bans||[],activity=sec.activity||[];
       html+='<div class="set-row"><div><strong>'+esc(tl('Fail2Ban log'))+'</strong><div class="hint">'+esc(sec.lastEvent?tl('Last event: {time}',{time:when(sec.lastEvent.at)})+' · '+sec.lastEvent.ip:sec.logExists?tl('The shared auth.log exists.'):tl('The shared log file is missing.'))+'</div></div>'+status(!!sec.logExists)+'</div>';
       html+='<div class="set-row"><div><strong>'+esc(tl('Active bans'))+'</strong><div class="hint">'+esc(tl('{count} active address bans',{count:bans.length}))+'</div></div>'+status(bans.length>0)+'</div>';
       html+='<div class="person-actions"><button type="button" class="pill-button" id="security-refresh">'+esc(tl('Refresh'))+'</button></div>';
       html+='<section class="set-card"><h3>'+esc(tl('Fail2Ban blocklist'))+'</h3>';
       html+=bans.length?bans.map(b=>'<div class="set-row"><div><strong class="mono">'+esc(b.ip)+'</strong><div class="hint">'+esc(tl('Expires {time}',{time:when(b.expires)}))+' · '+esc(b.source)+'</div></div></div>').join(''):'<p class="hint">'+esc(tl('No active bans.'))+'</p>';
       html+='</section><section class="set-card"><h3>'+esc(tl('Recent Fail2Ban activity'))+'</h3>';
       html+=activity.length?activity.slice(0,20).map(a=>'<div class="set-row"><div><strong class="mono">'+esc(a.ip)+'</strong><div class="hint">'+esc(a.action)+' · '+esc(when(a.at))+'</div></div></div>').join(''):'<p class="hint">'+esc(tl('No activity recorded yet.'))+'</p>';
       html+='</section>';
     }
     html+='</section>';
     const ts=sec.turnstileConfigured?(sec.turnstileFallbackActive?'Active: sign-in asks for the challenge now.':'Ready: asked for when CrowdSec or Fail2Ban can\'t be reached.'):'';
     html+=card('Cloudflare Turnstile','A sign-in challenge for when CrowdSec or Fail2Ban can\'t be reached, or always when neither is set up. Make a widget in the Cloudflare dashboard under Turnstile and paste its keys here.','TURNSTILE_DISABLE',s.TURNSTILE_SITE_KEY.set&&s.TURNSTILE_SECRET_KEY.set, // i18n: labels
       (ts?'<p class="hint">'+esc(tl(ts))+'</p>':'')+input(s.TURNSTILE_SITE_KEY,'Site key','')+keyField(s.TURNSTILE_SECRET_KEY,'The widget\'s secret key. Encrypted, never shown again.','Secret key')+pick(s.TURNSTILE_FAILURE_ACTION,'When Cloudflare can\'t be reached',[['pass','Let sign-in through'],['block','Block sign-in']])); // i18n: labels
     html+=card('Limits','Requests one address can make in a minute before Trip answers “too many”. Admins are never limited. 0 turns it off.','RATE_LIMIT_DISABLE',s.RATE_LIMIT_PER_MINUTE.value!=='0',input(s.RATE_LIMIT_PER_MINUTE,'Requests per minute','600')); // i18n: labels
     if(crowd)html+='<section class="set-card"><h3>'+esc(tl('CrowdSec settings'))+'</h3><p class="hint">'+esc(tl('Exact addresses of the proxies in front of Trip, such as your reverse proxy, separated by commas. CrowdSec then sees the visitor and not the proxy.'))+'</p>'
       +input(s.CROWDSEC_TRUSTED_PROXIES,'Trusted proxies','172.18.0.2')+pick(s.CROWDSEC_FAILURE_ACTION,'When CrowdSec can\'t be reached',[['pass','Let visitors through'],['ban','Block visitors']])+'</section>'; // i18n: labels
   }else if(adminState.section==='tunnel'){
     // Laid out like Garage's Cloudflare tunnel tab: 1 · the account, 2 · the addresses, 3 · what Trip sets up.
     const t=adminState.tunnel||{}, enabled=String(s.TUNNEL_ENABLED?.value||'false').toLowerCase()==='true', ready=!!t.accountId&&t.hasApiToken;
     const users=s.ACCESS_ALLOW?.value==='users', list=String(t.allow||'').split(/\n/).filter(Boolean), host=String(s.APP_HOSTNAME?.value||'').replace(/^https?:\/\//,'').replace(/\/.*$/,'');
     const field=(key,label,placeholder,hint)=>'<label class="admin-field"><span class="label">'+esc(tl(label))+'</span><input class="set-field mono" name="'+key+'" value="'+esc(s[key]?.value||'')+'" placeholder="'+esc(placeholder)+'"'+(s[key]?.locked?' disabled':'')+' autocomplete="off" spellcheck="false">'+(hint?'<span class="hint">'+esc(tl(hint))+'</span>':'')+'</label>'+lock(s[key]||{});
     const secret=(key,label,has,hint)=>'<label class="admin-field"><span class="label">'+esc(tl(label))+'</span><input class="set-field mono" type="password" name="'+key+'" placeholder="'+esc(has?tl('Saved. Type to replace'):tl('Paste the token'))+'" autocomplete="new-password"'+(s[key]?.locked?' disabled':'')+'>'+(hint?'<span class="hint">'+esc(tl(hint))+'</span>':'')+'</label>'+(has&&!s[key]?.locked?'<button type="button" class="mini-button danger" data-tunnel-clear="'+key+'">'+esc(tl('Remove the saved token'))+'</button>':'')+lock(s[key]||{});
     const st=t.status||'stopped', stLabel={stopped:tl('Stopped'),starting:tl('Connecting…'),connected:tl('Connected'),error:tl('Problem')}[st]||st;
     const sub=x=>'<p class="label tunnel-step">'+esc(tl(x))+'</p>', logs=(t.logs||[]).slice(-60);
     const perms=[['Account','Cloudflare Tunnel','Edit','Makes the tunnel and its route'],['Zone','DNS','Edit','Keeps a proxied DNS record for the public hostname'],['Account','Access: Apps and Policies','Edit','Sets who can reach the hostname with Cloudflare Access']]; // i18n: labels
     html+='<section class="set-card"><div class="card-top"><h3>'+esc(tl('Cloudflare tunnel'))+'</h3><button type="button" class="switch" role="switch" id="tunnel-switch" aria-checked="'+enabled+'" aria-label="'+esc(tl('Run the tunnel'))+'"'+(s.TUNNEL_ENABLED?.locked||!(ready||t.hasRunToken||enabled)?' disabled':'')+'></button></div>'+lock(s.TUNNEL_ENABLED||{})+'<p class="hint">'+esc(tl('Reach Trip from outside your network with no open ports. Trip makes the tunnel, its route and the DNS record through the Cloudflare API, and runs the bundled cloudflared with it.'))+'</p>'
       +'<form id="tunnel-form"><div class="set-row"><div><strong>'+esc(stLabel)+'</strong><div class="hint">'+esc(st==='connected'?tl('Trip can be reached through Cloudflare{x}.',{x:t.since?tl(' since {date}',{date:new Date(t.since).toLocaleString()}):''}):st==='starting'?tl('cloudflared is connecting to Cloudflare.'):st==='error'?(t.runError||tl('cloudflared stopped.')):ready?tl('Turn it on to reach Trip from outside your network.'):tl('Set up your Cloudflare account below first.'))+'</div></div>'
       +status(t.enabled&&st==='connected')+'</div>'
       +(t.setupError?'<p class="form-error">'+esc(t.setupError)+'</p>':'')
       +sub('1 · Let Trip use your Cloudflare account')
       +'<div class="tunnel-sec"><details class="tunnel-help"'+(ready?'':' open')+'><summary>'+esc(tl('How to get the account ID and API token'))+'</summary><ol class="hint">'
         +'<li><a href="https://dash.cloudflare.com/profile/api-tokens" target="_blank" rel="noopener">'+esc(tl('Create an API token'))+'</a> '+esc(tl('(Custom token) with the permissions below, then copy it.'))+'</li>'
         +'<li>'+esc(tl('Your account ID is on the right of the Cloudflare dashboard’s home page for your domain, and in its address after dash.cloudflare.com/.'))+'</li></ol>'
         +'<div class="perm-table"><div class="perm-head">'+esc(tl('Permissions'))+'</div>'+perms.map(([scope,what,level,why])=>'<div class="perm-row"><span>'+esc(scope)+'</span><span>'+esc(what)+'</span><span>'+esc(level)+'</span><p class="hint">'+esc(tl(why))+'</p></div>').join('')+'</div>'
         +'<div class="perm-table"><div class="perm-head">'+esc(tl('Account Resources'))+'</div><div class="perm-row two"><span>'+esc(tl('Include'))+'</span><span>'+esc(tl('Just your account'))+'</span></div></div>'
         +'<div class="perm-table"><div class="perm-head">'+esc(tl('Zone Resources'))+'</div><div class="perm-row zone"><span>'+esc(tl('Include'))+'</span><span>'+esc(tl('Specific zone'))+'</span><span>'+esc(tl('the public hostname’s domain'))+'</span></div></div></details>'
         +'<div class="set-grid">'+field('CLOUDFLARE_ACCOUNT_ID','Account ID','32 letters and numbers')+secret('CLOUDFLARE_API_TOKEN','API token',t.hasApiToken,'Encrypted, never shown again, and left out of backups. The env file export includes it.')+'</div>'
         +'<div class="set-row"><div><strong>'+esc(t.setupError?tl('Cloudflare is not set up'):t.appliedAt?tl('Cloudflare is set up'):tl('Not set up yet'))+'</strong><div class="hint">'+esc(t.appliedAt?tl('Matches the addresses below · {date}',{date:new Date(t.appliedAt).toLocaleString()}):tl('Save the account ID and token and Trip sets it up.'))+'</div></div>'+(t.hasApiToken?'<button class="pill-button" type="button" id="tunnel-test">'+esc(tl('Test the token'))+'</button>':'')+'</div></div>'
       +sub('2 · Addresses')
       +'<div class="tunnel-sec">'+field('APP_HOSTNAME','Public hostname','trip.example.com','The address you open Trip at from outside. Trip routes it to this server and keeps a proxied DNS record for it. Its domain must be on your Cloudflare account.')
         +'<label class="admin-field"><span class="label">'+esc(tl('Allowed users'))+'</span><select class="set-field" name="ACCESS_ALLOW"'+(s.ACCESS_ALLOW?.locked?' disabled':'')+'><option value="users"'+(users?' selected':'')+'>'+esc(tl('Trip’s users'))+'</option><option value="public"'+(users?'':' selected')+'>'+esc(tl('Public'))+'</option></select><span class="hint">'+esc(users?tl('Only people with a Trip account can reach the public hostname, after a one-time PIN to their email. Adding, removing or re-emailing someone updates Cloudflare Access.'):tl('Cloudflare Access is public (bypass): anyone with the link reaches Trip’s own sign-in screen.'))+'</span></label>'+lock(s.ACCESS_ALLOW||{})
         +(users?'<p class="hint">'+esc(tl('{n} people allowed. Read-only trip links always get through Access; Trip checks each link itself.',{n:list.length}))+'</p>':'')+'</div>'
       +sub('3 · What Trip sets up')
       +'<div class="tunnel-sec">'+(host?'<div><span class="mono">'+esc(host)+'</span><p class="hint">'+esc(!ready?tl('Not set up yet'):list.length?tl('Access: login, allow {list}',{list:list.join(', ')}):tl('Access: public (bypass), Trip sign-in still applies'))+' → '+esc(tl('this Trip'))+'</p></div>':'<p class="hint">'+esc(tl('Enter the public hostname to see the address Trip serves.'))+'</p>')
         +'<details><summary>'+esc(tl('Use a tunnel token instead'))+'</summary><p class="hint">'+esc(tl('Make the tunnel, its route, DNS and Access yourself in Cloudflare, then paste its connector token. Trip runs it but can’t set its route or DNS. The API setup above wins when both are saved.'))+'</p>'+secret('TUNNEL_TOKEN','Tunnel token',t.hasRunToken)+'</details></div>'
       +'<div class="person-actions"><button class="primary-button" type="submit">'+esc(tl('Save and apply'))+'</button><button class="pill-button" type="button" id="tunnel-refresh">'+esc(tl('Refresh'))+'</button></div><p class="form-error" id="tunnel-error"></p></form>'
       +'<p class="hint">'+esc(tl('Running in Docker? Set CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, APP_HOSTNAME and ACCESS_ALLOW and Trip does all of this on every start.'))+'</p></section>';
     html+='<section class="set-card"><h3>'+esc(tl('What Trip did last'))+'</h3>'+((t.applyLog||[]).map(x=>'<p class="hint">'+esc(x)+'</p>').join('')||'<p class="hint">'+esc(tl('Nothing yet.'))+'</p>')+'<h3>'+esc(tl('Tunnel log'))+'</h3><pre class="mono tunnel-log">'+esc(logs.join('\n')||tl('Nothing logged yet.'))+'</pre></section>';
   }else if(adminState.section==='env'){
     const e=adminState.env||{variables:[]};
     const label={same:'Same in both','different':'Different from the app','app-only':'Saved in the app only','env-only':'Set in the environment only'};
     html+='<section class="set-card"><div class="card-top"><h3>'+esc(tl('Env file'))+'</h3><button type="button" class="switch" role="switch" id="env-toggle" aria-checked="'+!!e.enabled+'" aria-label="'+esc(tl('Env file'))+'"'+(e.lockedOff?' disabled':'')+'></button></div><p class="hint">'+esc(tl('Download these settings as a file to set Trip up again or move it to another server. The file holds secrets. It is made when you download it and never kept on the server. Downloading it turns this off again, here and in the copy.'))+'</p>'
       +(e.lockedOff?'<p class="lock-note">🔒 '+esc(tl('ALLOW_ENV_EXPORT=false locks the export off.'))+'</p>':(e.enabled?'<div class="person-actions"><a class="primary-button" id="env-download" href="/api/admin/env/download" download="trip.env">'+esc(tl('Download trip.env'))+'</a></div>':'')+'<p class="hint">'+esc(tl('Turning it on needs a sign-in in the last 5 minutes.'))+'</p><p class="form-error" id="env-error"></p>')+'</section>';
     html+='<section class="set-card"><h3>'+esc(tl('What the file would contain'))+'</h3><p class="hint">'+esc(tl('Secret values are never shown here, only that they are set. APP_SECRET_KEY is never exported.'))+'</p>'
       +(e.variables.length?e.variables.map(v=>'<div class="set-row env-row"><div><span class="mono">'+esc(v.key)+'</span><div class="hint">'+esc(tl(label[v.status]))+'</div></div><span class="mono env-value">'+esc(v.secret?tl('Set · hidden'):v.value)+'</span></div>').join(''):'<p class="hint">'+esc(tl('Nothing is set yet.'))+'</p>')+'</section>';
   }else if(adminState.section==='email'){
    const m=adminState.email||{},when=t=>new Date(t).toLocaleString(),t=adminState.tests.email,ready=s.SMTP_HOST.set&&s.SMTP_FROM.set&&(!s.SMTP_USER.set||s.SMTP_PASSWORD.set),ssl=s.SMTP_SECURITY.value==='ssl',presets=mailPresets(),preset=Object.keys(presets).find(k=>presets[k].host===s.SMTP_HOST.value?.toLowerCase())||'other';
    html+=card('Email','Optional. Trip sends email through your mail server (SMTP): an invite with the setup code when you add someone, and a code when someone forgets their password. Without it, you pass codes on yourself.','SMTP_DISABLE',ready, // i18n: labels
      '<label class="admin-field"><span class="label">'+esc(tl('Provider'))+'</span><select class="set-field" id="mail-preset"'+(s.SMTP_HOST.locked?' disabled':'')+'>'+Object.entries(presets).map(([k,x])=>'<option value="'+k+'"'+(k===preset?' selected':'')+'>'+esc(x.label)+'</option>').join('')+'</select><span class="hint">'+esc(presets[preset].hint)+'</span></label>'
      +'<div class="set-grid"><div>'+input(s.SMTP_HOST,'Mail server','smtp.example.com')+'</div><div>'+input(s.SMTP_PORT,'Port',ssl?'465':'587')+'</div></div>' // i18n: labels
      +pick(s.SMTP_SECURITY,'Encryption',[['starttls','STARTTLS (usually port 587)'],['ssl','SSL / TLS (usually port 465)'],['none','None: only for a mail server on your own network']]) // i18n: labels
      +input(s.SMTP_USER,'Username (empty if the server needs none)') // i18n: labels
      +keyField(s.SMTP_PASSWORD,'Write-only: it is encrypted and never shown again, and changing the mail server removes it.','Password') // i18n: labels
      +'<div class="set-grid"><div>'+input(s.SMTP_FROM,'Send from (email address)','trip@example.com')+'</div><div>'+input(s.SMTP_FROM_NAME,'Sender name','Trip')+'</div></div>' // i18n: labels
      +input(s.APP_URL,'Trip\'s address, for links in emails',m.address||location.origin) // i18n: labels
      +(m.address?'':'<p class="hint">'+esc(tl('Until this is filled in, password reset emails have the code but no link, and invites link to the address you are using now.'))+'</p>')
      +(m.enabled?'<button type="button" class="pill-button" id="email-test"'+(t?.pending?' disabled':'')+'>'+esc(tl('Send me a test email'))+'</button>':'')
      +(t?'<p class="'+(t.pending||t.ok?'hint test-result':'form-error')+'" role="status">'+esc(t.pending?tl('Sending…'):t.ok?tl('Sent to {email}. Check that it arrived.',{email:t.to}):t.error)+'</p>':'')
      +(m.enabled?'<div class="set-row"><div><strong>'+esc(tl('Last sent'))+'</strong><div class="hint">'+esc(m.lastOkAt?when(m.lastOkAt):tl('Not since Trip started'))+'</div></div></div>':'')
      +(m.lastError?'<div class="set-row"><div><strong>'+esc(tl('Last problem'))+'</strong><div class="hint">'+esc(tl('{message} ({date})',{message:m.lastError.message,date:when(m.lastError.at)}))+'</div></div></div>':''));
    html+=card('Update emails','Tells every admin with an email address when a newer Trip is out and what changed. Once for each version, and at most one email a day.','UPDATE_EMAIL_DISABLE',ready&&s.SMTP_DISABLE.value?.toLowerCase()!=='true',''); // i18n: labels
  }else if(adminState.section==='garage'){
    const g=adminState.garage||{},flowing=!!g.lastOkAt&&(!g.lastError||g.lastError.at<g.lastOkAt),when=t=>new Date(t).toLocaleString(),t=adminState.tests.garage;
    html+=card('Garage','Optional. Trip reads your cars and their fuel economy from Garage, and links back to it. Off until both the address and an API key are saved.','GARAGE_DISABLE',s.GARAGE_BASE_URL.set&&s.GARAGE_API_KEY.set, // i18n: labels
      (g.enabled?'':'<p class="hint">'+esc(tl('Garage isn\'t connected, so Trip works on its own and nothing is sent to Garage.'))+'</p>')
      +input(s.GARAGE_BASE_URL,'Garage address','https://garage.example.com') // i18n: labels
      +keyField(s.GARAGE_API_KEY,'Make one in Garage under Settings › Security › API keys. Choose Add readings if it offers a choice: that is all Trip needs. The key acts as the person who made it. Write-only: it is encrypted and never shown again, and changing the address removes it.') // i18n: labels
      +(g.enabled?'<button type="button" class="pill-button" id="garage-test">'+esc(tl('Test connection'))+'</button>':'')
      +(t?'<p class="hint test-result" role="status">'+esc(t.pending?tl('Testing…'):t.ok?tl('Connected · cars found: {n} · {ms} ms',{n:t.cars,ms:t.ms}):t.error)+'</p>'+(t.key?'<p class="hint">'+esc({full:tl('{name}\'s key, which can change anything they can. Trip only needs one that can add readings.',{name:t.key.name}),readings:tl('{name}\'s key, which can read and add readings: all Trip needs.',{name:t.key.name}),read:tl('{name}\'s key, which can only read, so Trip can\'t send fill-ups or the odometer back to Garage.',{name:t.key.name})}[t.key.access])+'</p>':''):'')
      +(g.enabled?'<div class="set-row"><div><strong>'+esc(tl('Last answered'))+'</strong><div class="hint">'+esc(g.lastOkAt?when(g.lastOkAt):tl('Not since Trip started'))+'</div></div>'+status(flowing)+'</div>'
        +(g.lastError?'<div class="set-row"><div><strong>'+esc(tl('Last problem'))+'</strong><div class="hint">'+esc(tl('{message} ({date})',{message:g.lastError.message,date:when(g.lastError.at)}))+'</div></div></div>':''):''));
  }else{
    const presets=aiPresets(),part=(name,x)=>s[name+'_'+x],used=name=>['BASE_URL','MODEL','API_KEY'].some(x=>part(name,x).set);
    const boxes=AI_NAMES.filter((name,i)=>!i||used(name)||adminState.aiAdded.has(name));
    const aiBox=(name,i)=>{
      const url=part(name,'BASE_URL'),model=part(name,'MODEL'),mode=i&&part(name,'MODE');
      const chosen=url.set?Object.keys(presets).find(k=>presets[k].at?.test(url.value))||'other':adminState.aiOther.has(name)?'other':'',preset=presets[chosen];
      const ready=url.set&&model.set,when=i?mode.value==='always'?tl('Always asked'):tl('Backup'):tl('Asked first');
      return '<details class="ai-box" data-ai="'+name+'"'+(adminState.aiOpen.has(name)||(!i&&!ready)?' open':'')+'><summary><span><strong>'+esc(preset?.label||tl('New AI'))+'</strong><span class="hint">'+esc([when,model.value].filter(Boolean).join(' · '))+'</span></span>'+(ready?'':'<span class="status-pill off">'+esc(tl('Not finished'))+'</span>')+'</summary><div class="ai-box-body">'
        // Picking a provider fills in its address and a model, as in Garage.
        +'<label class="admin-field"><span class="label">'+esc(tl('Provider'))+'</span><select class="set-field" data-ai-provider="'+name+'"'+(url.locked?' disabled':'')+'>'+(chosen?'':'<option value="" selected disabled>'+esc(tl('Choose a provider'))+'</option>')+Object.entries(presets).map(([k,p])=>'<option value="'+k+'"'+(k===chosen?' selected':'')+'>'+esc(p.label)+'</option>').join('')+'</select>'+(preset?'<span class="hint">'+esc(preset.hint)+'</span>':'')+'</label>'
        +(i?pick(mode,'When to ask it',[['backup','Backup: only if the first AI fails'],['always','Always: in every search']]):'') // i18n: labels
        +input(url,'Server address',preset?.base||'https://')+testButton(url)+testLine(url.key)
        +input(model,'Model',preset?.model)+'<p class="hint">'+esc(tl('Add others after a comma, to be asked when the first is busy or doesn’t answer.'))+'</p>'
        +keyField(part(name,'API_KEY'),'Write-only: it is encrypted and never shown again. Changing the server address removes it, so it is only sent where you saved it. Optional for local services.') // i18n: labels
        +(i&&!['BASE_URL','MODEL','API_KEY','MODE'].some(x=>part(name,x).locked)?'<div><button type="button" class="mini-button danger" data-ai-remove="'+name+'"><span aria-label="'+esc(tl('Warning'))+'">⚠</span> '+esc(tl('Remove this AI'))+'</button></div>':'')+'</div></details>';};
    html+=card('AI ideas','Suggests stops from real places. Any OpenAI-compatible service, including local ones. The first AI needs an address and a model.','AI_DISABLE',s.AI_BASE_URL.set&&s.AI_MODEL.set, // i18n: labels
      '<div class="ai-boxes">'+boxes.map(aiBox).join('')+'</div>'
      +(boxes.length<AI_NAMES.length?'<button type="button" class="dashed-button" id="ai-add">'+esc(tl('＋ Add another AI'))+'</button>':'')
      +'<p class="hint">'+esc(tl('Every AI that is asked gets the request and the trip’s places. One that is always asked finds more places and uses its allowance in every search. A backup is asked only when the first AI doesn’t answer.'))+'</p>');
    html+='<section class="set-card"><div class="card-top"><h3>'+esc(tl('AI log'))+'</h3><button type="button" class="switch" role="switch" data-ai-log aria-checked="'+(s.AI_LOG.value==='true')+'" aria-label="'+esc(tl('AI log'))+'"'+(s.AI_LOG.locked?' disabled':'')+'></button></div>'
      +'<p class="hint">'+esc(tl('Keeps what the AI answered, which of its places were shown, and why the others weren’t. It holds everyone’s requests and trip places, and never the key. Only admins can read it.'))+'</p>'+lock(s.AI_LOG)
      +'<button type="button" id="ai-log-open" class="pill-button">'+esc(tl('View AI log'))+'</button></section>';
  }
  $('admin-nav').innerHTML=ADMIN_SECTIONS.map(([k,l])=>{const on=k==='people'||(k==='signin'?!!(adminState.sso?.enabled||adminState.sso?.access?.enabled):k==='maps'?d.providers.geocoding||d.providers.places||d.providers.routing:k==='ai'?d.providers.itinerary:k==='security'?adminState.security?.provider!=='off':k==='env'?!!adminState.env?.enabled:k==='garage'?!!adminState.garage?.enabled:k==='email'?!!adminState.email?.enabled:!!adminState.tunnel?.enabled);
    // A tunnel switched on but not connected is broken, not on.
    const broken=k==='tunnel'&&on&&(adminState.tunnel.status!=='connected'||!!adminState.tunnel.setupError);
    return '<button type="button" role="tab" aria-selected="'+(adminState.section===k)+'" data-section="'+k+'">'+esc(tl(l))+'<i class="'+(broken?'dot-warn':on?'dot-on':'dot-off')+'" aria-label="'+esc(broken?tl('Not working'):on?tl('On'):tl('Off'))+'"></i></button>';}).join('');
  $('admin-body').innerHTML=html;
  // On a phone the sections are one scrolling row: keep the open one in sight.
  const row=$('admin-nav'),tab=row.querySelector('[aria-selected=true]');if(tab)row.scrollLeft=tab.offsetLeft-row.offsetLeft-16;
  $('admin-nav').querySelectorAll('[data-section]').forEach(b=>b.addEventListener('click',()=>{adminState.section=b.dataset.section;adminState.newCode=null;renderAdmin();}));
  $('admin-body').querySelectorAll('[data-admin]').forEach(i=>i.addEventListener('change',()=>saveAdmin({[i.dataset.admin]:i.value.trim()||null,...(i.dataset.admin==='PROVIDER_USER_AGENT'&&i.value.trim()?mapDefaults():{}),...(i.dataset.admin==='SMTP_USER'&&/^[^\s@,<>"]+@[^\s@,<>"]+$/.test(i.value.trim())&&!s.SMTP_FROM.set?{SMTP_FROM:i.value.trim()}:{})},$('admin-body').querySelector('[data-error="'+i.dataset.admin+'"]'))));
  // The switch saves what is typed in the form too, so nothing is lost when the page is drawn again.
  const saveTunnel=async(extra={})=>{const values={...Object.fromEntries(new FormData($('tunnel-form'))),...extra};for(const key of ['CLOUDFLARE_API_TOKEN','TUNNEL_TOKEN'])if(!values[key])delete values[key];try{adminState.tunnel=await api('/api/admin/tunnel',json('PUT',values));adminState.data=await api('/api/admin/settings');adminState.sso=await api('/api/admin/sso').catch(()=>null);renderAdmin();toast(adminState.tunnel.setupError||'Cloudflare Tunnel settings saved');}catch(err){$('tunnel-error').textContent=err.message;}};
  $('tunnel-form')?.addEventListener('submit',e=>{e.preventDefault();saveTunnel();});
  $('tunnel-switch')?.addEventListener('click',async e=>{const on=e.currentTarget.getAttribute('aria-checked')!=='true';if(!on&&!await askConfirm('Turn the tunnel off?',tl('Trip can no longer be reached through Cloudflare. If you opened it that way, you can only turn the tunnel back on from your own network.'),'Turn off'))return;saveTunnel({TUNNEL_ENABLED:String(on)});});
  // A key typed but not saved yet goes along, so drawing the page again doesn't lose it.
  $('admin-body').querySelectorAll('[data-switch]').forEach(b=>b.addEventListener('click',()=>saveAdmin({[b.dataset.switch]:b.getAttribute('aria-checked')==='true'?'true':null,...Object.fromEntries([...b.closest('.set-card').querySelectorAll('[data-key-input]')].filter(i=>i.value.trim()).map(i=>[i.dataset.keyInput,i.value.trim()]))})));
  $('admin-body').querySelector('[data-ai-log]')?.addEventListener('click',e=>saveAdmin({AI_LOG:e.currentTarget.getAttribute('aria-checked')==='true'?null:'true'}));
  $('ai-log-open')?.addEventListener('click',showAiLog);
  $('admin-body').querySelectorAll('[data-tunnel-clear]').forEach(b=>b.addEventListener('click',async()=>{const key=b.dataset.tunnelClear;try{adminState.tunnel=await api('/api/admin/tunnel',json('PUT',{[key]:null}));adminState.data=await api('/api/admin/settings');renderAdmin();toast(tl('Saved token removed.'));}catch(err){toast(err.message);}}));
  $('tunnel-test')?.addEventListener('click',async()=>{const b=$('tunnel-test');b.disabled=true;try{const result=await api('/api/admin/tunnel/test',{method:'POST'});$('tunnel-error').textContent=result.ok?tl('The token works with this account.'):result.error;}catch(err){$('tunnel-error').textContent=err.message;}finally{b.disabled=false;}});
  // The server turns exporting off as it sends the file.
  $('env-download')?.addEventListener('click',()=>setTimeout(async()=>{try{adminState.env=await api('/api/admin/env');renderAdmin();}catch{}},1500));
  $('env-toggle')?.addEventListener('click',async()=>{try{await api('/api/admin/env/export',json('PUT',{enabled:!adminState.env.enabled}));adminState.env=await api('/api/admin/env');renderAdmin();}catch(err){$('env-error').textContent=err.message;}});
  $('tunnel-refresh')?.addEventListener('click',async()=>{try{adminState.tunnel=await api('/api/admin/tunnel');renderAdmin();}catch(err){toast(err.message);}});
  const serverValues=key=>[...$('admin-body').querySelectorAll('[data-server="'+key+'"]')].map(i=>i.value.trim());
  const saveServers=async(key,list)=>{adminState.serverDrafts[key]=list;const filled=list.filter(Boolean);if(!await saveAdmin({[key]:filled.join(',')||null},$('admin-body').querySelector('[data-error="'+key+'"]')))return;if(!list.some(x=>!x))delete adminState.serverDrafts[key];renderAdmin();};
  $('admin-body').querySelectorAll('[data-server]').forEach(i=>i.addEventListener('change',()=>saveServers(i.dataset.server,serverValues(i.dataset.server))));
  $('admin-body').querySelectorAll('[data-server-remove]').forEach(b=>b.addEventListener('click',()=>{const key=b.dataset.serverRemove,list=serverValues(key);list.splice(Number(b.dataset.index),1);saveServers(key,list);}));
  $('admin-body').querySelectorAll('[data-server-add]').forEach(b=>b.addEventListener('click',()=>{const key=b.dataset.serverAdd;adminState.serverDrafts[key]=[...serverValues(key),''];renderAdmin();[...$('admin-body').querySelectorAll('[data-server="'+key+'"]')].pop()?.focus();}));
  // Another provider's username is no use, except the fixed one some ask for. Settings from the environment are left alone.
  $('mail-preset')?.addEventListener('change',e=>{const x=mailPresets()[e.target.value],values={SMTP_HOST:x.host||null,SMTP_PORT:x.port||null,SMTP_SECURITY:x.security||null,SMTP_USER:x.user||null};saveAdmin(Object.fromEntries(Object.entries(values).filter(([k])=>!s[k].locked)));});
  $('admin-body').querySelectorAll('[data-ai]').forEach(box=>box.addEventListener('toggle',()=>adminState.aiOpen[box.open?'add':'delete'](box.dataset.ai)));
  // The old provider's model is no use to another one.
  $('admin-body').querySelectorAll('[data-ai-provider]').forEach(i=>i.addEventListener('change',()=>{const name=i.dataset.aiProvider,p=aiPresets()[i.value];adminState.aiOther[i.value==='other'?'add':'delete'](name);adminState.aiOpen.add(name);delete adminState.tests[name+'_BASE_URL'];saveAdmin(Object.fromEntries([[name+'_BASE_URL',p.base||null],[name+'_MODEL',p.model||null]].filter(([k])=>!s[k].locked)));}));
  $('ai-add')?.addEventListener('click',()=>{const shown=new Set([...$('admin-body').querySelectorAll('[data-ai]')].map(x=>x.dataset.ai)),name=AI_NAMES.find(x=>!shown.has(x));adminState.aiAdded.add(name);adminState.aiOpen.add(name);renderAdmin();$('admin-body').querySelector('[data-ai-provider="'+name+'"]').focus();});
  $('admin-body').querySelectorAll('[data-ai-remove]').forEach(b=>b.addEventListener('click',async()=>{const name=b.dataset.aiRemove,values=Object.fromEntries(['BASE_URL','MODEL','API_KEY','MODE'].map(x=>name+'_'+x).filter(k=>s[k].set).map(k=>[k,null])),forget=()=>['aiAdded','aiOpen','aiOther'].forEach(x=>adminState[x].delete(name));
    if(!Object.keys(values).length){forget();renderAdmin();return;}
    if(await askConfirm('Remove this AI?',tl('Its address, model and key are deleted. This can\'t be undone.'))&&await saveAdmin(values)){forget();delete adminState.tests[name+'_BASE_URL'];renderAdmin();}}));
  $('admin-body').querySelectorAll('[data-test]').forEach(b=>b.addEventListener('click',async()=>{const key=b.dataset.test;adminState.tests[key]={pending:true};renderAdmin();try{adminState.tests[key]=await api('/api/admin/settings/'+key+'/test',{method:'POST'});}catch(err){adminState.tests[key]={error:err.message};}renderAdmin();}));
  const users=async()=>{({users:adminState.users}=await api('/api/admin/users'));renderAdmin();};
  const personName=id=>adminState.users.find(u=>u.id===id)?.name||'';
  $('person-add')?.addEventListener('submit',async e=>{e.preventDefault();const f=e.target;if(!f.checkValidity()){f.reportValidity();return;}const add=f.querySelector('button');add.disabled=true;try{const r=await api('/api/admin/users',json('POST',Object.fromEntries(new FormData(f))));adminState.newCode={name:r.user.name,code:r.setupCode,email:r.email};await users();}catch(err){$('person-error').textContent=err.message;}finally{add.disabled=false;}});
  $('admin-body').querySelectorAll('[data-person-edit]').forEach(b=>b.addEventListener('click',()=>{const u=adminState.users.find(x=>x.id===b.dataset.personEdit);if(!u)return;
    openEditor(tl('Edit {name}',{name:u.displayName||u.name}),[{name:'displayName',label:'Display name',value:u.displayName||'',full:true},{name:'email',label:'Email',type:'email',value:u.email||'',full:true}],async v=>{await api('/api/admin/users/'+encodeURIComponent(u.id),json('PATCH',{displayName:v.displayName,email:v.email}));if(u.id===me.user?.id)Object.assign(me.user,{displayName:v.displayName||undefined,email:v.email.toLowerCase()||undefined});toast(tl('Saved'));await users();});}));
  $('admin-body').querySelectorAll('[data-role]').forEach(sel=>sel.addEventListener('change',async()=>{try{await api('/api/admin/users/'+encodeURIComponent(sel.dataset.role),json('PATCH',{role:sel.value}));toast('Saved');}catch(err){toast(err.message);}await users();}));
  $('admin-body').querySelectorAll('[data-code]').forEach(b=>b.addEventListener('click',async()=>{const name=personName(b.dataset.code);if(!await askConfirm('Make a new setup code?',tl('{name} is signed out everywhere, their password stops working until they use the new code, and their API keys are removed.',{name}),'Make code'))return;try{const r=await api('/api/admin/users/'+encodeURIComponent(b.dataset.code),json('PATCH',{newSetupCode:true}));adminState.newCode={name,code:r.setupCode,email:r.email};await users();}catch(err){toast(err.message);}}));
  $('admin-body').querySelectorAll('[data-remove]').forEach(b=>b.addEventListener('click',async()=>{const name=personName(b.dataset.remove);if(!await askConfirm('Remove this person?',tl('{name} can no longer sign in. Trips stay. This can\'t be undone.',{name})))return;try{await api('/api/admin/users/'+encodeURIComponent(b.dataset.remove),{method:'DELETE'});adminState.newCode=null;await users();}catch(err){toast(err.message);}}));
  $('security-refresh')?.addEventListener('click',async()=>{try{adminState.security=await api('/api/admin/security/status');renderAdmin();}catch(err){toast(err.message);}});
  $('security-test')?.addEventListener('click',async()=>{const b=$('security-test');b.disabled=true;b.textContent=tl('Testing…');try{adminState.securityTest=await api('/api/admin/security/test',{method:'POST'});adminState.security=await api('/api/admin/security/status');renderAdmin();}catch(err){toast(err.message);}finally{const current=$('security-test');if(current){current.disabled=false;current.textContent=tl('Test connection');}}});
  $('security-ban-form')?.addEventListener('submit',async e=>{e.preventDefault();const form=e.target;if(!form.checkValidity()){form.reportValidity();return;}const values=Object.fromEntries(new FormData(form));try{await api('/api/admin/security/decisions',json('POST',values));adminState.security=await api('/api/admin/security/status');renderAdmin();toast('IP blocked');}catch(err){$('security-error').textContent=err.message;}});
  $('admin-body').querySelectorAll('[data-security-unban]').forEach(b=>b.addEventListener('click',async()=>{if(!await askConfirm('Unblock this IP?',tl('The CrowdSec decision will be removed from this engine.'),tl('Unblock')))return;try{await api('/api/admin/security/decisions/'+encodeURIComponent(b.dataset.securityUnban),{method:'DELETE'});adminState.security=await api('/api/admin/security/status');renderAdmin();toast('IP unblocked');}catch(err){toast(err.message);}}));
  const KEY_REMOVED={TURNSTILE_SECRET_KEY:'Sign-in stops asking for the challenge until you add the secret key again. This can\'t be undone.',AI_API_KEY:'This AI stops answering if it needs a key, until you add one again. This can\'t be undone.',OAUTH_CLIENT_SECRET:'The provider\'s button goes away until you add the secret again. Passwords keep working. This can\'t be undone.',SMTP_PASSWORD:'Trip stops sending email if the mail server needs a password, until you add it again. This can\'t be undone.',GOOGLE_MAPS_API_KEY:'Stops show Wikimedia\'s photos instead of Google\'s until you add a key again. This can\'t be undone.',VICTORIA_ROADS_API_KEY:'Trip stops checking for closed roads until you add a key again. This can\'t be undone.',GARAGE_API_KEY:'Trip stops reading from Garage until you add a key again. This can\'t be undone.'}; // i18n: labels
  $('admin-body').querySelectorAll('[data-key-save]').forEach(b=>b.addEventListener('click',async()=>{const key=b.dataset.keySave,v=$('admin-body').querySelector('[data-key-input="'+key+'"]').value.trim();if(v)saveAdmin({[key]:v},$('admin-body').querySelector('[data-error="'+key+'"]'));}));
  $('admin-body').querySelectorAll('[data-key-remove]').forEach(b=>b.addEventListener('click',async()=>{const key=b.dataset.keyRemove;if(await askConfirm('Remove API key?',tl(KEY_REMOVED[key.replace(/^AI_.*/,'AI_API_KEY')])))saveAdmin({[key]:null});}));
  $('email-test')?.addEventListener('click',async()=>{adminState.tests.email={pending:true};renderAdmin();try{adminState.tests.email=await api('/api/admin/email/test',{method:'POST'});}catch(err){adminState.tests.email={error:err.message};}await loadEmail();});
  $('google-test')?.addEventListener('click',()=>{googlePause={until:0};showGooglePlace($('google-test-card'),{id:'google-test',name:'Sydney Opera House',location:{latitude:-33.8568,longitude:151.2153}});});
  $('garage-test')?.addEventListener('click',async()=>{adminState.tests.garage={pending:true};renderAdmin();try{adminState.tests.garage=await api('/api/admin/garage/test',{method:'POST'});}catch(err){adminState.tests.garage={error:err.message};}await loadGarage();});
}
function closeEditor(){if($('editor').open)$('editor').close();}
const INTERESTS=[['scenic','Scenic views'],['coastal','Coast'],['photography','Photography'],['food','Food'],['history','History'],['nature','Nature'],['architecture','Architecture'],['wildlife','Wildlife']]; // i18n: labels
function openTripSettings(){
  if(!state.trip){showDrawer('Trip settings','<div class="empty-state">'+esc(tl('Create a trip before editing its settings.'))+'</div>');return;}
  const trip=state.trip,p=trip.preferences;
  const top=fields([{name:'name',label:'Trip name',required:true,value:trip.name,full:true},{name:'startDate',label:'Start date',type:'date',value:trip.startDate||''},{name:'endDate',label:'End date',type:'date',value:trip.endDate||''}])+placePickerHtml('start','Starting place',true)+placePickerHtml('end','Destination (optional, leave empty for a loop)',false);
  openEditor('Trip settings',[
    {name:'drivingTargetHours',label:'Daily driving target (hours)',type:'hours',required:true,value:toHours(p.dailyDrivingTargetMinutes)},
    {name:'drivingMaxHours',label:'Daily driving maximum (hours)',type:'hours',required:true,value:toHours(p.dailyDrivingMaxMinutes)},
    {name:'maxLegHours',label:'Max drive in 1 go (hours)',type:'hours',value:p.maxLegMinutes?toHours(p.maxLegMinutes):'',placeholder:tl('No limit')},
    ...(prefs.vehicles.length?[{name:'vehicleId',label:'Vehicle',type:'select',value:tripVehicle()?.id||'',options:[...(tripVehicle()?[]:[{value:'',label:'Not set'}]),...prefs.vehicles.map(x=>({value:x.id,label:x.name}))]}]:[]),
    {name:'roadSurface',label:'Road surface preference',type:'select',value:p.roadSurface,options:[{value:'any',label:'Any road surface'},{value:'sealed_preferred',label:'Prefer sealed roads'},{value:'sealed_only',label:'Sealed roads only'},{value:'unsealed_preferred',label:'Prefer unsealed roads'}]},
    {name:'timeZone',label:'Time zone the trip is in (reads camera clocks)',type:'select',value:p.timeZone||'',options:[{value:'',label:tl('Automatic: {zone}',{zone:state.timeZones[trip.id]||''})},...Intl.supportedValuesOf('timeZone').map(zone=>({value:zone,label:zone}))],full:true},
    {name:'interests',label:'Interests',type:'checks',value:p.interests,options:INTERESTS.map(([value,label])=>({value,label}))},
    {name:'exclusions',label:'Exclude (one per line)',type:'textarea',value:p.exclusions.join('\n'),full:true},
    {name:'requiredStops',label:'Required stops (one per line)',type:'textarea',value:p.requiredStops.join('\n'),full:true},
    {name:'lunchStart',label:'Lunch window starts',type:'time',required:true,value:p.lunchWindow.start},
    {name:'lunchEnd',label:'Lunch window ends',type:'time',required:true,value:p.lunchWindow.end},
    {name:'dinnerStart',label:'Dinner window starts',type:'time',required:true,value:p.dinnerWindow.start},
    {name:'dinnerEnd',label:'Dinner window ends',type:'time',required:true,value:p.dinnerWindow.end}
  ],async v=>{
    const interests=INTERESTS.map(([value])=>value).filter(value=>v['interests-'+value]);
    if(v.startDate!==(trip.startDate||'')||v.endDate!==(trip.endDate||''))checkSpan(v.startDate,v.endDate);
    const startLocation=getStart(),endLocation=getEnd();
    if(!startLocation)throw new Error(tl('Choose the starting place from the search results, or enter its coordinates.'));
    if(endLocation===undefined)throw new Error(tl('Choose the destination from the search results, or clear it.'));
    const splitLines=value=>value.split(/\r?\n/).map(item=>item.trim()).filter(Boolean);
    const body={
      name:v.name,
      startDate:v.startDate||null,
      endDate:v.endDate||null,
      startLocation,
      endLocation:endLocation||null,
      preferences:{
        dailyDrivingTargetMinutes:toMinutes(v.drivingTargetHours),
        dailyDrivingMaxMinutes:toMinutes(v.drivingMaxHours),
        maxLegMinutes:toMinutes(v.maxLegHours)||null,
        roadSurface:v.roadSurface,
        timeZone:v.timeZone||null,
        interests,
        exclusions:splitLines(v.exclusions),
        requiredStops:splitLines(v.requiredStops),
        lunchWindow:{start:v.lunchStart,end:v.lunchEnd},
        dinnerWindow:{start:v.dinnerStart,end:v.dinnerEnd}
      }
    };
    const vehicle=prefs.vehicles.find(x=>x.id===v.vehicleId),raised=strictestSurface(v.roadSurface,vehicle);
    body.preferences.roadSurface=raised;
    const newVehicle=vehicle&&vehicle.id!==tripVehicle()?.id;
    if(newVehicle)await setTripCar(vehicle);
    await api('/api/trips/'+encodeURIComponent(trip.id),json('PATCH',body));
    const span=daySpan(v.startDate,v.endDate),dated=v.startDate!==(trip.startDate||'')||v.endDate!==(trip.endDate||'');
    if(dated&&span>state.days.length)await growDays(span);
    if(!samePlace(startLocation,trip.startLocation)&&state.days.length)refreshLegs(state.days[0].id);
    if(state.days.length&&!samePlace(endLocation||startLocation,trip.endLocation||trip.startLocation))refreshLegs(state.days[state.days.length-1].id);
    if(newVehicle){const key='trip-fuel:'+trip.id;try{localStorage.setItem(key,JSON.stringify({...JSON.parse(localStorage.getItem(key)||'{}'),vehicleId:vehicle.id}));}catch{}}
    await loadTrips();
    toast(raised!==v.roadSurface?tl('{vehicle} needs sealed roads, so this trip keeps to them.',{vehicle:vehicle.name})
      :v.roadSurface==='unsealed_preferred'&&vehicle&&!vehicle.offRoad?tl('Trip settings updated. {vehicle} isn\'t marked off-road capable.',{vehicle:vehicle.name}):tl('Trip settings updated'));
  },top);
  $('editor-fields').insertAdjacentHTML('beforeend','<div class="field full trip-tools"><button type="button" id="import-places" class="secondary-button">'+icon('upload')+' '+esc(tl('Import places'))+'</button><button type="button" id="keep-offline" class="secondary-button">'+icon('offline')+' '+esc(tl('Keep offline'))+'</button><button type="button" id="history-button" class="secondary-button">'+icon('history')+' '+esc(tl('History'))+'</button><button type="button" id="removed-stops" class="secondary-button">'+icon('undo')+' '+esc(tl('Removed stops'))+'</button><button type="button" id="delete-trip" class="secondary-button danger-text">'+icon('delete')+' '+esc(tl('Delete trip'))+'</button></div>');
  $('import-places').addEventListener('click',()=>{closeEditor();openImport();});
  $('keep-offline').addEventListener('click',()=>{closeEditor();openOffline();});
  $('history-button').addEventListener('click',()=>{closeEditor();openHistory().catch(err=>toast(err.message));});
  $('removed-stops').addEventListener('click',()=>{closeEditor();openRemovedStops().catch(err=>toast(err.message));});
  $('delete-trip').addEventListener('click',()=>{closeEditor();deleteTrip();});
  const getStart=bindPlacePicker('start',trip.startLocation),getEnd=bindPlacePicker('end',trip.endLocation||null);
}
async function deleteTrip(){
  const trip=state.trip;if(!trip)return;
  if(!await askConfirm('Delete this trip?',tl('{name} is deleted with its days, stops, photos, tracks, journal and costs, for everyone it is shared with. It can\'t be undone.',{name:trip.name}),'Delete trip'))return;
  try{await api('/api/trips/'+encodeURIComponent(trip.id),{method:'DELETE'});}catch(err){toast(err.message);return;}
  try{storeUnsent(allUnsent().filter(e=>e.trip!==trip.id));for(const k of Object.keys(localStorage))if(k==='trip-fuel:'+trip.id||k===REC_CHOICE+trip.id||k.startsWith(REC_PREFIX+trip.id+':'))localStorage.removeItem(k);if(localStorage.getItem('trip-last')===trip.id)localStorage.removeItem('trip-last');}catch{}
  state.trip=null;await loadTrips();toast(tl('{name} was deleted.',{name:trip.name}));
}
async function duplicateTrip(){if(!state.trip)return;const sourceId=state.trip.id;const result=await api('/api/trips/'+encodeURIComponent(sourceId)+'/duplicate',json('POST',{}));state.trip=result.trip;await loadTrips();toast('Trip duplicated');}
// A place field: search by name with the geocoding service, or type coordinates when it isn't set up or can't find the place.
function placePickerHtml(key,label,required){
  return '<div class="field full place-picker" data-picker="'+key+'"><label for="pp-'+key+'">'+esc(tl(label))+(required?' *':'')+'</label>'
    +'<div class="place-search-row"><input id="pp-'+key+'" type="search" placeholder="'+esc(tl('Town, address or landmark'))+'" autocomplete="off"><button type="button" class="secondary-button" data-pick-search>'+esc(tl('Search'))+'</button></div>'
    +'<div class="place-search-results" data-pick-results></div><p class="pick-chosen"><span data-pick-chosen></span> <button type="button" class="text-button hidden" data-pick-clear>'+esc(tl('Clear'))+'</button></p>'
    +'<details class="pick-manual"><summary>'+esc(tl('Advanced: latitude and longitude'))+'</summary><div class="pick-coords"><input type="number" step="any" min="-90" max="90" data-pick-lat placeholder="'+esc(tl('Latitude'))+'" aria-label="'+esc(tl('Latitude'))+'"><input type="number" step="any" min="-180" max="180" data-pick-lng placeholder="'+esc(tl('Longitude'))+'" aria-label="'+esc(tl('Longitude'))+'"></div></details></div>';
}
/** Wires a picker; returns a function giving the chosen Location, null when empty, or undefined when text was typed but nothing chosen. */
function bindPlacePicker(key,initial=null){
  const root=document.querySelector('[data-picker="'+key+'"]'),query=$('pp-'+key),button=root.querySelector('[data-pick-search]'),results=root.querySelector('[data-pick-results]'),chosen=root.querySelector('[data-pick-chosen]'),clear=root.querySelector('[data-pick-clear]'),lat=root.querySelector('[data-pick-lat]'),lng=root.querySelector('[data-pick-lng]');
  let picked=initial,typed=false;
  // Text typed since the last choice isn't a place yet, so the tick goes until one is chosen.
  const show=()=>{const place=typed&&query.value.trim()?null:picked;chosen.textContent=place?'✓ '+place.label:'';clear.classList.toggle('hidden',!place);};show();
  clear.addEventListener('click',()=>{picked=null;lat.value='';lng.value='';show();});
  query.addEventListener('input',()=>{typed=true;show();});
  const search=async()=>{
    const text=query.value.trim();if(!text)return;
    button.disabled=true;results.innerHTML='<p class="muted">'+esc(tl('Searching…'))+'</p>';
    try{
      const locations=(await api('/api/providers/geocode',json('POST',{query:text,limit:6}))).data||[];
      results.innerHTML=locations.length?locations.map((l,i)=>'<button type="button" class="place-result" data-index="'+i+'"><strong>'+esc(l.label)+'</strong><span>'+Number(l.latitude).toFixed(4)+', '+Number(l.longitude).toFixed(4)+'</span></button>').join(''):'<p class="muted">'+esc(tl('No matching places. Try a nearby town, or enter coordinates.'))+'</p>';
      results.querySelectorAll('[data-index]').forEach(b=>b.addEventListener('click',()=>{picked=locations[Number(b.dataset.index)];typed=false;lat.value='';lng.value='';results.innerHTML='';$('editor-error').textContent='';show();}));
    }catch(err){results.innerHTML='<p class="form-error">'+esc(err.message)+'</p>';root.querySelector('details').open=true;}
    finally{button.disabled=false;}
  };
  button.addEventListener('click',search);
  query.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();search();}});
  for(const input of [lat,lng])input.addEventListener('input',()=>{picked=null;show();});
  return ()=>{
    if(typed&&query.value.trim()&&lat.value===''&&lng.value==='')return undefined;
    if(picked)return {label:picked.label,latitude:picked.latitude,longitude:picked.longitude,...(picked.providerPlaceId?{providerPlaceId:picked.providerPlaceId}:{})};
    if(lat.value!==''&&lng.value!=='')return {label:query.value.trim()||tl('Pinned location'),latitude:Number(lat.value),longitude:Number(lng.value)};
    if(lat.value!==''||lng.value!=='')return undefined;
    return query.value.trim()?undefined:null;
  };
}
/** Adds a new trip's days. to: where a round trip goes before heading back. Over several days the middle night is spent there; on one day it is a stop, visited for this many minutes. */
async function addTripDays(tripId,days,to,minutes){
  const path='/api/trips/'+encodeURIComponent(tripId)+'/days',turn=to&&days>1?Math.ceil(days/2):0;
  for(let n=1;n<=days;n++){
    const {day}=await api(path,json('POST',{dayNumber:n,notes:'',...(n===turn?{endLocation:to}:{}),...(turn&&n===turn+1?{startLocation:to}:{})}));
    if(to&&!turn&&minutes!==undefined)await api(path+'/'+encodeURIComponent(day.id)+'/stops',json('POST',{name:shortPlace(to).slice(0,120)||tl('Pinned location'),category:'attraction',durationMinutes:minutes,location:to}));
  }
}
function openNewTrip(){
  const html=fields([{name:'name',label:'Trip name',required:true,placeholder:'Coastal weekend',full:true},{name:'startDate',label:'Start date (optional)',type:'date'},{name:'endDate',label:'End date (optional)',type:'date'}])+placePickerHtml('start','Starting place',true)+placePickerHtml('end','Destination (optional, leave empty for a loop)',false)
    +'<div class="field full round-trip"><label><input type="checkbox" id="f-returnToStart" aria-describedby="round-trip-hint"> '+esc(tl('Return to starting point'))+'</label><small id="round-trip-hint" class="muted">'+esc(featureOn('ai')?tl('Goes to the destination and back. AI ideas plan a different way home, with stops both ways.'):tl('Goes to the destination and back.'))+'</small></div>';
  openEditor('New trip',[],async v=>{
    const days=checkSpan(v.startDate,v.endDate)||1;
    const startLocation=getStart(),endLocation=getEnd();
    if(!startLocation)throw new Error(tl('Choose the starting place from the search results, or enter its coordinates.'));
    if(endLocation===undefined)throw new Error(tl('Choose the destination from the search results, or clear it.'));
    const back=$('f-returnToStart').checked;
    const {trip}=await api('/api/trips',json('POST',{name:v.name,...(v.startDate?{startDate:v.startDate}:{}),...(v.endDate?{endDate:v.endDate}:{}),startLocation,...(endLocation&&!back?{endLocation}:{}),preferences:newTripPreferences()}));
    // One day for each date, or a single undated one.
    await addTripDays(trip.id,days,back&&!samePlace(startLocation,endLocation)?endLocation:null,defaultVisit());
    state.trip=trip;await loadTrips();toast('Trip created');
  },html);
  const getStart=bindPlacePicker('start',prefs.home||null),getEnd=bindPlacePicker('end');
  if(featureOn('ai'))$('editor-fields').insertAdjacentHTML('beforeend','<div class="field full"><button type="button" id="new-trip-ai" class="secondary-button">'+esc(tl('✦ Plan it with AI instead'))+'</button></div>');
  // What is already filled in goes along to the AI form. A start that is just the saved home isn't a choice, so the request can still name another.
  $('new-trip-ai')?.addEventListener('click',()=>{
    try{
      const startDate=$('f-startDate').value,endDate=$('f-endDate').value,start=getStart(),end=getEnd();
      checkSpan(startDate,endDate);
      if(start===undefined)throw new Error(tl('Choose the starting place from the search results, or enter its coordinates.'));
      if(end===undefined)throw new Error(tl('Choose the destination from the search results, or clear it.'));
      const given={name:$('f-name').value.trim(),startDate,endDate,start:samePlace(start,prefs.home)?null:start,end,back:$('f-returnToStart').checked};
      closeEditor();openAi(given);$('ai-trip-prompt').focus();
    }catch(err){$('editor-error').textContent=err.message;}
  });
  $('f-name').focus();
}
// How many days two dates cover, both included; 0 unless both are set.
const daySpan=(start,end)=>start&&end?Math.round((Date.parse(end)-Date.parse(start))/864e5)+1:0;
function checkSpan(start,end){
  const span=daySpan(start,end);
  if(start&&end&&span<1)throw new Error(tl('End date must not be before start date.'));
  // shortcut: each day is its own request, so a mistyped year must not make hundreds; raise it if the API learns to add days in one go.
  if(span>100)throw new Error(tl('These dates cover {n} days. Trip can make up to 100 at once, so check the dates.',{n:span}));
  return span;
}
const dayLabel=(d,i)=>tl('Day {n}',{n:i+1})+(d.date?' · '+fmtDate(d.date):'');
function dayForNewStop(){return state.filter==='all'?state.days[0]:state.days.find(d=>d.id===state.filter);}
function findStop(id){for(const day of state.days){const entry=(state.stops.get(day.id)||[]).find(x=>x.stop.id===id);if(entry)return {day,entry};}return null;}
function editStop(id){const found=findStop(id);if(found)openStopEditor(found.entry,found.day.id);}
// What the stop keeps from a searched place, and when it was looked up.
function placeDetails(p,metadata){const verifiedAt=p.source?.verifiedAt||metadata?.retrievedAt;return {...(p.address?{address:p.address}:{}),...(p.website?{website:p.website}:{}),...(p.openingHours?.length?{openingHours:p.openingHours}:{}),source:{provider:p.source?.provider||metadata?.provider||'unknown',...(p.source?.providerPlaceId?{providerPlaceId:p.source.providerPlaceId}:{}),...(verifiedAt?{verifiedAt}:{})}};}
// The details with the hours a person typed; without hours, none are left when nothing came from a provider.
function withHours(details,text){
  const {openingHours,...rest}=details||{source:{provider:'manual'}},typed=text&&typedHours(text);
  if(typed===undefined||typed.length>300)throw new Error(tl('Trip can\'t read these opening hours. Write them like this: Mon-Fri 7am-3pm; Sat 8am-2pm; Sun closed'));
  return typed?{...rest,openingHours:[typed]}:rest.source.provider==='manual'?null:rest;
}
const providerNames={overpass:'OpenStreetMap (Overpass)',nominatim:'OpenStreetMap (Nominatim)'};
// When the sun crosses altitude h (degrees) on a date at a place: the standard sunrise equation, good to about a minute.
// Returns [rising, setting] as Dates, or null when the sun stays above or below h all day (polar summer or winter).
function sunCrossing(date,lat,lon,h){
  const r=Math.PI/180,[y,m,d]=date.split('-').map(Number);
  const n=Math.round(Date.UTC(y,m-1,d,12)/864e5+2440587.5-2451545),j=n-lon/360;
  const M=(357.5291+0.98560028*j)%360,C=1.9148*Math.sin(M*r)+0.02*Math.sin(2*M*r)+0.0003*Math.sin(3*M*r);
  const lam=(M+C+180+102.9372)%360,transit=2451545+j+0.0053*Math.sin(M*r)-0.0069*Math.sin(2*lam*r);
  const dec=Math.asin(Math.sin(lam*r)*Math.sin(23.4397*r)),cw=(Math.sin(h*r)-Math.sin(lat*r)*Math.sin(dec))/(Math.cos(lat*r)*Math.cos(dec));
  if(Math.abs(cw)>1)return null;
  const w=Math.acos(cw)/r/360,toDate=jd=>new Date((jd-2440587.5)*864e5);
  return [toDate(transit-w),toDate(transit+w)];
}
// Golden hour here is the sun between the horizon and 6° up. shortcut: times show in the device's time zone, not the stop's.
function sunTimes(date,location){
  const sun=sunCrossing(date,location.latitude,location.longitude,-0.833),gold=sunCrossing(date,location.latitude,location.longitude,6);
  if(!sun)return '';
  const t=x=>x.toLocaleTimeString([],{hour:'numeric',minute:'2-digit'});
  return gold?tl('Sunrise {rise}, golden light until {morning}. Golden hour from {evening}, sunset {set}.',{rise:t(sun[0]),morning:t(gold[0]),evening:t(gold[1]),set:t(sun[1])}):tl('Sunrise {rise}, sunset {set}. The sun stays low all day.',{rise:t(sun[0]),set:t(sun[1])});
}
function stopDetailsHtml(stop,association,day,visitedBefore){
  const d=stop.details||{},src=d.source;
  const checked=src?.verifiedAt?new Date(src.verifiedAt).toLocaleDateString():'';
  const row=(label,value,id)=>'<div class="detail-row"'+(id?' id="'+id+'"':'')+'><dt>'+esc(tl(label))+'</dt><dd>'+value+'</dd></div>';
  const arrive=todayTimes(state.stops.get(day.id)||[],state.legs.get(day.id)||[],dayStartMin(day)).find(x=>x.stopId===stop.id)?.planned??dayStartMin(day);
  const when=tl('Day {n}',{n:day.dayNumber})+(day.date?' · '+new Date(day.date+'T00:00').toLocaleDateString():'')+(day.untimed?'':' · '+tl('arrive {time}',{time:fmtHm(arrive)}));
  const origin={manual:'Added by hand',generated:'Suggested by AI ideas',imported:'Imported'}[stop.origin]||'Added by hand';
  return '<p class="muted">'+esc(iconFor[stop.category]||'•')+' '+esc(tl(categories[stop.category]||stop.category))+' · '+esc(tl('{minutes} min visit',{minutes:stop.durationMinutes}))+'</p><dl class="stop-details">'
    +row('When',esc(when)+lateNote({stop,association},arrive)+closedNote({stop,association},day,arrive))
    +(stop.mustArriveBy?row('Must be there by',esc(fmtHm(hm(stop.mustArriveBy)))):'')
    +(stop.bookingReference?row('Booking reference',esc(stop.bookingReference)):'')
    +(stop.category==='photography'&&day.date&&sunTimes(day.date,stop.location)?row('Light',esc(sunTimes(day.date,stop.location))):'')
    +row('Address',esc(d.address||stop.location.label))
    // A read-only link has none of these, and doesn't say so.
    +(window.tripShared?'':row('Opening hours',d.openingHours?.length?d.openingHours.map(h=>esc(h)).join('<br>'):'<span class="muted">'+esc(tl('Opening hours unknown, check before you go.'))+'</span>'+(viewOnly()?'':' <button type="button" class="text-button" id="details-add-hours">'+esc(tl('Add hours'))+'</button>'),'details-hours'))
    +(d.website?row('Website','<a href="'+esc(d.website)+'" target="_blank" rel="noopener noreferrer">'+esc(d.website.replace(/^https?:\/\//,''))+'</a>'):'')
    +(stop.description?row('About',esc(stop.description)):'')
    +(stop.notes?row('Notes',esc(stop.notes)):'')
    +(window.tripShared&&!tripShared.drive?'':row('Visited',esc(association.visitedAt?tl('Yes, on {date}',{date:new Date(association.visitedAt).toLocaleDateString()}):visitedBefore?tl('Not on this trip yet'):tl('Not yet'))+(visitedBefore?'<br><span class="muted">'+esc(visitedBeforeText(visitedBefore))+'</span>':''))
    +row('Where this came from',esc(tl(origin))+(src&&src.provider!=='manual'?'<br><span class="muted">'+esc(checked?tl('Place details from {provider}, checked {date}.',{provider:providerNames[src.provider]||src.provider,date:checked}):tl('Place details from {provider}.',{provider:providerNames[src.provider]||src.provider}))+'</span>':'')))
    +'</dl><details class="pick-manual"><summary>'+esc(tl('Advanced: latitude and longitude'))+'</summary><p class="muted">'+esc(stop.location.latitude.toFixed(5)+', '+stop.location.longitude.toFixed(5))+'</p></details>';
}
// Google's photos, rating, reviews and hours for a place, in a frame of its own (server/google-maps.ts).
// Google's terms: only which place it is gets saved, its card stays apart from Trip's own details, and its terms and privacy policy are linked.
// small: the short card for a popup on the map. Without an answer from Google, Wikimedia's photos take its place.
function showGooglePlace(box,place,{small=false,again=false}={}){
  const problems={off:'Google Maps is not set up on this server.',spent:'This month\'s free Google requests are used up. Google\'s photos and reviews come back on the 1st.',none:'Google found no place with this name near this stop.',refused:'Google refused the request. An admin can check the key, its restrictions and its daily limit under Admin settings, Maps & places.',unreachable:'Couldn\'t reach Google. Check your connection, or whether something in your browser blocks it.'}; // i18n: labels
  const instead=problem=>{
    // One place Google doesn't have says nothing about the next one. Anything else is left alone for 10 minutes.
    if(problem!=='none')googlePause={until:Date.now()+600000,problem};
    const photos=state.placePhotos.get(photoKey(place)),look=featureOn('photos')&&!photos;
    box.innerHTML=(small?'':'<p class="hint" role="status">'+esc(tl(problems[problem]))+(problem==='none'?' <button type="button" class="text-button">'+esc(tl('Look again'))+'</button>':'')+'</p>')
      +(featureOn('photos')?'<div class="ai-photos'+(look?' loading':'')+'" data-place-photos="'+esc(place.id)+'">'+placePhotosHtml(place)+'</div>':'');
    box.querySelector('[role=status] button')?.addEventListener('click',()=>showGooglePlace(box,place,{again:true}));
    if(look)findPhotos(place);
    showOneHours();
  };
  if(Date.now()<googlePause.until){instead(googlePause.problem);return;}
  box.innerHTML='<div class="google-place'+(small?' small':'')+'"><p class="hint" role="status">'+esc(tl('Asking Google…'))+'</p><iframe title="'+esc(tl('{name} on Google Maps',{name:photoName(place)}))+'"></iframe>'+(small?'':'<button type="button" class="mini-button hidden">'+esc(tl('Not this place?'))+'</button>')+'<p class="hint">'+(small?'':esc(tl('From Google Maps, not saved in Trip.'))+' ')+'<a href="https://maps.google.com/help/terms_maps/" target="_blank" rel="noopener">'+esc(tl('Google\'s terms'))+'</a> · <a href="https://policies.google.com/privacy" target="_blank" rel="noopener">'+esc(tl('Google\'s privacy policy'))+'</a></p></div>';
  const card=box.firstElementChild,frame=card.querySelector('iframe'),others=card.querySelector('button'),status=card.querySelector('[role=status]');
  const stop=()=>{clearTimeout(timer);removeEventListener('message',heard);};
  const heard=event=>{
    if(!frame.isConnected){stop();return;}
    if(event.source!==frame.contentWindow||event.origin!==location.origin)return;
    const {google:said,height}=event.data||{};
    if(Object.hasOwn(problems,said)){stop();instead(said);return;}
    if(said==='shown'){clearTimeout(timer);status.remove();others?.classList.remove('hidden');showOneHours();}
    if(said==='size'&&small&&height>0)frame.style.height=Math.min(height,600)+'px';
  };
  const timer=setTimeout(()=>{stop();if(frame.isConnected)instead('unreachable');},20000);
  addEventListener('message',heard);
  others?.addEventListener('click',()=>{others.classList.add('hidden');frame.contentWindow.postMessage('others',location.origin);});
  const {latitude,longitude}=place.location;
  frame.src='/google#'+encodeURIComponent(JSON.stringify({name:photoName(place).slice(0,200),latitude,longitude,again,compact:small,dark:document.documentElement.dataset.theme==='dark'}));
}
// Room for the short card in a popup, filled in once the popup is on the page.
function googleSmall(place){
  setTimeout(()=>{const box=document.querySelector('.maplibregl-popup [data-google="'+CSS.escape(place.id)+'"]');if(box)showGooglePlace(box,place,{small:true});});
  return '<div class="google-room" data-google="'+esc(place.id)+'"></div>';
}
// Only one set of hours shows. Trip's own row makes way for Google's card, once that is there; its hours still drive the closed warnings.
function showOneHours(){
  const card=[...$('details-google')?.children||[]].find(x=>!x.hidden);
  $('details-hours')?.classList.toggle('hidden',Boolean(card?.querySelector('iframe')&&!card.querySelector('[role=status]')));
}
// Google's card under a stop's details. Cards stay on the page, hidden, while the panel shows other stops, so going back to one asks Google nothing.
function showGoogleDetails(host,place){
  if(window.tripDemo){host.innerHTML='<p class="hint">'+esc(tl('With a Google Maps key, Google\'s photos and reviews show here. The demo can\'t ask Google.'))+'</p>';return;}
  const key=photoKey(place);let card=[...host.children].find(x=>x.dataset.key===key);
  if(card&&!card.querySelector('iframe')&&googleOn()){card.remove();card=null;} // it failed before: try again
  for(const x of host.children)x.hidden=x!==card;
  if(card||!googleSet())return;
  if(host.children.length>=8)host.firstElementChild.remove();
  card=document.createElement('div');card.dataset.key=key;host.append(card);
  showGooglePlace(card,place);
}
function openStopDetails(id){
  const found=findStop(id);if(!found)return;const {day,entry}=found,s=entry.stop,visited=Boolean(entry.association.visitedAt);
  const own=$('details-own'),html=stopDetailsHtml(s,entry.association,day,entry.visitedBefore)+'<div class="stop-actions"><button class="mini-button" id="details-edit">'+esc(tl('Edit'))+'</button><a class="mini-button" href="'+esc(googleMapsStopUrl(s))+'" target="_blank" rel="noopener noreferrer">'+esc(tl('Open in Maps'))+'</a><button class="mini-button" id="details-visited" aria-pressed="'+visited+'">'+esc(tl(visited?'Undo visit':'Mark visited'))+'</button><button class="mini-button danger" id="details-remove" data-stop-id="'+esc(id)+'">'+esc(tl('Remove'))+'</button></div>';
  if(own)showDrawer(s.name,html,'',own);else showDrawer(s.name,'<div id="details-own">'+html+'</div><div id="details-google"></div>');
  if(own?.dataset.stop!==id)$('drawer-content').scrollTop=0;
  $('details-own').dataset.stop=id;showGoogleDetails($('details-google'),stopPlace(s));showOneHours();
  $('details-add-hours')?.addEventListener('click',()=>{editStop(id);$('f-openingHours').focus();});
  $('details-edit').addEventListener('click',()=>editStop(id));
  $('details-visited').addEventListener('click',()=>toggleStopVisited(day.id,id).then(()=>openStopDetails(id)).catch(err=>toast(err.message)));
  $('details-remove').addEventListener('click',()=>removeStop(day.id,id).catch(err=>toast(err.message)));
}
const defaultVisit=category=>Number(category==='lunch'?60:category==='dinner'?90:category==='photography'?prefs.photoMinutes:prefs.visitMinutes);
// Adds stops in order into a drive of the day, or after its last stop. The caller works the route out again.
async function insertStops(dayId,leg,bodies,onAdded=()=>{}){
  const path='/api/trips/'+encodeURIComponent(state.trip.id)+'/days/'+encodeURIComponent(dayId)+'/stops',ids=(state.stops.get(dayId)||[]).map(x=>x.stop.id),at=leg?.toStopId?ids.indexOf(leg.toStopId):-1,added=[];
  try{for(const [i,body] of bodies.entries()){const entry=await api(path,json('POST',body));added.push(entry.stop.id);onAdded(i,entry);}}
  finally{if(at>=0&&added.length)await api(path,json('PATCH',{orderedStopIds:ids.toSpliced(at,0,...added)}));}
  return added;
}
// leg: the drive a new stop goes into; without one it goes last on its day. meal: 'lunch' or 'dinner', when that is what the stop is for: the form then looks for places to eat.
// near: where to look, instead of the middle of the map.
function openStopEditor(existing,dayId,coords,leg,meal,near){
  const day=state.days.find(d=>d.id===dayId)||dayForNewStop();
  if(!day){toast('Add a trip day first');return;}
  const s=existing?.stop;
  // selectedPlace: a provider place (keeps its place record); providerPlaceId: from a place or an address. Moving the pin drops both.
  let selectedPlace=null,clearPlaceReference=false,providerPlaceId=s?.location.providerPlaceId,details=s?.details||null,filledHours=(s?.details?.openingHours||[]).join('; ');
  // The hours follow the place that is picked, unless other ones were typed.
  const fillHours=()=>{const input=$('f-openingHours'),hours=(details?.openingHours||[]).join('; ');if(hours||input.value===filledHours)input.value=hours;filledHours=hours;};
  const where=s?'📍 '+s.location.label:coords?'📍 '+tl('The point you clicked on the map'):'';
  const html='<div class="place-search"><label for="place-search-query">'+esc(tl('Find a place or an address'))+'</label><div class="place-search-row"><input id="place-search-query" type="search" placeholder="'+esc(meal?tl('Café, restaurant, pub or town'):tl('Shop, café, lookout, street or town'))+'" autocomplete="off"><button id="place-search-button" type="button" class="secondary-button">'+esc(tl('Search'))+'</button></div>'+(s?'':'<button type="button" id="pick-on-map" class="text-button">'+esc(tl('Pick the place on the map instead'))+'</button>')+'<div id="place-search-results" class="place-search-results"></div>'+(s?'':'<div id="saved-places"></div>')+'<p id="stop-where" class="pick-chosen">'+esc(where)+'</p></div>'
    +fields([
      {name:'name',label:'Stop name',required:true,value:s?.name||''},
      {name:'dayId',label:'Day',type:'select',value:day.id,options:state.days.map((d,i)=>({value:d.id,label:dayLabel(d,i)}))},
      {name:'category',label:'Category',type:'select',value:s?.category||meal||'attraction',options:Object.entries(categories).map(([value,label])=>({value,label}))},
      {name:'visitHours',label:'Visit duration (hours)',type:'hours',required:true,value:toHours(s?.durationMinutes??defaultVisit(meal))},
      {name:'mustArriveBy',label:'Must be there by (optional)',type:'time',value:s?.mustArriveBy||''},
      {name:'bookingReference',label:'Booking reference (optional)',value:s?.bookingReference||''},
      {name:'label',label:'Address',value:s?.location.label||'',placeholder:tl('Street address or a short description')},
      {name:'openingHours',label:'Opening hours (optional)',full:true,value:filledHours,placeholder:tl('Such as Mon-Fri 7am-3pm; Sat 8am-2pm; Sun closed')},
      {name:'notes',label:'Notes',type:'textarea',full:true,value:s?.notes||''}])
    +'<details class="pick-manual field full"><summary>'+esc(tl('Advanced: latitude and longitude'))+'</summary><div class="pick-coords"><input id="f-latitude" name="latitude" type="number" step="any" min="-90" max="90" value="'+esc(s?.location.latitude??coords?.lat??'')+'" placeholder="'+esc(tl('Latitude'))+'" aria-label="'+esc(tl('Latitude'))+'"><input id="f-longitude" name="longitude" type="number" step="any" min="-180" max="180" value="'+esc(s?.location.longitude??coords?.lng??'')+'" placeholder="'+esc(tl('Longitude'))+'" aria-label="'+esc(tl('Longitude'))+'"></div></details>';
  openEditor(s?'Edit stop':'Add stop',[],async v=>{
    if(v.latitude===''||v.longitude==='')throw new Error(tl('Search for a place or an address, or pick it on the map, to place this stop.'));
    const kept=v.openingHours.trim()===filledHours.trim()?details:withHours(details,v.openingHours.trim());
    const body={
      ...(selectedPlace?{placeId:selectedPlace.id}:!clearPlaceReference&&s?.placeId?{placeId:s.placeId}:{}),
      name:v.name,
      category:v.category,
      durationMinutes:toMinutes(v.visitHours),
      location:{label:v.label.trim()||v.name,latitude:Number(v.latitude),longitude:Number(v.longitude),...(providerPlaceId?{providerPlaceId}:{})},
      ...(selectedPlace?.description?{description:selectedPlace.description}:!clearPlaceReference&&s?.description?{description:s.description}:{}),
      notes:v.notes||'',
      ...Object.fromEntries(['mustArriveBy','bookingReference'].filter(k=>v[k].trim()||s?.[k]).map(k=>[k,v[k].trim()||null])),
      ...(kept?{details:kept}:s?.details?{details:null}:{})
    };
    await stopMoves;
    const moved=s&&v.dayId!==day.id,rerouted=!s||moved||!samePlace(s.location,body.location);let entry;
    if(s)entry=await api('/api/trips/'+encodeURIComponent(state.trip.id)+'/days/'+encodeURIComponent(day.id)+'/stops/'+encodeURIComponent(s.id),json('PATCH',{...body,...(moved?{dayId:v.dayId}:{})}));
    else await insertStops(v.dayId,leg,[body],(_,added)=>{entry=added;});
    if(moved)state.stops.set(day.id,(state.stops.get(day.id)||[]).filter(x=>x.stop.id!==s.id));
    const list=[...(state.stops.get(v.dayId)||[])],at=list.findIndex(x=>x.stop.id===(s?s.id:leg?.toStopId));
    list.splice(at<0?list.length:at,s&&at>=0?1:0,entry);state.stops.set(v.dayId,list);
    if(state.filter!=='all'&&state.filter!==v.dayId)state.filter='all';
    if(moved)refreshLegs(day.id);
    if(rerouted){refreshLegs(v.dayId);fitRoute();}else render();
    if(!s&&savedPlaces().some(x=>x.id===body.placeId))await forgetPlace(body.placeId);
    toast(moved?tl('Stop moved to day {n}',{n:state.days.findIndex(d=>d.id===v.dayId)+1}):s?'Stop updated':'Stop added');
  },html);
  if(!s&&featureOn('ai')){
    $('editor-submit').parentElement.insertAdjacentHTML('afterbegin','<button type="button" id="stop-with-ai" class="secondary-button">'+esc(tl('✦ Find with AI'))+'</button>');
    const button=$('stop-with-ai'),kind=meal?'':$('f-category').value;
    button.addEventListener('click',()=>{
      const legs=state.legs.get($('f-dayId').value)||[],drive=legs.includes(leg)?leg:legs.at(-1);
      if(!drive){$('editor-error').textContent=tl('This day has no drive to look along yet. Add its first stop yourself.');return;}
      // What is filled in already says what to look for.
      const wanted=[$('place-search-query').value.trim()||$('f-name').value.trim(),$('f-category').value===kind?'':categories[$('f-category').value]].filter(Boolean).join(', ').slice(0,500);
      pickAiStops($('f-dayId').value,drive,wanted);
    });
  }
  const results=$('place-search-results');
  // The visit follows the category's default until a length is typed.
  let suggested=toHours(defaultVisit(meal));
  const suggestVisit=()=>{const input=$('f-visitHours');if(s||input.value!==String(suggested))return;suggested=toHours(defaultVisit($('f-category').value));input.value=suggested;};
  $('f-category').addEventListener('change',()=>{suggestVisit();if(meal)showSaved();});
  if(!s&&!coords)$('place-search-query').focus();
  $('pick-on-map')?.addEventListener('click',()=>{closeEditor();state.addPin={dayId:$('f-dayId').value,leg,meal};showMap();toast('Click the map to place the stop');});
  const moved=()=>{selectedPlace=null;clearPlaceReference=true;providerPlaceId=undefined;details=null;fillHours();$('stop-where').textContent='📍 '+tl('Coordinates entered by hand');};
  for(const id of ['f-latitude','f-longitude'])$(id).addEventListener('input',moved);
  let searches=0; // an answer that comes after a newer search, or after a place is chosen, is not shown
  const choose=(location,label)=>{searches++;$('place-search-button').disabled=false;fillHours();$('f-latitude').value=location.latitude;$('f-longitude').value=location.longitude;$('f-label').value=label;providerPlaceId=location.providerPlaceId;$('stop-where').textContent='📍 '+label;results.innerHTML='';$('editor-error').textContent='';};
  // Only while the stop is still for a meal: another category picked in the form looks for anything again.
  const food=()=>Boolean(meal)&&FOOD_STOPS.has($('f-category').value);
  // Places saved for another trip, nearest to the map's centre first.
  const mapCentre=()=>{if(near)return near;const c=state.map?.gl.getCenter();return c?{latitude:c.lat,longitude:c.lng}:{latitude:state.trip.startLocation.latitude,longitude:state.trip.startLocation.longitude};};
  const showSaved=(open=false)=>{
    const list=nearestFirst(savedPlaces().filter(p=>!food()||FOOD_STOPS.has(p.category)),mapCentre(),MAX_SAVED_PLACES),box=$('saved-places');
    box.innerHTML=list.length?'<details'+(open?' open':'')+'><summary>'+esc(tl('Saved for another trip ({n})',{n:list.length}))+'</summary><div class="place-search-results">'+list.map((p,i)=>'<div class="saved-place"><button type="button" class="place-result" data-saved="'+i+'"><strong>'+esc(p.name)+'</strong><span>'+esc(tl(categories[p.category]||p.category))+'</span><small>'+esc([tl('{distance} away',{distance:fmtDist(p.metres,0)}),p.details?.address||p.location.label].join(' · '))+'</small></button><button type="button" class="icon-button" data-saved-remove="'+i+'" aria-label="'+esc(tl('Remove {place} from your saved places',{place:p.name}))+'">×</button></div>').join('')+'</div></details>':'';
    box.querySelectorAll('[data-saved]').forEach(b=>b.addEventListener('click',()=>{
      const p=list[Number(b.dataset.saved)];
      selectedPlace=p;details=p.details||null;clearPlaceReference=false;$('f-name').value=p.name;$('f-category').value=p.category;$('f-visitHours').value=toHours(p.durationMinutes);
      choose(p.location,p.details?.address||p.location.label);box.firstChild.open=false;
    }));
    box.querySelectorAll('[data-saved-remove]').forEach(b=>b.addEventListener('click',async()=>{
      const p=list[Number(b.dataset.savedRemove)];
      if(!await askConfirm('Remove saved place?',tl('{place} is removed from the places you saved for another trip. This can’t be undone.',{place:p.name})))return;
      await forgetPlace(p.id);if(box.isConnected){showSaved(true);$('place-search-query').focus();}
    }));
  };
  if(!s)showSaved();
  // Places (Overpass) near the map's centre and addresses (Nominatim) together; either service may be off.
  const search=async()=>{
    const query=$('place-search-query').value.trim(),eat=food(),mine=++searches;if(!query&&!eat)return;
    const button=$('place-search-button');button.disabled=true;results.innerHTML='<p class="muted">'+esc(tl('Searching…'))+'</p>';
    const find=(radiusMetres,more)=>api('/api/providers/places',json('POST',{query,near:mapCentre(),radiusMetres,...more}));
    // With nothing typed, what there is to eat close by, and further out only where that is little: one wide look in a city would list places at random.
    const eateries=async()=>{const what={categories:['cafe',meal],limit:50};if(query)return find(20000,what);const close=await find(5000,{...what,foodTowns:true});return close.data.length<5?find(20000,{...what,foodTowns:true}):close;};
    const [places,addresses]=await Promise.allSettled([
      eat?eateries():find(20000,{interests:state.trip.preferences.interests,limit:10}),
      query?api('/api/providers/geocode',json('POST',{query,limit:5})):{data:[]}]);
    if(mine!==searches)return;
    button.disabled=false;
    let placeList=places.status==='fulfilled'?places.value.data||[]:[];
    // Towns with a choice of places to eat first, as AI ideas plans meals.
    if(eat)placeList=[...nearestFirst(placeList.filter(p=>p.eateries),mapCentre(),3),...nearestFirst(placeList.filter(p=>!p.eateries),mapCentre(),10)].map(p=>p.category==='cafe'?p:{...p,category:meal});
    const addressList=addresses.status==='fulfilled'?addresses.value.data||[]:[];
    if(places.status==='rejected'&&addresses.status==='rejected'){results.innerHTML='<p class="form-error" role="alert">'+esc(addresses.reason.message)+'</p>';return;}
    results.innerHTML=(eat&&placeList.length?'<p class="muted">'+esc(meal==='lunch'?tl('Places to eat near where you’ll be at lunchtime'):tl('Places to eat near where you’ll be at dinnertime'))+'</p>':'')
      +placeList.map((p,i)=>'<button type="button" class="place-result" data-place="'+i+'"><strong>'+esc(p.eateries?mealName(p):p.name)+'</strong><span>'+esc(p.eateries?tl('{n} places to eat',{n:p.eateries}):tl(categories[p.category]||p.category))+'</span><small>'+esc([eat?tl('{distance} away',{distance:fmtDist(p.metres)}):'',p.eateries?'':p.address||(eat?'':p.location.label)].filter(Boolean).join(' · '))+'</small></button>').join('')
      +addressList.map((a,i)=>'<button type="button" class="place-result" data-address="'+i+'"><strong>'+esc(a.label)+'</strong><span>'+esc(tl('Address'))+'</span></button>').join('')
      ||(places.status==='rejected'?'':'<p class="muted">'+esc(query?tl('Nothing found. Try another name, or pick the place on the map.'):tl('No places to eat found nearby. Search for a town, or pick the place on the map.'))+'</p>');
    // One of the two failed just now: say what is missing from the list.
    if(places.status==='rejected'&&!featureOff(places.reason))results.insertAdjacentHTML('beforeend','<p class="muted" role="status">'+esc(query?tl('Shops, cafés and sights couldn’t be searched just now, so only addresses are listed.'):tl('Places to eat couldn’t be looked up just now. Search for a town or an address instead.'))+'</p>');
    if(addresses.status==='rejected'&&!featureOff(addresses.reason))results.insertAdjacentHTML('beforeend','<p class="muted" role="status">'+esc(tl('Addresses couldn’t be searched just now, so only places are listed.'))+'</p>');
    results.querySelectorAll('[data-place]').forEach(b=>b.addEventListener('click',()=>{const p=placeList[Number(b.dataset.place)];selectedPlace=p;details=placeDetails(p,places.value.metadata);clearPlaceReference=false;$('f-name').value=p.eateries?mealName(p):p.name;$('f-category').value=eat?meal:p.category;suggestVisit();choose(p.location,p.address||p.location.label);}));
    results.querySelectorAll('[data-address]').forEach(b=>b.addEventListener('click',()=>{const a=addressList[Number(b.dataset.address)];selectedPlace=null;details={address:a.label,...(a.openingHours?{openingHours:a.openingHours}:{}),source:{provider:addresses.value.metadata?.provider||'nominatim',...(a.providerPlaceId?{providerPlaceId:a.providerPlaceId}:{}),...(addresses.value.metadata?.retrievedAt?{verifiedAt:addresses.value.metadata.retrievedAt}:{})}};clearPlaceReference=true;if(!$('f-name').value.trim())$('f-name').value=a.label.split(',')[0];choose(a,a.label);}));
  };
  $('place-search-button').addEventListener('click',search);
  $('place-search-query').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();search();}});
  if(meal&&!coords)search();
}
document.addEventListener('click',e=>{const b=e.target.closest?.('[data-popup-edit],[data-popup-remove]');if(!b)return;if(b.dataset.popupEdit)editStop(b.dataset.popupEdit);else removeStop(b.dataset.dayId,b.dataset.popupRemove).catch(err=>toast(err.message));});
async function removeStop(dayId,id){
  if(!(await askConfirm('Remove stop?',tl('This removes the stop from this day. You can put it back from Removed stops in Trip settings.'))))return;
  const path='/api/trips/'+encodeURIComponent(state.trip.id)+'/days/'+encodeURIComponent(dayId)+'/stops/'+encodeURIComponent(id);
  if($('details-remove')?.dataset.stopId===id)$('drawer').classList.add('hidden');
  return changeStops(()=>{state.stops.set(dayId,(state.stops.get(dayId)||[]).filter(x=>x.stop.id!==id));},[dayId],async()=>{await api(path,{method:'DELETE'});toast('Stop removed');});
}
// Shows a change to the stops at once, works out the drives of its days again, and saves it after the changes before it.
// When one can't be saved, the plan goes back to what the server has, once the changes after it have been tried.
let stopMoves=Promise.resolve(),unsaved=0,lastSaved=null,saveError=null;
function changeStops(change,dayIds,save){
  const tripId=state.trip.id;
  if(!unsaved++)lastSaved={tripId,stops:new Map(state.stops),legs:new Map(state.legs)};
  change();dayIds.forEach(refreshLegs);
  return stopMoves=stopMoves.then(save).catch(err=>{saveError=err;}).then(async()=>{
    if(--unsaved||!saveError)return;
    const {message}=saveError,{stops,legs}=lastSaved;saveError=null;
    if(state.trip?.id===tripId)await selectTrip(tripId).catch(()=>{if(state.trip?.id===tripId&&lastSaved.tripId===tripId){Object.assign(state,{stops,legs});render();}});
    toast(message);
  });
}
// Puts a stop before another one on a day, or last without one.
function placeStop(dayId,id,toDayId,beforeId){
  const trip=state.trip,from=state.stops.get(dayId)||[],entry=from.find(x=>x.stop.id===id),moved=toDayId!==dayId;if(!entry)return;
  if(moved&&state.stops.get(toDayId)?.some(x=>x.stop.id===id)){toast('This stop is already on that day');return;}
  const to=(moved?state.stops.get(toDayId)||[]:from).filter(x=>x!==entry),at=to.findIndex(x=>x.stop.id===beforeId);
  to.splice(at<0?to.length:at,0,entry);
  if(!moved&&to.every((x,i)=>x===from[i]))return;
  const days='/api/trips/'+encodeURIComponent(trip.id)+'/days/',orderedStopIds=to.map(x=>x.stop.id);
  return changeStops(()=>{
    if(moved)state.stops.set(dayId,from.filter(x=>x!==entry));
    state.stops.set(toDayId,to);
  },moved?[dayId,toDayId]:[toDayId],async()=>{
    if(moved)await api(days+encodeURIComponent(dayId)+'/stops/'+encodeURIComponent(id),json('PATCH',{dayId:toDayId}));
    if(!moved||at>=0)await api(days+encodeURIComponent(toDayId)+'/stops',json('PATCH',{orderedStopIds}));
    if(moved&&state.trip?.id===trip.id)toast(tl('Stop moved to day {n}',{n:state.days.findIndex(d=>d.id===toDayId)+1}));
  });
}
function moveStop(dayId,id,direction){const ids=(state.stops.get(dayId)||[]).map(x=>x.stop.id),next=ids.indexOf(id)+direction;if(next<0||next>=ids.length)return;return placeStop(dayId,id,dayId,ids[direction<0?next:next+1]);}
// How far a visit is from fitting a day's opening hours, in minutes: with half an hour on top when it's closed on arrival, and at most 300, as on a day it's closed. 0 when they aren't known.
function closedMinutes(open,arrive,leave){
  return open?Math.min(300,...open.map(([from,to])=>arrive<from?30+from-arrive:arrive<to?Math.max(0,leave-to):30+leave-to)):0;
}
// How a plan for one or more days works out. Each day has fixed stops first (head) and last (tail), with its list of free ones between them.
// A day starts at the point `start`, or where the day before ended, and finishes at `end` if it has one. drive[i][j]: minutes between points.
// Each minute a meal is reached outside its time, a visit is outside opening hours, a drive is over the most in 1 go, or a day goes over its limits, weighs as much as five of driving, so lunch stays lunch without sending anyone across the map.
function routeOf(days,lists,drive,each){
  let from=0,driving=0,cost=0;
  const long=days.map((day,d)=>{
    if(day.start!=null)from=day.start;
    // A day with a time to arrive at sets off as early as this order needs.
    let start=day.startMin;
    if(day.arriveMin!=null){
      let at=from,past=0,reached=0;
      for(const list of [day.head,lists[d],day.tail])for(const s of list){reached=past+drive[at][s.at];past=reached+s.visit;at=s.at;}
      if(day.endsThere)reached=past+drive[at][day.end];
      start=Math.max(0,day.arriveMin-reached);
    }
    let clock=start,drove=0,off=0;
    const go=(at,visit,stop)=>{
      const minutes=drive[from][at];each?.(d,{stop,from,at,visit,leave:clock,arrive:clock+minutes});
      drove+=minutes;clock+=minutes;off+=Math.max(0,minutes-day.maxLeg);
      if(stop?.window)off+=Math.max(0,stop.window[0]-clock,clock-stop.window[1]);
      if(stop?.open)off+=closedMinutes(stop.open[d],clock,clock+(stop.night?0:visit)); // a place to stay only has to be open when you get there
      // A fixed time comes before all of that. Being hours early only breaks ties: it weighs less than driving, or the day would drive around to fill them.
      if(stop?.by!=null)off+=Math.max(0,10*(clock-stop.by),.1*(stop.by-60-clock));
      clock+=visit;from=at;
    };
    for(const list of [day.head,lists[d],day.tail])for(const s of list)go(s.at,s.visit,s);
    if(day.end!=null)go(day.end,0);
    driving+=drove;
    cost+=5*(off+Math.max(0,drove-day.maxDrive)+Math.max(0,clock-day.finish)+Math.max(0,clock-start-day.maxLong));
    if(day.keep&&!day.head.length&&!lists[d].length&&!day.tail.length)cost+=1000; // a day with stops isn't emptied
    return clock-start;
  });
  // Of two plans with much the same driving, the one with the more even days.
  const open=long.filter((_,d)=>!days[d].closed),mean=open.reduce((n,x)=>n+x,0)/open.length;
  return {lists,driving,cost:driving+cost+.1*open.reduce((n,x)=>n+Math.abs(x-mean),0),long};
}
// The plan with the least driving found from a starting one. Over and over, a few stops near each other are taken out and put back
// where each costs the least, and the result is kept if it is no worse. loose: stops that still need a place. A stop with a day stays on it.
function bestPlan(days,drive,lists,loose=[],rounds=150){
  const until=performance.now()+10*rounds; // a slow phone gets a good order rather than a long wait
  let seed=1;const random=()=>(seed=seed*16807%2147483647)/2147483647;
  const insert=(plan,s)=>{
    let best;
    days.forEach((day,d)=>{
      if(day.closed||(s.day??d)!==d)return;
      for(let k=0;k<=plan.lists[d].length;k++){const r=routeOf(days,plan.lists.with(d,plan.lists[d].toSpliced(k,0,s)),drive);if(!best||r.cost<best.cost)best=r;}
    });
    return best;
  };
  let best=loose.reduce(insert,routeOf(days,lists,drive));
  const all=best.lists.flat();
  for(let i=Math.min(4000,rounds*all.length);i>0&&performance.now()<until;i--){
    const first=all[Math.floor(random()*all.length)],near=new Map(all.map(s=>[s,s===first?-1:drive[first.at][s.at]*(.5+random())]));
    const out=[...all].sort((a,b)=>near.get(a)-near.get(b)).slice(0,1+Math.floor(random()*Math.min(8,all.length))),order=new Map(out.map(s=>[s,random()]));
    const next=out.sort((a,b)=>order.get(a)-order.get(b)).reduce(insert,{lists:best.lists.map(list=>list.filter(s=>!order.has(s)))});
    if(next.cost<=best.cost)best=next;
  }
  return best;
}
// Where a plan is on one of its days at a time, as the crow flies between its points.
function placeAt(days,lists,points,drive,on,when){
  let place;
  routeOf(days,lists,drive,(d,{from,at,visit,leave,arrive})=>{
    if(d!==on||place?.found)return;
    const a=points[from],b=points[at],share=arrive>leave?Math.min(1,Math.max(0,(when-leave)/(arrive-leave))):1;
    place={found:arrive+visit>=when,latitude:a.latitude+(b.latitude-a.latitude)*share,longitude:a.longitude+(b.longitude-a.longitude)*share};
  });
  return {latitude:place.latitude,longitude:place.longitude};
}
const ORDER_POINTS=50; // places the server compares at once
// What a stop at this place is called: a town is where the meal is, not the stop itself.
const mealName=place=>place.eateries?place.category==='dinner'?tl('Dinner in {town}',{town:place.location.label}):tl('Lunch in {town}',{town:place.location.label}):place.name;
const MEAL_DETOUR=10; // minutes of driving a meal has to cost before Trip asks about it
// Visited stops are behind you and a place to stay is where a day starts or ends, so neither moves, nor does anything before them.
function splitStops(entries){
  const night=entries.at(-1)?.stop.category==='accommodation',last=entries.length-(night?1:0);
  const from=1+entries.findLastIndex((e,i)=>e.association.visitedAt||(i<last&&e.stop.category==='accommodation'));
  return {head:entries.slice(0,from),free:entries.slice(from,Math.max(from,last)),tail:entries.slice(Math.max(from,last))};
}
const canReorder=days=>!state.lifecycle?.outcome&&days.reduce((n,day)=>n+splitStops(state.stops.get(day.id)||[]).free.length,0)>1;
// Where a day sets off from, and where the driving goes after its last stop: its end, else on to the next day's first stop.
function dayRouteEnds(idx){
  const {trip,days,stops}=state;
  let from=days[idx].startLocation,to=days[idx].endLocation;
  for(let i=idx-1;i>=0&&!from;i--)from=days[i].endLocation||stops.get(days[i].id)?.at(-1)?.stop.location;
  for(let i=idx+1;i<days.length&&!to;i++){if(days[i].startLocation)return {from:from||trip.startLocation};to=stops.get(days[i].id)?.[0]?.stop.location||days[i].endLocation;}
  return {from:from||trip.startLocation,to:to||trip.endLocation||trip.startLocation};
}
// Works out the best order for a day, or without one for the whole trip, and shows it. Nothing changes until it is accepted,
// and a meal only moves to a place that was picked here. Across the trip, stops can change day, but each meal keeps its own.
async function openBestOrder(dayId){
  await stopMoves;
  const trip=state.trip,whole=!dayId,chosenDays=state.days.filter(d=>whole||d.id===dayId);
  if(!trip||!canReorder(chosenDays))return;
  const windows=new Map(mealWindows(trip.preferences).map(([meal,...times])=>[meal,times])),points=[],entries=[],maxLeg=trip.preferences.maxLegMinutes||Infinity;
  const openOn=hours=>hours?.length?chosenDays.map(day=>openTimes(hours,day.date)):undefined; // worked out once, as thousands of orders are tried
  const pointOf=location=>{const at=points.findIndex(p=>samePlace(p,location));return at<0?points.push(location)-1:at;};
  const lastVisited=state.days.findLastIndex(d=>(state.stops.get(d.id)||[]).some(e=>e.association.visitedAt)),underWay=state.lifecycle?.phase==='underway';
  const lists=[],days=chosenDays.map((day,d)=>{
    const idx=state.days.indexOf(day),last=idx===state.days.length-1,list=state.stops.get(day.id)||[];
    // Days behind you stay as they were.
    const closed=whole&&(idx<lastVisited||(underWay&&day.date<localToday())),parts=closed?{head:list,free:[],tail:[]}:splitStops(list);
    const {from,to}=whole?{from:day.startLocation||(idx?null:trip.startLocation),to:day.endLocation||(last?trip.endLocation||trip.startLocation:null)}:dayRouteEnds(idx);
    const start=from?pointOf(from):null;
    const stopsOf=part=>part.map(({stop,association})=>{
      entries.push({stop,association,d});
      // A booking is for that day and that place, and a booked meal is eaten when it is booked for.
      const by=hm(stop.mustArriveBy),booked=by!==null||Boolean(stop.bookingReference),meal=windows.get(stop.category),window=meal&&by!==null?[by-60,by]:meal;
      return {id:stop.id,at:pointOf(stop.location),visit:stop.durationMinutes,window,by,booked,open:openOn(stop.details?.openingHours),night:stop.category==='accommodation',...(window||booked?{day:d}:{})};
    });
    const head=stopsOf(parts.head);lists.push(stopsOf(parts.free));const tail=stopsOf(parts.tail);
    return {id:day.id,n:idx+1,start,end:to?pointOf(to):null,startMin:dayStartMin(day),arriveMin:hm(day.arriveTime),endsThere:Boolean(day.endLocation||last),head,tail,closed,keep:list.length>0,maxLeg,maxDrive:whole?trip.preferences.dailyDrivingMaxMinutes:Infinity,finish:whole?windows.get('dinner')[1]:Infinity,maxLong:Infinity};
  });
  if(points.length>ORDER_POINTS)throw new Error(tl('This works for up to {n} places at a time.',{n:ORDER_POINTS}));
  let drive,rough;
  const measure=async()=>{
    const r=await api('/api/providers/route-matrix',json('POST',{points:points.map(({latitude,longitude})=>({latitude,longitude})),options:{avoidTolls:Boolean(prefs.avoidTolls),roadSurface:trip.preferences.roadSurface}}));
    drive=r.data.map(row=>row.map(seconds=>seconds/60));rough=r.metadata.provider==='straight-line';
  };
  await measure();
  // No day gets longer than the longest one is now, or everything would end up on one day.
  if(whole){const longest=Math.max(...routeOf(days,lists,drive).long);for(const day of days)day.maxLong=longest;}
  // swaps: the place picked for a meal, by its stop; found: the places offered for it, with their point.
  const now=routeOf(days,lists,drive),kept=bestPlan(days,drive,lists),swaps=new Map(),found=new Map();
  const swapped=changes=>kept.lists.map(list=>list.map(s=>changes.has(s.id)?{...s,at:changes.get(s.id).at,open:changes.get(s.id).open}:s));
  const without=(changes,id)=>bestPlan(days,drive,swapped(changes).map(list=>list.filter(s=>s.id!==id)),[],15);
  const solve=()=>swaps.size?bestPlan(days,drive,swapped(swaps),[],50):kept;
  const detours=lists.flat().filter(s=>s.window&&!s.booked).map(s=>({s,extra:kept.driving-without(swaps,s.id).driving})).filter(d=>d.extra>=MEAL_DETOUR);
  const entryOf=id=>entries.find(e=>e.stop.id===id),stopOf=id=>entryOf(id).stop;
  // A few minutes are within the guess, so the order stays as it is.
  const better=()=>{const best=solve();return !swaps.size&&best.cost>now.cost-5?now:best;};
  if(better()===now&&!detours.length){toast('These stops are already in the best order');return;}
  let plan;
  openEditor(whole?tl('Best order for the whole trip'):tl('Best order for day {n}',{n:days[0].n}),[],async()=>{
    const path='/api/trips/'+encodeURIComponent(trip.id),idsOf=(day,list)=>[...day.head,...list,...day.tail].map(s=>s.id);
    const changed=days.map((day,d)=>({dayId:day.id,orderedStopIds:idsOf(day,plan.lists[d]),before:idsOf(day,lists[d])})).filter(x=>x.orderedStopIds.join()!==x.before.join()).map(({dayId,orderedStopIds})=>({dayId,orderedStopIds}));
    for(const [id,{place,metadata}] of swaps)await api(path+'/days/'+encodeURIComponent(days[entryOf(id).d].id)+'/stops/'+encodeURIComponent(id),json('PATCH',{placeId:place.id,name:mealName(place),location:place.location,description:place.description||null,details:placeDetails(place,metadata)}));
    if(changed.length)await api(path+'/stops',json('PATCH',{days:changed}));
    if(state.trip?.id===trip.id){
      const redo=new Set([...changed.map(x=>x.dayId),...[...swaps.keys()].map(id=>days[entryOf(id).d].id)]);
      for(const day of days)if(redo.has(day.id))refreshLegs(day.id);
      await selectTrip(trip.id);
    }
    toast('Stops put in the best order');
  },'<div class="field full best-order"><p id="best-summary" role="status"></p><div id="best-stops"></div>'+detours.map((_,i)=>'<fieldset class="best-meal" data-meal-detour="'+i+'"></fieldset>').join('')+'</div>');
  const show=()=>{
    plan=better();
    const saved=Math.round(now.driving-plan.driving),time=fmtMinutes(Math.abs(saved)*60);
    $('best-summary').textContent=(plan===now?tl('Your stops are already in the best order.'):saved>0?tl('Saves about {time} of driving: {after} instead of {before}.',{time,after:fmtMinutes(plan.driving*60),before:fmtMinutes(now.driving*60)}):saved<0?tl('Fits your times and driving limits better, for about {time} more driving.',{time}):tl('Fits your times and driving limits better, with the same driving.'))
      +(rough?' '+tl('No routing server answered, so this is worked out from straight lines.'):'');
    const rows=days.map(()=>[]);
    routeOf(days,plan.lists,drive,(d,{stop:s,leave,arrive})=>{
      const long=Math.round(arrive-leave)>maxLeg&&!days[d].closed?'<span class="leg-warn" role="note">⚠ '+esc(tl('{time} of driving in 1 go',{time:fmtMinutes((arrive-leave)*60)}))+'</span>':'';
      if(!s){if(long)rows[d].push('<li class="today-stop"><span class="today-time">'+esc(fmtHm(arrive))+'</span><span class="today-name">'+esc(tl('End of the day'))+long+'</span></li>');return;}
      const entry=entryOf(s.id),was=entry.d,swap=swaps.get(s.id),stop=swap?{...entry.stop,details:placeDetails(swap.place,swap.metadata)}:entry.stop;
      rows[d].push('<li class="today-stop"><span class="today-time">'+esc(fmtHm(arrive))+'</span><span class="today-name">'+esc(swap?mealName(swap.place):stop.name)+(was===d?'':' <small>'+esc(tl('from day {n}',{n:days[was].n}))+'</small>')+lateNote(entry,arrive)+closedNote({...entry,stop},chosenDays[d],arrive)+long+'</span></li>');
    });
    $('best-stops').innerHTML=days.map((day,d)=>day.closed?'':(whole?'<h3>'+esc(tl('Day {n}',{n:day.n}))+'</h3>':'')+(rows[d].length?'<ol class="today-list">'+rows[d].join('')+'</ol>':'<p class="muted">'+esc(tl('No stops on this day yet.'))+'</p>')).join('');
    $('editor-submit').textContent=tl('Use this order');$('editor-submit').disabled=plan===now;
  };
  const showMeal=(box,{s,extra},message='')=>{
    const stop=stopOf(s.id),lunch=stop.category==='lunch',offers=found.get(s.id),values={place:stop.name,time:fmtMinutes(Math.round(extra)*60)};
    const choice=(value,name,note,checked)=>'<label><input type="radio" name="best-meal-'+esc(s.id)+'" value="'+value+'" '+(checked?'checked':'')+'><span><strong>'+esc(name)+'</strong><small>'+esc(note)+'</small></span></label>';
    box.innerHTML='<legend>'+esc(whole?lunch?tl('Change lunch on day {n}?',{n:days[s.day].n}):tl('Change dinner on day {n}?',{n:days[s.day].n}):lunch?tl('Change lunch?'):tl('Change dinner?'))+'</legend><p>'+esc(tl('{place} adds about {time} of driving.',values))+'</p>'
      +(offers?.length?choice('',tl('Keep {place}',values),tl('Where you planned it'),true)+offers.map((o,i)=>choice(i,mealName(o.place),(o.place.eateries?tl('{n} places to eat',{n:o.place.eateries})+' · ':'')+tl('Saves about {time} of driving',{time:fmtMinutes(o.saves*60)}))).join('')
        :offers?'<p class="muted" role="status">'+esc(tl('Nothing closer to the route was found, so it stays where it is.'))+'</p>'
        :'<button type="button" class="secondary-button">'+esc(lunch?tl('Find lunch closer to the route'):tl('Find dinner closer to the route'))+'</button><p class="form-error" role="alert">'+esc(message)+'</p>');
    box.querySelector('button')?.addEventListener('click',async e=>{
      const button=e.currentTarget,submit=$('editor-submit');
      button.disabled=submit.disabled=true;button.textContent=tl('Looking for places to eat…');
      let failed='';
      try{found.set(s.id,await offersFor(s,stop.category));}catch(err){failed=err.message;}
      if(!box.isConnected)return;
      show();showMeal(box,{s,extra},failed);box.querySelector('input:checked')?.focus();
    });
    box.querySelectorAll('input').forEach(input=>input.addEventListener('change',()=>{if(input.value==='')swaps.delete(s.id);else swaps.set(s.id,offers[Number(input.value)]);show();}));
  };
  // Up to three places to eat near where the day is at that mealtime without this one, best first.
  const offersFor=async(s,meal)=>{
    const base=solve(),rest=without(swaps,s.id),near=placeAt(days,rest.lists,points,drive,s.day,(s.window[0]+s.window[1])/2);
    const {data,metadata}=await api('/api/providers/places',json('POST',{query:'',near,radiusMetres:20000,categories:[meal],foodTowns:true,limit:30}));
    const away=p=>Math.hypot(p.location.latitude-near.latitude,(p.location.longitude-near.longitude)*Math.cos(near.latitude*Math.PI/180));
    // Towns with a choice of places first, as AI ideas plans meals.
    const pool=data.filter(p=>p.eateries||p.category===meal||p.category==='cafe').sort((a,b)=>Boolean(b.eateries)-Boolean(a.eateries)||away(a)-away(b)).slice(0,Math.min(10,ORDER_POINTS-points.length));
    if(!pool.length)return [];
    const first=points.length;points.push(...pool.map(p=>p.location));
    try{await measure();}catch(err){points.length=first;throw err;}
    return pool.map((p,i)=>{const at=first+i,open=openOn(p.openingHours),r=bestPlan(days,drive,rest.lists,[{...s,at,open}],15);return {place:{...p,category:meal},metadata,at,open,cost:r.cost,saves:Math.round(base.driving-r.driving)};})
      .filter(o=>o.saves>=5&&o.cost<base.cost).sort((a,b)=>a.cost-b.cost).slice(0,3);
  };
  show();document.querySelectorAll('[data-meal-detour]').forEach((box,i)=>showMeal(box,detours[i]));
}
// Where a dragged stop lands: before the first row whose middle is below the pointer, else at the last row (a day's Add stop).
function dropRow(rows,y){return rows.find(r=>{const b=r.getBoundingClientRect();return b.top+b.height/2>y;})||rows.at(-1);}
// Stops are dragged by their card: at once with a mouse, after a short hold with a finger, so that a swipe still scrolls the list.
{
  const list=$('stop-list'),panel=$('itinerary');
  const start=()=>{
    const d=stopDrag;d.on=true;
    d.rows=[...list.querySelectorAll('[data-stop],.list-adds:has([data-add-stop])')].filter(r=>r!==d.card);
    list.setPointerCapture(d.pointer);list.classList.add('sorting');d.card.classList.add('dragged');
    // A small copy goes along beside the pointer, above a finger, so it doesn't cover where the stop lands.
    d.ghost=document.createElement('div');d.ghost.className='stop-ghost';d.ghost.style.cssText=d.card.style.cssText;
    d.ghost.append(d.card.querySelector('.stop-number').cloneNode(true),d.card.querySelector('.stop-title>span').firstChild.cloneNode());
    document.body.append(d.ghost);follow();
  };
  const follow=()=>{
    const d=stopDrag;if(!d?.on)return;
    // Near the top or bottom of what shows of the list, it scrolls. The heading and the AI bar can cover its ends.
    const box=panel.getBoundingClientRect(),top=Math.max(box.top,panel.querySelector('.panel-heading').getBoundingClientRect().bottom),bottom=Math.min(box.bottom,panel.querySelector('.panel-footer').getBoundingClientRect().top||box.bottom);
    const over=d.y<top+48?d.y-top-48:d.y>bottom-48?d.y-bottom+48:0;
    if(over)panel.scrollTop+=Math.max(-12,Math.min(12,over/4));
    d.ghost.style.transform='translate('+(d.x+(d.mouse?12:-60))+'px,'+(d.y+(d.mouse?12:-72))+'px)';
    const row=d.x>=box.left&&d.x<=box.right?dropRow(d.rows,d.y):null; // let go beside the list: it stays where it was
    if(row!==d.row){d.row?.classList.remove('drop-before');row?.classList.add('drop-before');d.row=row;}
    requestAnimationFrame(follow);
  };
  const end=drop=>{
    const d=stopDrag;stopDrag=null;if(!d)return;
    clearTimeout(d.hold);if(!d.on)return;
    list.classList.remove('sorting');d.card.classList.remove('dragged');d.ghost.remove();d.row?.classList.remove('drop-before');
    // The click that ends a drag doesn't open the stop.
    const swallow=e=>{e.stopPropagation();e.preventDefault();};
    window.addEventListener('click',swallow,true);setTimeout(()=>window.removeEventListener('click',swallow,true));
    if(d.stale)renderSidebar();
    if(drop&&d.row)placeStop(d.card.dataset.onDay,d.card.dataset.stop,d.row.dataset.onDay||d.row.querySelector('[data-add-stop]').dataset.addStop,d.row.dataset.stop);
  };
  list.addEventListener('pointerdown',e=>{
    const card=e.target.closest('[data-stop]');
    // A search hides stops, so there is no telling where between them one would land.
    if(!card||!e.isPrimary||e.button||e.target.closest('button,a')||viewOnly()||$('stop-search').value.trim())return;
    end(false);
    stopDrag={card,pointer:e.pointerId,mouse:e.pointerType==='mouse',startX:e.clientX,startY:e.clientY,x:e.clientX,y:e.clientY};
    if(!stopDrag.mouse)stopDrag.hold=setTimeout(()=>{if(card.isConnected)start();else end(false);},350);
  });
  window.addEventListener('pointermove',e=>{
    const d=stopDrag;if(!d||e.pointerId!==d.pointer)return;
    d.x=e.clientX;d.y=e.clientY;
    if(d.on||Math.hypot(d.x-d.startX,d.y-d.startY)<6)return;
    if(d.mouse&&e.buttons&1&&d.card.isConnected)start();else end(false);
  });
  window.addEventListener('pointerup',e=>{if(e.pointerId===stopDrag?.pointer)end(true);});
  window.addEventListener('pointercancel',e=>{if(e.pointerId===stopDrag?.pointer)end(false);});
  list.addEventListener('touchmove',e=>{if(stopDrag?.on)e.preventDefault();},{passive:false});
  list.addEventListener('contextmenu',e=>{if(stopDrag&&!stopDrag.mouse)e.preventDefault();});
  window.addEventListener('keydown',e=>{if(e.key==='Escape'&&stopDrag?.on){e.stopPropagation();end(false);}},true);
}
// Adds empty days at the end until there are this many. The day that was last no longer ends the trip, so its drive is worked out again.
async function growDays(total){
  const last=state.days[state.days.length-1];
  while(state.days.length<total)state.days.push((await api('/api/trips/'+encodeURIComponent(state.trip.id)+'/days',json('POST',{dayNumber:(state.days[state.days.length-1]?.dayNumber||0)+1,notes:''}))).day);
  refreshLegs((last||state.days[0]).id);
}
// Dates that matched the days before one was added or removed still do afterwards. Returns the new end date, or '' when it stays.
async function moveEndDate(before){
  const {id,startDate,endDate}=state.trip;if(daySpan(startDate,endDate)!==before)return '';
  const end=new Date(Date.parse(startDate)+(state.days.length-1)*864e5).toISOString().slice(0,10);
  await api('/api/trips/'+encodeURIComponent(id),json('PATCH',{endDate:end}));return end;
}
async function addDay(){
  if(!state.trip)return;const before=state.days.length;
  await growDays(before+1);const end=await moveEndDate(before);await loadTrips();
  toast(end?tl('Day added. The trip now ends {date}.',{date:fmtDate(end)}):'Day added');
}
async function setDayTime(id,mode,time){
  if(!time){renderSidebar();return;}
  const {day}=await api('/api/trips/'+encodeURIComponent(state.trip.id)+'/days/'+encodeURIComponent(id),json('PATCH',{[mode]:time}));
  const i=state.days.findIndex(d=>d.id===id);if(i<0)return;
  state.days[i]=day;renderSidebar();
}
// Changing between the two keeps the plan as it is: the field takes over the time the day now ends or starts.
async function switchDayTime(id,mode){
  const day=state.days.find(d=>d.id===id);if(!day||(mode==='arriveTime')===Boolean(day.arriveTime))return;
  const start=dayStartMin(day),at=Math.min(1439,mode==='arriveTime'?start+routeMinutes(day):start);
  await setDayTime(id,mode,String(Math.floor(at/60)).padStart(2,'0')+':'+String(at%60).padStart(2,'0'));
  document.querySelector('[data-day-id="'+CSS.escape(id)+'"][data-day-mode="'+mode+'"]')?.focus();
}
async function removeDay(id){
  const i=state.days.findIndex(d=>d.id===id),before=state.days.length,n=state.stops.get(id)?.length||0;if(i<0||before<2)return;
  if(!await askConfirm(tl('Remove day {n}?',{n:i+1}),(n?tl('Its stops are removed too: {n}.',{n})+' ':'')+tl('Later days move up by one. Photos, journal notes and costs from this day stay with the trip. The plan as it was is kept in the trip\'s history.'),'Remove day'))return;
  await api('/api/trips/'+encodeURIComponent(state.trip.id)+'/days/'+encodeURIComponent(id),{method:'DELETE'});
  state.days.splice(i,1);if(state.filter===id)state.filter='all';refreshLegs((state.days[i]||state.days[i-1]).id);
  const end=await moveEndDate(before);await loadTrips();
  toast(end?tl('Day removed. The trip now ends {date}.',{date:fmtDate(end)}):'Day removed');
}
async function openHistory(){
  if(!state.trip)return;
  const trip=state.trip,ro=viewOnly(),base='/api/trips/'+encodeURIComponent(trip.id)+'/revisions',{revisions=[]}=await api(base);
  showDrawer('History',revisions.map(r=>'<div class="history-item"><strong>'+esc(tl('Version {n}',{n:r.revisionNumber}))+'</strong><p>'+esc(new Date(r.createdAt).toLocaleString())+'</p><p>'+esc(r.reason||tl('Automatic snapshot'))+'</p>'+(ro?'':'<div class="stop-actions"><button class="mini-button" data-restore="'+esc(r.id)+'">'+esc(tl('Restore'))+'</button></div>')+'</div>').join('')||'<div class="empty-state">'+esc(tl('No saved versions yet.'))+'</div>','<p class="muted">'+esc(tl('Trip saves a version before each change and keeps the last 25. Ctrl+Z undoes the last one, and Ctrl+Y brings it back.'))+'</p>'+(ro?'':'<button id="snapshot-button" class="primary-button">'+esc(tl('＋ Save snapshot'))+'</button>'));
  $('snapshot-button')?.addEventListener('click',async()=>{try{await api(base,json('POST',{reason:'Saved from trip planner'}));await openHistory();toast('Snapshot saved');}catch(err){toast(err.message);}});
  document.querySelectorAll('[data-restore]').forEach(b=>b.addEventListener('click',async()=>{
    const r=revisions.find(x=>x.id===b.dataset.restore);
    if(!await askConfirm(tl('Restore version {n}?',{n:r.revisionNumber}),tl('The days, stops, routes and trip settings go back to how they were on {date}. The trip as it is now is saved in History first, so you can undo this. Your visited marks, checklist, journal, photos and costs are kept.',{date:new Date(r.createdAt).toLocaleString()}),'Restore',false))return;
    try{await api(base+'/'+encodeURIComponent(r.id)+'/restore',{method:'POST'});await loadTrips();await openHistory();toast(tl('Version {n} restored.',{n:r.revisionNumber}));}catch(err){toast(err.message);}
  }));
}
// Undoes the last change to the plan, or redoes it, one at a time. A key held or pressed again waits its turn.
let stepping=Promise.resolve();
function stepChange(step){
  const id=state.trip.id;
  return stepping=stepping.then(async()=>{
    // What was just done may still be saving, or have its drives being worked out.
    await stopMoves;await mapRun;
    if(state.trip?.id!==id)return;
    await api('/api/trips/'+encodeURIComponent(id)+'/revisions/'+step,json('POST',{withinSeconds:(Date.now()-opened.at)/1000}));
    await loadTrips();
    if(!$('drawer').classList.contains('hidden')){if(state.drawer==='History')await openHistory();else if(state.drawer==='Removed stops')await openRemovedStops();else if($('details-remove'))$('drawer').classList.add('hidden');}
    toast(step==='undo'?'Change undone':'Change redone');
  }).catch(err=>toast(err.message));
}
document.addEventListener('keydown',e=>{
  const key=e.key.toLowerCase(),step=e.altKey||!(e.ctrlKey||e.metaKey)?null:key==='z'?(e.shiftKey?'redo':'undo'):key==='y'&&e.ctrlKey&&!e.shiftKey?'redo':null;
  // In a text box the keys undo the typing.
  if(!step||e.target.closest?.('textarea,[contenteditable],input:not([type=checkbox],[type=radio],[type=time],[type=date])'))return;
  if(!state.trip||viewOnly()||window.tripShared||document.querySelector('dialog[open]')||['drive-view','settings-view','admin-view'].some(shown)||document.body.classList.contains('signed-out'))return;
  e.preventDefault();if(!e.repeat)stepChange(step);
});
// Stops taken off the trip, on a list of their own: it holds no routes, and outlasts the versions in History.
async function openRemovedStops(){
  if(!state.trip)return;
  const base='/api/trips/'+encodeURIComponent(state.trip.id)+'/removed-stops',{removedStops=[]}=await api(base);
  showDrawer('Removed stops',removedStops.map(r=>'<div class="history-item"><strong>'+esc(r.stop.name)+'</strong><p>'+esc(tl(categories[r.stop.category]||r.stop.category)+' · '+tl('Day {n}',{n:r.dayNumber}))+'</p>'+(r.stop.notes?'<p>'+esc(r.stop.notes)+'</p>':'')+'<p>'+esc(tl('Removed {date}',{date:new Date(r.removedAt).toLocaleString()}))+'</p><div class="stop-actions"><button class="mini-button" data-put-back="'+esc(r.stop.id)+'">'+esc(tl('Put back'))+'</button></div></div>').join('')||'<div class="empty-state">'+esc(tl('No stops have been removed from this trip.'))+'</div>','<p class="muted">'+esc(tl('A stop you put back goes to the end of the day it was on.'))+'</p>');
  document.querySelectorAll('[data-put-back]').forEach(b=>b.addEventListener('click',async()=>{
    b.disabled=true;
    try{const {association,stop}=await api(base+'/'+encodeURIComponent(b.dataset.putBack),{method:'POST'});await loadTrips();refreshLegs(association.tripDayId);await openRemovedStops();toast(tl('{name} is back on day {n}.',{name:stop.name,n:state.days.findIndex(d=>d.id===association.tripDayId)+1}));}catch(err){b.disabled=false;toast(err.message);}
  }));
}
function showDrawer(title,content,extra='',into=$('drawer-content')){closeAlternatives();if(state.past&&title!=='Journal')leavePast();state.drawer=title;$('drawer-title').textContent=tl(title);into.innerHTML=extra+content;if($('drawer').classList.contains('hidden'))drawerSheet.snap('half');$('drawer').classList.remove('hidden');}
// Example requests, offered as one-tap chips. i18n: labels
const AI_EXAMPLES=['Plan my lunch and dinner for each day','Add a lookout or beach to every day','Find somewhere to stay each night','Keep each day under 3 hours of driving']; // i18n: labels
// Trip knows the drives, so it finds the longest itself; anything typed after this is what to look for there.
const AI_LONGEST='Find a stop on the longest stretch of driving'; // i18n: labels
const longestDrive=()=>state.days.flatMap(day=>(state.legs.get(day.id)||[]).map(leg=>({day,leg}))).reduce((best,x)=>!best||x.leg.durationSeconds>best.leg.durationSeconds?x:best,null);
const AI_TRIP_EXAMPLES=['2 day road trip from home to Geelong and back','3 days from Mansfield to Dargo, camping along the way on dirt tracks','A day trip to the coast with a good lunch stop','A 4 day loop through the mountains, staying 2 nights in one town']; // i18n: labels
const chips=(list,target)=>'<div class="ai-examples">'+list.map(t=>'<button type="button" class="pill-button" data-example="'+target+'">'+esc(tl(t))+'</button>').join('')+'</div>';
// given: what the New trip dialog had filled in; with it, only the form that plans a new trip is shown.
function openAi(given=null){
  const from=given?.start||prefs.home,kept=given?[given.name,given.back&&given.end?(from?tl('{from} → {to} and back',{from:shortPlace(from),to:shortPlace(given.end)}):tl('To {place} and back',{place:shortPlace(given.end)})):given.end&&from?tl('{from} → {to}',{from:shortPlace(from),to:shortPlace(given.end)}):given.end?tl('To {place}',{place:shortPlace(given.end)}):given.start?tl('From {place}',{place:shortPlace(given.start)}):'',given.startDate?dateRange(given.startDate,given.endDate):given.endDate?tl('Until {date}',{date:fmtDate(given.endDate)}):''].filter(Boolean).join(' · '):'';
  // A round trip says enough by itself.
  const enough=given?.back&&given.end&&from;
  const planTrip='<form id="ai-trip-form" class="ai-controls">'+(kept?'<p id="ai-trip-given">'+esc(tl('Using what you filled in: {details}',{details:kept}))+'</p>':'')+'<label>'+esc(tl('Plan a whole trip'))+'<textarea id="ai-trip-prompt" rows="3" maxlength="500"'+(enough?'':' required')+' placeholder="'+esc(enough?tl('Anything you want on the way (optional). Leave empty for a different way back, with good stops both ways.'):tl('Where to, for how long, and anything you want on the way'))+'"></textarea></label>'
    +(enough?'':chips(AI_TRIP_EXAMPLES,'ai-trip-prompt'))+(given?.start?'':'<small class="muted">'+esc(prefs.home?tl('Starts from home ({place}) unless you say where.',{place:prefs.home.label}):tl('Say where it starts, or set your home in Settings.'))+'</small>')
    +'<button id="ai-trip-go" class="primary-button" type="submit">'+esc(tl('Plan the trip'))+'</button><p id="ai-trip-error" class="form-error" role="alert"></p></form>';
  // One box: it plans a new trip, or changes the open one.
  if(!state.trip||given){showDrawer('AI ideas',planTrip);bindAiTrip(given||{});return;}
  showDrawer('AI ideas','<div class="ai-intro"><p>'+esc(tl('Ask for something on {trip}. The AI sees the trip, its days and stops, and real places nearby.',{trip:state.trip.name}))+'</p><p class="muted">'+esc(tl('Each idea shows as a pin on the map. Nothing changes until you add one, and your stops stay as they are.'))+'</p></div><form id="ai-suggest-form" class="ai-controls">'
    +'<label>'+esc(tl('What should the AI do?'))+'<textarea id="ai-prompt" rows="3" maxlength="500" placeholder="'+esc(tl('Where to go and what to see on the way. Leave empty to fill the trip with good stops.'))+'">'+esc(state.aiRequest?.tripId===state.trip.id?state.aiRequest.prompt:'')+'</textarea></label>'+chips([...AI_EXAMPLES,...(longestDrive()?[AI_LONGEST]:[])],'ai-prompt')
    +'<details><summary>'+esc(tl('Times and durations'))+'</summary>'+(state.days.length?'<small class="muted">'+esc(tl('Each day uses the time set beside it in the trip.'))+'</small>':'<label>'+esc(tl('Day start time'))+'<input id="ai-start-time" type="time" value="'+esc(prefs.dayStart)+'" required></label>')+'<label>'+esc(tl('Default visit duration (hours)'))+'<input id="ai-visit-duration" '+HOURS_INPUT+' value="'+toHours(prefs.visitMinutes)+'" required></label><label>'+esc(tl('Photography stop duration (hours)'))+'<input id="ai-photo-duration" '+HOURS_INPUT+' value="'+toHours(prefs.photoMinutes)+'" required></label></details>'
    +'<button id="ai-generate" class="primary-button" type="submit">'+esc(tl('Find ideas'))+'</button><p id="ai-error" class="form-error" role="alert"></p></form>');
  bindAiExamples();
  $('ai-suggest-form').addEventListener('submit',event=>{
    event.preventDefault();
    const wanted=$('ai-prompt').value.trim(),longest=wanted.startsWith(tl(AI_LONGEST))&&longestDrive();
    if(longest){
      state.aiRequest={tripId:state.trip.id,prompt:wanted};
      pickAiStops(longest.day.id,longest.leg,wanted.slice(tl(AI_LONGEST).length).replace(/^[\s.,:;]+/,''));
      return;
    }
    const startTime=$('ai-start-time')?$('ai-start-time').value:prefs.dayStart;
    const duration=toMinutes($('ai-visit-duration').value),photoDuration=toMinutes($('ai-photo-duration').value);
    if(!startTime||![duration,photoDuration].every(n=>Number.isInteger(n)&&n>=0&&n<=1440)){$('ai-error').textContent=tl('Enter a valid start time and visit duration.');return;}
    findIdeas(state.trip.id,wanted,{startTime,visitDurationMinutes:String(duration),photographyVisitDurationMinutes:String(photoDuration)});
  });
}
const aiPath=(tripId,params)=>'/api/trips/'+encodeURIComponent(tripId)+'/suggest-itinerary?'+new URLSearchParams({startTime:prefs.dayStart,visitDurationMinutes:String(prefs.visitMinutes),photographyVisitDurationMinutes:String(prefs.photoMinutes),...params});
// Asks what to look for, on one drive or around one spot selected on the map.
const stopAskHtml=(where,question=tl('What kind of stop? (optional)'),button=tl('Find stops'),example=tl('A lookout, a café, or a place by name'))=>'<form id="stop-ask" class="ai-controls"><p>'+esc(where)+'</p><label>'+esc(question)+'<input id="stop-ask-prompt" maxlength="200" autocomplete="off" placeholder="'+esc(example)+'"></label><button class="primary-button" type="submit">'+esc(button)+'</button></form>';
function bindStopAsk(find){$('stop-ask').addEventListener('submit',event=>{event.preventDefault();find($('stop-ask-prompt').value.trim());});}
// Looks for stops along one drive. Each waits as a pin on the map, to be added or dismissed there.
function pickAiStops(dayId,leg,prompt){
  const saved=state.stops.get(dayId)||[],name=(id,location)=>saved.find(x=>x.stop.id===id)?.stop.name||shortPlace(location);
  closeEditor();
  lookForIdeas(openIdeas({tripId:state.trip.id,prompt,params:{},leg,dayId,from:name(leg.fromStopId,leg.fromLocation),to:name(leg.toStopId,leg.toLocation)}));
}
// Ideas for the whole trip, on the map in the same way. Each has a day, a time and a place among that day's stops.
function findIdeas(tripId,prompt,params={}){
  state.aiRequest={tripId,prompt}; // the form shows it again
  lookForIdeas(openIdeas({tripId,prompt,params:{...params,as:'ideas'}}));
}
// The events of an answer that comes a piece at a time.
async function* eventsOf(response){
  const reader=response.body.getReader(),decoder=new TextDecoder();let rest='';
  for(;;){
    const {done,value}=await reader.read();if(done)return;
    const parts=(rest+decoder.decode(value,{stream:true})).split('\n\n');rest=parts.pop();
    for(const part of parts)if(part.startsWith('data: '))yield JSON.parse(part.slice(6));
  }
}
// Asks the AI, and puts each idea on the map as it is found. The form is closed by then, so what goes wrong is said in the bar, and what was found stays.
async function lookForIdeas(ideas){
  const looking=ideas.looking=new AbortController(),had=ideas.stops.length,here=()=>state.ideas===ideas&&ideas.looking===looking;
  ideas.problem='';ideas.searched=true;countIdeas();
  try{
    await mapRun;if(!here())return; // a stop just added changes the drives to look along
    const {tripId,prompt,params,leg,dayId,around}=ideas;
    const answer=await api(aiPath(tripId,params),{...json('POST',{
      ...(prompt?{prompt}:{}),...(had?{shown:ideas.stops.slice(-200).map(({place:p})=>({name:p.name,latitude:p.location.latitude,longitude:p.location.longitude}))}:{}),
      ...(around?{around}:{}),...(leg?{between:{dayNumber:state.days.findIndex(d=>d.id===dayId)+1,afterStopId:leg.fromStopId||null,...(leg.toStopId?{beforeStopId:leg.toStopId}:{})}}:{})}),
      headers:{accept:'text/event-stream'},signal:looking.signal});
    let finished=false;
    for await(const event of eventsOf(answer)){
      if(!here())return;
      if(event.error)throw new Error(event.error);
      if(event.idea)foundIdea(ideas,event.idea,had);
      else if(event.done){finished=true;planIdeas(ideas,event,had);}
      countIdeas();
    }
    if(!finished)throw new Error(tl('The connection was lost before the AI finished.'));
    if(ideas.stops.length===had)toast(tl('No more ideas were found. Ask for something else.'));
  }catch(err){if(here())ideas.problem=err.message;}
  if(!here())return;
  ideas.looking=null;countIdeas();loadPlacePhotos(ideas.stops.map(x=>x.place),ideas.note);
  if(state.map&&!ideas.touched)keepIdeasInView(ideas); // the bar is taller now that it has its buttons
}
const ideaDay=stop=>stop.toDay||stop.dayNumber;
const dayStops=day=>(day?.id&&state.stops.get(day.id))||[];
// The ideas and saved stops planned before this one that are still coming, and the minutes freed by ideas that are not.
function ideaBefore(ideas,i){
  const s=ideas.stops[i],day=ideas.days.find(d=>d.dayNumber===s.dayNumber),list=dayStops(day);
  let after='',freed=0;
  for(const x of day.stops.slice(0,day.stops.findIndex(x=>x.idea===i))){
    const idea=ideas.stops[x.idea],id=x.stopId||ideas.added.get(x.idea),stop=list.find(e=>e.stop.id===id)?.stop;
    if(stop)after=stop.name;
    else if(idea&&ideas.left.has(x.idea)&&ideaDay(idea)===s.dayNumber)after=idea.place.name;
    else if(idea)freed+=idea.durationMinutes+(idea.extraDrivingMinutes||0);
  }
  return {after,freed};
}
// Where in the plan of its own day an idea is; -1 for one that isn't planned, or was put on another day.
const planAt=(ideas,i,day)=>day&&ideaDay(ideas.stops[i])===ideas.stops[i].dayNumber?day.stops.findIndex(x=>x.idea===i):-1;
// Where on a day a place adds the least distance: the position among its stops, from first to last, and the distance.
function leastWay(n,location,first=0,last=Infinity){
  const list=dayStops(state.days[n]),end=state.days[n].endLocation||(n===state.days.length-1?state.trip.endLocation||state.trip.startLocation:null);
  const points=[dayStart(n),...list.map(x=>x.stop.location),end],far=(a,b)=>a&&b?metresBetween(a,b):0;
  const cost=k=>far(points[k],location)+far(location,points[k+1])-far(points[k],points[k+1]);
  const at=points.slice(1).map((_,k)=>k).filter(k=>k>=first&&k<=last).reduce((best,k)=>cost(k)<cost(best)?k:best,Math.min(first,list.length));
  return {at,metres:cost(at)};
}
// The saved stop an idea goes in front of; none puts it last. In the plan that is the next one after it, otherwise where it adds the least distance.
function ideaPlace(ideas,i,day){
  const list=dayStops(day),at=planAt(ideas,i,day),leg=ideaLeg(ideas,ideas.stops[i]),index=id=>list.findIndex(x=>x.stop.id===id);
  if(at>=0)return day.stops.slice(at+1).map(x=>x.stopId||ideas.added.get(x.idea)).find(id=>list.some(x=>x.stop.id===id));
  const last=leg?.toStopId?index(leg.toStopId):-1;
  return list[leastWay(state.days.findIndex(d=>d.id===day.id),ideas.stops[i].place.location,leg?index(leg.fromStopId)+1:0,last<0?list.length:last).at]?.stop.id;
}
// Roughly when you would get to an idea added now, in minutes after midnight: when the plan has you leave the stop before it, and
// the way there as the crow flies, at the pace of the drive it goes into. Other ideas still waiting are not counted. NaN when it can't be told.
function ideaArrival(i){
  const {ideas}=state,s=ideas.stops[i],planned=ideas.days.find(d=>d.dayNumber===ideaDay(s))||{id:state.days[ideaDay(s)-1]?.id,stops:[]},day=state.days.find(d=>d.id===planned.id);
  if(!day)return NaN;
  const list=dayStops(day),before=list.findIndex(x=>x.stop.id===ideaPlace(ideas,i,planned)),at=before<0?list.length:before;
  const {leg,leave}=driveTimes(list,state.legs.get(day.id)||[],dayStartMin(day))[at],from=at?list[at-1].stop.location:dayStart(state.days.indexOf(day)),to=list[at]?.stop.location||leg?.toLocation;
  const straight=from&&to?metresBetween(from,to):0,pace=straight>5000&&leg?.durationSeconds?leg.durationSeconds/straight:1.3/(60/3.6); // else 60 km/h on a road with some bends
  if(!from)return NaN;
  const there=metresBetween(from,s.place.location)*pace/60;
  if(!day.arriveTime)return leave+there;
  // A day with a time to arrive at leaves earlier to make room for the idea, and one that goes last is reached at that time.
  return to?leave+(straight-metresBetween(s.place.location,to))*pace/60-s.durationMinutes:hm(day.arriveTime);
}
function ideaTime(i,arrive=ideaArrival(i)){
  if(!Number.isFinite(arrive))return '';
  arrive=Math.round(arrive/5)*5;
  return '<p><strong>'+esc(tl('Arrive about {time}, leave about {leave}',{time:fmtHm(arrive),leave:fmtHm(arrive+state.ideas.stops[i].durationMinutes)}))+'</strong></p>';
}
function ideaWhen(i){
  const s=state.ideas.stops[i];
  if(ideaLeg(state.ideas,s))return ideaTime(i);
  if(planAt(state.ideas,i,state.ideas.days.find(d=>d.dayNumber===s.dayNumber))<0)return ideaTime(i)+'<p>'+esc(state.ideas.looking&&!state.ideas.days.length&&!state.ideas.around&&!s.kept?tl('The AI is still working out the times. Added now, it goes where it adds the least driving on that day.'):tl('Goes where it adds the least driving on that day.'))+'</p>';
  const {after,freed}=ideaBefore(state.ideas,i),more=s.extraDrivingMinutes;
  return ideaTime(i,s.arrivalTime?hm(s.arrivalTime)-freed:undefined)
    +'<p>'+esc((after?tl('After {place}',{place:after}):tl('First stop of the day'))+(more===undefined?'':' · '+(more>1?tl('{time} more driving',{time:fmtMinutes(more*60)}):tl('on the way'))))+'</p>'
    +(s.closed&&!freed?'<p class="idea-closed">'+esc(tl('Its opening hours say it is closed then.'))+'</p>':'');
}
const ideaDays=()=>Math.max(state.days.length,...state.ideas.days.map(d=>d.dayNumber));
// Whether an idea belongs to the one drive that is searched. One left from an earlier search can go on any day.
const ideaLeg=(ideas,stop)=>stop.kept?null:ideas.leg;
const ideaPlan=i=>'<div class="idea-plan">'+(!ideaLeg(state.ideas,state.ideas.stops[i])&&ideaDays()>1?'<label>'+esc(tl('Add to'))+' <select data-idea-day>'+Array.from({length:ideaDays()},(_,n)=>'<option value="'+(n+1)+'"'+(ideaDay(state.ideas.stops[i])===n+1?' selected':'')+'>'+esc(tl('Day {n}',{n:n+1}))+'</option>').join('')+'</select></label>':'')+'<div data-idea-when>'+ideaWhen(i)+'</div></div>';
const ideaIcon=place=>icon({scenic_lookout:'scenic',photography:'photos',lunch:'food',dinner:'food',accommodation:'bed'}[place.category]||place.category);
const ideaCard=({place:p,durationMinutes,visitedBefore},i)=>'<div class="idea-card" data-idea="'+i+'"><strong><span role="img" aria-label="'+esc(tl('Suggested by AI'))+'">✦</span> '+esc(p.name)+'</strong><p>'+ideaIcon(p)+' '+esc(tl(categories[p.category]||p.category))+' · '+esc(tl('{time} visit',{time:fmtMinutes(durationMinutes*60)}))+(p.eateries?' · '+esc(tl('{n} places to eat',{n:p.eateries})):'')+visitedBeforeBadge(visitedBefore)+'</p>'+(p.approximate?'<p class="idea-closed">'+esc(tl('The map doesn’t list this place, so its pin is only a guess near {town}. Check it in Google Maps first.',{town:shortPlace(p.location)}))+'</p>':'')+ideaPlan(i)
  +(googleOn()&&state.map?googleSmall(p):'<div class="ai-photos'+(featureOn('photos')&&!state.placePhotos.has(photoKey(p))?' loading':'')+'" data-place-photos="'+esc(p.id)+'">'+placePhotosHtml(p)+'</div>')+'<a href="'+esc(googleMapsPlaceUrl(photoName(p),p.location))+'" target="_blank" rel="noopener noreferrer" aria-label="'+esc(tl('Open {place} in Google Maps',{place:photoName(p)}))+'">'+esc(tl('Google Maps'))+'</a>'
  +'<p class="form-error" role="alert"></p><div class="idea-actions"><button type="button" class="secondary-button" data-idea-dismiss>'+esc(tl('Dismiss'))+'</button><button type="button" class="primary-button" data-idea-add>'+esc(tl('Add to trip'))+'</button><button type="button" class="secondary-button" data-idea-later>'+esc(tl('Save for another trip'))+'</button></div></div>';
// The kind of place, with the AI mark in a corner. The day's number is on the pin when there are several, in that day's colour.
const ideaPin=stop=>'<div class="map-pin idea-pin">'+ideaIcon(stop.place)+'<b>✦</b>'+(!ideaLeg(state.ideas,stop)&&ideaDays()>1?'<i style="background:'+colours[(ideaDay(stop)-1)%colours.length]+'">'+ideaDay(stop)+'</i>':'')+'</div>';
// request: what is asked for, and for one drive also its leg, day and ends, or around, the spot to look near. waiting: ideas saved with the trip, to show without a search.
function openIdeas(request){
  // Ideas nobody has acted on stay on the map. Their times belonged to the earlier search's plan, so those go.
  const {waiting}=request,old=state.ideas,kept=waiting?waiting:old?.tripId===request.tripId?[...old.left].map(i=>{const {place,durationMinutes,visitedBefore}=old.stops[i];return {place,durationMinutes,...(visitedBefore?{visitedBefore}:{}),dayNumber:Math.min(ideaDay(old.stops[i]),state.days.length||1),kept:true};}):[];
  if(!waiting){closeIdeas();closeAlternatives();closeRoad();$('drawer').classList.add('hidden');}
  // days: the plan, once there is one. pins, stops and added share their numbers.
  const ideas=state.ideas={...request,stops:[],days:[],left:new Set(),added:new Map(),pins:[],note:document.createElement('p'),photos:Promise.resolve()};
  const bar=$('ideas-bar');bar.innerHTML='<span class="ideas-mark" aria-hidden="true">✦</span><div><p id="ideas-text" role="status"></p><p id="ideas-problem" class="form-error" role="alert"></p><details id="ideas-notes" class="hidden"></details></div><button type="button" class="primary-button" id="ideas-all"></button><button type="button" class="secondary-button" id="ideas-more"></button><button type="button" class="secondary-button" id="ideas-done"></button>';
  ideas.note.className='hint';ideas.note.setAttribute('role','status');$('ideas-problem').after(ideas.note);
  $('ideas-all').addEventListener('click',addAllIdeas);
  $('ideas-more').addEventListener('click',()=>{if(!ideas.saving)lookForIdeas(ideas);});
  $('ideas-done').addEventListener('click',()=>{if(ideas.looking&&ideas.left.size){ideas.looking.abort();ideas.looking=null;countIdeas();}else{ideas.left.forEach(i=>noteIdea(ideas,i,false));closeIdeas();}});
  bar.classList.remove('hidden');document.body.classList.add('has-ideas');countIdeas();
  if(state.map){
    ideas.layer=state.map.group();
    if(ideas.around)ideas.layer.line(circle(ideas.around,Number(ideas.params.radiusMetres)),{colour:'--accent',width:2,grow:1,opacity:.8,dash:[3,3]});
    ideas.touched=true;kept.forEach(s=>foundIdea(ideas,s));ideas.touched=false;
    if(!waiting)fitIdeas();
    // Once someone moves the map or opens a pin, new pins leave it where it is.
    for(const touch of ['pointerdown','wheel'])$('map').addEventListener(touch,()=>{ideas.touched=true;},{once:true,passive:true});
  }else{showDrawer('AI ideas','');kept.forEach(s=>foundIdea(ideas,s));} // no WebGL, no pins
  if(kept.length)countIdeas();
  return ideas;
}
// Shows a new idea, or brings up to date one that is shown already, and gives its number. known: how many there were before this search; those are left as they are.
function foundIdea(ideas,s,known=0){
  const {place:p}=s,same=x=>x.id===p.id||(x.name.toLowerCase()===p.name.toLowerCase()&&metresBetween(x.location,p.location)<(x.approximate||p.approximate?20000:2000));
  let i=ideas.stops.findIndex(x=>same(x.place));
  if(i>=0&&i<known)return i;
  const moved=i>=0&&ideas.stops[i].place.id!==p.id;
  if(moved&&ideas.left.has(i))noteIdea(ideas,i,false);
  if(i<0){
    const days=state.days.map((_,n)=>leastWay(n,p.location).metres);
    i=ideas.stops.push({dayNumber:days.length&&!ideas.leg?days.indexOf(Math.min(...days))+1:state.days.findIndex(d=>d.id===ideas.dayId)+1||1,...s})-1;ideas.left.add(i);
    ideas.photos=ideas.photos.then(()=>state.ideas===ideas&&featureOn('photos')&&!state.placePhotos.has(photoKey(p))&&findPhotos(p));
    if(!state.map)$('drawer-content').insertAdjacentHTML('beforeend',ideaCard(ideas.stops[i],i));
  }else Object.assign(ideas.stops[i],s);
  if(!s.kept&&ideas.left.has(i))noteIdea(ideas,i,true);
  if(!state.map||!ideas.left.has(i))return i;
  const stop=ideas.stops[i],{latitude,longitude}=stop.place.location;
  if(moved){ideas.pins[i].remove();ideas.pins[i]=null;}
  if(!ideas.pins[i]){
    ideas.pins[i]=ideas.layer.pin([latitude,longitude],ideaPin(stop),{title:tl('AI idea: {place}',{place:stop.place.name}),size:[36,36],order:4,click:()=>{if(phone.matches&&googleOn())tripSheet.snap('peek');},popup:()=>ideaCard(stop,i),padding:cardPadding});
    if(!ideas.touched)keepIdeasInView(ideas);
  }
  return i;
}
// The AI's finished answer: for the whole trip each day's plan, with the saved stops and the ideas in order, or the stops along one drive in the order it reaches them.
// Ideas shown before that aren't in it stay as extras. A later search only adds extras, since its times don't count the ideas still waiting.
function planIdeas(ideas,{ideas:planned,stops,days,warnings=[]},known=0){
  const first=ideas.stops.slice(0,known).every(s=>s.kept);
  const at=(planned||stops).map(s=>foundIdea(ideas,first?s:{...s,arrivalTime:undefined,extraDrivingMinutes:undefined},known));
  if(first&&ideas.leg){
    const {leg}=ideas,around=(state.stops.get(ideas.dayId)||[]).filter(x=>![...ideas.added.values()].includes(x.stop.id)).map(x=>({stopId:x.stop.id})),before=around.findIndex(x=>x.stopId===leg.toStopId);
    around.splice(before<0?around.length:before,0,...at.map(idea=>({idea})));
    ideas.days=[{dayNumber:state.days.findIndex(d=>d.id===ideas.dayId)+1,id:ideas.dayId,stops:around}];
  }else if(first&&!ideas.around){
    // Days are kept by id, since their numbers move when one is removed. A start time is only set when it is not the day's own already, and never on a day with a time to arrive at.
    ideas.days=days.map(d=>{const saved=state.days[d.dayNumber-1];return {...d,id:saved?.id,startTime:!saved?.arriveTime&&d.startTime&&d.startTime!==(saved?.startTime||prefs.dayStart)?d.startTime:'',stops:d.stops.map(x=>x.idea===undefined?x:{idea:at[x.idea]})};});
    // Pins and an open card now have their day and time.
    for(const i of ideas.left){
      const el=ideas.pins[i]?.marker.getElement(),plan=document.querySelector('[data-idea="'+i+'"] .idea-plan');
      if(el)el.innerHTML=ideaPin(ideas.stops[i]);
      if(plan)plan.outerHTML=ideaPlan(i);
    }
  }
  $('ideas-notes').classList.toggle('hidden',!warnings.length);
  $('ideas-notes').innerHTML='<summary>'+esc(warnings.length===1?tl('1 note'):tl('{n} notes',{n:warnings.length}))+'</summary><ul>'+warnings.map(x=>'<li>'+esc(x)+'</li>').join('')+'</ul>';
}
// What Add all adds: the ideas that were planned together, or when none of those is left, every one.
function ideasToAdd(ideas){
  const planned=[...ideas.left].filter(i=>ideas.days.some(d=>d.stops.some(x=>x.idea===i)));
  return planned.length?planned:[...ideas.left];
}
// Fits the map again when a new pin is off it, or under the bar at the top or a phone's sheet.
function keepIdeasInView(ideas){
  const {left,right,top,bottom}=$('map').getBoundingClientRect(),box={left,right,top:Math.max(top,$('ideas-bar').getBoundingClientRect().bottom),bottom:phone.matches?bottom-tripSheet.height('peek'):bottom};
  if([...ideas.left].some(n=>{if(ideas.stops[n].kept)return false;const r=ideas.pins[n].marker.getElement().getBoundingClientRect();return r.left<box.left||r.right>box.right||r.top<box.top||r.bottom>box.bottom;}))fitIdeas();
}
// The points of a circle on the map.
const circle=({latitude,longitude},metres)=>Array.from({length:73},(_,i)=>{const turn=i*Math.PI/36,north=metres/111195;return [latitude+north*Math.cos(turn),longitude+north*Math.sin(turn)/Math.cos(latitude*Math.PI/180)];});
// Brings the drive, the area asked about or the whole trip, and its remaining ideas into view.
function fitIdeas(){
  const {left,stops,params,leg,around}=state.ideas,padding=mapPadding(),{startLocation,endLocation}=state.trip;
  // The sheet may still be on its way down, so its height is taken from where it is going.
  if(phone.matches){tripSheet.snap('peek');padding.bottom=tripSheet.height('peek')+60;}
  // Ideas from earlier searches may be far from here, so the map isn't zoomed out for them.
  const found=[...left].filter(i=>!stops[i].kept).map(i=>stops[i].place.location),ends=leg?[leg.fromLocation,leg.toLocation]:around?[]:[startLocation,endLocation].filter(Boolean);
  state.map.fit([...(around?circle(around,Number(params.radiusMetres)):leg?[]:state.layers.points),...[...found,...ends].map(l=>[l.latitude,l.longitude])],{padding,maxZoom:13});
}
function countIdeas(){
  // Those left from earlier searches are counted apart.
  const {left,leg,around,from,to,looking,problem,stops,searched}=state.ideas,n=[...left].filter(i=>!stops[i].kept).length,older=left.size-n,values={n,from,to,trip:state.trip.name},all=ideasToAdd(state.ideas).length;
  $('ideas-text').textContent=looking?n===0?leg?tl('Looking for stops between {from} and {to}…',values):around?tl('Looking for places in the circle…'):tl('Looking for ideas for {trip}…',values)
      :n===1?tl('1 found so far, and still looking. Select its ✦ pin to see it.'):tl('{n} found so far, and still looking. Select a ✦ pin to see it.',values)
    :n===0?problem?'':stops.some(s=>!s.kept)?tl('That was the last idea.'):tl('No ideas were found.')
    :leg?n===1?tl('1 AI idea between {from} and {to}. Select its ✦ pin to add or dismiss it.',values):tl('{n} AI ideas between {from} and {to}. Select a ✦ pin to add or dismiss it.',values)
    :around?n===1?tl('1 AI idea in the circle. Select its ✦ pin to add or dismiss it.'):tl('{n} AI ideas in the circle. Select a ✦ pin to add or dismiss it.',values)
    :n===1?tl('1 AI idea for {trip}. Select its ✦ pin to add or dismiss it.',values):tl('{n} AI ideas for {trip}. Select a ✦ pin to add or dismiss it.',values);
  if(!searched&&!n)$('ideas-text').textContent=older===0?tl('That was the last idea.'):older===1?tl('1 AI idea is waiting on the map. Select its ✦ pin to add or dismiss it.'):tl('{n} AI ideas are waiting on the map. Select a ✦ pin to add or dismiss it.',{n:older});
  else if(older)$('ideas-text').textContent+=' '+(older===1?tl('1 from an earlier search is still on the map.'):tl('{n} from earlier searches are still on the map.',{n:older}));
  $('ideas-problem').textContent=problem||'';
  $('ideas-bar').classList.toggle('looking',Boolean(looking));
  $('ideas-all').textContent=all<left.size?tl('Add the {n} that fit together',{n:all}):tl('Add all {n}',{n:all});$('ideas-all').classList.toggle('hidden',Boolean(leg||around||looking)||all<2);
  $('ideas-more').textContent=problem?tl('Try again'):tl('More ideas');$('ideas-more').classList.toggle('hidden',Boolean(looking)||!featureOn('ai'));
  $('ideas-done').textContent=looking?tl('Stop looking'):left.size?tl('Clear all'):tl('Done');
}
function closeIdeas(){
  if(!state.ideas)return;
  if(!state.map&&state.drawer==='AI ideas')$('drawer').classList.add('hidden');
  state.ideas.looking?.abort();state.ideas.layer?.remove();state.ideas=null;$('ideas-bar').classList.add('hidden');$('ideas-bar').innerHTML='';document.body.classList.remove('has-ideas');
}
// Ideas are saved with their trip until someone adds, dismisses, saves or clears them, so every device shows the same ones.
// Per trip, what the server hasn't been told yet: each place's idea, or null once it is gone. What fails is sent with the next sync.
const ideaChanges=new Map();
let ideaSending=null,ideaChange=0;
function noteIdea(ideas,i,waiting){
  const {tripId}=ideas,s=ideas.stops[i],{id,approximate,eateries}=s.place;ideaChange++;
  if(!ideaChanges.has(tripId))ideaChanges.set(tripId,new Map());
  ideaChanges.get(tripId).set(id,waiting?{id,dayNumber:ideaDay(s)||1,...(approximate?{approximate}:{}),...(eateries?{eateries}:{}),...ideaStop(s)}:null);
  sendIdeas();
}
const sendIdeas=()=>ideaSending??=(async()=>{
  await null; // what is noted together goes together
  for(const [tripId,changes] of ideaChanges){
    while(changes.size){
      const batch=[...changes].slice(0,50);
      try{await api('/api/trips/'+encodeURIComponent(tripId)+'/ideas',json('PATCH',{save:batch.map(x=>x[1]).filter(Boolean),remove:batch.filter(x=>!x[1]).map(x=>x[0])}));}
      catch(err){if(![400,403,404,413].includes(err.status))return;} // no signal: kept. Refused: it never will be saved
      for(const [id,idea] of batch)if(changes.get(id)===idea)changes.delete(id);
    }
    ideaChanges.delete(tripId);
  }
})().finally(()=>{ideaSending=null;});
// Brings the map in line with the ideas saved with the trip: another device may have found, added or dismissed some.
async function syncIdeas(){
  const {trip,ideas}=state,busy=()=>state.trip?.id!==trip.id||state.ideas!==ideas||ideas?.looking||ideas?.saving||state.alt;
  // shortcut: without a map there are no pins, so waiting ideas aren't shown there.
  if(!trip||!state.map||window.tripShared||viewOnly()||busy())return;
  await sendIdeas();
  const change=ideaChange;let saved;
  if(ideaChanges.has(trip.id))return;
  try{({ideas:saved}=await api('/api/trips/'+encodeURIComponent(trip.id)+'/ideas'));}catch{return;}
  if(busy()||change!==ideaChange)return;
  // One already added is a stop, even if the device that added it couldn't say so.
  const added=new Set([...state.stops.values()].flat().map(x=>x.stop.placeId));
  const waiting=saved.filter(x=>!added.has(x.id)).map(({id,dayNumber,approximate,eateries,name,category,durationMinutes,location,description,details})=>({
    place:{id,name,category,location,...details,...(description?{description}:{}),...(approximate?{approximate}:{}),...(eateries?{eateries}:{})},durationMinutes,dayNumber:Math.min(dayNumber,state.days.length||1),kept:true}));
  if(!ideas){if(waiting.length&&!['completed','archived'].includes(trip.status)){openIdeas({tripId:trip.id,params:{as:'ideas'},waiting});loadPlacePhotos(waiting.map(x=>x.place),state.ideas.note);}return;}
  const ids=new Set(saved.map(x=>x.id)),gone=[...ideas.left].filter(i=>!ids.has(ideas.stops[i].place.id));
  gone.forEach(i=>takeIdea(ideas,i));
  const had=ideas.stops.length;waiting.forEach(s=>foundIdea(ideas,s,had));
  if(ideas.stops.length>had)loadPlacePhotos(ideas.stops.slice(had).map(x=>x.place),ideas.note);
  if(!ideas.left.size&&gone.length)closeIdeas();else if(gone.length||ideas.stops.length>had)countIdeas();
  if(gone.length)await selectTrip(trip.id); // some may be stops now
}
// A new search may have started while an idea was being saved; it isn't left waiting there.
function forgetKept(ideas,place){
  const now=state.ideas;if(!now||now===ideas)return;
  const i=now.stops.findIndex(s=>s.kept&&s.place.id===place.id);if(now.left.has(i)){removeIdea(now,i);countIdeas();}
}
function removeIdea(ideas,i){noteIdea(ideas,i,false);takeIdea(ideas,i);}
function takeIdea(ideas,i){ideas.left.delete(i);if(ideas.pins[i])ideas.pins[i].remove();else document.querySelector('[data-idea="'+i+'"]')?.remove();}
// Takes an idea off the map once it is added or dismissed. The next one gets the keyboard's focus.
function dropIdea(i){
  const ideas=state.ideas;removeIdea(ideas,i);
  countIdeas();
  if(!ideas.left.size)return; // the bar stays, to ask for more
  const next=[...ideas.left].find(n=>n>i)??[...ideas.left][0];
  if(!state.map)return;
  ideas.pins[next].marker.getElement().focus({preventScroll:true});
  // Opening a card can push the other pins off a phone's map. Otherwise the map holds still.
  keepIdeasInView(ideas);
}
// Cut to the lengths a stop can have.
const ideaStop=({place:p,durationMinutes})=>({name:p.name.slice(0,120),category:p.category,durationMinutes,location:{...p.location,label:p.location.label.slice(0,300)},...(p.description?{description:p.description}:{}),details:placeDetails(p)});
// Places kept for another trip, newest last, each a stop's fields under its place's id. Add stop lists them on every trip.
const MAX_SAVED_PLACES=200; // as in server/preferences.ts
const savedPlaces=()=>Array.isArray(prefs.savedPlaces)?prefs.savedPlaces:[];
// The whole list is saved at once, so what another device changed is fetched first.
async function changeSavedPlaces(change){await syncPrefs().catch(()=>{});savePref('savedPlaces',change(savedPlaces()));}
const forgetPlace=id=>changeSavedPlaces(list=>list.filter(x=>x.id!==id));
async function saveIdeaForLater(i,card){
  const ideas=state.ideas,s=ideas.stops[i],{id}=s.place;
  if(savedPlaces().length>=MAX_SAVED_PLACES&&!savedPlaces().some(x=>x.id===id)){card.querySelector('.form-error').textContent=tl('You have {n} saved places, which is the most Trip keeps. Remove one in Add stop first.',{n:MAX_SAVED_PLACES});return;}
  ideas.saving=true;
  await changeSavedPlaces(list=>[...list.filter(x=>x.id!==id),{id,...ideaStop(s)}]);
  ideas.saving=false;
  if(state.ideas===ideas)dropIdea(i);else forgetKept(ideas,s.place);
  toast('Saved for another trip');
}
// Saves an idea as a stop. Throws when nothing was saved; otherwise gives its day and what went wrong after that, if anything.
async function saveIdea(ideas,i){
  const {tripId}=ideas,s=ideas.stops[i],{place:p}=s,n=ideaDay(s),path=()=>'/api/trips/'+encodeURIComponent(tripId)+'/days/'+encodeURIComponent(day.id);
  let day=ideas.days.find(d=>d.dayNumber===n),made=false,problem;
  if(!day)ideas.days.push(day={dayNumber:n,id:state.days[n-1]?.id,stops:[]});
  if(!state.days.some(d=>d.id===day.id)){await growDays(n);if(state.trip?.id!==tripId)throw new Error(tl('Another trip was opened, so this wasn’t added.'));day.id=state.days[n-1].id;}
  if(day.startTime){await api(path(),json('PATCH',{startTime:day.startTime}));day.startTime='';if(state.trip?.id!==tripId)throw new Error(tl('Another trip was opened, so this wasn’t added.'));}
  const before=ideaPlace(ideas,i,day);
  try{
    const [id]=await insertStops(day.id,before?{toStopId:before}:undefined,[{placeId:p.id,...ideaStop(s),notes:''}],()=>{made=true;});
    ideas.added.set(i,id);forgetKept(ideas,p);
    // The next idea is placed among the stops as they are now.
    const {stops}=await api(path()+'/stops');
    if(state.trip?.id===tripId)state.stops.set(day.id,stops);
  }catch(err){if(!made)throw err;problem=err;}
  return {dayId:day.id,problem};
}
async function addIdea(i,card){
  const ideas=state.ideas,{tripId}=ideas;if(ideas.saving)return;
  const buttons=[...card.querySelectorAll('button,select'),...$('ideas-bar').querySelectorAll('#ideas-all,#ideas-more')],wait=on=>{ideas.saving=on;buttons.forEach(b=>{b.disabled=on;});};wait(true);
  let saved,problem;
  try{saved=await saveIdea(ideas,i);}
  catch(err){wait(false);card.querySelector('.form-error').textContent=err.message;return;}
  problem=saved.problem;
  if(state.trip?.id!==tripId)return;
  try{refreshLegs(saved.dayId);if(state.trip?.id===tripId)await selectTrip(tripId);}catch(err){problem=err;}
  wait(false);
  if(state.ideas===ideas)dropIdea(i);
  const id=ideas.added.get(i);
  if(id&&state.trip?.id===tripId)document.querySelector('[data-stop="'+CSS.escape(id)+'"]')?.scrollIntoView({block:'center'});
  toast(problem?problem.message:'Stop added');
}
// Adds what is left, in the order of the plan. It stops at the first one that can't be saved; the rest stay on the map.
async function addAllIdeas(){
  const ideas=state.ideas,{tripId}=ideas;if(ideas.saving)return;
  const button=$('ideas-all'),adding=ideasToAdd(ideas),days=new Set(),still=()=>state.ideas===ideas&&state.trip?.id===tripId;
  ideas.saving=true;button.disabled=true;state.map?.closePopup();
  let n=0,problem;
  for(const i of adding.sort((a,b)=>ideaDay(ideas.stops[a])-ideaDay(ideas.stops[b])||a-b)){
    button.textContent=tl('Adding {n} of {total}…',{n:n+1,total:adding.length});
    try{const saved=await saveIdea(ideas,i);days.add(saved.dayId);problem=saved.problem;n++;removeIdea(ideas,i);}catch(err){problem=err;}
    if(problem||!still())break;
  }
  if(state.trip?.id===tripId&&n)try{for(const id of days)refreshLegs(id);if(state.trip?.id===tripId)await selectTrip(tripId);}catch(err){problem=err;}
  ideas.saving=false;button.disabled=false;
  if(state.ideas===ideas){if(ideas.left.size)countIdeas();else{closeIdeas();fitRoute();}}
  toast(problem?problem.message:n===1?'Stop added':tl('{n} stops added',{n}));
}
document.addEventListener('click',e=>{
  const card=e.target.closest?.('[data-idea]');if(!card||!state.ideas||state.ideas.saving)return;
  const i=Number(card.dataset.idea);
  if(e.target.closest('[data-idea-dismiss]'))dropIdea(i);else if(e.target.closest('[data-idea-later]'))saveIdeaForLater(i,card);else if(e.target.closest('[data-idea-add]'))addIdea(i,card);
});
document.addEventListener('change',e=>{
  const card=e.target.matches?.('[data-idea-day]')&&e.target.closest('[data-idea]');if(!card||!state.ideas)return;
  const i=Number(card.dataset.idea),stop=state.ideas.stops[i],pin=state.ideas.pins[i];
  stop.toDay=Number(e.target.value);noteIdea(state.ideas,i,true);card.querySelector('[data-idea-when]').innerHTML=ideaWhen(i);
  if(pin)pin.marker.getElement().innerHTML=ideaPin(stop);
});
// Not while someone types or drives: a change made elsewhere loads the trip again.
const checkIdeas=()=>{if(!document.hidden&&!$('editor').open&&drive.watch==null&&$('drawer').classList.contains('hidden'))syncIdeas();};
setInterval(checkIdeas,30000);
document.addEventListener('visibilitychange',checkIdeas);
function bindAiExamples(){document.querySelectorAll('[data-example]').forEach(b=>b.addEventListener('click',()=>{const t=$(b.dataset.example);t.value=b.textContent;t.focus();}));}
// given: details from the New trip dialog. They win over what the AI reads in the request.
function bindAiTrip(given={}){
  bindAiExamples();
  let trip=null; // made once, however often it is tried again
  $('ai-trip-form').addEventListener('submit',async event=>{
    event.preventDefault();
    const prompt=$('ai-trip-prompt').value.trim(),button=$('ai-trip-go'),error=$('ai-trip-error'),home=prefs.home;
    const enough=given.back&&given.end&&(given.start||home);
    if(!prompt&&!enough)return;
    button.disabled=true;error.textContent='';
    const step=text=>{button.textContent=text;};
    try{
      if(!trip){
        step(tl('Reading your trip…'));
        const {brief}=prompt?await api('/api/ai/trip-brief',json('POST',{prompt})):{brief:{name:tl('{place} and back',{place:shortPlace(given.end)}),days:1}};
        const find=async name=>{
          step(tl('Finding {place}…',{place:name}));
          const p=((await api('/api/providers/geocode',json('POST',{query:name,limit:1}))).data||[])[0];
          if(!p)throw new Error(tl('Couldn’t find {place} on the map. Name a town or landmark near it.',{place:name}));
          return {label:p.label,latitude:p.latitude,longitude:p.longitude};
        };
        const start=given.start||(brief.start?await find(brief.start):home);
        if(!start)throw new Error(tl('Say where the trip starts, or set your home in Settings.'));
        // With a destination filled in, a place named in the request is only somewhere to look for stops, so not finding it is fine.
        const place=given.back&&given.end?given.end:brief.destination?await find(brief.destination).catch(err=>{if(given.end)return null;throw err;}):null;
        step(tl('Setting up the trip…'));
        const end=given.back?null:given.end||(brief.returnToStart?null:place),loop=!end||samePlace(start,end),days=daySpan(given.startDate,given.endDate)||brief.days;
        // Dirt or sealed roads asked for in the prompt, unless the first vehicle needs better roads than that.
        const preferences=newTripPreferences(),asked={unsealed:'unsealed_preferred',sealed:'sealed_preferred'}[brief.roads];
        if(asked)preferences.roadSurface=strictestSurface(asked,prefs.vehicles[0]);
        ({trip}=await api('/api/trips',json('POST',{name:given.name||brief.name,...(given.startDate?{startDate:given.startDate}:{}),...(given.endDate?{endDate:given.endDate}:{}),startLocation:start,...(loop?{}:{endLocation:end}),preferences})));
        // Without the round trip ticked, a day trip's destination is one of the ideas instead.
        await addTripDays(trip.id,days,loop&&!samePlace(start,place)?place:null,given.back&&given.end?brief.stayMinutes??defaultVisit():undefined);
      }
      await loadTrips();await selectTrip(trip.id);
      step(tl('Planning the stops…'));
      findIdeas(trip.id,prompt);
    }catch(err){
      // With the trip made and open, its own form carries on from here.
      if(trip&&state.trip?.id===trip.id&&button.isConnected){
        state.aiRequest={tripId:trip.id,prompt};
        if($('drawer').classList.contains('hidden'))toast(err.message);else{openAi();$('ai-error').textContent=err.message;}
        return;
      }
      error.textContent=err.message;button.disabled=false;button.textContent=tl('Try again');
    }
  });
}
// Photos of stops, from Wikimedia Commons. Kept by place: a list once known, false after a failure.
const photoName=place=>place.eateries?place.location.label:place.name; // "Lunch in Daylesford" is pictured by the town
const photoKey=place=>photoName(place)+'|'+place.location.latitude+','+place.location.longitude;
const placePhotosHtml=place=>(state.placePhotos.get(photoKey(place))||[]).map(p=>'<a class="ai-photo" href="'+esc(p.pageUrl)+'" target="_blank" rel="noopener noreferrer"><img src="'+esc(p.thumbUrl)+'" alt="'+esc(p.title)+'" loading="lazy" referrerpolicy="no-referrer"><small>'+esc(p.author?tl('{author}, {license}',{author:p.author,license:p.license}):p.license)+'</small></a>').join('');
// Looks up one place's photos and shows them wherever it is on screen. False when photos are switched off.
async function findPhotos(place){
  let on=true;
  try{state.placePhotos.set(photoKey(place),(await api('/api/providers/photos',json('POST',{label:photoName(place).slice(0,200),latitude:place.location.latitude,longitude:place.location.longitude}))).data||[]);}
  catch(err){if(featureOff(err))on=false;else state.placePhotos.set(photoKey(place),false);}
  document.querySelectorAll('[data-place-photos]').forEach(box=>{if(box.dataset.placePhotos===place.id){box.innerHTML=placePhotosHtml(place);box.classList.remove('loading');}});
  return on;
}
async function loadPlacePhotos(places,note){
  if(!featureOn('photos')||googleOn()&&state.map)return; // with Google, Wikimedia is only asked when Google has nothing
  const missing=places.filter(place=>!state.placePhotos.get(photoKey(place)));
  if(missing.length)note.textContent=tl('Looking for photos of each stop…');
  // One at a time, as Wikimedia asks of apps. Stops when the ideas are closed.
  for(const place of missing){
    if(!(await findPhotos(place))){if(note.isConnected)note.textContent='';return;}
    if(!note.isConnected)return;
  }
  const failed=places.some(place=>state.placePhotos.get(photoKey(place))===false),any=places.some(place=>state.placePhotos.get(photoKey(place))?.length);
  note.textContent=failed?tl('Some photos couldn’t be loaded.'):any?'':tl('Wikimedia Commons has no photos of these stops. Google Maps may have some.');
  if(failed){note.insertAdjacentHTML('beforeend',' <button type="button" class="text-button">'+esc(tl('Try again'))+'</button>');note.querySelector('button').addEventListener('click',()=>loadPlacePhotos(places,note));}
}
// The trip's Garage car. Garage doesn't say which units it records in, so they are chosen with the car.
const carBase=()=>'/api/trips/'+encodeURIComponent(state.trip.id)+'/garage-vehicle';
async function linkCar(base,garageId,was=null){const [distanceUnit,volumeUnit]=(await garageUnits(was?.linked?was.distanceUnit+':'+was.volumeUnit:'')).value.split(':');return api(base,json('PUT',{carId:garageId,distanceUnit,volumeUnit}));}
// The trip's vehicle and its Garage link go together: a car from Garage is linked, and any other vehicle ends the link.
async function setTripCar(vehicle){if(featureOn('garage'))state.car=vehicle.garageId?await linkCar(carBase(),vehicle.garageId,state.car):await api(carBase(),{method:'DELETE'});}
async function loadCar(){const trip=state.trip,id=trip?.id,base=trip&&carBase();let car=trip&&featureOn('garage')?await api(base).catch(()=>null):null;
  // A new trip takes the person's first vehicle; someone else's trip isn't given it. When that came from Garage it is linked too, or its jobs would never reach the checklist.
  if(car&&!car.linked&&!car.declined&&state.trip?.id===id&&(['owner',undefined].includes(state.access?.[id])||state.unowned?.includes(id))&&!['completed','archived'].includes(trip.status)){
    const mine=tripVehicle();if(mine?.garageId)car=await linkCar(base,mine.garageId).catch(()=>({linked:false,unreachable:mine.name}));}
  if(state.trip?.id===id){state.car=car;state.garage=null;render();if(car?.linked)await loadGarageList().catch(()=>{});}}
// The car's Garage jobs and the reminders this trip runs into, read fresh from Garage each time.
const garageList=()=>state.car?.linked&&state.garage?.tripId===state.trip?.id&&state.garage.garageCarId===state.car.carId?state.garage:null;
async function loadGarageList(){
  const id=state.trip.id,margin=Number(prefs.dueMargin)||0;
  const list=await api('/api/trips/'+encodeURIComponent(id)+'/garage-checklist?marginKm='+(prefs.distance==='mi'?margin*1.609344:margin).toFixed(1));
  if(state.trip?.id===id){state.garage=list;renderLifecycle();}
}
// The jobs that matter to this trip: they limit driving, or are due by about the end of it.
const tripJob=t=>Boolean(t.drivingRestriction||t.reminder);
// Garage's names for its driving limits.
const driveLimit=drive=>drive==='Around the block'?tl('short trips only, no highway'):drive==='Moving in garage'?tl('not road-safe'):drive;
function dueText(r,unit){
  const at=r.dueOdometer===null?'':Number(r.dueOdometer).toLocaleString()+' '+unit,date=r.dueDate?new Date(r.dueDate+'T12:00').toLocaleDateString():'';
  const say={overdue_date:()=>tl('Due {date}, before this trip',{date}),due_during_trip:()=>tl('Due {date}, during this trip',{date}),due_soon:()=>tl('Due {date}, soon after this trip',{date}),due_by_date:()=>tl('Due {date}',{date}),soon_in_garage:()=>tl('Due soon: {when}',{when:[date,at].filter(Boolean).join(' · ')}),
    overdue_odometer:()=>tl('Overdue, was due at {distance}',{distance:at}),due_by_odometer:()=>tl('Due at {distance}, during this trip',{distance:at}),due_within_margin:()=>tl('Due at {distance}, soon after this trip',{distance:at})};
  return r.reasons.map(k=>say[k]?.()).filter(Boolean).join(' · ');
}
// After the trip: what Trip can add to the car in Garage, shown first. Nothing is sent until the button is pressed.
async function openGarageReturn(failed=''){
  const id=state.trip.id,base='/api/trips/'+encodeURIComponent(id)+'/garage-return';
  showDrawer('Send to Garage','<p class="muted">'+esc(tl('Reading the car from Garage…'))+'</p>');
  let r;try{r=await api(base);}catch(err){if(state.drawer==='Send to Garage')showDrawer('Send to Garage','<p class="form-error" role="alert">'+esc(failed||err.message)+'</p>');return;}
  if(state.drawer!=='Send to Garage'||state.trip?.id!==id)return;
  const ahead=r.endOdometer&&r.endOdometer>(r.currentOdometer||0);
  showDrawer('Send to Garage','<p class="muted">'+esc(tl('Check what goes to {car}. Nothing is sent until you press Send.',{car:r.carLabel}))+'</p><form id="garage-return-form" class="ai-controls">'
    +(r.fillUps.length?r.fillUps.map(f=>{const what=fillText(f.volume,f.odometer,r.volumeUnit,r.distanceUnit),more=[new Date(f.date+'T12:00').toLocaleDateString(),money(f.cost),f.full?tl('full tank'):tl('part tank'),f.note].filter(Boolean).join(' · ');
      return f.sent?'<div class="checklist-item"><span>✓ '+esc(what)+'<small class="garage-note">'+esc(more)+' · '+esc(tl('already in Garage'))+'</small></span></div>':'<div class="checklist-item"><label class="fill-row"><input type="checkbox" data-fill="'+esc(f.id)+'" checked> <span>'+esc(what)+'<small class="garage-note">'+esc(more)+'</small></span></label></div>';}).join('')
      :'<p class="muted">'+esc(tl('No fill-ups were logged on this trip. Add one as a fuel cost in the journal.'))+'</p>')
    +'<label>'+esc(tl('Odometer after the trip, {unit}',{unit:r.distanceUnit}))+'<input id="garage-return-odo" type="number" min="1" step="1" value="'+(ahead?r.endOdometer:'')+'"></label><small class="muted">'+esc(r.currentOdometer?tl('Garage has {distance} now. Leave empty to send no reading.',{distance:r.currentOdometer.toLocaleString()+' '+r.distanceUnit}):tl('Leave empty to send no reading.'))+'</small>'
    +'<p id="garage-return-error" class="form-error" role="alert">'+esc(failed)+'</p><button class="primary-button" id="garage-return-send">'+esc(tl('Send'))+'</button></form>');
  $('garage-return-form').addEventListener('submit',async e=>{
    e.preventDefault();const fillUpIds=[...document.querySelectorAll('[data-fill]:checked')].map(b=>b.dataset.fill),odo=$('garage-return-odo').value;
    if(!fillUpIds.length&&!odo){$('garage-return-error').textContent=tl('Choose something to send.');return;}
    $('garage-return-send').disabled=true;
    try{
      const done=await api(base,json('POST',{carId:r.carId,fillUpIds,...(odo?{odometer:Number(odo)}:{})}));
      if(odo&&!done.odometerSent&&!done.sentFillUps){await openGarageReturn(tl('Nothing changed: Garage already has this reading or a higher one.'));return;}
      $('drawer').classList.add('hidden');toast(tl('Sent to {car} in Garage.',{car:r.carLabel}));
    }catch(err){await openGarageReturn(err.message);}
  });
}
function garageChecklist(list,error){
  if(!state.car?.linked&&!state.car?.unreachable)return '';
  const row=(item,note,done,warn)=>'<div class="checklist-item"><span>'+(done?'<span aria-label="'+esc(tl('Done'))+'">✓</span> <s>'+esc(item.title)+'</s>':esc(item.title))+(note?'<small class="'+(warn?'leg-warn':'garage-note')+'">'+esc(note)+'</small>':'')+'</span>'+(item.url?'<a class="export-link" href="'+esc(item.url)+'" target="_blank" rel="noopener noreferrer" aria-label="'+esc(tl('Open {item} in Garage',{item:item.title}))+'">'+esc(tl('Garage ↗'))+'</a>':'')+'</div>';
  const job=t=>row(t,[t.drivingRestriction?'⚠ '+driveLimit(t.drivingRestriction):'',t.reminder?dueText(t.reminder,list.distanceUnit):t.dueDate?tl('Target date {date}',{date:new Date(t.dueDate+'T12:00').toLocaleDateString()}):''].filter(Boolean).join(' · '),false,!!t.drivingRestriction),other=list?list.openTasks.filter(t=>!tripJob(t)):[];
  const rows=list?[...list.openTasks.filter(tripJob).map(job),...list.dueReminders.map(r=>row(r,dueText(r,list.distanceUnit))),...list.closedTasks.map(t=>row(t,'',true))]:[];
  return '<section class="garage-list"><h3>'+esc(tl('{car} in Garage',{car:state.car.carLabel||state.car.unreachable}))+'</h3>'+(error?'<p class="muted">'+esc(tl('Garage can\'t be reached right now, so its jobs aren\'t shown.'))+'</p>':rows.length?'<p class="muted">'+esc(tl('Finish these in Garage. They are ticked here the next time you open the checklist.'))+'</p>'+rows.join(''):'<p class="muted">'+esc(tl('Nothing limits driving or falls due around this trip.'))+'</p>')+(other.length?'<details><summary>'+esc(tl('Other open jobs ({n})',{n:other.length}))+'</summary>'+other.map(job).join('')+'</details>':'')+'</section>';
}
async function openCar(){
  if(!state.trip){showDrawer('Car','<div class="empty-state">'+esc(tl('Create a trip before choosing a car.'))+'</div>');return;}
  const tripId=state.trip.id,car=state.car?.linked?state.car:null;
  showDrawer('Car','<p class="muted">'+esc(tl('Loading cars from Garage…'))+'</p>');
  let cars=[],error='';
  const [units]=featureOn('garage')?await Promise.all([garageUnits(car?car.distanceUnit+':'+car.volumeUnit:''),api('/api/garage/vehicles?units=km&volume=L').then(r=>{cars=r.vehicles;},err=>{error=err.message;})]):[{options:[],value:''}];
  if(state.drawer!=='Car'||state.trip?.id!==tripId)return;
  if(car&&!cars.some(v=>v.id===car.carId))cars.unshift({id:car.carId,label:car.carLabel});
  // A vehicle imported from Garage is listed once, as the Garage car it came from.
  const own=prefs.vehicles.filter(v=>!cars.some(c=>c.id===v.garageId)),using=tripVehicle();
  const chosen=car?'garage:'+car.carId:using&&(own.includes(using)?'own:'+using.id:'garage:'+using.garageId);
  const group=(label,options)=>options.length?'<optgroup label="'+esc(tl(label))+'">'+options.map(([value,name])=>'<option value="'+esc(value)+'"'+(value===chosen?' selected':'')+'>'+esc(name)+'</option>').join('')+'</optgroup>':'';
  showDrawer('Car','<p class="muted">'+esc(car||using?tl('This trip uses {car}.',{car:car?car.carLabel:using.name}):tl('Choose the car you\'re taking.'))+'</p>'
    +(car&&!car.available?'<p class="muted">'+esc(tl('Garage can\'t be reached right now, so the car\'s details aren\'t shown.'))+'</p>':'')
    +(own.length||cars.length?'<form id="car-form" class="ai-controls"><label>'+esc(tl('Car'))+'<select id="car-id">'+group('Your vehicles',own.map(v=>['own:'+v.id,v.name]))+group('Garage cars',cars.map(v=>['garage:'+v.id,v.label]))+'</select></label>'
      +'<label id="car-units-field">'+esc(tl('Garage records distance and fuel in'))+'<select id="car-units">'+units.options.map(o=>'<option value="'+o.value+'"'+(o.value===units.value?' selected':'')+'>'+esc(tl(o.label))+'</option>').join('')+'</select></label>'
      +'<p id="car-error" class="form-error" role="alert"></p><div class="person-actions"><button class="primary-button">'+esc(tl('Use this car'))+'</button>'+(car?'<button type="button" class="pill-button" id="car-remove">'+esc(tl('No car for this trip'))+'</button>':'')+'</div></form>':'')
    +(error?'<p class="muted">'+esc(tl('Garage cars aren\'t listed: {reason}',{reason:error}))+'</p>':'')
    +'<button type="button" class="text-button" id="car-settings">'+esc(tl('Add or change your vehicles'))+'</button>');
  $('car-settings').addEventListener('click',()=>{$('drawer').classList.add('hidden');openSettings();});
  const showUnits=()=>$('car-units-field').classList.toggle('hidden',!$('car-id').value.startsWith('garage:'));
  if($('car-form')){showUnits();$('car-id').addEventListener('change',showUnits);}
  $('car-form')?.addEventListener('submit',async e=>{
    e.preventDefault();const [distanceUnit,volumeUnit]=$('car-units').value.split(':'),picked=$('car-id').value,id=picked.slice(picked.indexOf(':')+1);
    try{
      if(picked.startsWith('own:')){await useOwnVehicle(own.find(v=>v.id===id));return;}
      state.car=await api(carBase(),json('PUT',{carId:id,distanceUnit,volumeUnit}));savePref('garageUnits',$('car-units').value);
      // A newly chosen car starts from its own economy and price, not what was typed for the last one.
      if(state.car.carId!==car?.carId)try{localStorage.removeItem('trip-fuel:'+tripId);}catch{}
      $('drawer').classList.add('hidden');render();loadGarageList().catch(()=>{});toast(tl('This trip uses {car}.',{car:state.car.carLabel}));}
    catch(err){$('car-error').textContent=err.message;}
  });
  $('car-remove')?.addEventListener('click',async()=>{try{state.car=await api(carBase(),{method:'DELETE'});try{localStorage.removeItem('trip-fuel:'+tripId);}catch{}$('drawer').classList.add('hidden');render();}catch(err){$('car-error').textContent=err.message;}});
}
// One of the person's own vehicles instead of a Garage car. Its road needs raise the trip's road setting, as in Trip settings.
async function useOwnVehicle(vehicle){
  const key='trip-fuel:'+state.trip.id,surface=state.trip.preferences.roadSurface,raised=strictestSurface(surface,vehicle);
  await setTripCar(vehicle);
  if(raised!==surface)Object.assign(state.trip,(await api('/api/trips/'+encodeURIComponent(state.trip.id),json('PATCH',{preferences:{roadSurface:raised}}))).trip);
  // Figures typed for another car don't carry over.
  let saved={};try{saved=JSON.parse(localStorage.getItem(key)||'{}');}catch{}
  if(saved?.vehicleId!==vehicle.id)try{localStorage.setItem(key,JSON.stringify({vehicleId:vehicle.id}));}catch{}
  $('drawer').classList.add('hidden');render();
  toast(raised!==surface?tl('{vehicle} needs sealed roads, so this trip keeps to them.',{vehicle:vehicle.name}):tl('This trip uses {car}.',{car:vehicle.name}));
}
async function openFuelEstimate(){
  if(!state.trip){showDrawer('Fuel estimate','<div class="empty-state">'+esc(tl('Create a trip before estimating fuel.'))+'</div>');return;}
  const tripId=state.trip.id,key='trip-fuel:'+tripId;
  let saved={};
  try{const parsed=JSON.parse(localStorage.getItem(key)||'{}');if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))saved=parsed;}catch{}
  // The trip's Garage car: its economy from full-tank fills and the last price paid, unless another vehicle was picked for this trip.
  let garage=null,garageError='';const car=state.car?.linked?state.car:null;
  if(car){
    showDrawer('Fuel estimate','<p class="muted">'+esc(tl('Loading fill-ups from Garage…'))+'</p>');
    try{const m=(await api(carBase()+'/fuel-summary')).metricInputs,unit={us_gal:'mpg_us',imp_gal:'mpg_uk'}[car.volumeUnit]||'l100';garage={unit,economy:m.consumptionLitresPer100Km?fromLitres(m.consumptionLitresPer100Km,unit):'',price:m.fuelPricePerLitre??'',grade:m.fuelGrade};}
    catch{garageError=tl('Garage can\'t be reached right now, so enter the figures yourself.');}
    if(state.drawer!=='Fuel estimate'||state.trip?.id!==tripId)return;
  }
  // An economy typed for this car in Settings beats an empty one from Garage.
  const useGarage=!!garage&&(saved.vehicleId==='garage'||!Object.keys(saved).length&&(garage.economy!==''||!tripVehicle()?.economy));
  if(saved.vehicleId==='garage'&&!garage)saved.vehicleId=tripVehicle()?.id;
  // What was used on this trip last time, else the first vehicle. Older saves held litres per 100 km only.
  const vehicle=useGarage?null:prefs.vehicles.find(v=>v.id===saved.vehicleId)||(saved.vehicleId||Number.isFinite(saved.consumptionLitresPer100Km)?null:tripVehicle());
  const unit=saved.unit||(useGarage?garage.unit:vehicle?.unit)||'l100';
  const economy=Number.isFinite(saved.economy)?saved.economy:Number.isFinite(saved.consumptionLitresPer100Km)?fromLitres(saved.consumptionLitresPer100Km,unit):useGarage?garage.economy:vehicleEconomy(vehicle);
  const price=Number.isFinite(saved.fuelPricePerLitre)?saved.fuelPricePerLitre:useGarage&&garage.price!==''?garage.price:prefs.fuelPrice;
  const unitOptions=u=>ECONOMY_UNITS.map(([k,l])=>'<option value="'+k+'"'+(u===k?' selected':'')+'>'+esc(tl(l))+'</option>').join('');
  showDrawer('Fuel estimate','<p class="muted">'+esc(tl('Pick a vehicle and enter the fuel price. The estimate uses the saved route distances across all trip days.'))+'</p><form id="fuel-estimate-form" class="ai-controls"><label>'+esc(tl('Vehicle'))+'<select id="fuel-vehicle">'+(garage?'<option value="garage"'+(useGarage?' selected':'')+'>'+esc(tl('{car} (Garage)',{car:car.carLabel}))+'</option>':'')+prefs.vehicles.map(v=>'<option value="'+esc(v.id)+'"'+(v===vehicle?' selected':'')+'>'+esc(v.name)+'</option>').join('')+'<option value=""'+(vehicle||useGarage?'':' selected')+'>'+esc(tl('Another vehicle'))+'</option></select></label><p id="fuel-garage" class="muted"></p><div class="fuel-economy"><label>'+esc(tl('Fuel economy'))+'<input id="fuel-consumption" type="number" min="0.1" step="any" required value="'+esc(economy)+'" placeholder="e.g. 8.5"></label><label>'+esc(tl('Unit'))+'<select id="fuel-unit">'+unitOptions(unit)+'</select></label></div><label><span id="fuel-price-label"></span><input id="fuel-price" type="number" min="0" step="any" required value="'+esc(pricePer(price,unit))+'" placeholder="'+(unit==='mpg_us'?'e.g. 3.50':'e.g. 1.85')+'"></label><button id="fuel-estimate-submit" class="primary-button" type="submit">'+esc(tl('Estimate fuel'))+'</button><p id="fuel-estimate-error" class="form-error" role="alert"></p></form><div id="fuel-estimate-result"></div>');
  // Electric units price energy per kWh; the server's sums are the same either way.
  // Going between litres and gallons converts the price; the price of electricity isn't the price of fuel, so that is left to the person.
  let priced=unit;
  const energyLabel=()=>{const next=$('fuel-unit').value,input=$('fuel-price');$('fuel-price-label').textContent=priceLabel(next);
    if(input.value!==''&&!isElectric(next)&&!isElectric(priced)&&(next==='mpg_us')!==(priced==='mpg_us'))input.value=pricePer(priceLitre(Number(input.value),priced),next);priced=next;};
  energyLabel();$('fuel-unit').addEventListener('change',energyLabel);
  const garageNote=()=>{$('fuel-garage').textContent=$('fuel-vehicle').value!=='garage'?garageError:garage.economy===''?tl('Garage needs two full-tank fill-ups to work out this car\'s economy, so enter it yourself.'):garage.price===''?tl('Economy from this car\'s fill-ups in Garage. No price is recorded there.'):tl('From this car\'s fill-ups in Garage. The price is the last one paid for {grade}. Change either figure to use your own.',{grade:garage.grade});};
  garageNote();
  $('fuel-vehicle').addEventListener('change',()=>{garageNote();if($('fuel-vehicle').value==='garage'){$('fuel-consumption').value=garage.economy;$('fuel-unit').value=garage.unit;energyLabel();if(garage.price!=='')$('fuel-price').value=pricePer(garage.price,garage.unit);return;}const v=prefs.vehicles.find(x=>x.id===$('fuel-vehicle').value);if(!v)return;$('fuel-consumption').value=vehicleEconomy(v);$('fuel-unit').value=v.unit;energyLabel();});
  $('fuel-estimate-form').addEventListener('submit',async event=>{
    event.preventDefault();
    const entered=Number($('fuel-consumption').value),unit=$('fuel-unit').value,consumption=toLitres(entered,unit),shownPrice=Number($('fuel-price').value),fuelPrice=priceLitre(shownPrice,unit);
    if(!Number.isFinite(consumption)||consumption<=0||!Number.isFinite(fuelPrice)||fuelPrice<0){$('fuel-estimate-error').textContent=tl('Enter a positive consumption value and a non-negative fuel price.');return;}
    // Figures left as Garage gave them aren't saved or sent, so the next estimate follows the latest fill-ups.
    const fromGarage=$('fuel-vehicle').value==='garage',ownEconomy=!fromGarage||entered!==garage.economy||unit!==garage.unit,ownPrice=!fromGarage||shownPrice!==pricePer(garage.price,unit);
    const button=$('fuel-estimate-submit'),errorElement=$('fuel-estimate-error'),resultElement=$('fuel-estimate-result');button.disabled=true;button.textContent=tl('Calculating…');errorElement.textContent='';
    try{
      const result=await api('/api/trips/'+encodeURIComponent(tripId)+'/fuel-estimate',json('POST',{...(ownEconomy?{consumptionLitresPer100Km:consumption}:{}),...(ownPrice?{fuelPricePerLitre:fuelPrice}:{})}));
      try{localStorage.setItem(key,JSON.stringify(fromGarage?{vehicleId:'garage',...(ownEconomy?{economy:entered,unit}:{}),...(ownPrice?{fuelPricePerLitre:fuelPrice}:{})}:{vehicleId:$('fuel-vehicle').value,economy:entered,unit,fuelPricePerLitre:fuelPrice}));}catch{}
      const estimate=result.fuelEstimate;
      const ev=isElectric(unit),gallons=unit==='mpg_us',amount=(Number(estimate.estimatedLitres)/(gallons?3.785411784:1)).toFixed(1);
      resultElement.innerHTML='<div class="history-item"><strong>'+esc(ev?tl('Estimated trip energy'):tl('Estimated trip fuel'))+'</strong><p>'+esc(tl('{distance} across {legs} route legs',{distance:fmtDist(Number(estimate.distanceKm)*1000),legs:estimate.routeLegCount}))+'</p><p>'+esc(ev?tl('{n} kWh of charging',{n:amount}):gallons?tl('{n} US gallons of fuel',{n:amount}):tl('{n} L of fuel',{n:amount}))+'</p><p><strong>'+esc(tl('Estimated cost: {cost}',{cost:prefs.currency+Number(estimate.estimatedCost).toFixed(2)}))+'</strong></p><p class="muted">'+esc(tl('Cost uses the same currency unit as the price entered.'))+'</p></div>';
    }catch(error){errorElement.textContent=error.message;}
    finally{button.disabled=false;button.textContent=tl('Estimate fuel');}
  });
}
function exportTrip(){if(!state.trip)return;const day=state.days.find(d=>d.id===state.filter);const query=day?'?days='+day.dayNumber:'';const base='/api/trips/'+encodeURIComponent(state.trip.id)+'/exports/';const formats=[['Google My Maps CSV','Ordered stop pins for import into Google My Maps.','google-maps.csv','Download CSV ↗'],['KML','Trip stops and itinerary structure.','itinerary.kml','Download KML ↗'],['KMZ','Packaged KML itinerary.','itinerary.kmz','Download KMZ ↗'],['GPX','Stops and saved driving routes for GPS apps.','itinerary.gpx','Download GPX ↗'],['iCalendar','Scheduled stops as calendar events.','itinerary.ics','Download iCalendar ↗'],['JSON','Portable copy of the itinerary with routes and visit details.','itinerary.json','Download JSON ↗']];showDrawer('Export itinerary','<p class="muted">'+esc(day?tl('Exporting day {n} only. Choose All days to export the whole trip.',{n:day.dayNumber}):tl('Exporting the whole trip. Choose a day above to export only that day.'))+'</p>'+formats.map(([name,text,file,label])=>'<div class="history-item"><strong>'+esc(tl(name))+'</strong><p>'+esc(tl(text))+'</p><a class="export-link" href="'+base+file+query+'">'+esc(tl(label))+'</a></div>').join(''));}
// Checklist templates: a few built in, plus the person's own (saved like other Settings). Changing a built-in one hides it and saves the changed copy.
// Written as tl() calls so the translation scanner finds each line.
const PACKING={camping:()=>[tl('Camping'),tl('Tent and pegs'),tl('Sleeping bags'),tl('Camp stove and gas'),tl('Head torches'),tl('Water containers'),tl('First aid kit'),tl('Insect repellent')],photography:()=>[tl('Photography'),tl('Camera batteries, charged'),tl('Spare memory cards'),tl('Lens cloth'),tl('Tripod'),tl('Polarising filter'),tl('Power bank')],weekend:()=>[tl('A weekend away'),tl('Phone charger'),tl('Toiletries'),tl('Change of clothes'),tl('Snacks and water'),tl('Sunscreen'),tl('Driver\'s licence')]};
const hiddenTemplates=()=>Array.isArray(prefs.packingHidden)?prefs.packingHidden:[];
const templates=()=>[...Object.keys(PACKING).filter(k=>!hiddenTemplates().includes(k)).map(k=>{const [name,...items]=PACKING[k]();return {name,items,builtIn:k};}),...(Array.isArray(prefs.packingLists)?prefs.packingLists:[])];
const sameName=(a,b)=>a.trim().toLowerCase()===b.trim().toLowerCase();
// Puts next in place of old. Either can be null: to add one, or to delete one.
function saveTemplate(old,next){
  const lists=(Array.isArray(prefs.packingLists)?prefs.packingLists:[]).slice(),at=old&&!old.builtIn?lists.findIndex(l=>l.name===old.name):-1;
  if(at>=0)lists.splice(at,1,...(next?[next]:[]));else if(next)lists.push(next);
  savePref('packingLists',lists);
  if(old?.builtIn)savePref('packingHidden',[...hiddenTemplates(),old.builtIn]);
}
// t: the template to change, or null for a new one. items: what a new one starts with.
function editTemplate(t,items=[],name='',then=renderSettings){
  openEditor(t?'Edit checklist template':'New checklist template',[{name:'name',label:'Name',required:true,full:true,value:t?.name||name},{name:'items',label:'Items (one per line)',type:'textarea',full:true,value:(t?.items||items).join('\n')}],values=>{
    const name=values.name.trim(),list=values.items.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
    if(!name)throw new Error(tl('Give the template a name.'));
    if(name.length>80)throw new Error(tl('Keep the name to 80 characters.'));
    if(templates().some(x=>x.name!==t?.name&&sameName(x.name,name)))throw new Error(tl('You already have a template called {name}.',{name}));
    if(!list.length)throw new Error(tl('Add at least one item.'));
    if(list.length>200)throw new Error(tl('A checklist holds up to 200 items.'));
    if(list.some(x=>x.length>240))throw new Error(tl('Keep each item to 240 characters.'));
    if(!t&&templates().length>=100)throw new Error(tl('You can keep up to 100 templates. Delete one first.'));
    saveTemplate(t,{name,items:list});toast(tl('Saved {name}.',{name}));then();
  });
}
function packingRow(items){
  const all=templates();
  return '<form id="packing-form" class="search-row packing-form">'+(all.length?'<select id="packing-list" aria-label="'+esc(tl('Checklist template'))+'">'+all.map((l,i)=>'<option value="'+i+'">'+esc(l.name)+'</option>').join('')+'</select><button class="secondary-button">'+esc(tl('Add this list'))+'</button>':'')+(items.length?'<button type="button" id="packing-save" class="secondary-button">'+esc(tl('Save as a template'))+'</button>':'')+'<button type="button" id="packing-edit" class="text-button">'+esc(tl('Edit templates'))+'</button></form>';
}
// Reads the car's jobs again, first linking a car that couldn't be reached last time. Answers whether Garage is out of reach.
async function garageForChecklist(){if(state.car?.unreachable)await loadCar();if(state.car?.unreachable)return true;return state.car?.linked?loadGarageList().then(()=>false,()=>true):false;}
async function openChecklist(){if(!state.trip){showDrawer('Checklist','<div class="empty-state">'+esc(tl('Create a trip before adding a checklist.'))+'</div>');return;}const base='/api/trips/'+encodeURIComponent(state.trip.id)+'/checklist';const [{items},garageDown]=await Promise.all([api(base),garageForChecklist()]);const done=items.filter(i=>i.completedAt).length;state.checklist={trip:state.trip.id,done,total:items.length};if(!$('get-ready').classList.contains('hidden'))renderReady();showDrawer('Checklist',garageChecklist(garageDown?null:garageList(),garageDown)+(items.length?'<p class="muted">'+esc(tl('{done} of {total} done',{done,total:items.length}))+'</p>'+items.map(i=>'<div class="checklist-item"><label><input type="checkbox" data-check-id="'+esc(i.id)+'"'+(i.completedAt?' checked':'')+'> <span>'+esc(i.text)+'</span></label><button class="mini-button danger" data-remove-check="'+esc(i.id)+'" aria-label="'+esc(tl('Remove {item}',{item:i.text}))+'">⚠ '+esc(tl('Remove'))+'</button></div>').join(''):'<div class="empty-state">'+esc(tl('Nothing on the checklist yet.'))+'</div>'),'<form id="checklist-form" class="search-row checklist-form"><input id="checklist-text" maxlength="240" required placeholder="'+esc(tl('Add an item, such as Pack camera batteries'))+'" aria-label="'+esc(tl('New checklist item'))+'"><button class="primary-button">'+esc(tl('＋ Add'))+'</button></form>'+packingRow(items));
  $('checklist-form').addEventListener('submit',async e=>{e.preventDefault();try{await api(base,json('POST',{text:$('checklist-text').value}));await openChecklist();$('checklist-text').focus();}catch(err){toast(err.message);}});
  document.querySelectorAll('[data-check-id]').forEach(box=>box.addEventListener('change',()=>api(base+'/'+encodeURIComponent(box.dataset.checkId),json('PATCH',{completed:box.checked})).then(openChecklist).catch(err=>{box.checked=!box.checked;toast(err.message);})));
  $('packing-form').addEventListener('submit',async e=>{e.preventDefault();const list=templates()[Number($('packing-list')?.value)]?.items||[];
    const have=new Set(items.map(i=>i.text.trim().toLowerCase()));let added=0;
    try{for(const text of list)if(!have.has(text.trim().toLowerCase())){await api(base,json('POST',{text}));have.add(text.trim().toLowerCase());added++;}toast(tl('{n} items added.',{n:added}));await openChecklist();}catch(err){toast(err.message);}});
  $('packing-edit').addEventListener('click',()=>{$('drawer').classList.add('hidden');openSettings();$('templates-card').scrollIntoView();});
  $('packing-save')?.addEventListener('click',()=>editTemplate(null,items.map(i=>i.text),state.trip.name,()=>openChecklist().catch(err=>toast(err.message))));
  document.querySelectorAll('[data-remove-check]').forEach(b=>b.addEventListener('click',async()=>{try{if(!(await askConfirm('Remove checklist item?',tl('This removes the item from the checklist. It can\'t be undone.'))))return;await api(base+'/'+encodeURIComponent(b.dataset.removeCheck),{method:'DELETE'});await openChecklist();}catch(err){toast(err.message);}}));
}
// Recorded tracks (GPX). The server keeps the file; the browser reads its points to draw the driven line.
// Import places: GPX waypoints, KML points and CSV rows (name plus latitude and longitude columns, or a map link holding them,
// as in a Google Maps saved list). Coordinates come from the file, never typed in.
function csvRows(text){
  const rows=[];let row=[],cell='',quoted=false;
  for(let i=0;i<text.length;i++){const c=text[i];
    if(quoted){if(c==='"'){if(text[i+1]==='"'){cell+='"';i++;}else quoted=false;}else cell+=c;}
    else if(c==='"')quoted=true;else if(c===','){row.push(cell);cell='';}
    else if(c==='\n'||c==='\r'){if(c==='\r'&&text[i+1]==='\n')i++;row.push(cell);rows.push(row);row=[];cell='';}
    else cell+=c;}
  row.push(cell);rows.push(row);return rows.filter(r=>r.some(x=>x.trim()));
}
function placesFromCsv(text){
  // Google's export of a saved list can start with the list's description, on a line of its own.
  const all=csvRows(text.replace(/^\uFEFF/,'')),first=Math.max(0,all.slice(0,5).findIndex(r=>r.length>1&&r.some(x=>/^(name|title|label|url|link|lat|latitude)$/i.test(x.trim()))));
  const [head,...rows]=all.slice(first);if(!head)return [];
  const h=head.map(x=>x.trim().toLowerCase()),col=(...names)=>h.findIndex(x=>names.includes(x));
  const n=col('name','title','label'),la=col('lat','latitude'),lo=col('lon','lng','long','longitude'),note=col('note','notes','description','comment'),url=col('url','link');
  return rows.map(r=>{
    let lat=la>=0&&r[la]?.trim()?Number(r[la]):NaN,lon=lo>=0&&r[lo]?.trim()?Number(r[lo]):NaN,mapsLink;
    if(!Number.isFinite(lat)||!Number.isFinite(lon)){let link=url<0?'':url===h.length-1?r.slice(url).join(','):r[url]||'';link=link.trim().slice(0,2000);if(/^https?:\/\/([\w.]+\.)?(google\.[\w.]+|goo\.gl)\//i.test(link))mapsLink=link;try{link=decodeURIComponent(link);}catch{}const m=/(-?\d{1,2}\.\d+),\s*(-?\d{1,3}\.\d+)/.exec(link);lat=m?+m[1]:NaN;lon=m?+m[2]:NaN;if(m)mapsLink=undefined;}
    return {name:n>=0?r[n]||'':'',latitude:lat,longitude:lon,notes:note>=0?r[note]||'':'',...(mapsLink?{link:mapsLink}:{})};
  });
}
const MAX_IMPORT_BYTES=10*1024*1024;
function placesFromFile(text,fileName){
  let list;
  if(/\.csv$/i.test(fileName))list=placesFromCsv(text);
  // As for tracks: a map file never needs its own document type or entities, which can blow a small file up.
  else if(/<!DOCTYPE|<!ENTITY/i.test(text))return {places:[],skipped:0};
  else{const doc=new DOMParser().parseFromString(text,'application/xml'),t=(el,tag)=>el.getElementsByTagName(tag)[0]?.textContent||'';
    if(/\.kml$/i.test(fileName))list=[...doc.getElementsByTagName('Placemark')].filter(p=>p.getElementsByTagName('Point')[0]).map(p=>{const [lon,lat]=t(p.getElementsByTagName('Point')[0],'coordinates').trim().split(/\s+/)[0].split(',').map(Number);return {name:t(p,'name'),latitude:lat,longitude:lon,notes:t(p,'description').slice(0,20000).replace(/<[^<>]*>/g,' ')};});
    else{const pts=[...doc.getElementsByTagName('wpt')];list=(pts.length?pts:[...doc.getElementsByTagName('rtept')]).map(p=>({name:t(p,'name'),latitude:+p.getAttribute('lat'),longitude:+p.getAttribute('lon'),notes:t(p,'desc')}));}}
  const places=[],ok=p=>Number.isFinite(p.latitude)&&Number.isFinite(p.longitude)&&Math.abs(p.latitude)<=90&&Math.abs(p.longitude)<=180;
  for(const p of list.slice(0,200))if(ok(p)||p.link)places.push({...(ok(p)?{}:{link:p.link}),name:p.name.replace(/\s+/g,' ').trim().slice(0,120)||tl('Place {n}',{n:places.length+1}),latitude:p.latitude,longitude:p.longitude,notes:p.notes.replace(/\s+/g,' ').trim().slice(0,2000)});
  return {places,skipped:list.length-places.length};
}
/** Finds the places a file gives only as a Google Maps link, as Google's export of a saved list does. One at a time: the address search takes one a second. */
async function locateLinked(places,progress){
  const located=[],linked=places.filter(p=>p.link).length;let done=0,problem;
  for(const p of places){
    if(!p.link){located.push(p);continue;}
    if(problem)continue;
    if(progress(++done,linked)===false)return null;
    try{const {places:[at]}=await api('/api/providers/google-maps-link',json('POST',{link:p.link}));if(at)located.push({name:p.name,notes:p.notes,latitude:at.latitude,longitude:at.longitude,...(at.approximate?{approximate:true}:{})});}
    // A link Trip can't read (400, 422) is left out. Anything else would fail for the rest too.
    catch(err){if(err.status!==400&&err.status!==422)problem=err;}
  }
  return {places:located,problem};
}
function openImport(){
  showDrawer('Import places','<form id="import-link-form"><label for="import-link">'+esc(tl('Google Maps link'))+'</label><div class="place-search-row"><input id="import-link" type="text" inputmode="url" autocomplete="off" placeholder="https://maps.app.goo.gl/…" aria-describedby="import-link-hint"><button class="secondary-button">'+esc(tl('Find places'))+'</button></div><p class="muted" id="import-link-hint">'+esc(tl('In Google Maps, choose Share, then Copy link. Works for a place or directions.'))+'</p></form>'
    +'<label for="import-file">'+esc(tl('File'))+'</label><input id="import-file" class="import-file" type="file" accept=".gpx,.kml,.csv" aria-describedby="import-file-hint"><p class="muted" id="import-file-hint">'+esc(tl('Add places from a GPX, KML or CSV file.'))+' '+esc(tl('For a Google Maps saved list, tick only Saved in Google Takeout, download it, and choose the list\'s CSV file here.'))+' <a href="https://takeout.google.com/" target="_blank" rel="noopener">'+esc(tl('Open Google Takeout'))+'</a></p><div id="import-preview" role="status"></div>');
  const say=text=>{$('import-preview').innerHTML='<div class="empty-state">'+esc(text)+'</div>';};
  // Only the newest answer is shown, when another link or a file was chosen meanwhile.
  let asked=0;const preview=$('import-preview');
  $('import-link-form').addEventListener('submit',async e=>{e.preventDefault();const link=$('import-link').value.trim();if(!link)return;
    const mine=++asked,button=e.submitter||e.target.querySelector('button');button.disabled=true;say(tl('Searching…'));
    try{const {places,skipped}=await api('/api/providers/google-maps-link',json('POST',{link}));
      if(mine===asked&&preview.isConnected){if(places.length)showImport(places.map((p,i)=>({...p,name:p.name.slice(0,120)||tl('Place {n}',{n:i+1}),notes:''})),skipped);else say(tl('Trip couldn\'t find where this place is. Try adding it by name instead.'));}
    }catch(err){if(mine===asked&&preview.isConnected)say(err.message);}
    finally{button.disabled=false;}
  });
  $('import-file').addEventListener('change',async()=>{const file=$('import-file').files[0];if(!file)return;const mine=++asked;
    if(file.size>MAX_IMPORT_BYTES){say(tl('This file is over 10 MB, the most Trip can import.'));return;}
    let found;try{found=placesFromFile(await file.text(),file.name);}catch{found={places:[],skipped:0};}
    if(!found.places.length){say(tl('No places with a location were found in this file.'));return;}
    const located=await locateLinked(found.places,(n,total)=>{if(mine!==asked||!preview.isConnected)return false;say(tl('Finding place {n} of {total}…',{n,total}));});
    if(!located||mine!==asked||!preview.isConnected)return;
    if(located.problem)toast(located.problem.message);
    if(!located.places.length){say(located.problem?.message||tl('No places with a location were found in this file.'));return;}
    showImport(located.places,found.skipped+found.places.length-located.places.length);
  });
}
/** The places found, to tick, and the day and category to add them with. */
function showImport(places,skipped){
  const shown=p=>p.approximate?tl('{name} (approximate position)',{name:p.name}):p.name;
  $('import-preview').innerHTML='<form id="import-form"><p class="muted">'+esc(tl('Places found: {n}.',{n:places.length}))+(skipped?' '+esc(tl('Left out, with no location: {n}.',{n:skipped})):'')+'</p>'
    +places.map((p,i)=>'<label class="checklist-item"><span><input type="checkbox" data-import="'+i+'" checked> '+esc(shown(p))+'</span></label>').join('')
    +'<div class="import-options"><select id="import-day" aria-label="'+esc(tl('Where to add them'))+'">'+state.days.map((d,i)=>'<option value="'+esc(d.id)+'">'+esc(tl('Day {n}',{n:i+1}))+'</option>').join('')+'<option value="">'+esc(tl('Saved for another trip'))+'</option></select><select id="import-category" aria-label="'+esc(tl('Category'))+'">'+Object.entries(categories).map(([v,l])=>'<option value="'+v+'">'+esc(tl(l))+'</option>').join('')+'</select></div>'
    +'<button class="primary-button">'+esc(tl('Add the ticked places'))+'</button></form>';
  $('import-form').addEventListener('submit',async e=>{e.preventDefault();const dayId=$('import-day').value,category=$('import-category').value,base='/api/trips/'+encodeURIComponent(state.trip.id)+'/days/'+encodeURIComponent(dayId)+'/stops';
    const chosen=[...document.querySelectorAll('[data-import]:checked')].map(b=>places[Number(b.dataset.import)]);let added=0;
    if(!dayId){await saveImported(chosen.map(p=>({...p,label:shown(p)})),category);return;}
    try{for(const p of chosen){await api(base,json('POST',{name:p.name,category,durationMinutes:defaultVisit(category),location:{label:shown(p),latitude:p.latitude,longitude:p.longitude},notes:p.notes}));added++;}}catch(err){toast(err.message);}
    if(added){refreshLegs(dayId);await selectTrip(state.trip.id);}toast(tl('Stops added: {n}.',{n:added}));});
}
/** Keeps imported places for another trip. The id is the place's own, so importing a list again replaces its places. */
async function saveImported(chosen,category){
  const added=new Map(chosen.map(p=>['import:'+p.latitude+','+p.longitude+':'+p.name,p])),others=list=>list.filter(x=>!added.has(x.id));
  const room=MAX_SAVED_PLACES-others(savedPlaces()).length;
  if(added.size>room){toast(tl('Trip keeps up to {max} saved places and there is room for {n} more. Untick some first.',{max:MAX_SAVED_PLACES,n:room}));return;}
  if(!added.size)return;
  await changeSavedPlaces(list=>[...others(list),...[...added].map(([id,p])=>({id,name:p.name,category,durationMinutes:defaultVisit(category),location:{label:p.label,latitude:p.latitude,longitude:p.longitude},...(p.notes?{description:p.notes.slice(0,500)}:{})}))]);
  toast(tl('Places saved for another trip: {n}.',{n:added.size}));
}
// Each segment is its own line, so a gap in a recording (the phone asleep) shows as a break, not a straight line across.
// A track's lines, one for each time recording ran without a break.
function gpxPoints(text){
  const doc=new DOMParser().parseFromString(text,'application/xml'),segs=[...doc.getElementsByTagName('trkseg')];
  const lines=(segs.length?segs:[doc]).map(s=>[...s.getElementsByTagName('trkpt')].map(p=>[+p.getAttribute('lat'),+p.getAttribute('lon')]).filter(([a,b])=>Number.isFinite(a)&&Number.isFinite(b)));
  const step=Math.ceil(lines.reduce((n,l)=>n+l.length,0)/2000)||1;
  return lines.map(l=>l.filter((_,i)=>i%step===0||i===l.length-1)).filter(l=>l.length>1);
}
const trackBase=()=>'/api/trips/'+encodeURIComponent(state.trip.id)+'/track';
async function loadTracks(){
  const id=state.trip?.id,list=await api(trackBase());
  const tracks=await Promise.all((list||[]).map(async t=>({...t,points:gpxPoints(await (await api(trackBase()+'/'+encodeURIComponent(t.id)+'/original')).text())})));
  if(state.trip?.id!==id)return;const had=state.tracks.length;state.tracks=tracks;if(had||tracks.length){renderMap();renderStory();}
}
async function openTracks(){
  if(!state.trip){showDrawer(tl('Track'),'<div class="empty-state">'+esc(tl('Create a trip first.'))+'</div>');return;}
  const list=await api(trackBase());
  const row=t=>'<div class="history-item"><strong>'+esc(t.startedAt?fmtDate(t.startedAt.slice(0,10)):tl('Uploaded {date}',{date:fmtDate(t.uploadedAt.slice(0,10))}))+'</strong><p>'+esc([fmtDist(t.distanceMetres),t.durationSeconds?fmtMinutes(t.durationSeconds):null,tl('{n} points',{n:t.pointCount})].filter(Boolean).join(' · '))+'</p><div class="stop-actions"><a class="mini-button" href="'+esc(trackBase()+'/'+encodeURIComponent(t.id)+'/original')+'" download>'+esc(tl('Download GPX'))+'</a><button class="mini-button danger" data-remove-track="'+esc(t.id)+'">'+esc(tl('Remove'))+'</button></div></div>';
  showDrawer(tl('Track'),(list.length?list.map(row).join(''):'<div class="empty-state">'+esc(tl('No recorded track yet. Upload a GPX file from your phone, car or GPS to see the road you actually drove next to the plan.'))+'</div>'),
    '<form id="track-form" class="search-row"><input id="track-file" type="file" accept=".gpx,application/gpx+xml,application/xml,text/xml" required aria-label="'+esc(tl('GPX file'))+'"><button class="primary-button">'+esc(tl('Upload'))+'</button></form>');
  $('track-form').addEventListener('submit',async e=>{e.preventDefault();const file=$('track-file').files[0];if(!file)return;try{await api(trackBase(),{method:'POST',body:file,headers:{'content-type':'application/gpx+xml'}});toast(tl('Track uploaded.'));await loadTracks();await openTracks();}catch(err){toast(err.message);}});
  document.querySelectorAll('[data-remove-track]').forEach(b=>b.addEventListener('click',async()=>{try{if(!(await askConfirm('Remove track?',tl('This removes the uploaded GPX file from the trip. It can\'t be undone.'))))return;await api(trackBase()+'/'+encodeURIComponent(b.dataset.removeTrack),{method:'DELETE'});await loadTracks();await openTracks();}catch(err){toast(err.message);}}));
}
// Phone layout (web/phone.css): the trip panel and the drawer are sheets over the map, dragged by their heading.
const phone=matchMedia('(max-width:600px)'),SHEET_TOP=68; // room for the top bar above a full sheet
// Where a drag ends: the stop nearest to where the sheet is heading. height in px, speed in px/ms (up is positive).
function nearestSnap(height,speed,stops){
  const aim=height+speed*150;
  return Object.keys(stops).reduce((a,b)=>Math.abs(stops[b]-aim)<Math.abs(stops[a]-aim)?b:a);
}
function makeSheet(el,prop,low){
  const shell=document.querySelector('.app-shell'),head=el.querySelector('.panel-heading,.drawer-heading'),handle=el.querySelector('.sheet-handle');
  const stops=()=>{const h=shell.clientHeight,full=h-SHEET_TOP;return low==='closed'?{closed:0,half:Math.round(h*.62),full}:{peek:head.offsetHeight,half:Math.round(h/2),full};};
  let at='half',drag=null;
  const set=px=>shell.style.setProperty(prop,px+'px');
  const snap=to=>{
    if(to==='closed'){$('close-drawer').click();return;}
    at=to;set(stops()[to]);handle.setAttribute('aria-expanded',String(to==='full'));
  };
  const step=()=>snap(at==='full'?(low==='closed'?'half':'peek'):at==='half'?'full':'half');
  head.addEventListener('pointerdown',e=>{
    if(!phone.matches||!e.isPrimary||e.target.closest('button:not(.sheet-handle),a'))return;
    drag={y:e.clientY,height:el.offsetHeight,last:e.clientY,time:e.timeStamp,speed:0,moved:false};head.setPointerCapture(e.pointerId);
  });
  head.addEventListener('pointermove',e=>{
    if(!drag)return;
    if(Math.abs(e.clientY-drag.y)>6&&!drag.moved){drag.moved=true;shell.classList.add('dragging');}
    if(e.timeStamp>drag.time)drag.speed=(drag.last-e.clientY)/(e.timeStamp-drag.time);
    drag.last=e.clientY;drag.time=e.timeStamp;
    if(drag.moved)set(Math.max(0,Math.min(stops().full,drag.height+drag.y-e.clientY)));
  });
  const end=e=>{
    if(!drag)return;
    const d=drag;drag=null;shell.classList.remove('dragging');
    if(e.type==='pointercancel')snap(at);
    else if(d.moved)snap(nearestSnap(d.height+d.y-e.clientY,e.timeStamp-d.time>80?0:d.speed,stops()));
    else step();
  };
  head.addEventListener('pointerup',end);head.addEventListener('pointercancel',end);
  // A tap is handled above; detail is 0 when the handle is pressed from a keyboard or a screen reader.
  handle.addEventListener('click',e=>{if(e.detail===0)step();});
  // Typing needs the room above the on-screen keyboard.
  el.addEventListener('focusin',e=>{if(phone.matches&&e.target.matches('textarea,input:not([type=checkbox],[type=radio],[type=file])'))snap('full');});
  const refresh=()=>{if(phone.matches&&!drag)set(stops()[at]);};
  window.addEventListener('resize',refresh);new ResizeObserver(refresh).observe(head);
  return {snap,height:to=>stops()[to]};
}
const tripSheet=makeSheet($('itinerary'),'--sheet-h','peek'),drawerSheet=makeSheet($('drawer'),'--drawer-h','closed');
// Lowers the trip sheet so the map can be tapped.
function showMap(){if(phone.matches)tripSheet.snap('peek');}
// Keeps what is fitted on the map clear of the top bar and the open panels, or on a phone the sheets.
// Google's card is tall: on a phone the itinerary makes way for it, and may still be on its way down.
const cardPadding=()=>phone.matches&&googleOn()?{...mapPadding(),bottom:tripSheet.height('peek')+8}:mapPadding();
function mapPadding(){
  const bar=$('ideas-bar').offsetHeight; // at the top, and 0 when hidden
  if(!phone.matches)return {top:Math.max(100,bar?$('ideas-bar').offsetTop+bar+10:0),bottom:90,left:$('itinerary').classList.contains('hidden')?70:400,right:$('drawer').classList.contains('hidden')?70:400};
  const h=$('map').clientHeight,sheet=$('drawer').classList.contains('hidden')?$('itinerary'):$('drawer');
  return {top:SHEET_TOP+(bar?bar+10:0)+40,left:40,bottom:Math.min(sheet.offsetHeight,h*.62)+10,right:60};
}
// While a trip is under way the phone's sheet has two views: Drive (what's next) and Plan (every day). It opens on Drive.
function renderPhoneView(){
  const underway=Boolean(state.trip)&&state.lifecycle?.phase==='underway',view=underway?state.phoneView||'drive':'plan';
  if($('itinerary').dataset.view!==view)$('itinerary').scrollTop=0;
  $('itinerary').dataset.view=view;$('itinerary').classList.toggle('two-views',underway);
  $('phone-views').classList.toggle('hidden',!underway);
  $('phone-views').querySelectorAll('button').forEach(b=>b.setAttribute('aria-checked',String(b.dataset.view===view)));
  const plan=view==='drive'?todayPlan():null;
  $('phone-drive').innerHTML=view!=='drive'?'':plan?'<div class="phone-drive-head"><h2>'+esc(plan.title)+'</h2>'+(viewOnly()?'':photoPicker())+'</div>'+plan.html:'<p class="muted">'+esc(tl('This trip has no days yet.'))+'</p>';
  bindTodayVisited($('phone-drive'),()=>{});
}
$('phone-views').addEventListener('click',e=>{const b=e.target.closest('button');if(b){state.phoneView=b.dataset.view;renderPhoneView();}});
// "Leave by" and late times are worked out from the clock, so bring them up to date when the phone is picked up again.
document.addEventListener('visibilitychange',()=>{if(!document.hidden)renderPhoneView();});
const mapWords=()=>({'Popup.Close':tl('Close'),'Map.Title':tl('Trip map'),'AttributionControl.ToggleAttribution':tl('Map credits')});
function initMap(){
  const failed=text=>{$('map').innerHTML='<div class="empty-state">'+esc(text)+'</div>';$('map-controls').classList.add('hidden');};
  if(!window.maplibregl){failed(tl('The map library could not be loaded. Check your network connection.'));return;}
  state.map=tripMap($('map'),{buildings:!!prefs.buildings3d,center:[-37.8,144.5],zoom:6,locale:mapWords()});
  if(!state.map){failed(tl('This browser can\'t draw the map, because it has no WebGL. The rest of Trip works without it.'));return;}
  state.layers=state.map.group();state.photoLayer=state.map.group();showBuildings();
  state.map.gl.on('zoomend',renderPhotoPins);
  // A finger can't hover, though its taps also count as the mouse moving.
  if(window.matchMedia('(hover:hover)').matches){
    const canvas=state.map.gl.getCanvas();
    state.map.gl.on('mousemove',e=>{
      if(e.originalEvent.buttons)return; // the map is being dragged
      const free=e.originalEvent.target===canvas&&!state.addPin&&!state.photoPin; // not on a pin, and not picking a place
      if(hoverRoad(free?[e.lngLat.lat,e.lngLat.lng]:null))canvas.style.cursor='pointer';
    });
    state.map.gl.on('mouseout',()=>hoverRoad(null));
  }
  state.map.gl.on('click',e=>{
    if(!state.addPin){if(state.photoPin)pinPhoto(e.lngLat);else selectRoad([e.lngLat.lat,e.lngLat.lng]);return;}
    pickForPhoto(null);const {dayId,leg,meal}=state.addPin;state.addPin=false;openStopEditor(null,dayId,e.lngLat,leg,meal);
  });
}
$('trip-switch').addEventListener('click',e=>{e.stopPropagation();$('trip-menu').classList.contains('hidden')?openTrips():closeTrips();});
document.addEventListener('click',e=>{if(!e.target.closest?.('#trip-menu'))closeTrips();});
// Plan, Memories and Share: one open at a time; a pick, a click elsewhere or Escape closes it.
function closeToolMenus(except){document.querySelectorAll('.menu-toggle').forEach(b=>{if(b===except)return;b.setAttribute('aria-expanded','false');$(b.getAttribute('aria-controls')).classList.add('hidden');});}
document.querySelectorAll('.menu-toggle').forEach(b=>b.addEventListener('click',e=>{e.stopPropagation();closeTrips();closeToolMenus(b);const open=b.getAttribute('aria-expanded')!=='true';b.setAttribute('aria-expanded',String(open));$(b.getAttribute('aria-controls')).classList.toggle('hidden',!open);if(open)$(b.getAttribute('aria-controls')).querySelector('.menu-item')?.focus();}));
document.addEventListener('click',()=>closeToolMenus());
window.addEventListener('keydown',e=>{if(e.key==='Escape')closeToolMenus();});
document.querySelector('.brand').addEventListener('click',e=>{e.preventDefault();closeTrips();$('drawer').classList.add('hidden');if(isDone(state.trip)){state.story=true;state.placing=null;pickForPhoto(null);renderStory();}fitRoute();});
$('journal-button').addEventListener('click',()=>openJournal().catch(err=>toast(err.message)));
$('duplicate-trip').addEventListener('click',()=>duplicateTrip().catch(err=>toast(err.message)));
$('stop-search').addEventListener('input',renderSidebar);
$('ai-button').addEventListener('click',()=>openAi());
$('trip-settings').addEventListener('click',openTripSettings);
$('get-ready-toggle').addEventListener('click',()=>{try{localStorage.setItem('trip-ready-folded',localStorage.getItem('trip-ready-folded')==='1'?'0':'1');}catch{}renderReady();});
$('ready-note').addEventListener('click',()=>openChecklist().catch(err=>toast(err.message)));
$('export-button').addEventListener('click',exportTrip);
$('fuel-button').addEventListener('click',()=>openFuelEstimate().catch(err=>toast(err.message)));
$('car-button').addEventListener('click',()=>openCar().catch(err=>toast(err.message)));$('checklist-button').addEventListener('click',()=>openChecklist().catch(err=>toast(err.message)));
// The panel is closed from many places, so a drive's other routes leave the map whenever it is hidden.
new MutationObserver(()=>{if($('drawer').classList.contains('hidden')){closeAlternatives();checkIdeas();if(state.past)leavePast();}}).observe($('drawer'),{attributes:true,attributeFilter:['class']});
$('close-drawer').addEventListener('click',()=>{$('drawer').classList.add('hidden');closeAlternatives();});
$('collapse-panel').addEventListener('click',()=>foldPlan(true));
$('show-panel').addEventListener('click',()=>{foldPlan(false);if(state.past){state.past.folded=false;state.layers?.show(true);}});
$('theme-button').addEventListener('click',()=>setTheme(document.documentElement.dataset.theme==='dark'?'light':'dark'));
$('settings-button').addEventListener('click',openSettings);
$('settings-back').addEventListener('click',closeSettings);
$('admin-open').addEventListener('click',()=>openAdmin().catch(err=>toast(err.message)));
$('admin-back').addEventListener('click',closeAdmin);
matchMedia('(prefers-color-scheme: dark)').addEventListener('change',()=>{if(themeChoice()==='system')setTheme('system');});
applyAccent();
$('zoom-in').addEventListener('click',()=>state.map?.gl.zoomIn());$('zoom-out').addEventListener('click',()=>state.map?.gl.zoomOut());
// 3D buildings: raised and seen from an angle, or flat from above. Driving mode follows the same choice.
function showBuildings(){$('buildings-3d').setAttribute('aria-pressed',String(!!prefs.buildings3d));state.map?.buildings(!!prefs.buildings3d);drive.map?.buildings(!!prefs.buildings3d);}
$('buildings-3d').addEventListener('click',()=>{savePref('buildings3d',!prefs.buildings3d);showBuildings();state.map?.gl.easeTo({pitch:prefs.buildings3d?55:0,duration:500});});$('fit-route').addEventListener('click',fitRoute);
$('editor').querySelectorAll('[data-close]').forEach(b=>b.addEventListener('click',closeEditor));
$('editor').addEventListener('click',e=>{if(e.target===$('editor'))closeEditor();});
window.addEventListener('keydown',e=>{if(e.key==='Escape'){state.addPin=false;pickForPhoto(null);if(!document.querySelector('dialog[open]')){if(!$('drive-view').classList.contains('hidden')){closeDrive();return;}if(!$('admin-view').classList.contains('hidden'))closeAdmin();else if(!$('settings-view').classList.contains('hidden'))closeSettings();else closeTrips();}}});
$('auth-form').addEventListener('submit',submitAuth);
$('auth-switch').addEventListener('click',()=>showAuth(AUTH_MODES[authMode].other[0]));
$('auth-forgot').addEventListener('click',()=>showAuth('forgot',{name:$('auth-fields').querySelector('[name=name]').value.trim()}));
$('security-refresh')?.addEventListener('click',async()=>{try{adminState.security=await api('/api/admin/security/status');renderAdmin();}catch(err){toast(err.message);}});
   $('security-test')?.addEventListener('click',async()=>{const b=$('security-test');b.disabled=true;b.textContent=tl('Testing…');try{adminState.securityTest=await api('/api/admin/security/test',{method:'POST'});adminState.security=await api('/api/admin/security/status');renderAdmin();}catch(err){toast(err.message);}});
   $('security-ban-form')?.addEventListener('submit',async e=>{e.preventDefault();const form=e.target;if(!form.checkValidity()){form.reportValidity();return;}const values=Object.fromEntries(new FormData(form));try{await api('/api/admin/security/decisions',json('POST',values));adminState.security=await api('/api/admin/security/status');renderAdmin();toast('IP blocked');}catch(err){$('security-error').textContent=err.message;}});
   $('admin-body').querySelectorAll('[data-security-unban]').forEach(b=>b.addEventListener('click',async()=>{if(!await askConfirm('Unblock this IP?',tl('The CrowdSec decision will be removed from this engine.'),tl('Unblock')))return;try{await api('/api/admin/security/decisions/'+encodeURIComponent(b.dataset.securityUnban),{method:'DELETE'});adminState.security=await api('/api/admin/security/status');renderAdmin();toast('IP unblocked');}catch(err){toast(err.message);}}));
$('auth-sso').addEventListener('click',startSso);$('auth-access').addEventListener('click',startAccess);
document.addEventListener('DOMContentLoaded',async()=>{initMap();try{await (window.tripShared?bootShared():boot());}catch(error){document.body.classList.remove('signed-out');$('stop-list').innerHTML='<div class="empty-state">'+esc(tl('Could not load trips: {error}',{error:error.message}))+'</div>';}});// Google Maps: each day as driving directions. Google takes a handful of stops per link, so long days come in parts.
function openGoogleMaps(){
  if(!state.trip){showDrawer('Google Maps','<div class="empty-state">'+esc(tl('Create a trip first.'))+'</div>');return;}
  const now=state.lifecycle?.outcome?null:dayNow();
  const days=state.days.map((day,i)=>{const urls=googleMapsRouteUrls(day),here=day===now?googleMapsRouteUrls(day,true):[];return '<div class="history-item"><strong>'+esc(tl('Day {n}',{n:i+1}))+(day.date?' · '+esc(fmtDate(day.date)):'')+'</strong>'+(here.length?'<div class="gmaps-links">'+here.map((u,j)=>'<a class="primary-button" href="'+esc(u)+'" target="_blank" rel="noopener noreferrer">'+esc(j?tl('Then part {n} ↗',{n:j+1}):tl('From where I am ↗'))+'</a>').join('')+'</div>':'')+(urls.length?'<div class="gmaps-links">'+urls.map((u,j)=>'<a class="secondary-button" href="'+esc(u)+'" target="_blank" rel="noopener noreferrer">'+esc(urls.length>1?tl('Part {n} ↗',{n:j+1}):tl('Open day ↗'))+'</a>').join('')+'</div>':'<p>'+esc(tl('No stops on this day yet.'))+'</p>')+'</div>';}).join('');
  showDrawer('Google Maps','<p class="muted">'+esc(tl('Each day opens as driving directions in Google Maps, on your phone or computer. Google takes a few stops per link, so long days open in parts.'))+(prefs.avoidTolls&&!window.tripShared?' '+esc(tl('Toll roads are avoided, as in your settings.')):'')+'</p>'+days
    +(window.tripShared?'':'<p class="muted">'+esc(tl('To see the whole trip on one Google map, use Share › Export files › Google My Maps CSV and import it at mymaps.google.com.'))+'</p>'));
}
// Driving mode: a compass to the next stop from your GPS, and a rough map that marks unsealed roads.
const drive={watch:null,pos:null,heading:null,map:null,layers:null,roads:null,roadsKey:'',skipped:new Set(),wake:null,orient:null,light:null,lux:null,sensor:null,themeBefore:null,undone:new Set()};
// The sun's height above the horizon in degrees, at a time (ms) and place. Same low-precision formulas as sunCrossing.
function sunAltitude(time,lat,lon){
  const r=Math.PI/180,d=time/864e5-10957.5,M=(357.5291+0.98560028*d)*r,e=23.4397*r;
  const lam=M+(1.9148*Math.sin(M)+0.02*Math.sin(2*M)+0.0003*Math.sin(3*M)+282.9372)*r;
  const dec=Math.asin(Math.sin(lam)*Math.sin(e)),ra=Math.atan2(Math.cos(e)*Math.sin(lam),Math.cos(lam));
  const H=(280.147+360.9856235*d+lon)*r-ra;
  return Math.asin(Math.sin(lat*r)*Math.sin(dec)+Math.cos(lat*r)*Math.cos(dec)*Math.cos(H))/r;
}
// Dark from sunset to sunrise at the car, or while a light sensor reads dim (tunnel, heavy cloud). Dim is under 10 lux, bright again over 50.
function driveDark(choice,altitude,lux,wasDark){
  if(choice==='light'||choice==='dark')return choice==='dark';
  if(altitude!==null&&altitude<-0.833)return true;
  if(lux!==null)return lux<(wasDark?50:10);
  return altitude===null?null:false;
}
function applyDriveLight(){
  if($('drive-view').classList.contains('hidden'))return;
  const alt=drive.pos?sunAltitude(Date.now(),drive.pos.latitude,drive.pos.longitude):null;
  const dark=driveDark(prefs.driveLight||'auto',alt,drive.lux,drive.light==='dark');
  if(dark===null)return;
  drive.light=dark?'dark':'light';document.documentElement.dataset.theme=drive.light;state.theme=drive.light;
}
const toRad=d=>d*Math.PI/180;
function metresBetween(a,b){const dLat=toRad(b.latitude-a.latitude),dLng=toRad(b.longitude-a.longitude),h=Math.sin(dLat/2)**2+Math.cos(toRad(a.latitude))*Math.cos(toRad(b.latitude))*Math.sin(dLng/2)**2;return 2*6371000*Math.asin(Math.sqrt(h));}
function bearingTo(a,b){const y=Math.sin(toRad(b.longitude-a.longitude))*Math.cos(toRad(b.latitude)),x=Math.cos(toRad(a.latitude))*Math.sin(toRad(b.latitude))-Math.sin(toRad(a.latitude))*Math.cos(toRad(b.latitude))*Math.cos(toRad(b.longitude-a.longitude));return (Math.atan2(y,x)*180/Math.PI+360)%360;}
const COMPASS=['N','NE','E','SE','S','SW','W','NW'];
// Recording the drive. A fix is kept after 500 m or a minute, and where the road turns 15° the last fix before the turn
// is kept as the corner, so straight roads stay light. Two minutes without a fix (the phone asleep, a tunnel) starts a new segment.
const REC_GAP=120000;
// The whole day's track is sent each time, so every few minutes: each minute came to tens of megabytes on a long day. Stopping, leaving
// driving mode and switching away from Trip send it too, and the phone keeps it until then.
const REC_SEND=300000;
function addRecPoint(pts,p){
  const a=pts[pts.length-1],q=pts.pending;
  if(!a||p.t-a.t>REC_GAP){if(q&&q!==a)pts.push(q);pts.push(p);pts.pending=null;return true;}
  if(metresBetween(a,p)<20)return false;
  if(q&&metresBetween(a,q)>=10&&metresBetween(q,p)>=10&&Math.abs((bearingTo(q,p)-bearingTo(a,q)+540)%360-180)>=15){pts.push(q);pts.pending=p;return true;}
  if(metresBetween(a,p)>=500||p.t-a.t>=60000){pts.push(p);pts.pending=null;return true;}
  pts.pending=p;return false;
}
function recSegments(pts){const segs=[];for(const p of pts){if(!segs.length||p.t-segs[segs.length-1].at(-1).t>REC_GAP)segs.push([]);segs[segs.length-1].push(p);}return segs;}
const recMetres=pts=>recSegments(pts).reduce((n,s)=>n+s.slice(1).reduce((m,p,i)=>m+metresBetween(s[i],p),0),0);
const recGpx=pts=>'<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Trip" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>Driving mode</name>'
  +recSegments(pts).map(s=>'<trkseg>'+s.map(p=>'<trkpt lat="'+p.latitude.toFixed(6)+'" lon="'+p.longitude.toFixed(6)+'"><time>'+new Date(p.t).toISOString()+'</time></trkpt>').join('')+'</trkseg>').join('')+'</trk></gpx>';
function googleNavUrl(to){const nav=new URL('https://www.google.com/maps/dir/');nav.searchParams.set('api','1');nav.searchParams.set('destination',to.latitude+','+to.longitude);nav.searchParams.set('travelmode','driving');if(prefs.avoidTolls)nav.searchParams.set('avoid','tolls');return nav.toString();}
// Today view: one day's stops with times. Times are minutes after midnight. With nowMin (the day is today), stops not yet visited
// can't be reached before now plus the drive, so a late start moves every later stop; they never move earlier than planned.
const hm=t=>{const [h,m]=String(t||'').split(':').map(Number);return Number.isInteger(h)&&Number.isInteger(m)?h*60+m:null;};
// One formatter for all: making it takes far longer than using it, and the itinerary shows hundreds of times.
const fmtHm=(clock=>m=>Number.isFinite(m)?clock.format(new Date(2000,0,1,0,Math.round(m))):'')(new Intl.DateTimeFormat([],{hour:'numeric',minute:'2-digit'}));
// When a stop is planned and how long for; a stop with no length has only an arrival time.
const plannedStop=(planned,minutes)=>Number.isNaN(planned)?(minutes?fmtMinutes(minutes*60):''):fmtHm(planned)+(minutes?' – '+fmtHm(planned+minutes)+' · '+fmtMinutes(minutes*60):'');
// "Must be there by": what is wrong when a stop is reached after its fixed time, else ''. A visited stop, or a trip that is over, has nothing left to warn about.
function lateNote({stop,association},arrive){
  const by=hm(stop.mustArriveBy);
  if(by===null||!(arrive>by)||association.visitedAt||state.lifecycle?.outcome)return '';
  return '<span class="leg-warn" role="note">⚠ '+esc(tl('You get there at {arrive}, {late} too late.',{arrive:fmtHm(arrive),late:fmtMinutes((arrive-by)*60)}))+'</span>';
}
// A stop's fixed time and booking reference, on one line.
const bookingText=stop=>[stop.mustArriveBy&&tl('Be there by {time}',{time:fmtHm(hm(stop.mustArriveBy))}),stop.bookingReference&&tl('Booking {reference}',{reference:stop.bookingReference})].filter(Boolean).join(' · ');
function todayTimes(entries,legs,startMin,nowMin){
  const legMin=new Map(legs.map(l=>[l.toStopId,Math.ceil(l.durationSeconds/60)]));
  let plan=startMin,expect=nowMin;
  return entries.map(({stop,association})=>{
    const drive=legMin.get(stop.id)||0,planned=plan+drive;
    plan=planned+stop.durationMinutes;
    if(association.visitedAt)return {stopId:stop.id,visited:true,planned,arrive:planned};
    const arrive=expect==null?planned:Math.max(planned,expect+drive);
    if(expect!=null)expect=arrive+stop.durationMinutes;
    return {stopId:stop.id,planned,arrive,leaveBy:Math.min(arrive,hm(stop.mustArriveBy)??arrive)-drive,late:arrive-planned>=5};
  });
}
// The next stop's times: when to leave and when that gets you there, with the planned time when it is late.
function leaveText(x,nowMin){
  const arrive=x.late?tl('{time}, planned {planned}',{time:fmtHm(x.arrive),planned:fmtHm(x.planned)}):fmtHm(x.arrive);
  return nowMin!=null&&x.leaveBy<=nowMin?tl('Leave now to arrive at {arrive}',{arrive}):tl('Leave by {time} to arrive at {arrive}',{time:fmtHm(x.leaveBy),arrive});
}
// The day dated today, else the next one with stops left.
const dayNow=()=>state.days.find(d=>d.date===localToday())||driveTarget()?.day||state.days[0];
// The day to drive now: its stops with their times, and the next one with Navigate and Mark visited. Used by the Today drawer and the phone's Drive view.
function todayPlan(){
  const t=localToday(),day=dayNow();
  if(!day)return null;
  const isToday=day.date===t,now=new Date(),nowMin=isToday?now.getHours()*60+now.getMinutes():null;
  const entries=state.stops.get(day.id)||[],times=todayTimes(entries,state.legs.get(day.id)||[],dayStartMin(day),nowMin),skipped=x=>!x.visited&&drive.skipped.has(x.stopId),next=times.find(x=>!x.visited&&!skipped(x));
  const rows=entries.map((e,i)=>{
    const x=times[i],when=x.visited?tl('Visited'):skipped(x)?tl('Skipped'):x.late?tl('{time}, planned {planned}',{time:fmtHm(x.arrive),planned:fmtHm(x.planned)}):fmtHm(x.arrive);
    const nextHtml=x!==next?'':'<div class="today-next"><div class="today-actions"><a class="primary-button" href="'+esc(googleNavUrl(e.stop.location))+'" target="_blank" rel="noopener noreferrer">↗ '+esc(tl('Navigate'))+'</a><button class="secondary-button" data-today-visited="'+esc(e.stop.id)+'" data-day-id="'+esc(day.id)+'">✓ '+esc(tl('Mark visited'))+'</button></div></div>';
    return '<li class="today-stop'+(x.visited||skipped(x)?' visited':'')+(x===next?' next':'')+'">'+(x===next?'':'<span class="today-time'+(x.late?' late':'')+'">'+esc(when)+'</span>')+'<span class="today-name">'+esc(e.stop.name)+(x===next?'<small class="today-booking'+(x.late?' late':'')+'">'+esc(leaveText(x,nowMin))+'</small>':'')+(bookingText(e.stop)?'<small class="today-booking">'+esc(bookingText(e.stop))+'</small>':'')+lateNote(e,x.arrive)+closedNote(e,day,x.arrive)+'</span>'+stopPhotos(e.stop)+nextHtml+'</li>';
  }).join('');
  const note=isToday?'':'<p class="muted">'+esc(tl('No day of this trip is today, so this is the next day with stops left.'))+'</p>';
  return {title:isToday?tl('Today'):tl('Day {n}',{n:state.days.indexOf(day)+1}),html:note+roadNote(day)+(entries.length?'<ol class="today-list">'+rows+'</ol>':'<p class="muted">'+esc(tl('No stops on this day yet.'))+'</p>')+(entries.length&&!next?'<p class="muted">'+esc(times.some(skipped)?tl('Every stop is visited or skipped.'):tl('Every stop is visited.'))+'</p>':'')};
}
function bindTodayVisited(box,after){box.querySelector('[data-today-visited]')?.addEventListener('click',e=>toggleStopVisited(e.currentTarget.dataset.dayId,e.currentTarget.dataset.todayVisited).then(after).catch(err=>toast(err.message)));}
function openToday(){
  if(!state.trip){toast(tl('Create a trip first.'));return;}
  const plan=todayPlan();
  if(!plan){toast(tl('This trip has no days yet.'));return;}
  showDrawer(plan.title,plan.html);
  bindTodayVisited($('drawer-content'),openToday);
}
// Today's day first (or the first day), then the stops in order; the next one is the first not visited or skipped.
function driveTarget(){
  const today=localToday(),start=Math.max(0,state.days.findIndex(d=>d.date===today));
  for(const day of [...state.days.slice(start),...state.days.slice(0,start)])
    for(const entry of state.stops.get(day.id)||[])if(!entry.association.visitedAt&&!drive.skipped.has(entry.stop.id))return {day,entry};
  return null;
}
// Driving mode marks the next stop visited once you have stopped near it for two minutes. Undo leaves it for you to mark, until you drive off.
const STOP_NEAR=150,STOP_MS=120000;
const canVisit=()=>!viewOnly()||Boolean(window.tripShared?.drive);
// was: {id, since} while stopped at a stop. A rough fix changes nothing, and walking around still counts as stopped.
function stoppedAt(was,stop,pos,now){
  const here=was?.id===stop.id?was:null;
  if(!(pos.accuracy<=100))return here;
  if(pos.speed>2.5||metresBetween(pos,stop.location)>=STOP_NEAR)return null;
  return here||{id:stop.id,since:now};
}
function checkStopped(){
  clearTimeout(drive.stopTimer);
  const target=driveTarget(),pos=drive.pos;
  if(!target||!pos||!canVisit()){drive.stopped=null;return;}
  const {day,entry:{stop}}=target;
  if(metresBetween(pos,stop.location)>=STOP_NEAR)drive.undone.delete(stop.id);
  drive.stopped=drive.undone.has(stop.id)?null:stoppedAt(drive.stopped,stop,pos,Date.now());
  if(!drive.stopped)return;
  // A phone that isn't moving may send no more fixes, so the clock is watched too.
  const wait=drive.stopped.since+STOP_MS-Date.now();
  if(wait>0){drive.stopTimer=setTimeout(()=>{checkStopped();renderDrive();},wait);return;}
  drive.stopped=null;toggleStopVisited(day.id,stop.id,null);
  toast(tl('✓ {name} visited',{name:stop.name}),()=>{drive.undone.add(stop.id);toggleStopVisited(day.id,stop.id,null);renderDrive();});
}
async function openDrive(){
  if(!state.trip){toast('Create a trip first.');return;}
  if(!navigator.geolocation){toast(tl('This browser can\'t share your location, so driving mode can\'t work here.'));return;}
  $('drive-view').classList.remove('hidden');closeTrips();
  drive.themeBefore=document.documentElement.dataset.theme;document.documentElement.classList.add('driving');applyDriveLight();
  drive.lightTimer=setInterval(applyDriveLight,60000);
  // The ambient light sensor exists in only a few browsers; elsewhere the time of day decides.
  try{if('AmbientLightSensor' in window){drive.sensor=new AmbientLightSensor({frequency:1});drive.sensor.addEventListener('reading',()=>{drive.lux=drive.sensor.illuminance;applyDriveLight();});drive.sensor.start();}}catch{drive.sensor=null;}
  // iPhone asks before sharing the compass, and only from a tap.
  try{if(typeof DeviceOrientationEvent!=='undefined'&&DeviceOrientationEvent.requestPermission)await DeviceOrientationEvent.requestPermission();}catch{}
  drive.orient=e=>{const h=typeof e.webkitCompassHeading==='number'?e.webkitCompassHeading:e.absolute&&typeof e.alpha==='number'?(360-e.alpha)%360:null;if(h!==null){drive.heading=h;turnCompass();turnDriveMap();}};
  window.addEventListener('deviceorientationabsolute',drive.orient);window.addEventListener('deviceorientation',drive.orient);
  try{drive.wake=await navigator.wakeLock?.request('screen');}catch{}
  $('drive-gps').textContent=tl('Finding you…');drive.blocked=false;
  drive.watch=navigator.geolocation.watchPosition(p=>{clearTimeout(drive.quiet);drive.quiet=setTimeout(()=>{drive.pos.speed=null;renderSpeed();},10000);drive.pos={latitude:p.coords.latitude,longitude:p.coords.longitude,accuracy:p.coords.accuracy,speed:p.coords.speed,course:p.coords.speed>3&&Number.isFinite(p.coords.heading)?p.coords.heading:null};drive.course=drive.pos.course??drive.course;drive.moving=p.coords.speed>1.5;$('drive-gps').textContent=tl('GPS ± {m} m',{m:Math.round(p.coords.accuracy)});if(drive.blocked){drive.blocked=false;renderRec();}recordFix(p);const t=driveTarget();if(t)ensureDriveRoute(drive.pos,t.entry.stop,t.day);checkStopped();applyDriveLight();renderDrive();},
    err=>{$('drive-gps').textContent=err.code===1?tl('Location is blocked. Allow it for this site to use driving mode.'):tl('Can\'t find your location yet.');if(err.code===1){drive.blocked=true;renderRec();}},{enableHighAccuracy:true,maximumAge:5000,timeout:30000});
  if(window.maplibregl&&!drive.map){drive.map=tripMap($('drive-map'),{buildings:!!prefs.buildings3d,center:[drive.pos?.latitude??-37.8,drive.pos?.longitude??144.5],zoom:6,locale:mapWords()});drive.roads=drive.map?.group();drive.layers=drive.map?.group();ahead.layer=drive.map?.group();}
  drive.recTimer=setInterval(flushRec,REC_SEND);if(drive.rec&&drive.rec.tripId!==state.trip.id)drive.rec=null;if(!window.tripShared)startRec(recChoice()==='yes');
  renderDrive();
  if(!recChoice()&&!window.tripDemo&&!window.tripShared)await askRecord();
}
function closeDrive(){
  clearInterval(drive.recTimer);if(drive.rec?.on){pauseRec();flushRec().then(()=>loadTracks().catch(()=>{}));}
  if(drive.watch!==null)navigator.geolocation.clearWatch(drive.watch);drive.watch=null;clearTimeout(drive.quiet);clearTimeout(drive.stopTimer);drive.stopped=null;speeds.course=speeds.road=null;
  window.removeEventListener('deviceorientationabsolute',drive.orient);window.removeEventListener('deviceorientation',drive.orient);
  drive.wake?.release?.().catch(()=>{});drive.wake=null;
  $('drive-view').classList.add('hidden');showAhead(false);
  clearInterval(drive.lightTimer);try{drive.sensor?.stop();}catch{}drive.sensor=null;drive.lux=null;drive.light=null;
  document.documentElement.classList.remove('driving');if(drive.themeBefore){document.documentElement.dataset.theme=drive.themeBefore;state.theme=drive.themeBefore;}
}
// Where to steer: a road route from where you are (asked again when you leave it), else the planned leg, else a straight line.
// The compass points at a spot about 1.5 km ahead along that route, so a road that heads north before turning east says north.
async function ensureDriveRoute(pos,stop,day){
  const r=drive.route,now=Date.now();
  const offRoute=r&&r.stopId===stop.id&&r.points.length?Math.min(...r.points.map(p=>metresBetween(pos,{latitude:p[0],longitude:p[1]}))):Infinity;
  if(r&&r.stopId===stop.id&&(offRoute<300||now-r.at<30000))return;
  drive.route={stopId:stop.id,at:now,points:r?.stopId===stop.id?r.points:[],source:r?.stopId===stop.id?r.source:'none'};
  if(!r||r.stopId!==stop.id){const leg=(state.legs.get(day.id)||[]).find(l=>l.toStopId===stop.id);const shape=leg?.geometry&&window.decodeTripPolyline?decodeTripPolyline(leg.geometry):[];if(shape.length>1)Object.assign(drive.route,{points:shape,source:'planned'});}
  try{
    const res=await api('/api/providers/route',json('POST',{from:{label:tl('You'),latitude:pos.latitude,longitude:pos.longitude},to:stop.location,options:{avoidTolls:Boolean(prefs.avoidTolls),roadSurface:state.trip.preferences.roadSurface},relax:true}));
    const shape=res?.data?.geometry&&window.decodeTripPolyline?decodeTripPolyline(res.data.geometry):[];
    if(shape.length>1&&drive.route.stopId===stop.id)Object.assign(drive.route,{points:shape,source:'live',metres:res.data.distanceMetres,seconds:res.data.durationSeconds,steps:stepsOnRoute(res.data.steps,shape)});
  }catch{/* no routing server: keep the planned shape or a straight line */}
  renderDrive();
}
// The way you are facing: the way the car is moving, else the phone's compass, else the way it last moved. Null when none is known.
const facing=()=>drive.pos?.course??drive.heading??drive.course??null;
const WAYS=['Straight ahead','Ahead to the right','To the right','Behind you, to the right','Behind you','Behind you, to the left','To the left','Ahead to the left']; // i18n: labels
const STOP_WAYS=['The stop is straight ahead.','The stop is ahead to the right.','The stop is to the right.','The stop is behind you, to the right.','The stop is behind you.','The stop is behind you, to the left.','The stop is to the left.','The stop is ahead to the left.']; // i18n: labels
const eighth=(bearing,turn=0)=>Math.round((bearing-turn+720)%360/45)%8;
// The Compass map turns with you too, but only for a real change: a phone's compass never sits still.
function turnDriveMap(){
  if($('drive-view').dataset.mode!=='compass'||!drive.fitted||Math.abs(((facing()??0)-drive.fitted.turn+540)%360-180)<10)return;
  fitCompass(drive.fitted.points);
}
function fitCompass(points){drive.fitted={points,turn:facing()??0};drive.map.fit(points,{padding:{top:40,bottom:40,left:40,right:40},maxZoom:14,bearing:drive.fitted.turn});}
// Called for every compass reading, so it only turns the dial.
function turnCompass(){const turn=facing()??0;if(drive.aim!==undefined)$('drive-arrow').setAttribute('transform','rotate('+((drive.aim-turn+360)%360)+' 100 100)');$('drive-north').setAttribute('transform','rotate('+((360-turn)%360)+' 100 100)');}
function guide(pos,points,to){
  if(points.length<2)return {carrot:to,remaining:metresBetween(pos,to),byRoad:false};
  let best=0,bestD=Infinity;points.forEach((p,i)=>{const d=metresBetween(pos,{latitude:p[0],longitude:p[1]});if(d<bestD){bestD=d;best=i;}});
  let ahead=0,carrot=points[points.length-1],remaining=bestD;
  for(let i=best;i<points.length-1;i++){const d=metresBetween({latitude:points[i][0],longitude:points[i][1]},{latitude:points[i+1][0],longitude:points[i+1][1]});remaining+=d;if(ahead<1500){ahead+=d;carrot=points[i+1];}}
  return {carrot:{latitude:carrot[0],longitude:carrot[1]},remaining,byRoad:true,idx:best,off:bestD};
}
// Each turn is pinned to its nearest point on the route line, so "the next turn" is the first one past where you are.
function stepsOnRoute(steps,points){
  if(!Array.isArray(steps))return [];
  // "Continue onto the road you're already on" isn't a turn worth showing.
  const kept=[];for(const st of steps){const prev=kept[kept.length-1]??steps[0];if(st.type==='depart'||((st.type==='continue'||st.type==='new name')&&st.name===prev?.name))continue;kept.push(st);}
  return kept.map(st=>{let idx=0,bd=Infinity;points.forEach((p,i)=>{const d=metresBetween({latitude:st.at[0],longitude:st.at[1]},{latitude:p[0],longitude:p[1]});if(d<bd){bd=d;idx=i;}});return {...st,idx};});
}
const along=(points,from,to)=>{let m=0;for(let i=from;i<to&&i<points.length-1;i++)m+=metresBetween({latitude:points[i][0],longitude:points[i][1]},{latitude:points[i+1][0],longitude:points[i+1][1]});return m;};
const TURN_ICON={left:'↰',right:'↱','slight left':'↖','slight right':'↗','sharp left':'↰','sharp right':'↱',uturn:'↶',straight:'↑'};
function turnText(st,stopName){
  if(st.type==='arrive')return tl('Arrive at {stop}',{stop:stopName});
  if(st.type==='roundabout'||st.type==='rotary')return st.exit?tl('At the roundabout, take exit {n}',{n:st.exit}):tl('Go through the roundabout');
  if(st.type==='roundabout turn'&&(!st.modifier||st.modifier==='straight'))return tl('Go straight at the roundabout');
  return ({left:tl('Turn left'),right:tl('Turn right'),'slight left':tl('Keep left'),'slight right':tl('Keep right'),'sharp left':tl('Turn sharp left'),'sharp right':tl('Turn sharp right'),uturn:tl('Make a U-turn')})[st.modifier]||tl('Continue');
}
// Only the first letter goes small mid-sentence: the text can hold a stop's name.
function thenText(st,stopName){
  const text=turnText(st,stopName),action=text.charAt(0).toLowerCase()+text.slice(1);
  return st.name?tl('Then {action} onto {road}',{action,road:st.name}):tl('Then {action}',{action});
}
function shortDist(m){
  if(prefs.distance==='mi')return m<320?tl('{n} ft',{n:Math.max(50,Math.round(m*3.28084/50)*50)}):fmtDist(m,1);
  return m<1000?tl('{n} m',{n:Math.max(10,Math.round(m/(m<200?10:50))*(m<200?10:50))}):fmtDist(m,m<10000?1:0);
}
// The day's recording is kept on this phone until it has been sent, then sent again as it grows, replacing the track sent before.
const REC_PREFIX='trip-rec:',REC_CHOICE='trip-record:';
const recSave=()=>{try{localStorage.setItem(drive.rec.key,JSON.stringify(drive.rec.data));}catch{}};
// Whether to record is asked once per trip on this device; the button in driving mode changes the answer.
function recChoice(){try{return localStorage.getItem(REC_CHOICE+state.trip.id);}catch{return null;}}
function setRecording(on){
  try{localStorage.setItem(REC_CHOICE+state.trip.id,on?'yes':'no');}catch{}
  if(on)startRec(true);
  else if(drive.rec?.on){pauseRec();flushRec().then(()=>loadTracks().catch(()=>{}));}
  renderRec();
}
async function askRecord(){
  const id=state.trip.id,yes=await askConfirm('Record the road you drive?',tl('Trip can save the road you drive on this trip as a track, for the journal and the distance. You can change this at any time in driving mode.'),tl('Record'),false,tl('Don\'t record'));
  if(state.trip?.id===id&&!$('drive-view').classList.contains('hidden'))setRecording(yes);
}
function renderRec(){
  const r=drive.rec,km=r?fmtDist(recMetres(r.data.points)):'';
  $('drive-record').classList.toggle('on',!!r?.on);$('drive-record').disabled=!!window.tripDemo||!!drive.blocked;
  $('drive-record').textContent=window.tripDemo?tl('The demo doesn\'t record drives.'):drive.blocked?tl('Not recording: location is off'):!r?.on?tl('Record this drive'):r.data.points.length>r.data.sent+150?tl('● Stop recording · {distance} · not sent yet',{distance:km}):tl('● Stop recording · {distance}',{distance:km});
}
async function flushRec(){
  const r=drive.rec;if(!r||r.busy||r.data.points.length<2||r.data.points.length===r.data.sent||window.tripDemo)return;
  r.busy=true;const count=r.data.points.length,base='/api/trips/'+encodeURIComponent(r.tripId)+'/track';
  try{
    const made=await api(base,{method:'POST',body:recGpx(r.data.points),headers:{'content-type':'application/gpx+xml'}});
    if(r.data.trackId)await api(base+'/'+encodeURIComponent(r.data.trackId),{method:'DELETE'}).catch(()=>{});
    Object.assign(r.data,{trackId:made.id,sent:count});recSave();
  }catch{}finally{r.busy=false;renderRec();}
}
// The last fix since the last kept point is kept too, so pausing doesn't cut the end of the drive.
function pauseRec(){const pts=drive.rec.data.points;if(pts.pending){pts.push(pts.pending);pts.pending=null;recSave();}drive.rec.on=false;}
// Loads the day's recording even when it's off, so points saved before it was turned off are still sent.
function startRec(on){
  if(drive.rec?.on||window.tripDemo){renderRec();return;}
  const key=REC_PREFIX+state.trip.id+':'+localToday();
  // The same day again: go on with the same recording, which may still be sending.
  if(drive.rec?.key===key){drive.rec.on=on;renderRec();return;}
  let data;try{data=JSON.parse(localStorage.getItem(key)||'null');}catch{}
  // Other days' recordings are dropped from the phone once they have all been sent.
  try{for(const k of Object.keys(localStorage))if(k.startsWith(REC_PREFIX)&&k!==key){const d=JSON.parse(localStorage.getItem(k)||'null');if(!d||d.sent>=d.points.length)localStorage.removeItem(k);}}catch{}
  drive.rec={key,tripId:state.trip.id,on,busy:false,data:data&&Array.isArray(data.points)?data:{points:[],sent:0,trackId:null}};
  renderRec();
}
function recordFix(p){
  const r=drive.rec;if(!r?.on||!(p.coords.accuracy<=50))return;
  const pt={latitude:p.coords.latitude,longitude:p.coords.longitude,t:p.timestamp||Date.now()};
  if(addRecPoint(r.data.points,pt)){recSave();renderRec();}
}
// Navigation mode: the map is tilted and turned so the way ahead points up, with the next turn on top.
function renderNav(pos,points,g,stop,eta,here){
  const route=drive.route?.stopId===stop.id?drive.route:null,steps=route?.steps||[];
  const next=steps.find(st=>st.idx>g.idx||(st.idx===g.idx&&st.type==='arrive')),after=next?steps[steps.indexOf(next)+1]:null;
  const ahead=points.length>1?points[Math.min(points.length-1,g.idx+3)]:null;
  const course=pos.course??(ahead&&g.idx<points.length-1?bearingTo(pos,{latitude:ahead[0],longitude:ahead[1]}):drive.heading??0);
  // The padding puts you where the arrow is drawn (.drive-car in styles.css): 70% down the screen.
  drive.map.gl.easeTo({center:[pos.longitude,pos.latitude],zoom:16,bearing:course,pitch:60,padding:{top:$('drive-map').clientHeight*.4,bottom:0,left:0,right:0},duration:800});
  $('drive-turn').classList.toggle('hidden',here||!next);
  if(next&&!here){
    const d=g.off+along(points,g.idx,next.idx),text=turnText(next,stop.name);
    $('drive-turn-icon').textContent=next.type==='arrive'?'⚑':(next.type==='roundabout'||next.type==='rotary')?'⟳':TURN_ICON[next.modifier]||'↑';
    $('drive-turn-road').textContent=next.name||text;$('drive-turn-dist').textContent=next.name?shortDist(d)+' · '+text:shortDist(d);
    $('drive-turn').setAttribute('aria-label',next.name?tl('{action} onto {road} in {distance}',{action:text,road:next.name,distance:shortDist(d)}):tl('{action} in {distance}',{action:text,distance:shortDist(d)}));
  }
  $('drive-then').classList.toggle('hidden',!after||here);
  if(after)$('drive-then').textContent=thenText(after,stop.name);
  const arrive=eta?new Date(Date.now()+eta*1000).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'}):null;
  $('drive-time').textContent=here?tl('You\'re here'):eta?(eta<3600?tl('{n} min',{n:Math.max(1,Math.round(eta/60))}):fmtMinutes(eta)):fmtDist(g.remaining,g.remaining<10000?1:0);
  $('drive-sub').textContent=here?stop.name:[eta?fmtDist(g.remaining,g.remaining<10000?1:0):null,arrive,stop.name,stop.mustArriveBy&&tl('Be there by {time}',{time:fmtHm(hm(stop.mustArriveBy))})].filter(Boolean).join(' · ');
}
// Compass can't know the road you'll take, so its time is a range, up to 40% over the route's own, and the clock time is to the quarter hour.
function roughTime(seconds,now=Date.now()){
  const min=seconds/60,step=min<60?10:30,low=Math.floor(min/step)*step,high=Math.max(low+step,Math.ceil(min*1.4/step)*step);
  return {text:!low?tl('Under {n} min',{n:high}):high<60?tl('{low}–{high} min',{low,high}):fmtMinutes(low*60)+' – '+fmtMinutes(high*60),there:new Date(Math.round((now+(low+high)*30000)/900000)*900000)};
}
function renderRough(stop,eta,here,left){
  const rough=eta&&!here?roughTime(eta):null;
  $('drive-time').textContent=here?tl('You\'re here'):rough?rough.text:fmtDist(left,left<10000?1:0);
  $('drive-sub').textContent=[here||!rough?stop.name:tl('Rough guess · there around {time}',{time:rough.there.toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})}),!here&&stop.mustArriveBy&&tl('Be there by {time}',{time:fmtHm(hm(stop.mustArriveBy))})].filter(Boolean).join(' · ');
}
function renderDrive(){
  if($('drive-view').classList.contains('hidden'))return;
  lookAhead();
  const mode=prefs.driveMode==='nav'?'nav':'compass';
  $('drive-view').dataset.mode=mode;
  document.querySelectorAll('[data-drive-mode]').forEach(b=>b.setAttribute('aria-checked',String(b.dataset.driveMode===mode)));
  if(mode==='nav')renderSpeed();
  // Only while stopped: nobody picks photos at the wheel.
  $('drive-photos').classList.toggle('hidden',viewOnly()||Boolean(window.tripDemo)||!drive.pos||drive.moving);
  const target=driveTarget(),pos=drive.pos;
  if(!target){$('drive-day').textContent='';$('drive-stop').textContent=tl('No more stops');$('drive-meta').textContent=tl('Every stop is visited or skipped. Mark the trip done when you get home.');$('drive-distance').textContent='✓';$('drive-bearing').textContent='';$('drive-time').textContent=tl('No more stops');$('drive-sub').textContent='';['drive-turn','drive-then'].forEach(id=>$(id).classList.add('hidden'));$('drive-skip').classList.add('hidden');$('drive-complete').classList.toggle('hidden',viewOnly()||state.lifecycle?.phase!=='underway');return;}
  $('drive-skip').classList.remove('hidden');$('drive-complete').classList.add('hidden');
  const {day,entry}=target,stop=entry.stop,to=stop.location;
  $('drive-day').textContent=tl('Next stop · Day {n}',{n:state.days.indexOf(day)+1});
  $('drive-stop').textContent=stop.name;
  $('drive-meta').textContent=[tl(categories[stop.category]||stop.category),stop.details?.address].filter(Boolean).join(' · ');
  if(!pos){$('drive-distance').textContent='—';$('drive-bearing').textContent=tl('Waiting for GPS');$('drive-time').textContent=tl('Waiting for GPS');$('drive-sub').textContent=stop.name;['drive-turn','drive-then'].forEach(id=>$(id).classList.add('hidden'));return;}
  if(drive.route?.stopId!==stop.id)ensureDriveRoute(pos,stop,day);
  const points=drive.route?.stopId===stop.id?drive.route.points:[];
  const g=guide(pos,points,to),straight=metresBetween(pos,to),here=straight<STOP_NEAR;
  const heading=bearingTo(pos,g.carrot);drive.aim=heading;turnCompass();
  if(mode==='nav')loadSpeeds(day,stop,points,g.idx??0);
  const left=g.remaining,eta=drive.route?.source==='live'&&drive.route.metres?Math.round(drive.route.seconds*left/drive.route.metres):null;
  $('drive-distance').textContent=here?tl('You\'re here'):fmtDist(left,left<10000?1:0);
  $('drive-bearing').textContent=here?(canVisit()&&!drive.undone.has(stop.id)?tl('Trip marks it visited once you have stopped here for 2 minutes.'):tl('Skip this stop to move on.'))
    :facing()!==null?(g.byRoad?tl('{way} for now · by road. {stop}',{way:tl(WAYS[eighth(heading,facing())]),stop:tl(STOP_WAYS[eighth(bearingTo(pos,to),facing())])}):tl('{dir} · in a straight line',{dir:tl(WAYS[eighth(heading,facing())])}))
    :(g.byRoad?tl('Head {dir} for now · by road. The stop is {stopDir}.',{dir:COMPASS[eighth(heading)],stopDir:COMPASS[eighth(bearingTo(pos,to))]}):tl('{dir} · in a straight line',{dir:COMPASS[eighth(heading)]}))+' · '+tl('north is up');
  if(mode==='compass')renderRough(stop,eta,here,left);
  if(drive.map){
    // In Navigation the route and its stop only change with these, not with every GPS fix, and a long route is slow to draw.
    const drawn=mode==='nav'&&points.length>1?[points,stop,colour(day)]:null;
    if(!drawn||drawn.some((x,i)=>x!==drive.drawn?.[i])){
    drive.layers.clear();
    // Navigation shows the road route; compass mode keeps it rough on purpose.
    const line=points.length>1?(mode==='nav'?points:points.filter((_,i)=>i%Math.ceil(points.length/12)===0).concat([points[points.length-1]])):[[pos.latitude,pos.longitude],[to.latitude,to.longitude]];
    drive.layers.line(line,mode==='nav'?{colour:colour(day),width:12,edge:true,grow:1}:{colour:'--accent',width:5,opacity:.85,dash:[.4,2],grow:1});
    if(mode!=='nav')drive.layers.pin([pos.latitude,pos.longitude],facing()===null?'<div class="drive-me"></div>':'<svg class="drive-me-arrow" viewBox="0 0 40 40"><path d="M20 3 L34 35 L20 28 L6 35 Z"/></svg>',{title:tl('You'),size:facing()===null?[20,20]:[36,36],order:2});
    drive.layers.pin([to.latitude,to.longitude],'<div class="map-pin" style="background:'+(mode==='nav'?colour(day):'var(--accent)')+'">'+esc(iconFor[stop.category]||'•')+'</div>',{title:stop.name});
    }
    drive.drawn=drawn;
    if(mode==='nav')renderNav(pos,points,g,stop,eta,here);
    else{drive.map.gl.setPadding({top:0,bottom:0,left:0,right:0});fitCompass([[pos.latitude,pos.longitude],[to.latitude,to.longitude]]);}
    if(!window.tripShared)loadUnsealed(pos,to);
  }
}
// Unsealed roads between you and the stop (at most about 60 km across), refetched after you move a few kilometres.
async function loadUnsealed(pos,to){
  const clamp=(a,b,c)=>Math.min(Math.max(a,b),c);
  const south=Math.min(pos.latitude,to.latitude)-.02,north=Math.max(pos.latitude,to.latitude)+.02,west=Math.min(pos.longitude,to.longitude)-.02,east=Math.max(pos.longitude,to.longitude)+.02;
  const box={south:clamp(south,pos.latitude-.29,pos.latitude),north:clamp(north,pos.latitude,pos.latitude+.29),west:clamp(west,pos.longitude-.29,pos.longitude),east:clamp(east,pos.longitude,pos.longitude+.29)};
  const key=[box.south,box.west,box.north,box.east].map(n=>n.toFixed(2)).join(',');
  if(key===drive.roadsKey)return;drive.roadsKey=key;
  const note=$('drive-roads-note'),retry=$('drive-roads-retry');
  note.textContent=tl('Checking for unsealed roads…');retry.classList.add('hidden');
  try{
    const {data}=await api('/api/providers/unsealed-roads',json('POST',box));
    if(key!==drive.roadsKey)return;
    note.textContent='';
    drive.roads.clear();
    for(const road of data||[])drive.roads.line(road.points,{colour:'--unsealed',opacity:.9,tip:road.name?tl('{name}: {surface}',{name:road.name,surface:road.surface}):road.surface});
    $('drive-legend').classList.remove('off');
  }catch(err){
    if(key!==drive.roadsKey)return;
    const off=featureOff(err);
    $('drive-legend').classList.add('off');retry.classList.toggle('hidden',off);
    note.textContent=off?tl('Unsealed roads need a Places server in Admin › Maps & places.'):tl('Couldn’t check for unsealed roads.');
  }
}
// What's ahead: the next fuel, toilets, food and rest area on the road to the next stop and on through the day. Asked for
// only while it is open, in pieces of the day's planned road, so the server's saved answers are used on every later drive.
const ROADSIDE={fuel:'Fuel',charging:'Charging',toilets:'Toilets',food:'Food',rest:'Rest area'}; // i18n: labels
const ROADSIDE_MARK={fuel:'⛽',charging:'🔌',toilets:'WC',food:'☕',rest:'Ⅱ'};
const AHEAD_MAX=300000,AHEAD_NEAR=1000;
const ahead={open:false,busy:false,problem:null,pieces:[],route:null,legs:null,path:[],at:[],places:[],layer:null};
// At most 150 points about a kilometre apart, so each piece is one small question.
function cutRoad(path,step=1000,most=150){const dots=samplePath(path,step),pieces=[];for(let i=0;i<dots.length-1;i+=most-1)pieces.push({points:dots.slice(i,i+most)});return pieces;}
const onPiece=(p,piece,near=AHEAD_NEAR)=>piece.points.some((q,i)=>i&&Math.abs(q[0]-p[0])<0.05&&metresToSegment(p,piece.points[i-1],q)<=near);
// How far along the path each pass by a place is, at its closest: a road driven out and back passes it twice.
function passes(path,at,place){
  const p=[place.latitude,place.longitude],found=[];let pass=null;
  for(let i=1;i<path.length;i++){
    const a=path[i-1],b=path[i],apart=Math.min(a[0],b[0])-p[0]>.01||p[0]-Math.max(a[0],b[0])>.01?Infinity:metresToSegment(p,a,b);
    if(apart>AHEAD_NEAR){pass=null;continue;}
    if(!pass)found.push(pass={apart:Infinity});
    if(apart<pass.apart){pass.apart=apart;pass.at=at[i-1]+Math.min(at[i]-at[i-1],Math.sqrt(Math.max(0,metresBetween(pt(a),place)**2-apart**2)));}
  }
  return found;
}
function placeAhead(){ahead.places=ahead.pieces.flatMap(piece=>(piece.places||[]).flatMap(place=>passes(ahead.path,ahead.at,place).map(pass=>({...pass,place})))).sort((a,b)=>a.at-b.at);}
// The road to come: the route to the next stop, then the day's drives after it.
function roadAhead(day,stop,route){
  const legs=state.legs.get(day.id)||[],shape=l=>l.geometry&&window.decodeTripPolyline?decodeTripPolyline(l.geometry):[];
  if(ahead.route===route&&ahead.legs===legs)return;
  if(ahead.legs!==legs)ahead.pieces=[...ahead.pieces.filter(p=>p.places),...cutRoad(legs.flatMap(shape))];
  const to=legs.findIndex(l=>l.toStopId===stop.id);let metres=0;
  ahead.route=route;ahead.legs=legs;ahead.path=[...route,...(to<0?[]:legs.slice(to+1).flatMap(shape))];
  ahead.at=ahead.path.map((p,i,path)=>metres+=i?metresBetween(pt(path[i-1]),pt(p)):0);
  placeAhead();
}
// How far ahead the road has been looked along, and from which point it hasn't, with the piece to ask about if one covers it.
function lookedAhead(here){
  const {path,at,pieces}=ahead;let last=-Infinity;
  for(let i=0;i<path.length-1;i++){
    if(at[i]<here||at[i]-last<1000)continue;
    if(at[i]-here>AHEAD_MAX)return {metres:AHEAD_MAX};
    last=at[i];const on=pieces.filter(piece=>onPiece(path[i],piece));
    if(!on.some(piece=>piece.places))return {metres:at[i]-here,from:i,piece:on[0]};
  }
  return {metres:Math.min(AHEAD_MAX,Math.max(0,(at.at(-1)||0)-here))};
}
async function lookAhead(){
  if(!ahead.open)return;
  const target=driveTarget(),pos=drive.pos,route=target&&drive.route?.stopId===target.entry.stop.id?drive.route.points:[];
  if(!target||!pos||route.length<2){ahead.layer?.clear();$('drive-ahead').innerHTML='<p role="status">'+esc(!target?tl('No more stops'):!pos?tl('Waiting for GPS'):tl('Waiting for a road route to the next stop.'))+'</p>';delete $('drive-ahead').dataset.shown;return;}
  roadAhead(target.day,target.entry.stop,route);
  const i=Math.min(route.length-1,guide(pos,route,target.entry.stop.location).idx+1),here=Math.max(0,ahead.at[i]-metresBetween(pos,pt(route[i])));
  const looked=lookedAhead(here),kinds=[isElectric(tripVehicle()?.unit)?'charging':'fuel','toilets','food','rest'];
  const next=kinds.map(kind=>ahead.places.find(x=>x.at>here&&x.at-here<=looked.metres&&x.place.kinds.includes(kind)));
  const ask='from' in looked&&!ahead.busy&&!ahead.problem&&!next.every(Boolean);
  if(ask)ahead.busy=true;
  renderAhead(kinds,next,here,looked);
  if(!ask)return;
  let piece=looked.piece;
  if(!piece)ahead.pieces.push(piece=cutRoad(ahead.path.slice(looked.from))[0]);
  try{piece.places=(await api('/api/providers/roadside',json('POST',{path:piece.points}))).data||[];placeAhead();}
  catch(err){ahead.problem={off:featureOff(err),text:featureOff(err)?tl('What’s ahead needs a Places server in Admin › Maps & places.'):err.status?err.message:tl('Trip’s server can’t be reached. Check your signal, then try again.')};}
  finally{ahead.busy=false;}
  lookAhead();
}
function renderAhead(kinds,next,here,looked){
  const box=$('drive-ahead'),problem=ahead.problem,html='<dl>'+kinds.map((kind,i)=>{
    const x=next[i],none=ahead.busy?tl('Looking…'):looked.metres<1000?tl('Not known'):tl('None in the next {distance}',{distance:fmtDist(looked.metres,0)});
    return '<div'+(x?'':' class="none"')+'><dt>'+esc(tl(ROADSIDE[kind]))+'</dt><dd>'+(x?'<strong>'+esc(shortDist(x.at-here))+'</strong><span>'+esc([x.place.name,x.apart>=300?tl('{distance} off the road',{distance:shortDist(x.apart)}):''].filter(Boolean).join(' · '))+'</span>':esc(none))+'</dd></div>';
  }).join('')+'</dl>'+(problem?'<p class="ahead-problem" role="alert">'+esc(problem.text)+(problem.off?'':' <button id="drive-ahead-retry" class="secondary-button" type="button">'+esc(tl('Try again'))+'</button>')+'</p>':'');
  // Left alone when nothing changed, so a GPS fix doesn't take the button away under a finger.
  if(box.dataset.shown!==html){box.innerHTML=html;box.dataset.shown=html;$('drive-ahead-retry')?.addEventListener('click',()=>{ahead.problem=null;lookAhead();});}
  ahead.layer?.clear();
  for(const x of new Set(next.filter(Boolean).map(x=>x.place)))ahead.layer?.pin([x.latitude,x.longitude],'<div class="map-pin drive-ahead-pin">'+x.kinds.filter(k=>kinds.includes(k)).map(k=>ROADSIDE_MARK[k])[0]+'</div>',{title:x.name||tl(ROADSIDE[x.kinds[0]])});
}
function showAhead(open){ahead.open=open;ahead.problem=null;$('drive-ahead').classList.toggle('hidden',!open);$('drive-ahead-button').setAttribute('aria-expanded',String(open));if(open)lookAhead();else ahead.layer?.clear();}
// Speed limits in Navigation: the roads beside the rest of the day's drives, asked for in stretches of about 40 km, one at a
// time and nearest first, so they are there when the signal isn't. Cut from the planned road, so the server's saved answers are used.
const SPEED_STEP=200,SPEED_NEAR=120;
const speeds={legs:null,planned:[],pieces:[],path:null,from:0,busy:false,retryAt:0,roads:new Map(),course:null,road:null};
async function loadSpeeds(day,stop,route,idx){
  if(window.tripShared||speeds.busy||route.length<2||Date.now()<speeds.retryAt)return;
  roadAhead(day,stop,route);
  const {path,at,legs}=ahead;
  if(speeds.legs!==legs){speeds.legs=legs;speeds.planned=legs.flatMap(l=>l.geometry&&window.decodeTripPolyline?cutRoad(decodeTripPolyline(l.geometry),SPEED_STEP,200):[]);}
  if(speeds.path!==path){speeds.path=path;speeds.from=0;}
  let i=Math.max(speeds.from,idx),last=-Infinity;
  for(;i<path.length-1&&at[i]-at[idx]<AHEAD_MAX;i++)if(at[i]-last>=SPEED_STEP){last=at[i];if(!speeds.pieces.some(piece=>onPiece(path[i],piece,SPEED_NEAR)))break;}
  speeds.from=i;
  if(i>=path.length-1||at[i]-at[idx]>=AHEAD_MAX)return;
  const piece=speeds.planned.find(piece=>onPiece(path[i],piece,SPEED_NEAR))||cutRoad(path.slice(i),SPEED_STEP,200)[0];
  speeds.busy=true;
  try{for(const road of (await api('/api/providers/speed-limits',json('POST',{path:piece.points}))).data||[])speeds.roads.set(road.id,road);speeds.pieces.push(piece);}
  catch(err){speeds.retryAt=featureOff(err)?Infinity:Date.now()+60000;}
  finally{speeds.busy=false;}
  renderSpeed();
}
// The road you are on: within 25 m and running your way. Where two are as close, the one you were already on, so a crossing or
// a road alongside doesn't change the sign; with neither, no limit unless both have the same.
function speedRoad(pos,course,roads,last){
  if(!(pos?.accuracy<=50))return null;
  const p=[pos.latitude,pos.longitude],found=[];
  for(const road of roads){
    let apart=25,limit,on=false;
    for(let i=1;i<road.points.length;i++){
      const a=road.points[i-1],b=road.points[i];
      if([0,1].some(k=>Math.min(a[k],b[k])-p[k]>.001||p[k]-Math.max(a[k],b[k])>.001))continue;
      const metres=metresToSegment(p,a,b);if(metres>apart)continue;
      const turn=course==null?0:Math.abs((bearingTo(pt(a),pt(b))-course+540)%360-180);
      if(turn>40&&(road.oneway||turn<140))continue;
      apart=metres;on=true;limit=course==null&&!road.oneway&&road.limit!==road.back?undefined:turn>90?road.back:road.limit;
    }
    if(on)found.push({id:road.id,apart,limit});
  }
  const closest=Math.min(...found.map(x=>x.apart)),near=found.filter(x=>x.apart<=closest+10),same=near.find(x=>x.id===last?.id);
  return same||(near.every(x=>x.limit===near[0].limit)&&near.find(x=>x.apart===closest))||null;
}
function renderSpeed(){
  const pos=drive.pos,mph=prefs.distance==='mi',number=kmh=>Number.isFinite(kmh)?String(Math.round(mph?kmh/1.609344:kmh)):'-',unit=mph?tl('mph'):tl('km/h');
  speeds.course=pos?.course??speeds.course;speeds.road=speedRoad(pos,speeds.course,speeds.roads.values(),speeds.road);
  const limit=number(speeds.road?.limit),pace=number(pos?.speed>=0&&pos.speed!==null?pos.speed*3.6:NaN);
  $('drive-limit').textContent=limit;$('drive-limit').setAttribute('aria-label',limit==='-'?tl('Speed limit not known'):tl('Speed limit {n} {unit}',{n:limit,unit}));
  $('drive-pace-number').textContent=pace;$('drive-pace-unit').textContent=unit;$('drive-pace').setAttribute('aria-label',pace==='-'?tl('Your speed isn’t known'):tl('Your speed {n} {unit}',{n:pace,unit}));
}
$('share-button').addEventListener('click',()=>openShare().catch(err=>toast(err.message)));
$('share-drive-button').addEventListener('click',()=>openShareDrive().catch(err=>toast(err.message)));
$('drive-exit').addEventListener('click',closeDrive);// The browser drops the screen lock when the app is left; take it back on return while driving mode is open.
document.addEventListener('visibilitychange',async()=>{if(document.hidden){flushRec();return;}if(drive.watch!=null&&(!drive.wake||drive.wake.released)){try{drive.wake=await navigator.wakeLock?.request('screen');}catch{}}});
$('drive-ahead-button').addEventListener('click',()=>showAhead(!ahead.open));
// Android's photo picker takes the location out of photos. A type that isn't an image makes Chrome open the file browser instead, which leaves it in.
const PHOTO_TYPES='image/jpeg,image/png,image/webp'+(/Android/.test(navigator.userAgent)?',application/x-trip-photo':'');
$('drive-photos').innerHTML=icon('photos')+' '+esc(tl('Add photos'))+'<input type="file" accept="'+PHOTO_TYPES+'" multiple data-add-photos>';
$('drive-record').addEventListener('click',()=>setRecording(!drive.rec?.on));
$('drive-skip').addEventListener('click',()=>{const t=driveTarget();if(!t)return;const {id,name}=t.entry.stop,skip=on=>{on?drive.skipped.add(id):drive.skipped.delete(id);drive.roadsKey='';renderDrive();renderPhoneView();};skip(true);toast(tl('{name} skipped',{name}),()=>skip(false));});
$('drive-roads-retry').addEventListener('click',()=>{drive.roadsKey='';renderDrive();});
$('drive-complete').addEventListener('click',()=>{closeDrive();openCompleteTrip().catch(err=>toast(err.message));});

document.querySelectorAll('[data-drive-mode]').forEach(b=>b.addEventListener('click',()=>{savePref('driveMode',b.dataset.driveMode);renderDrive();}));
