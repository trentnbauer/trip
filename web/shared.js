// The planner on a read-only link (/shared/<token>). There is no API for someone without an account: every answer web/app.js
// may have is in the page, already cleared of what the link hides (server/trips/share-link.ts). Loaded before web/app.js.
(() => {
  const { answers, note } = JSON.parse(document.getElementById('shared-trip').textContent);
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  window.tripShared = {
    note,
    // Anything else, such as weather, is left out quietly, as on a server that doesn't have it.
    fetch: async (path, { method = 'GET' } = {}) => method === 'GET' && Object.hasOwn(answers, path) ? reply(200, answers[path]) : reply(404, { notConfigured: true }),
  };
})();
