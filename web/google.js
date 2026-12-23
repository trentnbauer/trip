// Runs in the /google frame (server/google-maps.ts): finds one stop on Google and shows Google's own card for it.
// The page around the frame says everything in words; this only tells it how things went.
(async () => {
  const tell = state => parent.postMessage({ google: state }, location.origin);
  try {
    const { name, latitude, longitude, dark } = JSON.parse(decodeURIComponent(location.hash.slice(1)));
    const answer = await fetch('/api/google-maps');
    if (!answer.ok) return tell('off');
    const { key } = await answer.json();
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
    window.gm_authFailure = () => tell('refused'); // Google calls this when the key is wrong or isn't allowed on this address
    await new Promise((resolve, reject) => {
      window.googleReady = resolve;
      const script = document.createElement('script');
      script.src = 'https://maps.googleapis.com/maps/api/js?' + new URLSearchParams({ key, v: 'weekly', loading: 'async', callback: 'googleReady', language: document.documentElement.lang });
      script.onerror = reject;
      document.head.append(script);
    });
    await google.maps.importLibrary('places');
    const make = (tag, props = {}, ...children) => { const el = Object.assign(document.createElement(tag), props); el.append(...children); return el; };
    // About 5 km each way: far enough for a town or a park, near enough that a chain's other shops don't come up.
    const lat = 0.045, lng = lat / Math.max(0.1, Math.cos(latitude * Math.PI / 180));
    const wanted = make('gmp-place-text-search-request', { maxResultCount: 5, locationRestriction: { south: Math.max(-90, latitude - lat), north: Math.min(90, latitude + lat), west: longitude - lng, east: longitude + lng }, textQuery: name });
    const list = make('gmp-place-search', { selectable: true }, wanted, make('gmp-place-standard-content'));
    const chosen = make('gmp-place-details-place-request');
    const card = make('gmp-place-details', {}, chosen, make('gmp-place-all-content'));
    const open = place => { chosen.place = place; if (!card.isConnected) document.body.append(card); card.hidden = false; list.hidden = true; };
    for (const el of [list, card]) el.addEventListener('gmp-error', () => tell('refused'));
    list.addEventListener('gmp-load', () => { if (list.places.length) open(list.places[0]); else tell('none'); }, { once: true });
    list.addEventListener('gmp-select', event => open(event.place));
    card.addEventListener('gmp-load', () => tell(list.places.length > 1 ? 'several' : 'one'));
    // "Not this place?" shows the other matches Google found, without asking it again.
    addEventListener('message', event => { if (event.origin === location.origin && event.data === 'others') { list.hidden = false; card.hidden = true; } });
    document.body.append(list);
  } catch { tell('unreachable'); }
})();
