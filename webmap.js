/*
 * MapFrontiers web map viewer.
 *
 * Shows the JourneyMap map images and MapFrontiers frontiers exported by the mod (data/map-data.js). Coordinates:
 * Leaflet's CRS.Simple with latLng = (-z, x), so zoom 0 is one screen pixel per block, like JourneyMap's zoom 512.
 */
(function () {
  'use strict';

  var DATA = window.MAP_DATA;
  var TILE = 512;
  var MAX_ZOOM = 4;
  var MAX_MARKERS_PER_ROAD = 24;
  var SHIELD_SCALE = 0.8;

  var notice = document.getElementById('notice');
  var mapTypeSelect = document.getElementById('map-type');
  if (!DATA) {
    notice.textContent = 'No map data yet. Leave the server once with web map export enabled.';
    notice.hidden = false;
    return;
  }

  var S = DATA.settings || {};
  var frontiers = (DATA.frontiers || []).map(prepareFrontier);
  var waypoints = (DATA.waypoints || []).filter(function (w) { return w && w.name !== undefined; });
  var collections = {};
  (DATA.collections || []).forEach(function (c) { collections[c.id] = c; });

  function collectionMembers(id) {
    return frontiers.filter(function (f) { return f.collection === id; });
  }

  function inSelectedCollection(f) {
    return !!state.collection && f.collection === state.collection;
  }
  var dimensions = collectDimensions();

  // ---------------------------------------------------------------- map setup

  var map = L.map('map', {
    crs: L.CRS.Simple,
    zoomControl: false,
    attributionControl: false,
    zoomSnap: 1,
    zoomDelta: 1,
    wheelPxPerZoomLevel: 90,
    maxZoom: MAX_ZOOM,
    minZoom: -8
  });
  L.control.zoom({ position: 'bottomleft' }).addTo(map);

  map.createPane('mfAreas').style.zIndex = 410;
  map.createPane('mfRoads').style.zIndex = 420;
  map.createPane('mfStateLines').style.zIndex = 415;
  map.getPane('mfStateLines').style.pointerEvents = 'none';
  map.createPane('mfShields').style.zIndex = 640;
  map.createPane('mfLabels').style.zIndex = 650;

  function toLatLng(x, z) {
    return L.latLng(-z, x);
  }

  function blocksToScreen(zoom) {
    return Math.pow(2, zoom);
  }

  /** JourneyMap's zoom number (shown as "Map Zoom" in game) for a Leaflet zoom. */
  function journeyMapZoom(zoom) {
    return 512 * Math.pow(2, zoom);
  }

  var JMTiles = L.GridLayer.extend({
    initialize: function (dimension, layer, options) {
      L.GridLayer.prototype.initialize.call(this, options);
      this._base = 'tiles/' + dimension.key + '/' + (layer.legacy ? '' : layer.type + '/');
      this._available = {};
      var tiles = layer.tiles || {};
      for (var level in tiles) {
        var list = tiles[level];
        var set = {};
        for (var i = 0; i + 1 < list.length; i += 2) {
          set[list[i] + '_' + list[i + 1]] = true;
        }
        this._available[level] = set;
      }
    },
    createTile: function (coords) {
      var level = String(coords.z);
      var name = coords.x + '_' + coords.y;
      var set = this._available[level];
      if (!set || !set[name]) {
        var empty = document.createElement('div');
        return empty;
      }
      var img = document.createElement('img');
      img.className = 'mf-tile';
      img.alt = '';
      img.decoding = 'async';
      img.src = this._base + level + '/' + name + '.png';
      return img;
    }
  });

  // ---------------------------------------------------------------- data

  function prepareFrontier(f) {
    f.name = [f.name1, f.name2].filter(Boolean).join(' ');
    f.polygons = f.polygons || [];
    f.points = f.points || [];
    if (f.shape === 'path') {
      var cumulative = [0];
      for (var i = 1; i < f.points.length; i++) {
        var dx = f.points[i][0] - f.points[i - 1][0];
        var dz = f.points[i][1] - f.points[i - 1][1];
        cumulative.push(cumulative[i - 1] + Math.sqrt(dx * dx + dz * dz));
      }
      f.cumulative = cumulative;
      f.length = cumulative[cumulative.length - 1];
      f.bounds = boundsOf(f.points);
      // Named sections: the first (from the start) has the road's own name, each later one starts at a point.
      f.sectionList = [{ start: 0, startDistance: 0, name1: f.name1, name2: f.name2 }];
      (f.sections || []).slice().sort(function (a, b) { return a.start - b.start; }).forEach(function (sec) {
        if (sec.start > 0 && sec.start < f.points.length - 1) {
          f.sectionList.push({ start: sec.start, startDistance: cumulative[sec.start], name1: sec.name1, name2: sec.name2 });
        }
      });
      f.sectionList.forEach(function (sec, i) {
        var next = f.sectionList[i + 1];
        sec.end = next ? next.start : f.points.length - 1;
        sec.endDistance = next ? next.startDistance : f.length;
        sec.name = [sec.name1, sec.name2].filter(Boolean).join(' ');
      });
    } else {
      var all = [];
      f.polygons.forEach(function (rings) { all = all.concat(rings[0] || []); });
      f.bounds = boundsOf(all);
      f.area = 0;
      f.polygons.forEach(function (rings) {
        f.area += Math.abs(ringArea(rings[0] || []));
        for (var h = 1; h < rings.length; h++) f.area -= Math.abs(ringArea(rings[h]));
      });
      f.labelAt = f.label || labelPoint(f.polygons);
    }
    return f;
  }

  function boundsOf(points) {
    var b = { minX: Infinity, minZ: Infinity, maxX: -Infinity, maxZ: -Infinity };
    points.forEach(function (p) {
      b.minX = Math.min(b.minX, p[0]); b.maxX = Math.max(b.maxX, p[0]);
      b.minZ = Math.min(b.minZ, p[1]); b.maxZ = Math.max(b.maxZ, p[1]);
    });
    return b;
  }

  function ringArea(ring) {
    var a = 0;
    for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      a += (ring[j][0] + ring[i][0]) * (ring[j][1] - ring[i][1]);
    }
    return a / 2;
  }

  function collectDimensions() {
    var byId = {};
    (DATA.dimensions || []).forEach(function (d) {
      // One tile pyramid per JourneyMap map type; older exports had just one, straight under the dimension.
      if (!d.layers) {
        d.layers = d.key ? [{ type: d.mapType || 'day', minLevel: d.minLevel, tiles: d.tiles || {}, legacy: true }] : [];
      }
      d.tiles = d.layers.length ? d.layers[0].tiles : {};
      byId[d.id] = d;
    });
    var ids = frontiers.map(function (f) { return f.dimension; });
    waypoints.forEach(function (w) { ids = ids.concat(w.dimensions || []); });
    ids.forEach(function (id) {
      if (id && !byId[id]) {
        byId[id] = { id: id, key: null, minLevel: -6, tiles: {}, layers: [] };
      }
    });
    return Object.keys(byId).sort(function (a, b) {
      return dimensionRank(a) - dimensionRank(b) || a.localeCompare(b);
    }).map(function (id) { return byId[id]; });
  }

  function dimensionRank(id) {
    return { 'minecraft:overworld': 0, 'minecraft:the_nether': 1, 'minecraft:the_end': 2 }[id] !== undefined
      ? { 'minecraft:overworld': 0, 'minecraft:the_nether': 1, 'minecraft:the_end': 2 }[id] : 3;
  }

  function dimensionName(id) {
    var known = { 'minecraft:overworld': 'Overworld', 'minecraft:the_nether': 'The Nether', 'minecraft:the_end': 'The End' };
    if (known[id]) return known[id];
    var path = id.split(':').pop().replace(/[_/]/g, ' ');
    return path.charAt(0).toUpperCase() + path.slice(1);
  }

  // ---------------------------------------------------------------- label placement (pole of inaccessibility)

  /** The point inside the biggest polygon that is furthest from its edges (a compact "polylabel"). */
  function labelPoint(polygons) {
    var best = null;
    var bestArea = -1;
    polygons.forEach(function (rings) {
      var a = Math.abs(ringArea(rings[0] || []));
      if (a > bestArea) { bestArea = a; best = rings; }
    });
    if (!best || !best[0] || best[0].length < 3) return null;
    var b = boundsOf(best[0]);
    return polylabel(best, Math.max(1, Math.min(b.maxX - b.minX, b.maxZ - b.minZ) / 100));
  }

  function polylabel(rings, precision) {
    var b = boundsOf(rings[0]);
    var width = b.maxX - b.minX;
    var height = b.maxZ - b.minZ;
    var cellSize = Math.min(width, height);
    if (cellSize === 0) return [b.minX, b.minZ];
    var h = cellSize / 2;
    var queue = [];
    for (var x = b.minX; x < b.maxX; x += cellSize) {
      for (var z = b.minZ; z < b.maxZ; z += cellSize) {
        queue.push(cell(x + h, z + h, h, rings));
      }
    }
    var bestCell = centroidCell(rings);
    var boxCell = cell(b.minX + width / 2, b.minZ + height / 2, 0, rings);
    if (boxCell.d > bestCell.d) bestCell = boxCell;
    var guard = 0;
    while (queue.length && guard++ < 20000) {
      queue.sort(function (p, q) { return q.max - p.max; });
      var c = queue.shift();
      if (c.d > bestCell.d) bestCell = c;
      if (c.max - bestCell.d <= precision) continue;
      h = c.h / 2;
      queue.push(cell(c.x - h, c.z - h, h, rings), cell(c.x + h, c.z - h, h, rings),
        cell(c.x - h, c.z + h, h, rings), cell(c.x + h, c.z + h, h, rings));
    }
    return [Math.round(bestCell.x), Math.round(bestCell.z)];
  }

  function cell(x, z, h, rings) {
    var d = pointToPolygonDist(x, z, rings);
    return { x: x, z: z, h: h, d: d, max: d + h * Math.SQRT2 };
  }

  function centroidCell(rings) {
    var ring = rings[0];
    var area = 0, x = 0, z = 0;
    for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      var a = ring[i], b = ring[j];
      var f = a[0] * b[1] - b[0] * a[1];
      x += (a[0] + b[0]) * f;
      z += (a[1] + b[1]) * f;
      area += f * 3;
    }
    if (area === 0) return cell(ring[0][0], ring[0][1], 0, rings);
    return cell(x / area, z / area, 0, rings);
  }

  function pointToPolygonDist(x, z, rings) {
    var inside = false;
    var minDistSq = Infinity;
    rings.forEach(function (ring) {
      for (var i = 0, len = ring.length, j = len - 1; i < len; j = i++) {
        var a = ring[i], b = ring[j];
        if ((a[1] > z) !== (b[1] > z) && (x < (b[0] - a[0]) * (z - a[1]) / (b[1] - a[1]) + a[0])) inside = !inside;
        minDistSq = Math.min(minDistSq, segDistSq(x, z, a, b));
      }
    });
    return minDistSq === 0 ? 0 : (inside ? 1 : -1) * Math.sqrt(minDistSq);
  }

  function segDistSq(px, pz, a, b) {
    var x = a[0], z = a[1], dx = b[0] - x, dz = b[1] - z;
    if (dx !== 0 || dz !== 0) {
      var t = ((px - x) * dx + (pz - z) * dz) / (dx * dx + dz * dz);
      if (t > 1) { x = b[0]; z = b[1]; } else if (t > 0) { x += dx * t; z += dz * t; }
    }
    dx = px - x; dz = pz - z;
    return dx * dx + dz * dz;
  }

  // ---------------------------------------------------------------- DOM helpers (names are user text: never innerHTML)

  function labelElement(lines, className, fontPx) {
    var el = document.createElement('div');
    el.className = 'mf-label ' + (className || '');
    el.style.fontSize = fontPx + 'px';
    lines.forEach(function (line, i) {
      if (!line) return;
      var row = document.createElement('span');
      row.className = i === 0 ? 'line' : 'line sub';
      row.textContent = line;
      el.appendChild(row);
    });
    return el;
  }

  function labelMarker(latlng, element, pane) {
    return L.marker(latlng, {
      pane: pane,
      interactive: true,
      keyboard: false,
      icon: L.divIcon({ className: 'mf-marker', html: element, iconSize: [0, 0] })
    });
  }

  // Label sizes in CSS pixels at the default text sizes: area names 12 px, roads 11 px.
  var AREA_FONT_STEP = 6;
  var ROAD_FONT_STEP = 11;
  function areaFontPx() { return AREA_FONT_STEP * (S.textSize || 2); }
  function roadFontPx() { return ROAD_FONT_STEP * (S.pathTextSize || 1); }
  function waypointFontPx() { return 11; }

  // Measures with the real font (a canvas, no layout) so collision boxes fit the labels.
  var measureContext = document.createElement('canvas').getContext('2d');
  var labelFontFamily = (getComputedStyle(document.documentElement).getPropertyValue('--map-font') || 'serif').trim();
  function textWidth(text, fontPx, weight) {
    measureContext.font = weight + ' ' + fontPx + 'px ' + labelFontFamily;
    return measureContext.measureText(text).width;
  }

  function estimateLabelSize(lines, fontPx) {
    var width = 0;
    lines.forEach(function (line, i) {
      if (!line) return;
      width = Math.max(width, i === 0 ? textWidth(line, fontPx, 700) : textWidth(line, fontPx * 0.92, 400));
    });
    var count = lines.filter(Boolean).length;
    return { w: width + 6, h: count * fontPx * 1.2 + 4 };
  }

  // ---------------------------------------------------------------- per-dimension layers

  var state = {
    dimension: null,
    tiles: null,
    areaLayers: L.layerGroup(),
    areaLabelLayer: L.layerGroup(),
    roadLayers: L.layerGroup(),
    roadMarkerLayer: L.layerGroup(),
    waypointLayer: L.layerGroup(),
    selected: null,
    areaLabelBoxes: [],
    roadBoxes: [],
    shieldSizes: {}
  };
  state.areaLayers.addTo(map);
  state.roadLayers.addTo(map);
  state.areaLabelLayer.addTo(map);
  state.roadMarkerLayer.addTo(map);
  state.waypointLayer.addTo(map);
  state.stateLineLayer = L.layerGroup();

  /**
   * State lines (borders between areas of different collections), dashed like Google Maps' state lines, shown when
   * zoomed in as far as the in-game setting says.
   */
  function buildStateLines() {
    state.stateLineLayer.clearLayers();
    var lines = (DATA.stateLines || {})[state.dimension.id] || [];
    lines.forEach(function (line) {
      L.polyline(line.map(function (p) { return toLatLng(p[0], p[1]); }), {
        pane: 'mfStateLines', color: '#454545', weight: 3, opacity: 1, dashArray: '12 8', lineCap: 'butt',
        interactive: false
      }).addTo(state.stateLineLayer);
    });
    updateStateLineVisibility();
  }

  function updateStateLineVisibility() {
    var show = S.stateLines !== false && journeyMapZoom(map.getZoom()) >= (S.stateLineMinZoom || 0);
    if (show && !map.hasLayer(state.stateLineLayer)) state.stateLineLayer.addTo(map);
    if (!show && map.hasLayer(state.stateLineLayer)) map.removeLayer(state.stateLineLayer);
  }

  var MAP_TYPE_NAMES = { day: 'Day', night: 'Night', topo: 'Topographic', biome: 'Biome' };

  /** The map type layer to show for a dimension: the one picked last if it has it, else its default. */
  function layerFor(dimension) {
    var layers = dimension.layers || [];
    return layers.filter(function (l) { return l.type === state.mapType; })[0] || layers[0] || null;
  }

  function showTiles(dimension) {
    if (state.tiles) map.removeLayer(state.tiles);
    state.tiles = null;
    var layer = layerFor(dimension);
    if (dimension.key && layer) {
      state.tiles = new JMTiles(dimension, layer, {
        tileSize: TILE,
        minNativeZoom: layer.minLevel,
        maxNativeZoom: 0,
        minZoom: -8,
        maxZoom: MAX_ZOOM,
        keepBuffer: 2,
        updateWhenZooming: false
      }).addTo(map);
    }
    document.getElementById('map').classList.toggle('night', !!layer && layer.type === 'night');
    mapTypeSelect.innerHTML = '';
    (dimension.layers || []).forEach(function (l) {
      var option = document.createElement('option');
      option.value = l.type;
      option.textContent = MAP_TYPE_NAMES[l.type] || l.type;
      mapTypeSelect.appendChild(option);
    });
    if (layer) mapTypeSelect.value = layer.type;
    mapTypeSelect.parentElement.hidden = (dimension.layers || []).length < 2;
    return layer;
  }

  function showDimension(dimension, keepView) {
    state.dimension = dimension;
    var layer = showTiles(dimension);
    map.setMinZoom(Math.min((layer ? layer.minLevel : dimension.minLevel) - 1, -1));
    state.selected = null;
    state.popup = null;
    map.closePopup();
    buildAreas();
    buildRoads();
    buildStateLines();
    if (!keepView) fitDimension(dimension);
    refreshLabels();
    var hasTiles = dimension.key && Object.keys(dimension.tiles || {}).length;
    notice.hidden = !!hasTiles;
    notice.textContent = hasTiles ? '' : 'No map images for this world yet: only frontiers are shown.';
  }

  function fitDimension(dimension) {
    var level0 = (dimension.tiles || {})['0'];
    var b = { minX: Infinity, minZ: Infinity, maxX: -Infinity, maxZ: -Infinity };
    if (level0 && level0.length) {
      for (var i = 0; i + 1 < level0.length; i += 2) {
        b.minX = Math.min(b.minX, level0[i] * TILE); b.maxX = Math.max(b.maxX, (level0[i] + 1) * TILE);
        b.minZ = Math.min(b.minZ, level0[i + 1] * TILE); b.maxZ = Math.max(b.maxZ, (level0[i + 1] + 1) * TILE);
      }
    }
    frontiersIn(dimension.id).forEach(function (f) {
      b.minX = Math.min(b.minX, f.bounds.minX); b.maxX = Math.max(b.maxX, f.bounds.maxX);
      b.minZ = Math.min(b.minZ, f.bounds.minZ); b.maxZ = Math.max(b.maxZ, f.bounds.maxZ);
    });
    if (!isFinite(b.minX)) {
      map.setView(toLatLng(0, 0), 0);
      return;
    }
    // Frame the frontiers if there are any (that is where people look), otherwise the whole map.
    var fb = boundsOf([].concat.apply([], frontiersIn(dimension.id).map(function (f) {
      return [[f.bounds.minX, f.bounds.minZ], [f.bounds.maxX, f.bounds.maxZ]];
    })));
    var target = isFinite(fb.minX) ? fb : b;
    map.fitBounds(L.latLngBounds(toLatLng(target.minX, target.maxZ), toLatLng(target.maxX, target.minZ)), { padding: [40, 40] });
  }

  function frontiersIn(dimensionId) {
    return frontiers.filter(function (f) { return f.dimension === dimensionId; });
  }

  function waypointsIn(dimensionId) {
    return waypoints.filter(function (w) { return (w.dimensions || []).indexOf(dimensionId) >= 0; });
  }

  // ---------------------------------------------------------------- areas

  function areaStyle(f, highlighted) {
    var fill = typeof S.fillOpacity === 'number' ? S.fillOpacity : 0.4;
    var border = typeof S.borderOpacity === 'number' ? S.borderOpacity : 1;
    return {
      pane: 'mfAreas',
      color: f.color,
      weight: highlighted ? 3 : Math.max(1.5, Math.min(S.borderWidth || 2, 6)),
      opacity: highlighted ? 1 : border,
      fillColor: f.color,
      fillOpacity: highlighted ? Math.max(fill, 0.35) : fill,
      lineJoin: 'round'
    };
  }

  function buildAreas() {
    state.areaLayers.clearLayers();
    frontiersIn(state.dimension.id).filter(function (f) { return f.shape !== 'path'; })
      .sort(function (a, b) { return b.area - a.area; })
      .forEach(function (f) {
        var latlngs = f.polygons.map(function (rings) {
          return rings.map(function (ring) { return ring.map(function (p) { return toLatLng(p[0], p[1]); }); });
        });
        var layer = L.polygon(latlngs, areaStyle(f, false));
        layer.on('mouseover', function () { if (state.selected !== f) layer.setStyle(areaStyle(f, true)); });
        layer.on('mouseout', function () {
          if (state.selected !== f && !inSelectedCollection(f)) layer.setStyle(areaStyle(f, false));
        });
        layer.on('click', function (e) { select(f, e.latlng); });
        // Double-click: the frontier's collection, with every member highlighted (instead of zooming in).
        layer.on('dblclick', function (e) {
          L.DomEvent.stop(e);
          if (f.collection && collections[f.collection]) selectCollection(f.collection, e.latlng);
        });
        f.layer = layer;
        state.areaLayers.addLayer(layer);
      });
  }

  // ---------------------------------------------------------------- roads

  function roadStyle(f, highlighted) {
    var segment = (f.pathStyle && f.pathStyle.segment) || 'small_dot';
    var dash = {
      none: null, small_dot: '1 6', big_dot: '1 8', ring: '1 8', small_square: '4 6', big_square: '6 6',
      diamond: '4 6', triangle: '4 6', arrow: '8 6', chevron: '8 6', x_cross: '4 6'
    }[segment];
    return {
      pane: 'mfRoads',
      color: f.color,
      weight: highlighted ? 5 : (segment.indexOf('big') === 0 ? 4 : 3),
      opacity: highlighted ? 1 : (typeof S.pathOpacity === 'number' ? S.pathOpacity : 1),
      dashArray: highlighted ? null : dash,
      lineCap: 'round',
      lineJoin: 'round',
      interactive: true
    };
  }

  function roadLineVisible(f) {
    if (state.selected === f || inSelectedCollection(f)) return true;
    if (document.getElementById('show-roads').checked) return true;
    return !S.pathLineOnlyWhenSelected;
  }

  function buildRoads() {
    state.roadLayers.clearLayers();
    frontiersIn(state.dimension.id).filter(function (f) { return f.shape === 'path'; }).forEach(function (f) {
      var latlngs = f.points.map(function (p) { return toLatLng(p[0], p[1]); });
      var line = L.polyline(latlngs, roadStyle(f, false));
      var hit = L.polyline(latlngs, { pane: 'mfRoads', opacity: 0, weight: 14, interactive: true });
      line.on('click', function (e) { select(f, e.latlng); });
      hit.on('click', function (e) { select(f, e.latlng); });
      f.layer = line;
      f.hitLayer = hit;
      state.roadLayers.addLayer(hit);
      if (roadLineVisible(f)) state.roadLayers.addLayer(line);
    });
  }

  function refreshRoadLines() {
    frontiersIn(state.dimension.id).filter(function (f) { return f.shape === 'path' && f.layer; }).forEach(function (f) {
      var visible = roadLineVisible(f);
      var shown = state.roadLayers.hasLayer(f.layer);
      if (visible && !shown) state.roadLayers.addLayer(f.layer);
      if (!visible && shown) state.roadLayers.removeLayer(f.layer);
      f.layer.setStyle(roadStyle(f, state.selected === f || inSelectedCollection(f)));
    });
  }

  function pointAlong(f, distance) {
    var c = f.cumulative, p = f.points;
    if (distance <= 0) return p[0];
    for (var i = 1; i < p.length; i++) {
      if (c[i] >= distance) {
        var segment = c[i] - c[i - 1];
        var t = segment > 0 ? (distance - c[i - 1]) / segment : 0;
        return [p[i - 1][0] + (p[i][0] - p[i - 1][0]) * t, p[i - 1][1] + (p[i][1] - p[i - 1][1]) * t];
      }
    }
    return p[p.length - 1];
  }

  // ---------------------------------------------------------------- labels, shields (re-placed on every zoom)

  function boxesOverlap(a, b) {
    return Math.abs(a.x - b.x) * 2 < a.w + b.w && Math.abs(a.y - b.y) * 2 < a.h + b.h;
  }

  function refreshLabels() {
    if (!map._loaded || !state.dimension) return;
    state.areaLabelLayer.clearLayers();
    state.roadMarkerLayer.clearLayers();
    state.areaLabelBoxes = [];
    state.roadBoxes = [];
    var zoom = map.getZoom();
    var scale = blocksToScreen(zoom);
    document.getElementById('map').classList.toggle('zoomed-in', zoom > 0);

    // Area names, biggest first; a name is shown when its area is wide enough on screen and it doesn't collide.
    var areaFont = areaFontPx();
    frontiersIn(state.dimension.id)
      .filter(function (f) { return f.shape !== 'path' && f.nameVisible && f.labelAt && f.name; })
      .sort(function (a, b) { return b.area - a.area; })
      .forEach(function (f) {
        var lines = [f.name1, f.name2];
        var size = estimateLabelSize(lines, areaFont);
        var widthPx = (f.bounds.maxX - f.bounds.minX) * scale;
        if (widthPx < Math.min(size.w * 0.8, 120) && state.selected !== f) return;
        var pt = map.latLngToLayerPoint(toLatLng(f.labelAt[0], f.labelAt[1]));
        var box = { x: pt.x, y: pt.y, w: size.w, h: size.h };
        if (state.areaLabelBoxes.some(function (other) { return boxesOverlap(box, other); }) && state.selected !== f) return;
        state.areaLabelBoxes.push(box);
        var el = labelElement(lines, state.selected === f ? 'selected' : '', areaFont);
        var marker = labelMarker(toLatLng(f.labelAt[0], f.labelAt[1]), el, 'mfLabels');
        marker.on('click', function () { select(f); });
        state.areaLabelLayer.addLayer(marker);
      });

    placeWaypoints();

    // Longest roads first: where roads share a stretch, the shorter one's markers make way.
    frontiersIn(state.dimension.id).filter(function (f) { return f.shape === 'path'; })
      .sort(function (a, b) { return b.length - a.length || String(a.id).localeCompare(String(b.id)); })
      .forEach(function (f) { placeRoadMarkers(f, zoom, scale); });
  }

  /** JourneyMap waypoints: a coloured diamond, and the name under it when there is room. */
  function placeWaypoints() {
    state.waypointLayer.clearLayers();
    if (!document.getElementById('show-waypoints').checked) return;
    var font = waypointFontPx();
    waypointsIn(state.dimension.id).forEach(function (w) {
      var pin = document.createElement('div');
      pin.className = 'mf-waypoint' + (state.selectedWaypoint === w ? ' selected' : '');
      pin.style.setProperty('--wp', w.color);
      pin.title = w.name;
      var holder = document.createElement('div');
      holder.appendChild(pin);
      var pt = map.latLngToLayerPoint(toLatLng(w.x + 0.5, w.z + 0.5));
      var size = estimateLabelSize([w.name], font);
      var box = { x: pt.x, y: pt.y + 6 + size.h / 2, w: size.w, h: size.h };
      if (w.name && !state.areaLabelBoxes.some(function (other) { return boxesOverlap(box, other); })) {
        state.areaLabelBoxes.push(box);
        var name = labelElement([w.name], 'waypoint', font);
        holder.appendChild(name);
      }
      var marker = labelMarker(toLatLng(w.x + 0.5, w.z + 0.5), holder, 'mfLabels');
      marker.on('click', function () { selectWaypoint(w); });
      state.waypointLayer.addLayer(marker);
    });
  }

  function selectWaypoint(w) {
    select(null);
    state.selectedWaypoint = w;
    var root = document.createElement('div');
    var name = document.createElement('div');
    name.className = 'name';
    name.textContent = w.name || 'Waypoint';
    var meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = 'Waypoint \u00B7 X ' + w.x + ', Y ' + w.y + ', Z ' + w.z;
    root.appendChild(name);
    root.appendChild(meta);
    var popup = L.popup(popupOptions([0, -6])).setLatLng(toLatLng(w.x + 0.5, w.z + 0.5)).setContent(root);
    state.popup = popup;
    popup.openOn(map);
    setTimeout(refreshLabels, 0);
  }

  /** The named section of a road at {@code distance} blocks along it. */
  function sectionAt(f, distance) {
    var list = f.sectionList || [];
    var found = list[0];
    for (var i = 1; i < list.length; i++) {
      if (list[i].startDistance <= distance) found = list[i];
    }
    return found;
  }

  function nameLinesAt(f, distance) {
    if (!f.nameVisible) return [];
    var section = sectionAt(f, distance);
    return section ? [section.name1, section.name2] : [f.name1, f.name2];
  }

  /**
   * Shields and names along a road. Every marker placed is remembered (state.roadBoxes) and later roads keep clear of
   * them, so roads that share a stretch (concurrencies) don't cover each other's shields and names: a marker slides
   * along its road until it is clear, or is left out at this zoom. Roads are placed longest first.
   */
  function placeRoadMarkers(f, zoom, scale) {
    if (f.points.length < 2 || f.length <= 0) return;
    var lengthPx = f.length * scale;
    var roadFont = roadFontPx();
    var hasName = f.nameVisible && f.sectionList.some(function (sec) { return sec.name1 || sec.name2; });
    // Collision size of a name label: the biggest of the road's section names.
    var nameSize = { w: 0, h: 0 };
    f.sectionList.forEach(function (sec) {
      var size = estimateLabelSize([sec.name1, sec.name2], roadFont);
      nameSize.w = Math.max(nameSize.w, size.w);
      nameSize.h = Math.max(nameSize.h, size.h);
    });

    // Browsers draw CSS pixels a little larger than JourneyMap's screen pixels look in game: 80% matches better.
    var shieldH = Math.round((S.shieldSize || 20) * SHIELD_SCALE);
    var shieldW = shieldH * (state.shieldSizes[f.icon] || 1);
    var showShields = f.roadShields && f.icon && (!S.shieldMinZoom || journeyMapZoom(zoom) >= S.shieldMinZoom);
    var showRoadLabels = hasName && S.roadLabels !== false && f.roadShields && f.icon
      && (!S.roadLabelMinZoom || journeyMapZoom(zoom) >= S.roadLabelMinZoom);
    var avoidRoads = S.roadMarkersAvoidEachOther !== false;

    function screenBox(d, w, h, margin) {
      var p = pointAlong(f, d);
      var pt = map.latLngToLayerPoint(toLatLng(p[0], p[1]));
      return { x: pt.x, y: pt.y, w: w + margin, h: h + margin };
    }

    function blocked(box) {
      if (S.shieldsAvoidLabels && state.areaLabelBoxes.some(function (other) { return boxesOverlap(box, other); })) {
        return true;
      }
      return avoidRoads && state.roadBoxes.some(function (other) { return boxesOverlap(box, other); });
    }

    // Nearest clear spot to `ideal` within half a step (only forward / backward when direction is 1 / -1).
    function clearSpot(ideal, step, w, h, direction) {
      var stride = Math.max(6 / scale, step / 128);
      for (var i = 0; i <= 64; i++) {
        var offset = i * stride;
        if (offset > step / 2) break;
        var candidates = i === 0 ? [ideal]
          : direction > 0 ? [ideal + offset] : direction < 0 ? [ideal - offset] : [ideal + offset, ideal - offset];
        for (var c = 0; c < candidates.length; c++) {
          var d = candidates[c];
          if (d < 0 || d > f.length) continue;
          if (!blocked(screenBox(d, w, h, 6))) return d;
        }
      }
      return NaN;
    }

    function claim(d, w, h) {
      state.roadBoxes.push(screenBox(d, w, h, 0));
    }

    function addName(d, lines) {
      var size = estimateLabelSize(lines, roadFont);
      claim(d, size.w, size.h);
      var p = pointAlong(f, d);
      var el = labelElement(lines, 'road' + (state.selected === f ? ' selected' : ''), roadFont);
      var marker = labelMarker(toLatLng(p[0], p[1]), el, 'mfLabels');
      marker.on('click', function () { select(f); });
      state.roadMarkerLayer.addLayer(marker);
    }

    var shieldPositions = [];
    if (showShields && lengthPx >= Math.max(48, shieldW * 3)) {
      var count = Math.min(MAX_MARKERS_PER_ROAD, Math.max(1, Math.round(lengthPx / (S.shieldSpacing || 300))));
      var step = f.length / count;
      for (var k = 0; k < count; k++) {
        var d = clearSpot((k + 0.5) * step, step, shieldW, shieldH, 0);
        if (isNaN(d)) continue;
        shieldPositions.push(d);
        claim(d, shieldW, shieldH);
        var p = pointAlong(f, d);
        var img = document.createElement('img');
        img.className = 'mf-shield';
        img.src = 'icons/' + f.icon;
        img.alt = f.name;
        img.title = f.name;
        img.style.height = shieldH + 'px';
        var shield = labelMarker(toLatLng(p[0], p[1]), img, 'mfShields');
        shield.on('click', function () { select(f); });
        state.roadMarkerLayer.addLayer(shield);
      }
    }

    if (showRoadLabels && lengthPx >= 48) {
      var labelCount = Math.min(MAX_MARKERS_PER_ROAD, Math.max(1, Math.round(lengthPx / (S.roadLabelSpacing || 300))));
      var labelStep = f.length / labelCount;
      var first = shieldPositions.length ? 1 : 0;
      for (var j = first; j < labelCount; j++) {
        var ideal = shieldPositions.length ? j * labelStep : (j + 0.5) * labelStep;
        var dl = clearSpot(ideal, labelStep, nameSize.w, nameSize.h, 0);
        if (isNaN(dl)) continue;
        var lines = nameLinesAt(f, dl);
        if (!lines.some(Boolean)) continue;
        addName(dl, lines);
      }
    }

    // The path's own name (start / middle / end, as set in its path style), like in game. Start and end labels sit
    // on the road just inside its end, so at a junction they label this road and not the one it joins; the middle
    // and end ones show the name of the section they are on. They slide inwards out of other roads' way.
    // Like the repeated road names: not below *Hide road labels below zoom*, and only when the road is at least as
    // long on screen as its name (otherwise a short road's name outlasts every longer road's when zooming out).
    if (hasName && f.pathStyle && !(f.roadShields && f.icon)
        && (!S.roadLabelMinZoom || journeyMapZoom(zoom) >= S.roadLabelMinZoom)) {
      var spots = [];
      if (f.pathStyle.labelAtStart) {
        spots.push({ d: endLabelDistance(f, true, estimateLabelSize(nameLinesAt(f, 0), roadFont), scale), dir: 1 });
      }
      if (f.pathStyle.labelAtMiddle) spots.push({ d: f.length / 2, dir: 0 });
      if (f.pathStyle.labelAtEnd) {
        spots.push({ d: f.length - endLabelDistance(f, false, estimateLabelSize(nameLinesAt(f, f.length), roadFont), scale), dir: -1 });
      }
      var placedNames = [];
      var range = 2 * Math.min(f.length / 2, 160 / scale);
      spots.forEach(function (spot) {
        var spotLines = nameLinesAt(f, spot.d);
        var size = estimateLabelSize(spotLines, roadFont);
        if (lengthPx < size.w) return;
        var d = clearSpot(spot.d, range, size.w, size.h, spot.dir);
        if (isNaN(d)) return;
        // On a short road the spots can meet: one label is enough there.
        if (placedNames.some(function (q) { return Math.abs(q - d) * scale < size.w; })) return;
        placedNames.push(d);
        addName(d, spotLines);
      });
    }
  }

  // Distance from a road's start (or end) to put its name so that the label's near edge is just past that end, along
  // the direction the road leaves it; never past the road's middle.
  var PATH_LABEL_PADDING_PX = 4;
  function endLabelDistance(f, fromStart, size, scale) {
    var end = fromStart ? f.points[0] : f.points[f.points.length - 1];
    var look = Math.min(f.length, Math.max(16, 48 / scale));
    var ahead = pointAlong(f, fromStart ? look : f.length - look);
    var dx = ahead[0] - end[0], dz = ahead[1] - end[1];
    var len = Math.sqrt(dx * dx + dz * dz);
    var halfExtent = size.h / 2;
    if (len > 1e-6) {
      var ux = Math.abs(dx / len), uz = Math.abs(dz / len);
      halfExtent = Math.min(ux > 1e-6 ? size.w / 2 / ux : Infinity, uz > 1e-6 ? size.h / 2 / uz : Infinity);
    }
    return Math.min((halfExtent + PATH_LABEL_PADDING_PX) / scale, f.length / 2);
  }

  // ---------------------------------------------------------------- selection

  function select(f, latlng) {
    if (f) state.selectedWaypoint = null;
    if (state.collection) clearCollection();
    var previous = state.selected;
    state.selected = f || null;
    if (previous && previous.layer && previous.shape !== 'path') previous.layer.setStyle(areaStyle(previous, false));
    if (f && f.layer && f.shape !== 'path') {
      f.layer.setStyle(areaStyle(f, true));
      f.layer.bringToFront();
    }
    if (state.dimension) refreshRoadLines();
    // Re-placing labels removes the marker that was just clicked; doing it in the click handler makes Leaflet drop
    // the popup again, so wait until the click is over.
    if (state.dimension && previous !== f) setTimeout(refreshLabels, 0);
    if (f) {
      var where = latlng || (f.shape === 'path'
        ? toLatLng.apply(null, pointAlong(f, f.length / 2))
        : toLatLng(f.labelAt ? f.labelAt[0] : f.bounds.minX, f.labelAt ? f.labelAt[1] : f.bounds.minZ));
      var popup = L.popup(popupOptions([0, -4]))
        .setLatLng(where)
        .setContent(popupContent(f));
      state.popup = popup;
      popup.openOn(map);
    } else {
      state.popup = null;
      map.closePopup();
    }
  }

  /** Popups pan clear of the panel in the top-left corner. */
  function popupOptions(offset) {
    var panelBox = document.getElementById('panel').getBoundingClientRect();
    return {
      autoPan: true,
      closeButton: true,
      offset: offset,
      // Narrow screens: the panel spans the top, so keep popups below it instead of beside it.
      autoPanPaddingTopLeft: panelBox.width > window.innerWidth / 2
        ? L.point(20, Math.round(panelBox.bottom) + 12)
        : L.point(Math.round(panelBox.right) + 12, 20),
      autoPanPadding: L.point(20, 20)
    };
  }

  function selectCollection(id, latlng) {
    select(null);
    state.collection = id;
    var members = collectionMembers(id);
    members.forEach(function (m) {
      if (m.layer && m.shape !== 'path' && m.dimension === state.dimension.id) {
        m.layer.setStyle(areaStyle(m, true));
        m.layer.bringToFront();
      }
    });
    refreshRoadLines();
    var c = collections[id];
    var root = document.createElement('div');
    var name = document.createElement('div');
    name.className = 'name';
    var swatch = document.createElement('span');
    swatch.className = 'swatch';
    swatch.style.background = c.color;
    name.appendChild(swatch);
    name.appendChild(document.createTextNode(c.name));
    root.appendChild(name);
    var areas = members.filter(function (m) { return m.shape !== 'path'; });
    var roads = members.filter(function (m) { return m.shape === 'path'; });
    var meta = document.createElement('div');
    meta.className = 'meta';
    var parts = ['Collection'];
    if (areas.length) parts.push(areas.length + (areas.length === 1 ? ' area' : ' areas'));
    if (roads.length) parts.push(roads.length + (roads.length === 1 ? ' road' : ' roads'));
    var total = areas.reduce(function (sum, m) { return sum + m.area; }, 0);
    if (total > 0) parts.push(formatArea(total));
    meta.textContent = parts.join(' \u00B7 ');
    root.appendChild(meta);
    var list = document.createElement('ul');
    list.className = 'members';
    members.slice().sort(function (a, b) { return (a.name || '').localeCompare(b.name || ''); }).slice(0, 12).forEach(function (m) {
      var li = document.createElement('li');
      li.textContent = m.name || (m.shape === 'path' ? 'Unnamed road' : 'Unnamed area');
      list.appendChild(li);
    });
    if (members.length > 12) {
      var more = document.createElement('li');
      more.className = 'more';
      more.textContent = '+' + (members.length - 12) + ' more';
      list.appendChild(more);
    }
    root.appendChild(list);
    var popup = L.popup(popupOptions([0, -4])).setLatLng(latlng).setContent(root);
    state.popup = popup;
    popup.openOn(map);
  }

  function clearCollection() {
    var id = state.collection;
    state.collection = null;
    collectionMembers(id).forEach(function (m) {
      if (m.layer && m.shape !== 'path' && m !== state.selected) m.layer.setStyle(areaStyle(m, false));
    });
    refreshRoadLines();
  }

  function popupContent(f) {
    var root = document.createElement('div');
    var name = document.createElement('div');
    name.className = 'name';
    name.textContent = f.name || (f.shape === 'path' ? 'Unnamed road' : 'Unnamed area');
    root.appendChild(name);
    var meta = document.createElement('div');
    meta.className = 'meta';
    if (f.shape === 'path') {
      meta.textContent = 'Road \u00B7 ' + formatDistance(f.length);
      if (f.sectionList && f.sectionList.length > 1) {
        var list = document.createElement('ul');
        list.className = 'sections';
        f.sectionList.forEach(function (sec) {
          var item = document.createElement('li');
          item.textContent = (sec.name || 'Unnamed') + ' \u00B7 ' + formatDistance(sec.endDistance - sec.startDistance);
          list.appendChild(item);
        });
        root.appendChild(meta);
        root.appendChild(list);
        meta = null;
      }
    } else {
      meta.textContent = 'Area \u00B7 ' + formatArea(f.area);
    }
    if (meta) root.appendChild(meta);
    if (f.collection && collections[f.collection]) {
      var col = document.createElement('div');
      col.className = 'meta';
      col.textContent = 'In ' + collections[f.collection].name + (f.shape === 'path' ? '' : ' \u00B7 double-click to show all');
      root.appendChild(col);
    }
    return root;
  }

  // One block is one metre.
  function formatDistance(metres) {
    return Math.round(metres).toLocaleString() + ' m';
  }

  function formatArea(squareMetres) {
    return Math.round(squareMetres).toLocaleString() + ' m\u00B2';
  }

  map.on('popupclose', function (e) {
    // Opening the next selection's popup closes the previous one: only our current popup clears the selection.
    if (e.popup !== state.popup) return;
    state.popup = null;
    if (state.collection) clearCollection();
    var f = state.selected;
    state.selected = null;
    if (state.selectedWaypoint) {
      state.selectedWaypoint = null;
      setTimeout(function () { if (!state.selectedWaypoint && state.dimension) refreshLabels(); }, 0);
    }
    if (f && f.layer && f.shape !== 'path') f.layer.setStyle(areaStyle(f, false));
    // A click on another label or shield closes this popup first and selects that one right after: let it.
    setTimeout(function () {
      if (!state.selected && state.dimension) {
        refreshRoadLines();
        refreshLabels();
      }
    }, 0);
  });

  // ---------------------------------------------------------------- panel: title, dimension, search, toggles

  document.getElementById('title').textContent = DATA.title || 'Map';
  document.title = (DATA.title ? DATA.title + ' – ' : '') + 'Map';
  if (DATA.exportedAt) {
    document.getElementById('updated').textContent = 'Updated ' + new Date(DATA.exportedAt).toLocaleString();
  }

  var panel = document.getElementById('panel');
  var collapse = document.getElementById('collapse');
  collapse.addEventListener('click', function () {
    var collapsed = panel.classList.toggle('collapsed');
    collapse.innerHTML = collapsed ? '&#x2b;' : '&#x2212;';
    collapse.setAttribute('aria-label', collapsed ? 'Show panel' : 'Hide panel');
    collapse.title = collapsed ? 'Show panel' : 'Hide panel';
  });

  mapTypeSelect.addEventListener('change', function () {
    state.mapType = mapTypeSelect.value;
    if (state.dimension) showTiles(state.dimension);
    writeHash();
  });

  var dimensionSelect = document.getElementById('dimension');
  dimensions.forEach(function (d, i) {
    var option = document.createElement('option');
    option.value = String(i);
    option.textContent = dimensionName(d.id);
    dimensionSelect.appendChild(option);
  });
  dimensionSelect.parentElement.hidden = dimensions.length < 2;
  dimensionSelect.addEventListener('change', function () {
    showDimension(dimensions[Number(dimensionSelect.value)], false);
    writeHash();
  });

  var showWaypoints = document.getElementById('show-waypoints');
  showWaypoints.parentElement.hidden = !waypoints.length;
  showWaypoints.addEventListener('change', function () { refreshLabels(); runSearch(); });

  var showRoads = document.getElementById('show-roads');
  showRoads.parentElement.hidden = !S.pathLineOnlyWhenSelected;
  showRoads.addEventListener('change', refreshRoadLines);

  var search = document.getElementById('search');
  var results = document.getElementById('results');
  var activeResult = -1;

  function runSearch() {
    var query = search.value.trim().toLowerCase();
    results.innerHTML = '';
    activeResult = -1;
    if (!query) {
      results.hidden = true;
      return;
    }
    var candidates = frontiers.filter(function (f) { return f.name; });
    // Named road sections are found by their own names too.
    frontiers.forEach(function (f) {
      (f.sectionList || []).slice(1).forEach(function (sec) {
        if (!sec.name || sec.name === f.name) return;
        candidates.push({ name: sec.name, color: f.color, shape: 'path', dimension: f.dimension, target: f,
          bounds: boundsOf(f.points.slice(sec.start, sec.end + 1)),
          at: pointAlong(f, (sec.startDistance + sec.endDistance) / 2) });
      });
    });
    if (document.getElementById('show-waypoints').checked) {
      candidates = candidates.concat(waypoints.filter(function (w) { return w.name; }).map(function (w) {
        return { name: w.name, color: w.color, shape: 'waypoint', dimension: (w.dimensions || [])[0], waypoint: w };
      }));
    }
    Object.keys(collections).forEach(function (id) {
      var members = collectionMembers(id);
      if (members.length) {
        candidates.push({ name: collections[id].name, color: collections[id].color, shape: 'collection',
          dimension: members[0].dimension, collectionId: id });
      }
    });
    var matches = candidates.filter(function (f) { return f.name.toLowerCase().indexOf(query) >= 0; })
      .sort(function (a, b) {
        var ai = a.name.toLowerCase().indexOf(query), bi = b.name.toLowerCase().indexOf(query);
        return ai - bi || a.name.localeCompare(b.name);
      }).slice(0, 30);
    if (!matches.length) {
      var none = document.createElement('li');
      none.className = 'empty';
      none.textContent = 'No matches';
      results.appendChild(none);
    }
    matches.forEach(function (f) {
      var li = document.createElement('li');
      var swatch = document.createElement('span');
      swatch.className = 'swatch';
      swatch.style.background = f.color;
      var text = document.createElement('span');
      text.textContent = f.name;
      var kind = document.createElement('span');
      kind.className = 'kind';
      kind.textContent = f.shape === 'path' ? 'Road' : f.shape === 'waypoint' ? 'Waypoint'
        : f.shape === 'collection' ? 'Collection' : (dimensions.length > 1 ? dimensionName(f.dimension) : 'Area');
      li.appendChild(swatch);
      li.appendChild(text);
      li.appendChild(kind);
      li.addEventListener('click', function () { goTo(f); });
      li._frontier = f;
      results.appendChild(li);
    });
    results.hidden = false;
  }

  function goTo(f) {
    var index = dimensions.findIndex(function (d) { return d.id === f.dimension; });
    if (state.dimension.id !== f.dimension && index >= 0) {
      dimensionSelect.value = String(index);
      showDimension(dimensions[index], true);
    }
    if (f.collectionId) {
      var members = collectionMembers(f.collectionId).filter(function (m) { return m.dimension === state.dimension.id; });
      var cb = boundsOf([].concat.apply([], members.map(function (m) {
        return [[m.bounds.minX, m.bounds.minZ], [m.bounds.maxX, m.bounds.maxZ]];
      })));
      if (isFinite(cb.minX)) {
        map.fitBounds(L.latLngBounds(toLatLng(cb.minX, cb.maxZ), toLatLng(cb.maxX, cb.minZ)), { padding: [60, 60], maxZoom: 1 });
        var centre = toLatLng((cb.minX + cb.maxX) / 2, (cb.minZ + cb.maxZ) / 2);
        map.once('moveend', function () { selectCollection(f.collectionId, centre); });
      }
      results.hidden = true;
      return;
    }
    if (f.waypoint) {
      map.setView(toLatLng(f.waypoint.x, f.waypoint.z), Math.max(map.getZoom(), 0));
      map.once('moveend', function () { selectWaypoint(f.waypoint); });
      setTimeout(function () { if (!state.selectedWaypoint) selectWaypoint(f.waypoint); }, 400);
      results.hidden = true;
      return;
    }
    var b = f.bounds;
    map.fitBounds(L.latLngBounds(toLatLng(b.minX, b.maxZ), toLatLng(b.maxX, b.minZ)), { padding: [60, 60], maxZoom: 1 });
    map.once('moveend', function () {
      if (f.target) select(f.target, toLatLng(f.at[0], f.at[1]));
      else select(f);
    });
    results.hidden = true;
  }

  search.addEventListener('input', runSearch);
  search.addEventListener('keydown', function (e) {
    var items = Array.prototype.filter.call(results.children, function (li) { return li._frontier; });
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!items.length) return;
      activeResult = (activeResult + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items.forEach(function (li, i) { li.classList.toggle('active', i === activeResult); });
    } else if (e.key === 'Enter') {
      var pick = items[Math.max(0, activeResult)];
      if (pick) goTo(pick._frontier);
    } else if (e.key === 'Escape') {
      search.value = '';
      runSearch();
    }
  });

  // ---------------------------------------------------------------- coordinates, embedding, shareable view in the URL

  var coords = document.getElementById('coords');
  map.on('mousemove', function (e) {
    coords.hidden = false;
    coords.textContent = 'X ' + Math.floor(e.latlng.lng) + '   Z ' + Math.floor(-e.latlng.lat);
  });
  map.on('mouseout', function () { coords.hidden = true; });

  var embedded = false;
  try { embedded = window.self !== window.top; } catch (e) { embedded = true; }
  if (embedded) {
    var openFull = document.getElementById('open-full');
    openFull.href = location.href.split('#')[0];
    openFull.hidden = false;
  }

  function writeHash() {
    if (!state.dimension) return;
    var c = map.getCenter();
    var hash = '#' + encodeURIComponent(state.dimension.id) + '/' + Math.round(c.lng) + '/' + Math.round(-c.lat) + '/' + map.getZoom();
    var layer = layerFor(state.dimension);
    if (layer && state.dimension.layers[0] !== layer) hash += '/' + layer.type;
    try { history.replaceState(null, '', hash); } catch (e) { /* file:// in some browsers */ }
  }

  function readHash() {
    var parts = decodeURIComponent(location.hash.replace(/^#/, '')).split('/');
    if (parts.length < 4) return null;
    var index = dimensions.findIndex(function (d) { return d.id === parts[0]; });
    var x = Number(parts[1]), z = Number(parts[2]), zoom = Number(parts[3]);
    if (index < 0 || !isFinite(x) || !isFinite(z) || !isFinite(zoom)) return null;
    if (parts[4]) state.mapType = parts[4];
    return { index: index, x: x, z: z, zoom: zoom };
  }

  // Label boxes are measured with the web font: place them again once it has loaded.
  if (document.fonts && document.fonts.load) {
    Promise.all([document.fonts.load('700 12px "MF Arvo"'), document.fonts.load('400 12px "MF Arvo"')])
      .then(function () { if (state.dimension) refreshLabels(); }, function () {});
  }

  // Shield aspect ratios (for spacing and collisions); the map works without them.
  var iconNames = {};
  frontiers.forEach(function (f) { if (f.icon) iconNames[f.icon] = true; });
  Object.keys(iconNames).forEach(function (name) {
    var probe = new Image();
    probe.onload = function () {
      if (probe.naturalHeight > 0) {
        state.shieldSizes[name] = probe.naturalWidth / probe.naturalHeight;
        if (state.dimension) refreshLabels();
      }
    };
    probe.src = 'icons/' + name;
  });

  map.on('zoomend', refreshLabels);
  map.on('zoomend', function () { if (state.dimension) updateStateLineVisibility(); });
  map.on('moveend', writeHash);

  if (!dimensions.length) {
    notice.textContent = 'Nothing to show yet.';
    notice.hidden = false;
    map.setView(toLatLng(0, 0), 0);
    return;
  }

  var initial = readHash();
  var start = initial ? initial.index : 0;
  dimensionSelect.value = String(start);
  showDimension(dimensions[start], !!initial);
  if (initial) map.setView(toLatLng(initial.x, initial.z), Math.max(map.getMinZoom(), Math.min(MAX_ZOOM, initial.zoom)));
})();
