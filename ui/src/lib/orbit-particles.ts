// Yoyo Glass V3, supplied by the owner. Keep the original latitude mesh,
// projection, colour ramp and form interpolation in one per-canvas renderer.
interface ParticleRow {
  p: number;
  a: number;
  lat: number;
  radius: number;
  line: { u: number; b: number; x: number; z: number; noise: number; brightness: number }[];
}

export function mountOrbit(
  canvas: HTMLCanvasElement,
  small: boolean,
  changeForm: (index: number) => void,
  changePaused: (frozen: boolean) => void,
) {
  const ctx = canvas.getContext("2d", { alpha: true });
  if (!ctx) return;
  const media = matchMedia("(prefers-reduced-motion: reduce)");
  let reduced = media.matches;
  const controller = new AbortController();
  const options = { signal: controller.signal };
  const paint = ctx;
  const { sin, cos, PI, abs, pow, min, max } = Math,
    TAU = PI * 2;
  let time = 0,
    last = 0,
    active = true,
    frozen = reduced,
    id = 0,
    mode = 0;
  let width = 0,
    height = 0,
    unit = 0,
    dpr = 1,
    cols: number,
    rows: number;
  let px = 0,
    py = 0,
    mx = 0,
    my = 0,
    spin = 0,
    turn = 0,
    drag: { base: number; x: number; y: number } | null = null;
  let weights = [1, 0, 0],
    nodes: ParticleRow[] = [],
    stars: number[][] = [];
  let seed = 2432;
  function rand() {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  }
  const ramp = [
    [67, 154, 255],
    [96, 198, 255],
    [98, 142, 255],
    [118, 106, 255],
    [159, 118, 255],
    [197, 157, 255],
    [245, 196, 255],
  ];
  const spectrum: string[] = [];
  for (let i = 0; i < 72; i++) {
    let t = (i / 72) * (ramp.length - 1),
      k = Math.floor(t);
    let rgb = ramp[k].map((c, j) => Math.round(c + (ramp[k + 1][j] - c) * (t - k)));
    spectrum.push("rgb(" + rgb.join(",") + ")");
  }
  function size() {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    dpr = min(2, devicePixelRatio || 1);
    width = canvas.width = Math.round(rect.width * dpr);
    height = canvas.height = Math.round(rect.height * dpr);
    unit = height * 0.337;
    rows = small ? 32 : rect.width > 580 ? 108 : 78;
    cols = small ? 60 : rect.width > 580 ? 254 : 176;
    nodes = [];
    stars = [];
    seed = 3047;
    for (let i = 0; i < rows; i++) {
      const p = (i + 0.5) / rows,
        a = (p - 0.5) * PI,
        lat = sin(a),
        radius = cos(a);
      const count = Math.round(cols * (0.45 + 0.55 * radius));
      const line = [];
      for (let j = 0; j < count; j++) {
        const u = j / count,
          b = u * TAU;
        line.push({ u, b, x: cos(b) * radius, z: sin(b) * radius, noise: rand(), brightness: rand() });
      }
      nodes.push({ p, a, lat, radius, line });
    }
    for (let i = 0; i < (small ? 110 : 1400); i++)
      stars.push([rand() * TAU, 0.77 + pow(rand(), 1.55) * 0.95, rand(), rand(), rand() * 8]);
    draw();
  }
  function draw() {
    const t = time,
      w = weights,
      lean = -0.32 + py * 0.55 + 0.11 * sin(0.34 * t),
      c = cos(lean),
      s = sin(lean);
    const centerX = width * 0.5 + px * unit * 0.09,
      centerY = height * 0.475 + py * unit * 0.07;
    const yaw = turn + px * 0.67 + 0.12 * t,
      cy = cos(yaw),
      sy = sin(yaw);
    paint.clearRect(0, 0, width, height);
    paint.globalCompositeOperation = "lighter";
    const factor = small ? max(0.56, unit / 204) : unit / 204;
    const veil = paint.createRadialGradient(centerX, centerY, 0, centerX, centerY, unit * 1.25);
    veil.addColorStop(0, "#28227c33");
    veil.addColorStop(0.66, "#513bd425");
    veil.addColorStop(0.82, "#644af61c");
    veil.addColorStop(1, "#453aaa00");
    paint.globalAlpha = 1;
    paint.fillStyle = veil;
    paint.fillRect(0, 0, width, height);
    for (let [a, r, n, b, h] of stars) {
      a += 0.016 * t * (1 + n) + spin * 0.2;
      const x = cos(a) * r * 1.18,
        y = sin(a) * r * 0.95 + 0.05 * cos(t * 0.27 + h);
      let sz = (0.32 + n * n * 1.22) * factor;
      paint.fillStyle = spectrum[x > 0 ? 54 : 17];
      paint.globalAlpha = (0.12 + 0.56 * b) * (0.64 + 0.36 * sin(h + t)) * (1.7 - r);
      paint.fillRect(centerX + unit * x, centerY + unit * y, sz, sz);
    }
    for (const row of nodes) {
      const { a, lat, radius, line } = row;
      const twist = 0.66 * sin(lat * 3.4 + t * 0.62) + 0.46 * lat;
      const sn = sin(twist),
        cn = cos(twist);
      for (const node of line) {
        let { u, b, noise, brightness } = node;
        const qx = node.x * cn + node.z * sn,
          qz = node.z * cn - node.x * sn;
        const shape =
          1 +
          0.102 * sin(4.1 * qx + 2.7 * lat - 2.8 * qz + t * 0.78) +
          0.081 * sin(4.35 * lat + 2.7 * qz + 1.2 * qx - t * 0.42) +
          0.042 * cos(5.6 * qz - 3.1 * lat + t * 0.55);
        let x = qx * shape,
          y = lat * shape,
          z = qz * shape;
        let X = x * cy + z * sy,
          Z = z * cy - x * sy,
          Y = y * c - Z * s;
        Z = y * s + Z * c;
        const wave = 0.07 * sin(X * 3.8 + t * 0.53);
        X += 0.054 * cos(Y * 4 + t * 0.47);
        Y += wave;
        const band = 0.23 * sin(3.2 * X + 0.71 * t) + 0.35 * X - 0.18 * cos(5 * Z + t * 0.45);
        const dif = Y - band;
        let light =
          0.9 * pow(max(0, 1 - abs(dif) * 2.15), 2) +
          0.44 * pow(0.5 + 0.5 * sin(6 * Y + 4 * X + t * 0.84), 4);
        if (w[1] + w[2] > 0.00001) {
          X *= w[0];
          Y *= w[0];
          Z *= w[0];
          light *= w[0];
          if (w[1] > 0.00001) {
            let u1 = (u - 0.5) * 2.9,
              waveT = 3 * u1 + 2.2 * lat + 1.32 * t + px * 1.5;
            X += w[1] * (u1 + 0.1 * lat);
            Y += w[1] * (0.54 * sin(waveT) + 0.41 * lat + 0.12 * sin(4 * lat - t) + py * 0.25);
            Z += w[1] * cos(waveT) * radius;
            light += w[1] * (0.35 + 0.65 * pow(cos(waveT), 4));
          }
          if (w[2] > 0.00001) {
            let v = a * 2 + 3 * b + t * 0.78 + px,
              tube = 0.25 + 0.08 * cos(b * 4 + t);
            let cx = 1.08 * sin(b),
              yy = 0.61 * sin(2 * b),
              zz = 0.5 * cos(b);
            X += w[2] * (cx + tube * cos(v) * sin(2 * b));
            Y += w[2] * (yy + tube * cos(v) * cos(b) + py * 0.27 * cos(b));
            Z += w[2] * (zz + tube * sin(v));
            light += w[2] * (0.31 + 0.7 * pow(sin(v), 4));
          }
        }
        const screenX = X * 0.955 + Y * 0.296,
          screenY = Y * 0.955 - X * 0.296;
        const persp = 1 + Z * 0.085;
        const bright = (0.45 + 0.51 * (Z + 0.6) + light) * (0.65 + brightness * 0.48);
        let sz = (0.7 + noise * 0.54 + light * 0.62 + Z * 0.25) * factor;
        const i = min(
          71,
          max(0, Math.floor(33 + screenX * 24 - screenY * 7 + 8 * sin(Y * 4 + X + t * 0.54) + 5 * light)),
        );
        paint.fillStyle = spectrum[i];
        paint.globalAlpha = min(0.99, max(0.06, bright * 0.7));
        const xp = centerX + screenX * unit * persp,
          yp = centerY + screenY * unit * persp;
        paint.fillRect(xp, yp, sz, sz);
        if (noise > 0.991 && Z > -0.25) {
          paint.globalAlpha = 0.196;
          paint.fillRect(xp - sz, yp - sz, sz * 3, sz * 3);
          paint.globalAlpha = 0.96;
          paint.fillStyle = "#ede6ff";
          paint.fillRect(xp, yp, sz, sz);
        }
      }
    }
  }
  const near = () => weights.every((x, i) => Math.abs(x - (i === mode ? 1 : 0)) < 0.0001);
  function tick(now: number) {
    id = 0;
    if (!active || document.hidden) return;
    if (frozen || now - last >= 30) {
      const dt = min(0.08, (now - last) / 1000);
      last = now;
      if (!frozen) time += dt;
      const ease = reduced || frozen ? 1 : 1 - Math.exp(-5 * dt);
      px += (mx - px) * ease;
      py += (my - py) * ease;
      turn += (spin - turn) * ease;
      weights = weights.map((v, i) => v + ((i === mode ? 1 : 0) - v) * ease);
      if (near()) weights = weights.map((v, i) => +(i === mode));
      draw();
    }
    if (!frozen || !near() || abs(spin - turn) > 0.001 || abs(px - mx) + abs(py - my) > 0.001) wake();
  }

  function wake() {
    if (!id && active && !document.hidden) id = requestAnimationFrame(tick);
  }
  function stop() {
    cancelAnimationFrame(id);
    id = 0;
  }
  function choose(index: number) {
    mode = index;
    changeForm(index);
    wake();
  }
  function pause(value: boolean) {
    frozen = value;
    changePaused(value);
    wake();
  }
  if (!small) {
    canvas.addEventListener(
      "pointermove",
      (ev) => {
        if (reduced || frozen) return;
        const r = canvas.getBoundingClientRect();
        mx = (ev.clientX - r.x) / r.width - 0.5;
        my = (ev.clientY - r.y) / r.height - 0.5;
        if (drag !== null) spin = drag.base + (ev.clientX - drag.x) * 0.012;
      },
      options,
    );
    canvas.addEventListener(
      "pointerdown",
      (e) => {
        if (!e.isPrimary || e.button !== 0) return;
        drag = { base: spin, x: e.clientX, y: e.clientY };
        canvas.setPointerCapture(e.pointerId);
      },
      options,
    );
    canvas.addEventListener(
      "pointerup",
      (e) => {
        if (e.isPrimary && drag && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6)
          choose((mode + 1) % 3);
        drag = null;
      },
      options,
    );
    canvas.addEventListener(
      "pointercancel",
      () => {
        drag = null;
        mx = my = 0;
      },
      options,
    );
    canvas.addEventListener(
      "pointerleave",
      () => {
        mx = my = 0;
      },
      options,
    );
  }
  // Read the preference from change events, outside the drawing loop.
  media.addEventListener(
    "change",
    (event) => {
      reduced = event.matches;
      pause(reduced);
    },
    options,
  );
  document.addEventListener("visibilitychange", () => (document.hidden ? stop() : wake()), options);
  const resize = new ResizeObserver(size);
  const visibility = new IntersectionObserver(([e]) => {
    active = e.isIntersecting;
    if (active) wake();
    else stop();
  });
  resize.observe(canvas);
  visibility.observe(canvas);
  changePaused(frozen);
  return {
    choose,
    pause,
    destroy() {
      active = false;
      stop();
      resize.disconnect();
      visibility.disconnect();
      controller.abort();
    },
  };
}
