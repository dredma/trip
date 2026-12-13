"use strict";
// Trip page: reads ?t=TOKEN, calls the Supabase Edge Function `trip`, renders.
// No cookies, no storage, no third-party requests.
(function () {
  const cfg = window.TRIP_CONFIG;
  const $ = (id) => document.getElementById(id);
  const main = $("main");
  const token = new URLSearchParams(location.search).get("t") || "";
  const MIN = 60000;
  let timer = null, lastData = null, lastOk = null;

  function h(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === "class") e.className = v; else if (k === "width") e.style.width = v;
      else if (k === "left") e.style.left = v; else e.setAttribute(k, v);
    }
    for (const c of kids.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : String(c));
    return e;
  }

  const ms = (s) => (s ? Date.parse(s) : NaN);
  // 24 h (HH:mm) by default; ?h=12 switches to AM/PM.
  // Dates "Thu 22 Oct" by default; ?d=dmy_dot|dmy_slash|mdy|iso mirrors the app's date format.
  const dStyle = new URLSearchParams(location.search).get("d") || "";
  let h12 = new URLSearchParams(location.search).get("h") === "12";
  function fmtTime(iso, tz) {
    if (!iso) return "–";
    const o = h12 ? { hour: "numeric", minute: "2-digit", hour12: true } : { hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
    const loc = h12 ? "en-US" : "en-GB";
    try { return new Intl.DateTimeFormat(loc, { ...o, timeZone: tz || undefined }).format(new Date(iso)); }
    catch { return new Intl.DateTimeFormat(loc, { ...o, timeZone: "UTC" }).format(new Date(iso)) + " UTC"; }
  }
  function fmtDay(iso, tz) {
    const f = (z) => {
      const n = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: z })
        .formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
      if (dStyle === "dmy_dot") return `${n.day}.${n.month}.${n.year}`;
      if (dStyle === "dmy_slash") return `${n.day}/${n.month}/${n.year}`;
      if (dStyle === "mdy") return `${n.month}/${n.day}/${n.year}`;
      if (dStyle === "iso") return `${n.year}-${n.month}-${n.day}`;
      const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: z })
        .formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
      return `${parts.weekday} ${parts.day} ${parts.month}`;
    };
    try { return f(tz || undefined); } catch { try { return f("UTC"); } catch { return ""; } }
  }
  function dur(m) {
    m = Math.round(Math.abs(m));
    const hh = Math.floor(m / 60), mm = m % 60;
    return hh ? `${hh} h ${String(mm).padStart(2, "0")} min` : `${mm} min`;
  }
  function ago(t) {
    const m = Math.round((Date.now() - t) / MIN);
    return m < 1 ? "just now" : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
  }

  // Best times for a leg: actual > expected > scheduled.
  function times(leg) {
    const L = leg.live || {}, d = L.dep || {}, a = L.arr || {};
    const depS = leg.dep_utc, arrS = leg.arr_utc;
    return {
      depS, arrS, depTz: leg.dep_tz || d.tz, arrTz: leg.arr_tz || a.tz,
      depBest: d.actual || d.expected || depS, depActual: d.actual,
      arrBest: a.actual || a.expected || arrS, arrActual: a.actual,
      // Before departure an arrival that is only the provider's statistical
      // prediction is not a delay: under 15 min off it is hidden (schedule
      // shown), otherwise shown in grey as "Expected HH:MM".
      arrPredicted: !a.actual && !!a.expected && a.predicted === true,
    };
  }

  const LEFT = new Set(["Departed", "EnRoute", "Approaching", "Arrived", "Diverted"]);
  // Pre-departure prediction: "hidden", "expected" or null (normal rules).
  function preDeparturePrediction(leg, t) {
    if (!t.arrPredicted) return null;
    const L = leg.live || {}, d = L.dep || {};
    if (LEFT.has(L.status) || d.actual) return null;
    if ((d.expected && d.predicted !== true) || t.depActual) return null;
    const off = Math.abs(Math.round((ms(t.arrBest) - ms(t.arrS)) / MIN));
    return off >= 15 ? "expected" : "hidden";
  }

  const STATUS = {
    Expected: ["Scheduled", ""], Unknown: ["Scheduled", ""], CheckIn: ["Check-in", ""],
    Boarding: ["Boarding", "warn"], GateClosed: ["Gate closed", "warn"], Departed: ["Departed", "ok"],
    EnRoute: ["In the air", "ok"], Approaching: ["Landing soon", "ok"], Arrived: ["Landed", "ok"],
    Delayed: ["Delayed", "bad"], Canceled: ["Cancelled", "bad"], CanceledUncertain: ["Maybe cancelled", "bad"],
    Diverted: ["Diverted", "bad"],
  };
  function statusOf(leg, t) {
    const s = leg.live && leg.live.status;
    const now = Date.now();
    // Without live data never guess landed/departed: a delayed flight may still be
    // on the ground or in the air. Only well past scheduled arrival (+6 h) say so.
    let [label, cls] = STATUS[s] || (!leg.live && now > ms(t.arrS) + 6 * 3600000 ? ["No live data", ""]
      : !leg.live && now > ms(t.depS) - 6 * 3600000 ? ["Awaiting live data", ""] : ["Scheduled", ""]);
    const late = (ms(t.depBest) - ms(t.depS)) / MIN;
    if ((label === "Scheduled" || label === "Check-in") && late >= 15) { label = "Delayed"; cls = "bad"; }
    let inAir = s === "EnRoute" || s === "Departed" || s === "Approaching";
    // Providers (and the airline board) can keep a pre-departure status such as
    // "Expected" after takeoff. Use the evidence instead: an actual departure
    // time, a fresh live position, or the clock past departure while the
    // estimated plane is drawn along the route. Never for landed, landing-soon,
    // cancelled or diverted flights, and not once the best arrival time passed.
    const PRE = new Set(["Expected", "Unknown", "CheckIn", "Boarding", "GateClosed", "Delayed", undefined]);
    if (!inAir && leg.live && PRE.has(s) && !t.arrActual) {
      const loc = leg.live.location;
      const reported = loc && loc.reported_at ? Date.parse(loc.reported_at) : NaN;
      const fresh = Number.isFinite(reported) && now - reported <= 15 * MIN && num(loc.lat) != null && num(loc.lon) != null;
      const depT = ms(t.depActual || t.depBest), arrT = ms(t.arrBest);
      const beforeArrival = !Number.isFinite(arrT) || now < arrT;
      const underWay = !!t.depActual || fresh || (Number.isFinite(depT) && now >= depT);
      if (underWay && beforeArrival) {
        inAir = true;
        label = "In the air"; cls = "ok";
      }
    }
    return { label, cls, inAir };
  }

  const SVGNS = "http://www.w3.org/2000/svg";
  function svgEl(tag, attrs, ...kids) {
    const e = document.createElementNS(SVGNS, tag);
    for (const [k, v] of Object.entries(attrs || {})) if (v != null && v !== false) e.setAttribute(k, v);
    for (const c of kids.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : String(c));
    return e;
  }
  const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
  function fmtN(n) { return Math.round(n).toLocaleString("en-US"); }
  function formatAlt(loc) {
    if (!loc) return null;
    const m = num(loc.alt_m), f = num(loc.alt_ft);
    const a = m != null ? fmtN(m) + " m" : null, b = f != null ? fmtN(f) + " ft" : null;
    return a && b ? a + " · " + b : a || b;
  }
  function formatSpd(loc) {
    if (!loc) return null;
    const k = num(loc.speed_kmh), t = num(loc.speed_kt);
    const a = k != null ? fmtN(k) + " km/h" : null, b = t != null ? fmtN(t) + " kt" : null;
    return a && b ? a + " · " + b : a || b;
  }
  function rad(d) { return d * Math.PI / 180; }
  function deg(r) { return r * 180 / Math.PI; }
  function gcPoint(lat1, lon1, lat2, lon2, t) {
    const f = Math.max(0, Math.min(1, t));
    const p1 = rad(lat1), l1 = rad(lon1), p2 = rad(lat2), l2 = rad(lon2);
    const a = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin((l2 - l1) / 2) ** 2;
    const d = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    if (d === 0) return [lat1, lon1];
    const A = Math.sin((1 - f) * d) / Math.sin(d), B = Math.sin(f * d) / Math.sin(d);
    const x = A * Math.cos(p1) * Math.cos(l1) + B * Math.cos(p2) * Math.cos(l2);
    const y = A * Math.cos(p1) * Math.sin(l1) + B * Math.cos(p2) * Math.sin(l2);
    const z = A * Math.sin(p1) + B * Math.sin(p2);
    return [deg(Math.atan2(z, Math.sqrt(x * x + y * y))), deg(Math.atan2(y, x))];
  }
  function gcCourse(lat1, lon1, lat2, lon2) {
    const p1 = rad(lat1), p2 = rad(lat2), dl = rad(lon2 - lon1);
    const y = Math.sin(dl) * Math.cos(p2);
    const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
    return (deg(Math.atan2(y, x)) + 360) % 360;
  }
  // Live ADS-B positions rarely sit exactly on the drawn great-circle line
  // (airways, arrival routes, vectoring). For the route sketch the live plane
  // is placed on the line at the point nearest to its reported position, so it
  // always rides its own leg's line. A position far off the route (more than
  // max(100 km, a quarter of the route), e.g. a diversion) is left where it is.
  function gcNearestOnRoute(lat1, lon1, lat2, lon2, lat, lon) {
    const R = 6371;
    const v = (la, lo) => [Math.cos(rad(la)) * Math.cos(rad(lo)), Math.cos(rad(la)) * Math.sin(rad(lo)), Math.sin(rad(la))];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const A = v(lat1, lon1), B = v(lat2, lon2), P = v(lat, lon);
    const dAB = Math.acos(Math.max(-1, Math.min(1, dot(A, B))));
    if (dAB < 1e-9) return null;
    const c = dot(A, B);
    let T = [B[0] - c * A[0], B[1] - c * A[1], B[2] - c * A[2]];
    const tl = Math.hypot(...T);
    T = T.map((x) => x / tl);
    const ang = Math.atan2(dot(P, T), dot(P, A)); // radians along the route from A
    const n = [A[1] * B[2] - A[2] * B[1], A[2] * B[0] - A[0] * B[2], A[0] * B[1] - A[1] * B[0]];
    const crossKm = Math.asin(Math.max(-1, Math.min(1, Math.abs(dot(P, n)) / Math.sin(dAB)))) * R;
    const f = Math.max(0, Math.min(1, ang / dAB));
    const [nlat, nlon] = gcPoint(lat1, lon1, lat2, lon2, f);
    return { lat: nlat, lon: nlon, f, crossKm, routeKm: dAB * R, rawF: ang / dAB };
  }
  function planeMark(leg, now, st) {
    const depLat = num(leg.dep_lat), depLon = num(leg.dep_lon);
    const arrLat = num(leg.arr_lat), arrLon = num(leg.arr_lon);
    if ([depLat, depLon, arrLat, arrLon].some((x) => x == null)) return null;
    const loc = (leg.live || {}).location;
    const reported = loc && loc.reported_at ? Date.parse(loc.reported_at) : NaN;
    const fresh = Number.isFinite(reported) && now - reported <= 15 * MIN
      && num(loc.lat) != null && num(loc.lon) != null;
    const tms = times(leg);
    const depT = ms(tms.depActual || tms.depBest), arrT = ms(tms.arrBest);
    if (fresh) {
      let lat = loc.lat, lon = loc.lon, onRoute = null;
      // Show the live plane on its own leg's route line (nearest point).
      const near = gcNearestOnRoute(depLat, depLon, arrLat, arrLon, loc.lat, loc.lon);
      if (near && near.crossKm <= Math.max(100, near.routeKm / 4) && near.rawF > -0.1 && near.rawF < 1.1) {
        lat = near.lat; lon = near.lon; onRoute = near.f;
      }
      return {
        lat, lon, onRoute,
        track: num(loc.track_deg) ?? gcCourse(depLat, depLon, arrLat, arrLon),
        estimated: false, loc, depLat, depLon, arrLat, arrLon,
      };
    }
    // Before departure and after landing the route is still drawn, without a plane.
    const landed = (leg.live || {}).status === "Arrived" || (Number.isFinite(arrT) && now >= arrT && !st.inAir);
    const before = Number.isFinite(depT) && now < depT && !st.inAir;
    if (!Number.isFinite(depT) || !Number.isFinite(arrT) || arrT <= depT || landed || before) {
      return {
        lat: depLat, lon: depLon,
        track: gcCourse(depLat, depLon, arrLat, arrLon),
        estimated: true, ground: true, loc, depLat, depLon, arrLat, arrLon,
      };
    }
    let f = (now - depT) / (arrT - depT);
    f = Math.max(0.02, Math.min(0.98, f));
    const [lat, lon] = gcPoint(depLat, depLon, arrLat, arrLon, f);
    const [aLat, aLon] = gcPoint(depLat, depLon, arrLat, arrLon, Math.min(1, f + 0.01));
    return {
      lat, lon, onRoute: f, track: gcCourse(lat, lon, aLat, aLon),
      estimated: true, loc, depLat, depLon, arrLat, arrLon,
    };
  }
  // Local flat map: longitude scaled by cos(centre latitude) so shapes keep
  // their proportions. Returns the projection and its degree bounds.
  function projecter(pts) {
    let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
    for (const [lat, lon] of pts) {
      minLat = Math.min(minLat, lat); maxLat = Math.max(maxLat, lat);
      minLon = Math.min(minLon, lon); maxLon = Math.max(maxLon, lon);
    }
    if (maxLon - minLon > 150) return null;
    const W = 320, H = 140;
    const cLat = (minLat + maxLat) / 2, cLon = (minLon + maxLon) / 2;
    const kx = Math.max(0.15, Math.cos(rad(Math.max(-80, Math.min(80, cLat)))));
    let lonSpan = Math.max((maxLon - minLon) * 1.7, 12);
    let latSpan = Math.max((maxLat - minLat) * 1.7, 6);
    // Fit the 320x140 frame: widen whichever side is short.
    const unitX = lonSpan * kx, unitY = latSpan;
    if (unitX / unitY < W / H) lonSpan = unitY * (W / H) / kx; else latSpan = unitX * (H / W);
    minLat = cLat - latSpan / 2; maxLat = cLat + latSpan / 2;
    minLon = cLon - lonSpan / 2; maxLon = cLon + lonSpan / 2;
    const proj = (lat, lon) => [
      (lon - minLon) / (maxLon - minLon) * W,
      (maxLat - lat) / (maxLat - minLat) * H,
    ];
    proj.bounds = { minLat, maxLat, minLon, maxLon };
    return proj;
  }
  function baseMap(proj) {
    const G = geo();
    if (!G) return [];
    const b = proj.bounds;
    const path = (groups, close) => {
      let d = "";
      for (const pts of groups) {
        let a = Infinity, z = -Infinity, w = Infinity, e = -Infinity;
        for (const [lat, lon] of pts) { a = Math.min(a, lat); z = Math.max(z, lat); w = Math.min(w, lon); e = Math.max(e, lon); }
        if (z < b.minLat || a > b.maxLat || e < b.minLon || w > b.maxLon) continue;
        d += pts.map((p, i) => {
          const [x, y] = proj(p[0], p[1]);
          return (i ? "L" : "M") + x.toFixed(1) + " " + y.toFixed(1);
        }).join(" ") + (close ? "Z " : " ");
      }
      return d;
    };
    const out = [svgEl("rect", { x: 0, y: 0, width: 320, height: 140, class: "sea" })];
    const land = path(G.land, true), lakes = path(G.lakes, true), borders = path(G.borders, false);
    if (land) out.push(svgEl("path", { d: land, class: "land" }));
    if (lakes) out.push(svgEl("path", { d: lakes, class: "lake" }));
    if (borders) out.push(svgEl("path", { d: borders, class: "border" }));
    return out;
  }
  // Self-hosted Natural Earth outlines (world.js), decoded once.
  let geoCache = null;
  function decodeGroups(flat, q) {
    const out = []; let i = 0;
    while (i < flat.length) {
      const n = flat[i++], pts = []; let x = 0, y = 0;
      for (let k = 0; k < n; k++) { x += flat[i++]; y += flat[i++]; pts.push([y / q, x / q]); }
      out.push(pts);
    }
    return out;
  }
  function geo() {
    const G = window.TRIP_GEO;
    if (!G) return null;
    if (!geoCache) geoCache = { land: decodeGroups(G.land, G.q), lakes: decodeGroups(G.lakes, G.q), borders: decodeGroups(G.borders, G.q) };
    return geoCache;
  }
  // Screen direction (SVG rotate degrees, clockwise from up) of a compass
  // heading at (lat, lon) under the map projection. The map is north-up, but
  // its x and y scales can differ slightly, so a true heading is not exactly
  // the screen angle.
  function screenAngleOfHeading(proj, lat, lon, heading) {
    const step = 0.01;
    const kx = Math.max(0.15, Math.cos(rad(lat)));
    const [x1, y1] = proj(lat, lon);
    const [x2, y2] = proj(lat + step * Math.cos(rad(heading)), lon + step * Math.sin(rad(heading)) / kx);
    return (deg(Math.atan2(x2 - x1, y1 - y2)) + 360) % 360;
  }
  // Screen direction of the drawn route line at fraction f, toward the destination.
  function routeScreenAngle(proj, mark, f) {
    const e = 0.005;
    const f0 = Math.max(0, Math.min(1 - e, f)), f1 = f0 + e;
    const [x0, y0] = proj(...gcPoint(mark.depLat, mark.depLon, mark.arrLat, mark.arrLon, f0));
    const [x1, y1] = proj(...gcPoint(mark.depLat, mark.depLon, mark.arrLat, mark.arrLon, f1));
    return (deg(Math.atan2(x1 - x0, y0 - y1)) + 360) % 360;
  }
  function trackMap(leg, t, st) {
    const mark = planeMark(leg, Date.now(), st);
    if (!mark) return null;
    const pts = [];
    for (let i = 0; i <= 24; i++) pts.push(gcPoint(mark.depLat, mark.depLon, mark.arrLat, mark.arrLon, i / 24));
    const proj = projecter([...pts, [mark.lat, mark.lon]]);
    if (!proj) return null;
    const d = pts.map((p, i) => {
      const [x, y] = proj(p[0], p[1]);
      return (i ? "L" : "M") + x.toFixed(1) + " " + y.toFixed(1);
    }).join(" ");
    const [px, py] = proj(mark.lat, mark.lon);
    const [ox, oy] = proj(mark.depLat, mark.depLon);
    const [dx, dy] = proj(mark.arrLat, mark.arrLon);
    // On the line: point along the line toward the destination. Off the line
    // (far from the route): the reported heading, converted to screen angle.
    const angle = mark.onRoute != null
      ? routeScreenAngle(proj, mark, mark.onRoute)
      : screenAngleOfHeading(proj, mark.lat, mark.lon, mark.track);
    const plane = svgEl("g", { transform: `translate(${px.toFixed(1)} ${py.toFixed(1)}) rotate(${angle.toFixed(1)})`, class: mark.estimated ? "est" : "live" },
      svgEl("path", { d: "M0,-8 L5,7 L0,4 L-5,7 Z", class: "edge" }),
      svgEl("path", { d: "M0,-8 L5,7 L0,4 L-5,7 Z" }));
    // Airport code beside its dot, on the upper side of the route line.
    const label = (x, y, code, tx, ty) => {
      const len = Math.hypot(tx - x, ty - y) || 1;
      let nx = -(ty - y) / len, ny = (tx - x) / len;
      if (ny > 0.01 || (Math.abs(ny) <= 0.01 && nx > 0)) { nx = -nx; ny = -ny; }
      const lx = Math.max(14, Math.min(306, x + nx * 12));
      const ly = Math.max(11, Math.min(133, y + ny * 12 + 3.5));
      return svgEl("text", { x: lx.toFixed(1), y: ly.toFixed(1), class: "apt-label", "text-anchor": "middle" }, code);
    };
    const svg = svgEl("svg", { viewBox: "0 0 320 140", class: "track-svg", "aria-hidden": "true" },
      baseMap(proj),
      svgEl("path", { d, class: "arc" }),
      svgEl("circle", { cx: ox.toFixed(1), cy: oy.toFixed(1), r: 3.5, class: "apt" }),
      svgEl("circle", { cx: dx.toFixed(1), cy: dy.toFixed(1), r: 3.5, class: "apt" }),
      label(ox, oy, leg.dep, dx, dy), label(dx, dy, leg.arr, ox, oy),
      mark.ground ? null : plane);
    const facts = [];
    if (!mark.estimated) {
      const alt = formatAlt(mark.loc), spd = formatSpd(mark.loc);
      if (alt) facts.push(alt);
      if (spd) facts.push(spd);
      if (mark.loc && mark.loc.reported_at) {
        const agoMin = Math.round((Date.now() - Date.parse(mark.loc.reported_at)) / MIN);
        facts.push(agoMin < 1 ? "Updated just now" : "Updated " + agoMin + " min ago");
      }
    } else if (!mark.ground) {
      facts.push("Estimated position");
    }
    facts.push("Approximate · not for navigation");
    return h("div", { class: "track-map", "aria-label": "Flight path" },
      svg, h("p", { class: "track-cap" }, facts.join(" · ")));
  }


  function endBlock(iata, best, sched, tz, label, expected) {
    const diff = (ms(best) - ms(sched)) / MIN;
    // Same rule as the app: 2 minutes or more off the schedule is late/early.
    const r = Math.round(diff);
    const changed = Math.abs(r) >= 2;
    const cls = r >= 2 ? " late" : r <= -2 ? " early" : "";
    const delta = (r > 0 ? "+" : "\u2212") + dur(r);
    return h("div", { class: "end" },
      h("div", { class: "iata" }, iata),
      h("div", { class: "time" + cls }, fmtTime(best, tz), changed ? h("span", { class: "delta" }, " " + delta) : null),
      h("div", { class: "sched" }, changed ? [label + " ", h("s", {}, fmtTime(sched, tz))] : label + " " + fmtDay(sched, tz)),
      expected ? h("div", { class: "sched expected" }, "Expected " + fmtTime(expected, tz)) : null);
  }

  function legCard(leg, i, n) {
    const t = times(leg), st = statusOf(leg, t), L = leg.live || {}, d = L.dep || {}, a = L.arr || {};
    const pred = preDeparturePrediction(leg, t);
    const predTime = pred === "expected" ? t.arrBest : null;
    if (pred) t.arrBest = t.arrS;
    const delayMin = Math.round((ms(t.arrBest) - ms(t.arrS)) / MIN);
    const depDelay = Math.round((ms(t.depBest) - ms(t.depS)) / MIN);
    const blockMin = (ms(t.arrBest) - ms(t.depBest)) / MIN;
    const facts = [];
    const fact = (k, v) => v && facts.push(h("span", {}, k + " ", h("b", {}, v)));
    fact("Terminal", d.terminal); fact("Gate", d.gate); fact("Check-in", d.check_in);
    fact("Arr. terminal", a.terminal); fact("Arr. gate", a.gate); fact("Belt", a.belt); fact("Aircraft", L.aircraft);

    const map = trackMap(leg, t, st);
    let progress = null;
    const now = Date.now(), dep0 = ms(t.depActual || t.depBest), arr0 = ms(t.arrBest);
    if (!map && (st.inAir || (now > dep0 && now < arr0 && leg.live)) && L.status !== "Arrived") {
      const p = Math.max(0.02, Math.min(0.98, (now - dep0) / (arr0 - dep0)));
      progress = h("div", { class: "progress" },
        h("div", { class: "bar", role: "progressbar", "aria-valuenow": Math.round(p * 100), "aria-valuemin": 0, "aria-valuemax": 100 },
          h("i", { width: p * 100 + "%" }), h("span", { left: p * 100 + "%" }, "✈")),
        h("div", { class: "row small muted" }, h("span", {}, dur((now - dep0) / MIN) + " flown"),
          h("span", {}, dur((arr0 - now) / MIN) + " to go")));
    }
    let delay = null;
    if (L.status !== "Canceled" && (Math.abs(depDelay) >= 2 || Math.abs(delayMin) >= 2)) {
      const late = [], early = [];
      if (depDelay >= 2) late.push("departure " + dur(depDelay) + " late");
      if (delayMin >= 2) late.push("arrival " + dur(delayMin) + " late");
      if (depDelay <= -2) early.push("departure " + dur(depDelay) + " early");
      if (delayMin <= -2) early.push("arrival " + dur(delayMin) + " early");
      const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
      delay = h("div", { class: "delay" },
        late.length ? cap(late.join(" \u00b7 ")) : null,
        early.length ? h("span", { class: "early-note" }, (late.length ? " \u00b7 " : "") + cap(early.join(" \u00b7 "))) : null);
    }
    return h("section", { class: "card", "aria-label": `Flight ${i + 1} of ${n}` },
      h("div", { class: "row" },
        h("div", {}, h("div", { class: "flight" }, leg.flight_no.replace(/^([A-Z0-9]{2})(\d)/, "$1 $2")),
          h("div", { class: "airline" }, [leg.airline, L.op ? `operated as ${L.op.replace(/^([A-Z0-9]{2})(\d)/, "$1 $2")}` : null,
            n > 1 ? `Flight ${i + 1} of ${n}` : null].filter(Boolean).join(" · "))),
        h("span", { class: "chip " + st.cls }, st.label)),
      h("div", { class: "route" },
        endBlock(leg.dep, t.depBest, t.depS, t.depTz, "Sched."),
        h("div", { class: "mid" }, h("div", { class: "plane" }, "✈"), dur(blockMin)),
        endBlock(leg.arr, t.arrBest, t.arrS, t.arrTz, "Sched.", predTime)),
      delay, facts.length ? h("div", { class: "facts" }, facts) : null,
      L.stale ? h("p", { class: "small muted" }, (L.stale === "app" ? "Status from the traveller's app" : "Last known status")
        + (ms(leg.fetched_at) ? ` (${ago(ms(leg.fetched_at))})` : "") + ", live update pending.") : null,
      map, progress);
  }

  function layover(prev, next) {
    const a = times(prev), b = times(next);
    const m = (ms(b.depBest) - ms(a.arrBest)) / MIN;
    const cls = m < 0 ? "missed" : m < 45 ? "tight" : "";
    const where = prev.arr === next.dep ? `in ${prev.arr}` : `${prev.arr} → ${next.dep} (change airport)`;
    const text = m < 0 ? `Connection at risk: next flight leaves ${dur(m)} before arrival ${where}`
      : `${dur(m)} connection ${where}` + (m < 45 ? " – tight" : "");
    return h("div", { class: "layover " + cls, role: cls ? "alert" : null }, h("span", {}, cls ? "⚠" : "⏱"), h("span", {}, text));
  }

  function renderState(kind) {
    clearTimeout(timer);
    const S = {
      expired: ["⌛", "This trip link has expired", "Links stop working 12 hours after the last flight lands, and the trip data is deleted."],
      revoked: ["🔒", "This link was turned off", "The traveller stopped sharing this trip."],
      not_found: ["🔎", "Trip not found", "Check that you opened the complete link. It may also have expired and been deleted."],
      missing: ["🔗", "No trip link", "Open the link the traveller sent you; it ends with ?t= and a code."],
    }[kind] || ["⚠", "Something went wrong", "Please try again in a few minutes."];
    $("title").textContent = "Trip"; $("subtitle").textContent = ""; $("updated").textContent = "";
    document.title = S[1] + " · Nimbo";
    main.replaceChildren(h("div", { class: "card state" }, h("div", { class: "big", "aria-hidden": "true" }, S[0]),
      h("h2", {}, S[1]), h("p", { class: "muted" }, S[2])));
  }

  function render(data) {
    const legs = data.legs || [];
    const first = legs[0], last = legs[legs.length - 1];
    const who = data.display_name ? `${data.display_name}'s trip` : "Trip";
    $("title").textContent = `${who}: ${[first.dep, ...legs.map((l) => l.arr)].join(" → ")}`;
    document.title = `${who} · Nimbo`;
    $("subtitle").textContent = `${fmtDay(first.dep_utc, first.dep_tz)} · ${legs.length} flight${legs.length > 1 ? "s" : ""}`;
    const kids = [];
    legs.forEach((l, i) => { if (i) kids.push(layover(legs[i - 1], l)); kids.push(legCard(l, i, legs.length)); });
    const ERR = {
      quota: "Live updates are paused for now (data limit reached). Times shown may be out of date.",
      upstream: "The flight data service is not answering right now; retrying automatically.",
      config: "Live flight data is not available for this link right now.",
      not_found: "No live data found for this flight yet.",
    };
    const now = Date.now();
    const anySoon = legs.some((l) => now > ms(l.dep_utc) - 6 * 3600000);
    if (data.live_error && ERR[data.live_error]) kids.push(h("p", { class: "notice warn" }, "⚠ " + ERR[data.live_error]));
    if (legs.every((l) => !l.live))
      kids.push(h("p", { class: "notice" }, (anySoon ? "Waiting for live data." : "Live status appears from 6 hours before departure.") + " Times shown are scheduled, in each airport's local time."));
    else kids.push(h("p", { class: "notice" }, "Times are local to each airport."));
    main.replaceChildren(...kids);
    const fetched = legs.map((l) => ms(l.fetched_at)).filter((x) => !isNaN(x));
    $("updated").textContent = (fetched.length ? `Flight data updated ${ago(Math.max(...fetched))}` : "No live data yet")
      + ` · page checked ${fmtTime(new Date(lastOk).toISOString())}` + (data.expires_at ? ` · link valid until ${fmtDay(data.expires_at, last.arr_tz)} ${fmtTime(data.expires_at, last.arr_tz)}` : "");
  }

  async function load() {
    if (!/^[A-Za-z0-9_-]{22}$/.test(token)) return renderState(token ? "not_found" : "missing");
    let delay = cfg.refreshSeconds * 1000;
    try {
      const r = await fetch(`${cfg.functionUrl}?t=${encodeURIComponent(token)}`, {
        headers: { apikey: cfg.anonKey, Authorization: `Bearer ${cfg.anonKey}` },
        credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store",
      });
      const data = await r.json().catch(() => ({}));
      if (r.status === 410 || r.status === 404) return renderState(data.state || "not_found");
      if (r.status === 429) delay = 120000;
      else if (!r.ok) throw new Error(r.status);
      else {
        lastData = data; lastOk = Date.now(); render(data);
        // Faster while a leg is close or in the air, slower otherwise (2–5 min).
        const now = Date.now();
        const inAir = data.legs.some((l) => statusOf(l, times(l)).inAir);
        const busy = data.legs.some((l) => { const t = times(l); return now > ms(t.depBest) - 3 * 3600000 && now < ms(t.arrBest) + 1800000; });
        delay = (inAir ? 120 : busy ? 180 : 300) * 1000;
      }
    } catch (e) {
      if (lastData) { render(lastData); $("updated").textContent += " · offline, retrying"; }
      else renderState("error");
      delay = 60000;
    }
    clearTimeout(timer);
    timer = setTimeout(load, delay);
  }
  // Viewer toggle 24h | AM/PM: updates the URL (no cookies/storage).
  const tg = $("hfmt");
  function syncToggle() {
    for (const b of tg.querySelectorAll("button")) b.setAttribute("aria-pressed", String((b.dataset.h === "12") === h12));
  }
  tg.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    h12 = b.dataset.h === "12";
    const u = new URL(location.href);
    if (h12) u.searchParams.set("h", "12"); else u.searchParams.delete("h");
    history.replaceState(null, "", u);
    syncToggle();
    if (lastData) render(lastData);
  });
  syncToggle();
  document.addEventListener("visibilitychange", () => { if (!document.hidden && lastOk && Date.now() - lastOk > 60000) load(); });
  load();
})();
