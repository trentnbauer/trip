// The map in the planner, in driving mode and on shared links: MapLibre with OpenFreeMap's styles, light or dark with the page.
// Places are [latitude, longitude] here, as everywhere else in Trip; only this file knows MapLibre has them the other way round.
(() => {
  const HOST = 'https://tiles.openfreemap.org', STYLES = { light: HOST + '/styles/liberty', dark: HOST + '/styles/dark' };
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)');
  const root = document.documentElement;
  const isDark = () => root.dataset.theme ? root.dataset.theme === 'dark' : prefersDark.matches;
  const flip = ([a, b]) => [b, a];
  const isBuilding = layer => layer['source-layer'] === 'building';
  // A colour or the name of a CSS variable, such as --accent, so lines follow the theme.
  const paint = colour => colour.startsWith('--') ? getComputedStyle(root).getPropertyValue(colour).trim() : colour;

  // OpenFreeMap's style with Trip's lines added. They go above every road and below the names: some styles have a name layer
  // among their roads, so "before the first name" would leave roads drawn over the trip.
  function dress(style, data, dark, buildings) {
    const source = style.layers.find(isBuilding)?.source;
    const layers = style.layers.filter(l => l.type !== 'fill-extrusion').map(l => isBuilding(l) && l.type === 'fill' ? { ...l, maxzoom: 24 } : l);
    const width = extra => ['interpolate', ['linear'], ['zoom'], 12, ['+', ['get', 'width'], extra], 17, ['+', ['*', ['get', 'width'], ['get', 'grow']], extra]];
    const line = (id, filter, layout, extra) => ({ id, type: 'line', source: 'trip', filter, layout: { 'line-join': 'round', ...layout }, paint: { 'line-color': ['get', 'colour'], 'line-width': width(0), 'line-opacity': ['get', 'opacity'], ...extra } });
    const solid = ['!', ['has', 'dash']];
    layers.splice(layers.findLastIndex(l => l.type !== 'symbol') + 1, 0,
      ...source ? [{ id: 'trip-buildings', type: 'fill-extrusion', source, 'source-layer': 'building', minzoom: 14, filter: ['!', ['has', 'hide_3d']], layout: { visibility: buildings ? 'visible' : 'none' }, paint: {
        'fill-extrusion-color': dark ? '#4a5160' : '#dcd6cc', 'fill-extrusion-opacity': .85, 'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 5], 'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0] } }] : [],
      line('trip-edge', ['all', solid, ['get', 'edge']], { 'line-cap': 'round' }, { 'line-color': dark ? '#0b0b0b' : '#fff', 'line-width': width(4) }),
      line('trip-line', solid, { 'line-cap': 'round' }),
      line('trip-dash', ['has', 'dash'], {}, { 'line-dasharray': ['array', 'number', ['get', 'dash']] }));
    return { ...style, sources: { ...style.sources, trip: { type: 'geojson', data } }, layers };
  }

  // Returns null when the browser can't draw the map (no WebGL).
  window.tripMap = (box, { buildings = false, ...options } = {}) => {
    let base = { version: 8, sources: {}, layers: [] }, dark = isDark(), look = '', wanted = 0, popup = null, tip = null, waiting = false, placed = false;
    const groups = new Set();
    const lines = () => [...groups].filter(g => g.shown).flatMap(g => g.lines);
    const data = () => ({ type: 'FeatureCollection', features: lines().map((l, i) => ({ type: 'Feature', properties: { ...l.style, i, colour: paint(l.style.colour), opacity: l.style.opacity * (l.group.faded ? .4 : 1) }, geometry: { type: 'LineString', coordinates: l.points.map(flip) } })) });
    let gl;
    try { gl = new maplibregl.Map({ container: box, style: dress(base, data(), dark, buildings), attributionControl: {}, maxPitch: 70, ...options, ...(options.center && { center: flip(options.center) }) }); }
    catch (error) { console.error(error); return null; }
    const redraw = () => gl.getSource('trip')?.setData(data());
    // Many lines are added at once, so they are drawn together.
    const changed = () => { if (waiting) return; waiting = true; queueMicrotask(() => { waiting = false; redraw(); }); };
    const restyle = () => gl.setStyle(dress(base, data(), dark, buildings), { diff: false });

    // The trip shows without the background map when OpenFreeMap can't be reached; it is asked again when the connection is back.
    async function load() {
      const turn = ++wanted;
      let style = null;
      try { const res = await fetch(STYLES[dark ? 'dark' : 'light']); if (res.ok) style = await res.json(); } catch { /* no connection */ }
      if (turn !== wanted) return;
      base = style || { version: 8, sources: {}, layers: [{ id: 'background', type: 'background', paint: { 'background-color': dark ? '#0c0c0c' : '#f0ede6' } }] };
      if (!style) window.addEventListener('online', load, { once: true });
      restyle();
    }
    const follow = () => {
      const now = isDark(), next = now + paint('--accent');
      if (now !== dark) { dark = now; load(); } else if (next !== look) redraw();
      look = next;
    };
    new MutationObserver(follow).observe(root, { attributes: true, attributeFilter: ['data-theme', 'style'] });
    prefersDark.addEventListener('change', follow);
    // MapLibre skips a change of size in the frame it starts in, as driving mode makes.
    requestAnimationFrame(() => { if (gl.getCanvas().clientWidth !== box.clientWidth || gl.getCanvas().clientHeight !== box.clientHeight) gl.resize(); });
    gl.on('style.load', redraw); // what was added while the style was on its way
    look = dark + paint('--accent');
    load();

    // The topmost line under a point that does something, with room for a finger.
    const lineAt = ({ x, y }, reach) => {
      const all = lines(), layers = ['trip-line', 'trip-dash'].filter(id => gl.getLayer(id));
      return all.some(l => l.tip || l.click) && layers.length ? gl.queryRenderedFeatures([[x - reach, y - reach], [x + reach, y + reach]], { layers }).map(f => all[f.properties.i]).find(l => l?.tip || l?.click) : undefined;
    };
    const showTip = (line, at) => {
      if (!line?.tip) { tip?.remove(); tip = null; return; }
      tip ??= new maplibregl.Popup({ closeButton: false, closeOnClick: false, className: 'map-tip', offset: 12, focusAfterOpen: false }).setLngLat(at).addTo(gl);
      tip.setText(line.tip).setLngLat(at);
    };
    gl.on('mousemove', e => { const line = e.originalEvent.target === gl.getCanvas() ? lineAt(e.point, 13) : undefined; // not under a pin or popup
      gl.getCanvas().style.cursor = line?.click ? 'pointer' : ''; showTip(line, e.lngLat); });
    gl.on('mouseout', () => showTip());
    gl.on('click', e => { const line = lineAt(e.point, 13); if (line?.click) line.click(); else showTip(line, e.lngLat); });

    const size = () => ({ width: box.clientWidth, height: box.clientHeight });
    const map = {
      gl,
      // Where a place is on a flat map at this zoom, in pixels. Unlike gl.project it doesn't change when the map tilts or turns.
      flat([lat, lon], zoom = gl.getZoom()) { const n = 512 * 2 ** zoom, r = lat * Math.PI / 180; return { x: (lon + 180) / 360 * n, y: (1 - Math.asinh(Math.tan(r)) / Math.PI) / 2 * n }; },
      // Flat, so everything asked for is in view. bearing: the way that points up, north unless it is given.
      fit(points, { padding = {}, maxZoom = 18, bearing = 0 } = {}) {
        if (!points.length) return;
        const { width, height } = size(), { top = 0, bottom = 0, left = 0, right = 0 } = padding;
        const across = Math.min(1, width * .8 / (left + right || 1)), down = Math.min(1, height * .8 / (top + bottom || 1)); // MapLibre stays put when padding fills the map
        const bounds = points.reduce((b, p) => b.extend(flip(p)), new maplibregl.LngLatBounds(flip(points[0]), flip(points[0])));
        gl.fitBounds(bounds, { padding: { top: top * down, bottom: bottom * down, left: left * across, right: right * across }, maxZoom, pitch: 0, bearing, duration: placed ? 500 : 0 });
        placed = true;
      },
      // One popup at a time, moved into view when it opens under a panel, and again when it grows. The HTML must be escaped.
      // --popup-room is the height free for it, for content that scrolls when it is taller.
      popup(at, html, { padding = {}, offset, onClose, pan = true } = {}) {
        map.closePopup();
        const own = popup = new maplibregl.Popup({ offset, maxWidth: '300px', focusAfterOpen: false }).setLngLat(flip(at)).setHTML(html).addTo(gl);
        own.on('close', () => { if (popup === own) popup = null; onClose?.(); });
        const el = own.getElement(), past = (start, end, low, high) => start < low ? start - low : end > high ? Math.min(end - high, start - low) : 0;
        const fit = () => {
          const { top = 8, bottom = 8, left = 8, right = 8 } = typeof padding === 'function' ? padding() : padding, frame = box.getBoundingClientRect();
          el.style.setProperty('--popup-room', Math.max(180, frame.height - top - bottom - 12) + 'px'); // 12: its tip
          own.options.anchor = undefined; own.setLngLat(own.getLngLat()); // the side of the pin with the most room
          const r = el.getBoundingClientRect();
          const by = [past(r.left, r.right, frame.left + left, frame.right - right), past(r.top, r.bottom, frame.top + top, frame.bottom - bottom)];
          if (!pan || !(Math.abs(by[0]) >= 1 || Math.abs(by[1]) >= 1)) return;
          // It stays on that side while the map moves, or it would jump away from where it was measured.
          own.options.anchor = /anchor-([a-z-]+)/.exec(el.className)?.[1];
          gl.once('moveend', () => { own.options.anchor = undefined; });
          gl.panBy(by, { duration: 250 });
        };
        fit();
        // Photos arrive after it opens. Once someone moves the map themselves, it is left where they put it.
        let height = el.offsetHeight;
        const grown = new ResizeObserver(() => { if (el.offsetHeight > height) fit(); height = el.offsetHeight; });
        const moved = event => { if (event.originalEvent) grown.disconnect(); };
        grown.observe(el); gl.on('movestart', moved);
        own.on('close', () => { grown.disconnect(); gl.off('movestart', moved); });
        return own;
      },
      closePopup() { popup?.remove(); },
      buildings(on) {
        buildings = on;
        if (gl.getLayer('trip-buildings')) gl.setLayoutProperty('trip-buildings', 'visibility', on ? 'visible' : 'none');
      },
      // Lines and pins that come and go together.
      group() {
        const pins = [];
        const group = {
          shown: true, lines: [],
          // dash: lengths of line and gap, in line widths. grow: how much thicker the line is close up.
          line(points, { colour, width = 4, opacity = 1, dash, edge = false, grow = 2, tip: text, click }) { group.lines.push({ group, points, style: { colour, width, opacity, edge, grow, ...(dash && { dash }) }, tip: text, click }); changed(); },
          // popup: escaped HTML, or a function that gives it each time it opens (told false when the map is moved for it). padding: what covers the map, as a function that is asked again when the popup grows. box: the pin's size, when it isn't a 28 px circle on its place.
          pin(at, html, { title = '', className = '', size: [w, h] = [28, 28], anchor = 'center', order = 1, click, popup: content, padding } = {}) {
            const el = document.createElement('div');
            el.className = className; el.innerHTML = html; el.title = title; el.setAttribute('aria-label', title);
            Object.assign(el.style, { width: w + 'px', height: h + 'px', zIndex: order });
            const marker = new maplibregl.Marker({ element: el, anchor }).setLngLat(flip(at)), pin = { at, marker };
            pin.open = pan => {
              el.classList.add('selected');
              pin.popup = map.popup(at, typeof content === 'function' ? content(pan) : content, { padding, offset: anchor === 'bottom' ? h : h / 2, pan, onClose: () => { el.classList.remove('selected'); pin.popup = null; } });
            };
            pin.remove = () => { pin.popup?.remove(); marker.remove(); pins.splice(pins.indexOf(pin), 1); };
            const press = () => { click?.(); if (content) pin.open(); };
            el.setAttribute('role', click || content ? 'button' : 'img');
            if (click || content) {
              el.tabIndex = 0; el.style.cursor = 'pointer';
              el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); press(); } });
            }
            el.addEventListener('click', e => { e.stopPropagation(); press(); }); // not a click on the map as well
            pins.push(pin);
            if (group.shown) marker.addTo(gl);
            return pin;
          },
          get points() { return [...group.lines.flatMap(l => l.points), ...pins.map(p => p.at)]; },
          clear() { for (const p of pins) { p.popup?.remove(); p.marker.remove(); } pins.length = 0; group.lines = []; changed(); },
          fade(on) { group.faded = on; changed(); },
          show(on) { group.shown = on; for (const p of pins) { if (on) p.marker.addTo(gl); else { p.popup?.remove(); p.marker.remove(); } } changed(); },
          remove() { group.clear(); groups.delete(group); },
        };
        groups.add(group);
        return group;
      },
    };
    return map;
  };
})();
