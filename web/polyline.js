(() => {
  window.decodeTripPolyline = (encoded) => {
    if (typeof encoded !== 'string' || encoded.length > 200000) return [];
    let index = 0;
    let latitude = 0;
    let longitude = 0;
    const points = [];
    const readDelta = () => {
      let result = 0;
      let shift = 0;
      let byte;
      do {
        if (index >= encoded.length || shift > 30) throw new Error('Invalid encoded polyline.');
        byte = encoded.charCodeAt(index++) - 63;
        if (byte < 0 || byte > 63) throw new Error('Invalid encoded polyline.');
        result |= (byte & 0x1f) << shift;
        shift += 5;
      } while (byte >= 0x20);
      return (result & 1) ? ~(result >> 1) : (result >> 1);
    };
    try {
      while (index < encoded.length) {
        latitude += readDelta();
        longitude += readDelta();
        points.push([latitude / 1e5, longitude / 1e5]);
        if (points.length > 100000) return [];
      }
    } catch {
      return [];
    }
    return points;
  };
})();
