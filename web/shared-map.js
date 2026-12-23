// The map on a read-only shared trip (/shared/<token>). Everything it draws is in data-map, which the server has already
// cleared of what the link hides (server/trips/share-link.ts). Served as /shared/map.js, after web/polyline.js.
(() => {
  const box = document.getElementById('map');
  // Hidden until Leaflet is here, so a reader who can't load it still gets the written plan.
  if (!box || !window.L) return;
  const data = JSON.parse(box.dataset.map);
  box.hidden = false;
  const map = L.map(box, { zoomControl: false, scrollWheelZoom: false }), all = [];
  L.control.zoom({ zoomInTitle: data.zoomIn, zoomOutTitle: data.zoomOut }).addTo(map);
  // The page sends no Referer, as its address is the secret. Tiles get the site's name only, which OpenStreetMap asks for.
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, referrerPolicy: 'strict-origin', attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors' }).addTo(map);
  const pin = (at, mark, name, note, colour) => {
    const face = document.createElement('div'), text = document.createElement('div'), strong = document.createElement('strong');
    face.className = 'pin' + (mark.length > 1 ? ' wide' : ''); face.textContent = mark;
    if (colour) face.style.background = colour;
    strong.textContent = name; text.append(strong);
    if (note) text.append(document.createElement('br'), note);
    L.marker(at, { icon: L.divIcon({ className: '', html: face, iconSize: [28, 28], iconAnchor: [14, 14] }), title: name, alt: name, zIndexOffset: colour ? 0 : -1000 }).bindPopup(text).addTo(map);
    all.push(at);
  };
  for (const day of data.days) {
    for (const line of day.lines) {
      const road = line.road ? window.decodeTripPolyline(line.road) : [], routed = road.length > 1, points = routed ? road : [line.from, line.to];
      L.polyline(points, { color: day.colour, interactive: false, ...(routed ? { weight: 4, opacity: 0.8 } : { weight: 3, opacity: 0.45, dashArray: '6 8' }) }).addTo(map);
      all.push(...points);
    }
    day.stops.forEach((stop, i) => pin(stop.at, String(i + 1), stop.name, day.title, day.colour));
  }
  for (const end of data.ends) pin(end.at, end.mark, end.name);
  map.fitBounds(all, { padding: [32, 32], maxZoom: 13 });
})();
