// The Pages demo's API: answers the app's requests in the browser from the sample data in demo/data.js.
// Days, stops, visits, routes, the checklist and starting or finishing a trip change in memory; a reload resets them.
// Anything else (sign-in, new trips, settings, exports, AI) answers with a message saying the demo can't do it.
(() => {
  const data = window.TRIP_DEMO_DATA || { fixtures: {}, version: 'dev', repo: '' };
  const fx = data.fixtures;
  const say = (text, values) => (typeof tl === 'function' ? tl(text, values) : text.replace(/\{(\w+)\}/g, (_, k) => values?.[k] ?? ''));
  const reply = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: body === undefined ? {} : { 'content-type': 'application/json' } });
  const refuse = () => reply(403, { error: say('This is the demo, so this part is switched off. Install trip to use it.') });
  const now = () => new Date().toISOString();
  const id = () => crypto.randomUUID();
  const tripPath = t => '/api/trips/' + encodeURIComponent(t);
  const dayPath = (t, d) => tripPath(t) + '/days/' + encodeURIComponent(d);
  const trip = t => fx['/api/trips'].trips.find(x => x.id === t);
  const stopsOf = (t, d) => fx[dayPath(t, d) + '/stops']?.stops;

  function distance(a, b) {
    const rad = x => x * Math.PI / 180, dLat = rad(b.latitude - a.latitude), dLng = rad(b.longitude - a.longitude);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLng / 2) ** 2;
    return Math.round(2 * 6371000 * Math.asin(Math.sqrt(h)));
  }
  // Straight lines at 60 km/h, as the real app does with no routing provider.
  function refreshLegs(t, d) {
    const days = fx[tripPath(t) + '/days'].days, index = days.findIndex(x => x.id === d);
    const before = days.slice(0, index).reverse().map(x => stopsOf(t, x.id)).find(s => s?.length);
    let from = before ? before.at(-1).stop.location : trip(t).startLocation;
    const legs = (stopsOf(t, d) || []).map(({ stop }, i) => {
      const metres = distance(from, stop.location);
      const leg = { id: id(), tripDayId: d, order: i + 1, toStopId: stop.id, fromLocation: from, toLocation: stop.location, distanceMetres: metres, durationSeconds: Math.round(metres / (60000 / 3600)), provider: 'straight-line', calculatedAt: now() };
      from = stop.location;
      return leg;
    });
    // The last day goes on to the destination, or home on a loop, even with no stops of its own.
    const end = index === days.length - 1 ? trip(t).endLocation || trip(t).startLocation : null, metres = end ? distance(from, end) : 0;
    if (metres > 0) legs.push({ id: id(), tripDayId: d, order: legs.length + 1, ...(legs.length ? { fromStopId: legs.at(-1).toStopId } : {}), fromLocation: from, toLocation: end, distanceMetres: metres, durationSeconds: Math.round(metres / (60000 / 3600)), provider: 'straight-line', calculatedAt: now() });
    fx[dayPath(t, d) + '/route-legs'] = { routeLegs: legs };
    return legs;
  }
  const allLegs = t => fx[tripPath(t) + '/days'].days.flatMap(d => fx[dayPath(t, d.id) + '/route-legs']?.routeLegs || []);
  const setStatus = (t, status) => Object.assign(trip(t), { status, updatedAt: now() });

  function lifecycle(t, action, body) {
    const key = tripPath(t) + '/lifecycle', life = fx[key], started = fx['/api/trips'].started ||= {};
    if (action === 'start') started[t] = now(); else delete started[t];
    if (action === 'start') fx[key] = { ...life, phase: 'underway', startedAt: now(), ...(Number.isFinite(body.startOdometer) ? { startOdometer: body.startOdometer, odometerUnit: body.odometerUnit === 'mi' ? 'mi' : 'km' } : {}) };
    else if (action === 'reopen') { const { outcome, completedAt, ...open } = life; fx[key] = { ...open, phase: open.startedAt ? 'underway' : 'planned' }; if (open.startedAt) started[t] = open.startedAt; setStatus(t, 'planned'); }
    else {
      const days = fx[tripPath(t) + '/days'].days;
      const stops = days.flatMap(d => (stopsOf(t, d.id) || []).map(({ association, stop }) => ({ tripDayId: d.id, stopId: stop.id, outcome: association.visitedAt ? 'visited' : 'skipped' })));
      const start = body.startOdometer ?? life.startOdometer, unit = body.odometerUnit ?? life.odometerUnit;
      const odometer = Number.isFinite(start) && Number.isFinite(body.endOdometer);
      const metres = odometer ? Math.round((body.endOdometer - start) * (unit === 'mi' ? 1609.344 : 1000)) : allLegs(t).reduce((n, l) => n + l.distanceMetres, 0);
      const completedAt = now();
      fx[key] = { ...life, phase: 'completed', completedAt, outcome: { tripId: t, completedAt, distanceMetres: metres, distanceSource: odometer ? 'odometer' : 'planned_route', stops } };
      setStatus(t, 'completed');
    }
    return reply(200, fx[key]);
  }

  // Sample places for search: every stop in the sample trips.
  function places(query) {
    const q = String(query || '').toLowerCase(), seen = new Set();
    return Object.keys(fx).filter(k => k.endsWith('/stops')).flatMap(k => fx[k].stops).map(({ stop }) => stop)
      .filter(s => (s.name + ' ' + s.location.label).toLowerCase().includes(q) && !seen.has(s.name) && seen.add(s.name));
  }

  function route(method, path, body) {
    const p = path.split('?')[0], parts = p.split('/').map(decodeURIComponent); // ['', 'api', 'trips', t, 'days', d, 'stops', s, ...]
    if (p.startsWith('/api/garage/') || p === '/api/google-maps' || /^\/api\/trips\/[^/]+\/track(\/|$)/.test(p)) return refuse();
    // The demo has one person, so there is nobody to share a trip with.
    if (method === 'GET' && parts[2] === 'trips' && trip(parts[3]) && parts[4] === 'sharing' && parts.length === 5) return reply(200, { ownerId: 'demo', ownerName: 'Demo', access: 'owner', canManage: true, link: false, coDriver: { link: false }, shares: [], people: [] });
    // Nothing is checked: made-up warnings would look real, and real ones wouldn't fit the sample trips.
    if (method === 'GET' && trip(parts[3]) && p === tripPath(parts[3]) + '/road-alerts') return reply(503, { error: say('This is the demo, so this part is switched off. Install trip to use it.'), notConfigured: true });
    if (method === 'GET') return fx[p] ? reply(200, structuredClone(fx[p])) : reply(404, { error: say('Not found.') });
    if (p === '/api/providers/geocode') return reply(200, { data: places(body.query).slice(0, body.limit || 5).map(s => s.location) });
    if (p === '/api/providers/places') return reply(200, { data: places(body.query).filter(s => !body.categories || body.categories.includes(s.category) && Math.hypot(s.location.latitude - body.near.latitude, (s.location.longitude - body.near.longitude) * 0.8) * 111_000 < body.radiusMetres).slice(0, body.limit || 10).map(s => ({ id: 'sample-' + s.id, name: s.name, category: s.category, location: s.location, ...(s.details || { source: { provider: 'sample' } }) })) });
    // Straight lines, as the real app does with no routing server.
    if (p === '/api/providers/route-matrix') return reply(200, { data: body.points.map(a => body.points.map(b => Math.round(distance(a, b) / (60000 / 3600)))), metadata: { provider: 'straight-line', retrievedAt: now() } });
    // Sample weather so the demo shows the feature; it is not a real forecast.
    if (p === '/api/providers/weather') { const n = Number(String(body.date).slice(8, 10)) % 5; return reply(200, { data: { date: body.date, code: [1, 3, 61, 0, 80][n], maxC: 22 + n, minC: 12 + n / 2, rainChance: [10, 20, 70, 0, 60][n] }, metadata: { provider: 'sample', retrievedAt: new Date().toISOString() } }); }
    // The sample stops are made up, so there are no photos of them.
    if (p === '/api/providers/photos') return reply(200, { data: [], metadata: { provider: 'sample', retrievedAt: now() } });
    if (parts[2] !== 'trips' || !parts[3] || !trip(parts[3])) return refuse();
    const t = parts[3], rest = parts.slice(4);
    if (rest.length === 1 && ['start', 'complete', 'reopen'].includes(rest[0]) && method === 'POST') return lifecycle(t, rest[0], body);
    if (rest[0] === 'fuel-estimate' && method === 'POST') {
      const km = allLegs(t).reduce((n, l) => n + l.distanceMetres, 0) / 1000, litres = km * body.consumptionLitresPer100Km / 100;
      return reply(200, { fuelEstimate: { distanceKm: km, routeLegCount: allLegs(t).length, estimatedLitres: litres, estimatedCost: litres * body.fuelPricePerLitre } });
    }
    // Deleting a sample trip lasts until the page is reloaded, like every other change in the demo.
    if (!rest.length && method === 'DELETE') { const list = fx['/api/trips'].trips; list.splice(list.indexOf(trip(t)), 1); return reply(204); }
    if (rest[0] === 'checklist') {
      const list = fx[tripPath(t) + '/checklist'].items, item = list.find(i => i.id === rest[1]);
      if (method === 'POST' && !rest[1]) {
        const text = String(body.text || '').trim();
        if (!text) return reply(400, { error: say('Enter the checklist item.') });
        const added = { id: id(), tripId: t, text, order: list.length + 1, createdAt: now(), updatedAt: now() };
        list.push(added);
        return reply(201, { item: added });
      }
      if (!item) return reply(404, { error: say('Not found.') });
      if (method === 'DELETE') { list.splice(list.indexOf(item), 1); return reply(204); }
      if (method === 'PATCH') {
        if (typeof body.completed === 'boolean') { if (body.completed) item.completedAt = now(); else delete item.completedAt; }
        if (typeof body.text === 'string' && body.text.trim()) item.text = body.text.trim();
        item.updatedAt = now();
        return reply(200, { item });
      }
    }
    if (!rest.length && method === 'PATCH' && Object.keys(body).join() === 'endDate') { Object.assign(trip(t), body, { updatedAt: now() }); return reply(200, { trip: trip(t) }); }
    const days = fx[tripPath(t) + '/days']?.days;
    const removed = fx[tripPath(t) + '/removed-stops'].removedStops, noteRemoved = (day, list) => removed.unshift(...list.map(({ stop }) => ({ stop, dayNumber: day.dayNumber, removedAt: now() })));
    if (rest[0] === 'removed-stops' && rest[1] && method === 'POST') {
      const at = removed.findIndex(x => x.stop.id === rest[1]);
      if (at < 0) return reply(404, { error: say('Not found.') });
      const [{ stop, dayNumber }] = removed.splice(at, 1), day = days.find(x => x.dayNumber === dayNumber) || days.at(-1), list = stopsOf(t, day.id);
      const association = { id: id(), tripDayId: day.id, stopId: stop.id, order: list.length + 1, locked: false };
      list.push({ association, stop });
      return reply(201, { association, stop });
    }
    // A day takes its date from the trip's start date and its number.
    const number = (day, n) => { day.dayNumber = n; delete day.date; if (trip(t).startDate) day.date = new Date(Date.parse(trip(t).startDate) + (n - 1) * 864e5).toISOString().slice(0, 10); return day; };
    if (rest[0] === 'days' && rest.length === 1 && method === 'POST') {
      const day = number({ id: id(), tripId: t, notes: '' }, days.length + 1);
      days.push(day); fx[dayPath(t, day.id) + '/stops'] = { stops: [] }; fx[dayPath(t, day.id) + '/route-legs'] = { routeLegs: [] };
      return reply(201, { day });
    }
    if (rest[0] === 'days' && rest.length === 2 && method === 'PATCH' && ['startTime', 'arriveTime'].includes(Object.keys(body).join()) && days.some(x => x.id === rest[1])) {
      const day = days.find(x => x.id === rest[1]); delete day.startTime; delete day.arriveTime; Object.assign(day, body);
      return reply(200, { day });
    }
    if (rest[0] === 'days' && rest.length === 2 && method === 'DELETE' && days.some(x => x.id === rest[1])) {
      const [gone] = days.splice(days.findIndex(x => x.id === rest[1]), 1); noteRemoved(gone, stopsOf(t, gone.id)); days.forEach((x, i) => number(x, i + 1));
      return reply(204);
    }
    // The order of several days at once; stops can change day.
    if (rest[0] === 'stops' && rest.length === 1 && method === 'PATCH') {
      const moving = new Map(body.days.flatMap(x => stopsOf(t, x.dayId)).map(x => [x.stop.id, x]));
      for (const { dayId, orderedStopIds } of body.days) stopsOf(t, dayId).splice(0, Infinity, ...orderedStopIds.map((stopId, i) => { const x = moving.get(stopId); Object.assign(x.association, { tripDayId: dayId, order: i + 1 }); return x; }));
      return reply(200, { days: body.days.map(x => ({ dayId: x.dayId, stops: stopsOf(t, x.dayId) })) });
    }
    if (rest[0] !== 'days' || !rest[1] || !stopsOf(t, rest[1])) return refuse();
    const d = rest[1], stops = stopsOf(t, d), entry = stops.find(x => x.stop.id === rest[3]);
    const renumber = () => stops.forEach((x, i) => { x.association.order = i + 1; });
    if (rest[2] === 'route-legs' && rest[3] === 'refresh' && method === 'POST') return reply(200, { routeLegs: refreshLegs(t, d) });
    if (rest[2] !== 'stops') return refuse();
    if (!rest[3] && method === 'POST') {
      const stop = { id: id(), name: body.name, category: body.category, location: body.location, durationMinutes: body.durationMinutes, ...(body.notes ? { notes: body.notes } : {}), ...(body.mustArriveBy ? { mustArriveBy: body.mustArriveBy } : {}), ...(body.bookingReference ? { bookingReference: body.bookingReference } : {}), ...(body.details ? { details: body.details } : {}), origin: 'manual' };
      const association = { id: id(), tripDayId: d, stopId: stop.id, order: stops.length + 1, locked: false };
      stops.push({ association, stop });
      return reply(201, { association, stop });
    }
    if (!rest[3] && method === 'PATCH') {
      const order = body.orderedStopIds || [];
      stops.sort((a, b) => order.indexOf(a.stop.id) - order.indexOf(b.stop.id));
      renumber();
      return reply(200, { stops });
    }
    if (!entry) return reply(404, { error: say('Not found.') });
    if (rest[4] === 'visited' && method === 'PATCH') {
      if (body.visited) entry.association.visitedAt = now(); else delete entry.association.visitedAt;
      return reply(200, { association: entry.association });
    }
    if (method === 'DELETE') { noteRemoved(days.find(x => x.id === d), stops.splice(stops.indexOf(entry), 1)); renumber(); return reply(204); }
    if (method === 'PATCH') {
      const { details, dayId, ...changes } = body;
      Object.assign(entry.stop, changes);
      if (details === null) delete entry.stop.details; else if (details) entry.stop.details = details;
      if (dayId && stopsOf(t, dayId)) {
        stops.splice(stops.indexOf(entry), 1); renumber();
        entry.association.tripDayId = dayId; entry.association.order = stopsOf(t, dayId).push(entry);
      }
      return reply(200, entry);
    }
    return refuse();
  }

  window.tripDemo = {
    async fetch(path, options = {}) {
      let body = {};
      try { body = options.body ? JSON.parse(options.body) : {}; } catch {}
      return route((options.method || 'GET').toUpperCase(), String(path), body);
    },
  };

  // Download links (exports, the env file) would leave the page for an API that isn't there.
  document.addEventListener('click', event => {
    const link = event.target.closest?.('a[href*="/api/"]');
    if (!link) return;
    event.preventDefault();
    if (typeof toast === 'function') toast(say('This is the demo, so this part is switched off. Install trip to use it.'));
  }, true);

  document.addEventListener('DOMContentLoaded', () => {
    const banner = document.createElement('div');
    banner.className = 'demo-banner';
    banner.setAttribute('role', 'note');
    const link = document.createElement('a');
    link.href = data.repo; link.textContent = say('Get trip'); link.rel = 'noopener';
    banner.append(say('Demo with sample data. Changes last until you reload. Version {version}.', { version: data.version }) + ' ', link);
    document.querySelector('.app-shell').prepend(banner);
    document.documentElement.classList.add('demo');
  });
})();
