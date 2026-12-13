
// Status chip and plane angle: node tests/status_angle_test.js (server on 8765, playwright-core)
const { chromium } = require('playwright-core');
const now = Date.parse("2026-12-13T18:50:00Z");
const iso = (m) => new Date(now + m * 60000).toISOString();
// Made-up two-leg trip: leg 1 ZZ 1 AAA->BBB landed, leg 2 ZZ 2 CCC->DDD.
function trip(leg2live, coords = {}) {
  return { state: "active", display_name: "Example", expires_at: iso(600), live_enabled: true, legs: [
    { flight_no: "ZZ1", airline: "Example Air", dep: "AAA", arr: "BBB", date: "2026-12-13", dep_utc: iso(-400), arr_utc: iso(-300),
      dep_tz: "Europe/Paris", arr_tz: "Europe/Paris", dep_lat: 45, dep_lon: 2, arr_lat: 49, arr_lon: 2.5, live: { status: "Arrived", dep: {}, arr: {} } },
    { flight_no: "ZZ2", airline: "Example Air", dep: "CCC", arr: "DDD", date: "2026-12-13", dep_utc: iso(-65), arr_utc: iso(5),
      dep_tz: "Europe/Paris", arr_tz: "Europe/Berlin", dep_lat: 49.0, dep_lon: 2.5, arr_lat: 51.3, arr_lon: 6.8, ...coords,
      live: leg2live } ] };
}
const pos = (track, extra = {}) => ({ lat: 50.6, lon: 5.6, alt_ft: 12000, speed_kt: 320, track_deg: track, reported_at: iso(-2), ...extra });

(async () => {
  const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  let fail = 0; const ok = (c, m) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) fail++; };
  async function render(body) {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, locale: "en-GB", timezoneId: "Europe/Paris" });
    await ctx.addInitScript(`{ const N=${now}; Date.now=()=>N; }`);
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', e => errs.push(String(e)));
    await p.route('https://vtjtiyypfjjgbakziyjs.supabase.co/**', r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) }));
    await p.goto('http://localhost:8765/trip/?t=AbCdEfGhIjKlMnOpQrStUv'); await p.waitForTimeout(700);
    const chips = await p.$$eval('section.card .chip', e => e.map(x => x.textContent));
    const maps = await p.$$eval('svg.track-svg', svgs => svgs.map(svg => {
      const arc = svg.querySelector('path.arc');
      const pts = [...arc.getAttribute('d').matchAll(/[ML]([-\d.]+) ([-\d.]+)/g)].map(m => [+m[1], +m[2]]);
      const g = svg.querySelector('g.live, g.est');
      if (!g) return null;
      const m = /translate\(([\d.-]+) ([\d.-]+)\) rotate\(([\d.-]+)\)/.exec(g.getAttribute('transform'));
      const px = +m[1], py = +m[2]; let best = 1e9, bi = 1;
      for (let i = 1; i < pts.length; i++) {
        const [ax, ay] = pts[i-1], [bx, by] = pts[i]; const dx = bx-ax, dy = by-ay;
        const u = Math.max(0, Math.min(1, ((px-ax)*dx + (py-ay)*dy) / (dx*dx + dy*dy)));
        const dd = Math.hypot(px-ax-u*dx, py-ay-u*dy); if (dd < best) { best = dd; bi = i; }
      }
      const tan = (Math.atan2(pts[bi][0]-pts[bi-1][0], pts[bi-1][1]-pts[bi][1]) * 180 / Math.PI + 360) % 360;
      return { rot: +m[3], dist: best, tan };
    }));
    await ctx.close();
    return { chips, maps, errs };
  }
  const angDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);

  // --- status ---
  let r = await render(trip({ status: "Expected", dep: { scheduled: iso(-65) }, arr: { scheduled: iso(5) }, location: pos(30) }));
  ok(r.chips[1] === "In the air", "Expected + fresh position while airborne -> In the air (" + r.chips[1] + ")");
  r = await render(trip({ status: "Expected", dep: { scheduled: iso(-65), actual: iso(-60) }, arr: { scheduled: iso(5) } }));
  ok(r.chips[1] === "In the air", "Expected + actual departure -> In the air (" + r.chips[1] + ")");
  r = await render(trip({ status: "Expected", dep: { scheduled: iso(-65) }, arr: { scheduled: iso(5) } }));
  ok(r.chips[1] === "In the air", "Expected, estimated plane past departure -> In the air (" + r.chips[1] + ")");
  r = await render(trip({ status: "Boarding", dep: { scheduled: iso(-65) }, arr: { scheduled: iso(5) }, location: pos(30, { reported_at: iso(-40) }) }));
  ok(r.chips[1] === "In the air", "Boarding with a stale position, clock past departure -> In the air (" + r.chips[1] + ")");
  r = await render(trip({ status: "Expected", dep: {}, arr: {} }, { dep_utc: iso(60), arr_utc: iso(130) }));
  ok(r.chips[1] === "Scheduled", "Expected before departure stays Scheduled (" + r.chips[1] + ")");
  r = await render(trip({ status: "Boarding", dep: {}, arr: {} }, { dep_utc: iso(20), arr_utc: iso(90) }));
  ok(r.chips[1] === "Boarding", "Boarding before departure stays Boarding (" + r.chips[1] + ")");
  r = await render(trip({ status: "Approaching", dep: { scheduled: iso(-65) }, arr: { scheduled: iso(5) }, location: pos(30) }));
  ok(r.chips[1] === "Landing soon", "Approaching stays Landing soon (" + r.chips[1] + ")");
  r = await render(trip({ status: "Expected", dep: {}, arr: {}, location: pos(30) }, { dep_utc: iso(-200), arr_utc: iso(-30) }));
  ok(r.chips[1] !== "In the air", "past best arrival is not turned into In the air (" + r.chips[1] + ")");
  r = await render(trip({ status: "Canceled", dep: { scheduled: iso(-65) }, arr: { scheduled: iso(5) } }));
  ok(r.chips[1] === "Cancelled", "Cancelled stays Cancelled (" + r.chips[1] + ")");
  r = await render(trip({ status: "Diverted", dep: { scheduled: iso(-65) }, arr: { scheduled: iso(5) }, location: pos(30) }));
  ok(r.chips[1] === "Diverted", "Diverted stays Diverted (" + r.chips[1] + ")");
  r = await render(trip({ status: "Arrived", dep: { scheduled: iso(-65) }, arr: { scheduled: iso(5), actual: iso(-1) } }));
  ok(r.chips[1] === "Landed", "Arrived stays Landed (" + r.chips[1] + ")");

  // --- angle: snapped plane points along its route toward the destination ---
  const routes = {
    east: { dep_lat: 45, dep_lon: -5, arr_lat: 45, arr_lon: 5 },
    west: { dep_lat: 45, dep_lon: 5, arr_lat: 45, arr_lon: -5 },
    north: { dep_lat: 40, dep_lon: 10, arr_lat: 50, arr_lon: 10 },
    south: { dep_lat: 50, dep_lon: 10, arr_lat: 40, arr_lon: 10 },
    northeast: { dep_lat: 40, dep_lon: -4, arr_lat: 50, arr_lon: 8 },
    southwest: { dep_lat: 52, dep_lon: 10, arr_lat: 44, arr_lon: -2 },
  };
  for (const [name, c] of Object.entries(routes)) {
    const mid = { lat: (c.dep_lat + c.arr_lat) / 2, lon: (c.dep_lon + c.arr_lon) / 2 };
    r = await render(trip({ status: "EnRoute", dep: { scheduled: iso(-65), actual: iso(-60) }, arr: { scheduled: iso(5) },
      location: { ...pos(0), lat: mid.lat + 0.2, lon: mid.lon + 0.2, track_deg: 123 } }, c));
    const m = r.maps[1];
    ok(m && m.dist < 0.5 && angDiff(m.rot, m.tan) < 2.5, name + "-bound snapped plane points along the line (rot " + (m && m.rot) + ", line " + (m && m.tan && m.tan.toFixed(1)) + ")");
  }
  // Far off route (not snapped): keeps the reported heading (screen-converted).
  r = await render(trip({ status: "EnRoute", dep: { scheduled: iso(-65), actual: iso(-60) }, arr: { scheduled: iso(5) },
    location: { ...pos(180), lat: 45, lon: 8 } }, routes.east));
  const f = r.maps[1];
  ok(f && f.dist > 5 && angDiff(f.rot, 180) < 2, "far-off plane keeps its reported heading (rot " + (f && f.rot) + ", dist " + (f && f.dist.toFixed(1)) + ")");
  ok(r.errs.length === 0, "no JS errors");
  await b.close(); process.exit(fail ? 1 : 0);
})();
