// The planner on a read-only or co-driver link (/shared/<token>). There is no API for someone without an account: every answer
// web/app.js may have is in the page, already cleared of what the link hides (server/trips/share-link.ts). Loaded before web/app.js.
(() => {
  const { answers, note, drive, finished, units } = JSON.parse(document.getElementById('shared-trip').textContent);
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const ask = (action, method, body, signal) => fetch(location.pathname.replace(/\/+$/, '') + '/' + action, { method, signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  window.tripShared = {
    note,
    // On a co-driver link, a name for it that isn't its secret; else undefined.
    drive,
    // A finished drive: its own page, in the owner's units, with photos from this address.
    finished, units,
    photos: location.pathname.replace(/\/+$/, '') + '/photos',
    // Anything else, such as weather, is left out quietly, as on a server that doesn't have it.
    fetch: async (path, { method = 'GET', body, signal } = {}) => {
      if (method === 'GET' && Object.hasOwn(answers, path)) return reply(200, answers[path]);
      const visit = drive && method === 'PATCH' && /\/stops\/([^/]+)\/visited$/.exec(path);
      if (visit) return ask('visited', method, { ...JSON.parse(body), stop: decodeURIComponent(visit[1]) }, signal);
      if (drive && method === 'POST' && path === '/api/providers/route') {
        const { from, to } = JSON.parse(body);
        return ask('route', method, { from, to }, signal);
      }
      return reply(404, { notConfigured: true });
    },
  };
})();
