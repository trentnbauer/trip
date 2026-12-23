// The map on a read-only shared trip (/shared/<token>). Everything it draws is in data-map, which the server has already
// cleared of what the link hides (server/trips/share-link.ts). Served as /shared/map.js, after web/polyline.js and web/map.js.
(() => {
  const box = document.getElementById('map');
  // Hidden until MapLibre is here, so a reader who can't load it still gets the written plan.
  if (!box || !window.maplibregl) return;
  const data = JSON.parse(box.dataset.map);
  box.hidden = false;
  // The wheel scrolls the page, not the map.
  const map = tripMap(box, { scrollZoom: false, locale: { 'NavigationControl.ZoomIn': data.zoomIn, 'NavigationControl.ZoomOut': data.zoomOut, 'Popup.Close': data.close } });
  if (!map) { box.hidden = true; return; }
  map.gl.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-left');
  const all = map.group();
  const pin = (at, mark, name, note, colour) => {
    const face = document.createElement('div'), text = document.createElement('div'), strong = document.createElement('strong');
    face.className = 'pin' + (mark.length > 1 ? ' wide' : ''); face.textContent = mark;
    if (colour) face.style.background = colour;
    strong.textContent = name; text.append(strong);
    if (note) text.append(document.createElement('br'), note);
    all.pin(at, face.outerHTML, { title: name, order: colour ? 1 : 0, popup: text.innerHTML });
  };
  for (const day of data.days) {
    for (const line of day.lines) {
      const road = line.road ? window.decodeTripPolyline(line.road) : [];
      if (road.length > 1) all.line(road, { colour: day.colour, edge: true });
      else all.line([line.from, line.to], { colour: day.colour, width: 3, opacity: 0.6, dash: [2, 2.7] });
    }
    day.stops.forEach((stop, i) => pin(stop.at, String(i + 1), stop.name, day.title, day.colour));
  }
  for (const end of data.ends) pin(end.at, end.mark, end.name);
  map.fit(all.points, { padding: { top: 32, bottom: 32, left: 32, right: 32 }, maxZoom: 12 });
})();
