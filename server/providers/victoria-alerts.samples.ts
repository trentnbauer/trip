// Samples for tests. The warning and the fire are cut down from what VicEmergency's feed held on 23 December 2026. The closure is
// made up from Transport Victoria's published description of its feed, which needs a key to read.
/** The area of the warning at Dereel, as [longitude, latitude]; the first point of the feed's own outline and every few after it. */
export const area = [[143.7064, -37.7949], [143.6965, -37.8085], [143.7162, -37.8277], [143.7253, -37.8672], [143.7535, -37.8711], [143.7566, -37.8646], [143.7502, -37.8337], [143.7513, -37.8265], [143.8072, -37.8224], [143.8038, -37.8018], [143.7873, -37.7628], [143.771, -37.768], [143.759, -37.7983], [143.7397, -37.811], [143.7064, -37.7949]];
type Feature = { type: string; geometry: any; properties: Record<string, any> };
export const warning = (properties: object = {}): Feature => ({
  type: 'Feature', geometry: { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [143.7518, -37.8169] }, { type: 'Polygon', coordinates: [area] }] },
  properties: { feedType: 'warning', cap: { category: 'Fire', event: 'Grass Fire', eventCode: 'grassFire', severity: 'Moderate', senderName: 'Country Fire Authority', responseType: 'Execute' }, sourceOrg: 'EMV', id: '44139', category1: 'Watch and Act', category2: 'Fire', status: 'Moderate', name: 'Watch & Act', action: 'Not Safe to Return', statewide: 'N', location: 'Dereel', created: '2026-12-23T21:16:03+11:00', updated: '2026-12-23T21:16:04+11:00', ...properties },
});
export const fire = (properties: object = {}): Feature => ({
  type: 'Feature', geometry: { type: 'Point', coordinates: [143.7799, -37.768] },
  properties: { status: 'Not Yet Under Control', feedType: 'incident', sourceOrg: 'VIC/DEECA', id: 102715018, category1: 'Fire', category2: 'Bushfire', created: '2026-12-22T01:40:00Z', updated: '2026-12-23T09:04:57.3825632Z', size: 1988, sizeFmt: '1988 Ha.', location: '1.9Km Sw Of Enfield', ...properties },
});
export const closure = (properties: object = {}): Feature => ({
  type: 'Feature', geometry: { type: 'LineString', coordinates: [[143.79, -37.74], [143.785, -37.77]] },
  properties: { id: 'INC1', impactId: 'IMP1', status: 'Active', eventLocationStatus: 'Active', eventType: 'Fire', eventSubType: null, closedRoadName: 'Colac-Ballarat Road', impact: { direction: 'Both directions', impactType: 'Road closed' }, reference: { startIntersectionLocality: 'Enfield' }, description: 'Closed because of a bushfire.', lastUpdated: '2026-12-23T10:00:00Z', ...properties },
});
