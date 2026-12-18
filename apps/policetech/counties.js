// County shapes: unpacks the TopoJSON in data/counties.json (neighbors share
// their border, stored once as whole-number steps) and finds the county a spot
// is in, so no other site is asked where the car is.

// -> [{ id: '06037', name: 'Los Angeles', polygons: [[ring, hole, ...], ...], box }]
export function unpackCounties({ transform: { scale, translate }, arcs, objects }) {
  const lines = arcs.map(arc => {
    let x = 0, y = 0;
    return arc.map(([dx, dy]) => [+((x += dx) * scale[0] + translate[0]).toFixed(4), +((y += dy) * scale[1] + translate[1]).toFixed(4)]);
  });
  const ring = list => {
    const points = [];
    for (const i of list) {
      const line = i < 0 ? [...lines[~i]].reverse() : lines[i];
      points.push(...(points.length ? line.slice(1) : line));   // a line starts where the last one ended
    }
    return points;
  };
  return objects.counties.geometries.filter(g => g.arcs?.length).map(g => {
    const polygons = (g.type === 'Polygon' ? [g.arcs] : g.arcs).map(rings => rings.map(ring));
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [outer] of polygons) for (const [x, y] of outer) {
      box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y);
    }
    return { id: g.id, name: g.properties.name, polygons, box };
  });
}

function inRing(points, lon, lat) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [x1, y1] = points[i], [x2, y2] = points[j];
    if ((y1 > lat) !== (y2 > lat) && lon < (x2 - x1) * (lat - y1) / (y2 - y1) + x1) inside = !inside;
  }
  return inside;
}

const SHORE = 0.03;   // degrees. The shapes cut corners, so a pier or a beach can fall just outside.

export function countyAt(counties, lat, lon) {
  let close = null, closest = SHORE;
  for (const county of counties) {
    const [west, south, east, north] = county.box;
    if (lon < west - SHORE || lon > east + SHORE || lat < south - SHORE || lat > north + SHORE) continue;
    for (const [outer, ...holes] of county.polygons) {
      if (inRing(outer, lon, lat) && !holes.some(hole => inRing(hole, lon, lat))) return county;
      for (const [x, y] of outer) {
        const d = Math.hypot(x - lon, y - lat);
        if (d < closest) { close = county; closest = d; }
      }
    }
  }
  return close;
}
