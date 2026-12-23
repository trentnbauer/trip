// Runs in the /google frame (server/google-maps.ts): finds one stop on Google and shows Google's own card for it.
// The page around the frame says everything in words; this only tells it how things went.
(async () => {
  const tell = (state, more) => parent.postMessage({ google: state, ...more }, location.origin);
  try {
    const { dark, compact, again, ...stop } = JSON.parse(decodeURIComponent(location.hash.slice(1))), { name, latitude, longitude } = stop;
    // Trip counts every request before it is made, and stops at the month's free allowance.
    const count = async (method, more) => {
      const answer = await fetch('/api/google-maps', { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...stop, ...more }) });
      if (!answer.ok) tell(answer.status === 429 ? 'spent' : 'off');
      return answer.ok && answer.json();
    };
    const known = await count('POST', { again });
    if (!known) return;
    if (known.placeId === null) return tell('none');
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
    window.gm_authFailure = () => tell('refused'); // Google calls this when the key is wrong or isn't allowed on this address
    await new Promise((resolve, reject) => {
      window.googleReady = resolve;
      const script = document.createElement('script');
      script.src = 'https://maps.googleapis.com/maps/api/js?' + new URLSearchParams({ key: known.key, v: 'weekly', loading: 'async', callback: 'googleReady', language: document.documentElement.lang });
      script.onerror = reject;
      document.head.append(script);
    });
    await google.maps.importLibrary('places');
    const make = (tag, props = {}, ...children) => { const el = Object.assign(document.createElement(tag), props); el.append(...children); return el; };
    const chosen = make('gmp-place-details-place-request');
    const card = compact
      ? make('gmp-place-details-compact', {}, chosen, ...['media', 'name', 'rating', 'type', 'open-now-status', 'attribution'].map(part => make('gmp-place-' + part)))
      : make('gmp-place-details', {}, chosen, make('gmp-place-all-content'));
    let list, saved = known.placeId;
    const show = place => { chosen.place = place; if (!card.isConnected) document.body.append(card); card.hidden = false; if (list) list.hidden = true; };
    const search = choose => {
      // About 5 km each way: far enough for a town or a park, near enough that a chain's other shops don't come up.
      const lat = 0.045, lng = lat / Math.max(0.1, Math.cos(latitude * Math.PI / 180));
      const wanted = make('gmp-place-text-search-request', { maxResultCount: 5, locationRestriction: { south: Math.max(-90, latitude - lat), north: Math.min(90, latitude + lat), west: longitude - lng, east: longitude + lng }, textQuery: name });
      list = make('gmp-place-search', { selectable: true }, wanted, make('gmp-place-standard-content'));
      // Only the ID is saved: the rest of Google's answer may not be.
      const pick = async place => { if (await count('PUT', { placeId: place.id })) show(place); };
      list.addEventListener('gmp-error', () => tell('refused'));
      list.addEventListener('gmp-load', async () => {
        if (!list.places.length) { if (await count('PUT', { placeId: null })) tell('none'); }
        else if (!choose) pick(list.places[0]);
      }, { once: true });
      list.addEventListener('gmp-select', event => pick(event.place));
      document.body.append(list);
    };
    card.addEventListener('gmp-load', () => tell('shown'));
    card.addEventListener('gmp-error', async () => {
      if (!saved) return tell('refused');
      // A saved ID can be out of date: look for the place once more.
      saved = ''; card.remove();
      if (await count('POST', { again: true })) search();
    });
    new ResizeObserver(() => tell('size', { height: card.offsetHeight })).observe(card);
    // "Not this place?" shows the other matches. After a saved ID there are none yet, so that is another search.
    addEventListener('message', async event => {
      if (event.origin !== location.origin || event.data !== 'others') return;
      if (list || await count('POST', { again: true })) { card.hidden = true; if (list) list.hidden = false; else search(true); }
    });
    if (saved) show(saved); else search();
  } catch { tell('unreachable'); }
})();
