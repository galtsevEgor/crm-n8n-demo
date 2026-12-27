window.deliveryScene = (() => {
  const state = { step: 0, from: 0, hasLead: false, failed: false };
  let started = 0;
  const PI = Math.PI,
    TAU = PI * 2,
    clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
  const mix = (x, y, p) => x + (y - x) * p;
  const wave = (u) => Math.sin(PI * clamp(u));
  const ease = (t) => 1 - (1 - clamp(t)) ** 3;
  const noise = (i) => {
    const n = Math.sin(i * 223.173 + 17) * 3456.212;
    return n - Math.floor(n);
  };
  // Geometry for polygons, paths, circular lights and shaded surfaces.
  function poly(points, close = true) {
    const path = new Path2D();
    points.forEach(([x, y], i) => (i ? path.lineTo(x, y) : path.moveTo(x, y)));
    if (close) path.closePath();
    return path;
  }
  function face(c, points, color, edge, weight = 1) {
    const path = poly(points);
    c.fillStyle = color;
    c.fill(path);
    if (edge) {
      c.strokeStyle = edge;
      c.lineWidth = weight;
      c.stroke(path);
    }
    return path;
  }
  function stroke(c, points, color, weight = 1) {
    c.strokeStyle = color;
    c.lineWidth = weight;
    c.stroke(poly(points, false));
  }
  function glow(c, x, y, r, color) {
    const g = c.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, color);
    g.addColorStop(1, color.slice(0, 7) + "00");
    c.fillStyle = g;
    c.fillRect(x - r, y - r, r * 2, r * 2);
  }
  function circle(c, x, y, r, color) {
    c.beginPath();
    c.arc(x, y, r, 0, TAU);
    c.fillStyle = color;
    c.fill();
  }
  function tint(c, x, y, u, v, ...colors) {
    const g = c.createLinearGradient(x, y, u, v);
    colors.forEach((color, i) =>
      g.addColorStop(i / (colors.length - 1), color),
    );
    return g;
  }
  function label(c, text, x, y, size, color, align = "center") {
    c.font = "bold " + size + 'px "Golos Text", "Segoe UI", sans-serif';
    c.textAlign = align;
    c.fillStyle = color;
    c.fillText(text, x, y);
  }
  const paint = ({ c, t, x, y, f }) => {
    const lit = "#acffd7",
      dark = "#183d3d",
      red = "#ff9065";
    const px = (j) => 95 + 190 * j + x * 5,
      py = (j) => 116 + Math.sin((j * PI) / 2) * 18 + y * 6 + j * 2;
    for (let k = -4; k <= 14; k++) {
      stroke(
        c,
        [
          [k * 79 - 280, 0],
          [k * 79 + 150, 240],
        ],
        "#8be8d515",
      );
      stroke(
        c,
        [
          [k * 79 + 150, 0],
          [k * 79 - 280, 240],
        ],
        "#8be8d515",
      );
    }
    const slot = (j, z, r) => {
      const a = px(j),
        b = py(j) + z;
      return [
        [a - r, b],
        [a, b - r * 0.53],
        [a + r, b],
        [a, b + r * 0.53],
      ];
    };
    for (let j = 0; j < 3; j++) {
      const a = px(j),
        b = py(j),
        d = px(j + 1),
        e = py(j + 1),
        active = j < state.step;
      const path = [
        [a, b],
        [a + 65, b + 30],
        [d - 65, e + 30],
        [d, e],
      ];
      stroke(c, path, "#052222", 16);
      stroke(c, path, active ? "#338572" : "#245355", 8);
      stroke(c, path, active ? "#9ffbc6" : "#65968d", 1.5);
      if (state.failed && j === state.step) {
        const u = a + 95,
          v = (e + b) / 2 + 30;
        glow(c, u, v, 36, "#ff531177");
        for (const s of [-1, 1])
          stroke(
            c,
            [
              [u - 8, v + s * 9],
              [u + 8, v - s * 9],
            ],
            red,
            4,
          );
      } else if (active) {
        const p = (t * 1.25 - j * 0.26 + 2) % 1,
          u = a + 65 + 60 * p,
          v = mix(b, e, p) + 30;
        glow(c, u, v, 30, "#6df4cbb3");
        circle(c, u, v, 5, "#edfff0");
      }
    }
    for (let j = 0; j < 4; j++) {
      const a = px(j),
        b = py(j),
        on = state.hasLead && j <= state.step,
        blocked = state.failed && j === state.step + 1;
      const ink = on ? lit : blocked ? red : "#568682",
        pulse = 0.53 + 0.47 * Math.sin(2.1 * t + j);
      const z = -13 - 7 * pulse - (on ? 7 : 0);
      glow(c, a, b, 96, on ? "#50e5b84e" : blocked ? "#ff614232" : "#17343766");
      for (const dz of [22, 10, z]) {
        const p = slot(j, dz, 76),
          q = slot(j, dz + 10, 76);
        face(c, [p[0], p[3], q[3], q[0]], "#24665f", ink, 0.65);
        face(c, [p[3], p[2], q[2], q[3]], "#062527", ink, 0.65);
        face(
          c,
          p,
          dz === z
            ? tint(
                c,
                a - 56,
                b - 36,
                a + 55,
                b + 25,
                on ? "#d9ffbc" : ink,
                ink,
                on ? "#47d9b2" : ink,
              )
            : dark,
          ink,
          1,
        );
      }
      const v = b + z;
      c.save();
      c.translate(a, v);
      c.transform(1, 0.4, -0.74, 0.47, 0, -2);
      if (j === 0) {
        stroke(
          c,
          [
            [-23, -17],
            [23, -17],
            [23, 17],
            [-23, 17],
            [-23, -17],
            [0, 5],
            [23, -17],
          ],
          "#0a3935",
          4,
        );
      } else if (j === 1) {
        for (const s of [-1, 1]) {
          stroke(
            c,
            [
              [-21, 0],
              [0, 0],
              [10, s * 15],
              [22, s * 15],
            ],
            "#0a3935",
            4,
          );
          circle(c, 22, s * 15, 6, "#0a3935");
        }
        circle(c, -21, 0, 6, "#0a3935");
      } else if (j === 2) {
        for (let k = 0; k < 3; k++) {
          c.fillStyle = dark;
          c.fillRect(-23 + k * 17, 16, 11, -15 - 7 * k);
        }
      } else
        face(
          c,
          [
            [-30, -5],
            [29, -23],
            [15, 22],
            [1, 7],
            [16, -9],
            [-8, 4],
          ],
          dark,
        );
      c.restore();
    }
    if (!state.hasLead) return;
    const pos = mix(state.from, state.step, ease(f));
    let from = Math.floor(pos),
      to = Math.min(from + 1, 3),
      p = pos - from;
    const a = px(pos),
      b = mix(py(from), py(to), p) - 76 - 16 * wave(p) + Math.sin(t * 3) * 3;
    glow(c, a, b, 45, "#dcff88a8");
    face(
      c,
      [
        [a - 17, b],
        [a, b - 10],
        [a + 17, b],
        [a, b + 10],
      ],
      "#fffeda",
    );
    face(
      c,
      [
        [a - 17, b],
        [a, b + 10],
        [a, b + 27],
        [a - 17, b + 17],
      ],
      "#c0ff84",
    );
    face(
      c,
      [
        [a, b + 10],
        [a + 17, b],
        [a + 17, b + 17],
        [a, b + 27],
      ],
      "#58c997",
    );
  };
  const canvas = document.getElementById("route-canvas"),
    ctx = canvas.getContext("2d");
  const motion = document.getElementById("motion"),
    media = matchMedia("(prefers-reduced-motion: reduce)");
  let running = !media.matches,
    visible = true,
    frame = 0,
    elapsed = 0,
    last = 0,
    x = 0,
    y = 0,
    hot = [];
  function render(now) {
    frame = 0;
    if (!visible || document.hidden) {
      last = 0;
      return;
    }
    if (running && last) elapsed += Math.min(70, now - last) / 1000;
    last = now;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.save();
    ctx.scale(2, 2);
    ctx.lineCap = ctx.lineJoin = "round";
    hot = [];
    paint({
      c: ctx,
      t: elapsed,
      f: running ? clamp((elapsed - started) / 0.9) : 1,
      w: canvas.width / 2,
      x,
      y,
      hot,
    });
    ctx.restore();
    if (running) redraw();
  }
  function redraw() {
    if (!frame) frame = requestAnimationFrame(render);
  }
  function toggle(value) {
    running = value;
    last = 0;
    motion.textContent = running ? "Ⅱ  Пауза" : "▷  Включить движение";
    redraw();
  }
  canvas.addEventListener("pointermove", (e) => {
    if (!running || e.pointerType !== "mouse") return;
    const r = canvas.getBoundingClientRect();
    x = ((e.clientX - r.left) * 2) / r.width - 1;
    y = ((e.clientY - r.top) * 2) / r.height - 1;
  });
  canvas.onpointerleave = () => {
    x = y = 0;
  };
  media.onchange = () => toggle(!media.matches);
  motion.onclick = () => toggle(!running);
  document.addEventListener("visibilitychange", redraw);
  new IntersectionObserver(([e]) => {
    visible = e.isIntersecting;
    redraw();
  }).observe(canvas);
  toggle(running);

  const track = document.getElementById("track");
  const caption = document.getElementById("route-info");
  let previousIds = "",
    previousResult = "",
    latest,
    previousId;
  function update(data) {
    latest = data;
    const rows = data.submissions;
    const ids = JSON.stringify(rows.map((row) => row.id));
    if (ids !== previousIds) {
      const pinned = track.value;
      track.replaceChildren(new Option("Последняя заявка", ""));
      for (const row of rows.slice().reverse())
        track.add(new Option("Заявка №" + row.id, row.id));
      track.value = rows.some((r) => String(r.id) === pinned) ? pinned : "";
      track.disabled = rows.length < 2;
      previousIds = ids;
    }
    const row = track.value
      ? rows.find((r) => String(r.id) === track.value)
      : rows.at(-1);
    const record =
      row && auditDelivery(data).records.find((r) => r.id === row.id);
    const key = JSON.stringify([
      row?.id,
      row?.status,
      row?.alertStatus,
      row?.attempts,
      row?.alertAttempts,
      record?.status,
      record?.deals,
    ]);
    if (key === previousResult) return;
    previousResult = key;
    const delivered = record?.status === "delivered";
    const inconsistent = ["duplicate", "mismatch"].includes(record?.status);
    const step = delivered
      ? 3
      : record?.deals
        ? 2
        : row?.attempts || row?.status === "processing"
          ? 1
          : 0;
    state.hasLead = !!row;
    state.from = previousId === row?.id ? state.step : 0;
    previousId = row?.id;
    state.step = step;
    state.failed =
      inconsistent ||
      (step === 2 && row.alertStatus === "queued") ||
      (step === 1 && row.status === "queued");
    const status = inconsistent
      ? "Проверьте расхождение в сверке"
      : delivered
        ? "Доставлено в Telegram"
        : step === 2
          ? "Сделка в CRM · " +
            (row.alertStatus === "processing"
              ? "отправляем уведомление"
              : "ждём уведомления")
          : row?.status === "processing"
            ? "Обработка в n8n"
            : "В очереди";
    caption.textContent = row
      ? "№" +
        row.id +
        " · " +
        status +
        " · Попытки CRM / TG — " +
        (row.attempts || 0) +
        " / " +
        (row.alertAttempts || 0)
      : "Отправьте заявку, чтобы проследить её путь";
    started = elapsed;
    redraw();
  }
  track.onchange = () => update(latest);
  return update;
})();
