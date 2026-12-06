(function () {
  const gameId = location.pathname.split("/").filter(Boolean).pop();
  const api = (path = "") => `/api/games/${gameId}${path}`;

  const els = {
    title: document.getElementById("game-title"),
    venue: document.getElementById("game-venue"),
    bench: document.getElementById("bench"),
    guestBench: document.getElementById("guest-bench"),
    squadCount: document.getElementById("squad-count"),
    guestCount: document.getElementById("guest-count"),
    tokens: document.getElementById("tokens"),
    pitch: document.getElementById("pitch"),
    homeName: document.getElementById("home-name"),
    awayName: document.getElementById("away-name"),
    homeLabel: document.getElementById("home-label"),
    awayLabel: document.getElementById("away-label"),
    halves: { home: document.querySelector(".half.home"), away: document.querySelector(".half.away") },
    toast: document.getElementById("toast"),
    modal: document.getElementById("confirm-modal"),
  };

  // Formation slots for a team of n, measured from the team's own goal line (y=0) to halfway (y=1):
  // a keeper, then the outfield spread over rows of up to 3 (or 4 for big teams).
  function formation(n) {
    const slots = [[0.5, 0.14]];
    const outfield = Math.max(0, n - 1);
    const perRow = outfield > 9 ? 4 : outfield > 2 ? 3 : 2;
    const rows = Math.max(1, Math.ceil(outfield / perRow));
    let left = outfield;
    for (let r = 0; r < rows; r++) {
      const inRow = Math.ceil(left / (rows - r));
      left -= inRow;
      const y = rows === 1 ? 0.55 : 0.42 + (r * 0.44) / (rows - 1);
      for (let i = 0; i < inRow; i++) slots.push([(i + 1) / (inRow + 1), y]);
    }
    return slots;
  }

  let game = null;
  let dragging = false;
  let pending = 0;

  // ------------------------------------------------------------ helpers
  function initials(name) {
    const parts = name.trim().split(/\s+/);
    if (parts.length > 1) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
    return name.slice(0, 2).toUpperCase();
  }

  function toast(msg, isError) {
    els.toast.textContent = msg;
    els.toast.className = "toast show" + (isError ? " error" : "");
    clearTimeout(toast.t);
    toast.t = setTimeout(() => (els.toast.className = "toast"), 2600);
  }

  async function request(method, path, body) {
    pending++;
    try {
      const res = await fetch(api(path), {
        method,
        headers: body ? { "Content-Type": "application/json" } : {},
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(typeof data.detail === "string" ? data.detail : "Something went wrong");
      game = data;
      render();
      return data;
    } catch (err) {
      toast(err.message, true);
      await refresh();
      throw err;
    } finally {
      pending--;
    }
  }

  async function refresh() {
    const res = await fetch(api());
    if (res.status === 404) {
      document.body.innerHTML = '<div class="notfound"><div><h1 class="brand">Game not found</h1><p class="hint">Check the link, or <a href="/">start a new game</a>.</p></div></div>';
      return;
    }
    const data = await res.json();
    if (JSON.stringify(data) !== JSON.stringify(game)) {
      game = data;
      render();
    }
  }

  const teamOf = (team) => game.players.filter((p) => p.team === team);

  // ------------------------------------------------------------ rendering
  function render() {
    if (!game) return;
    document.title = `${game.title} · Matchday`;
    els.title.textContent = game.title;
    if (document.activeElement !== els.venue) els.venue.value = game.venue || "";

    if (document.activeElement !== els.homeName) els.homeName.value = game.home_name;
    if (document.activeElement !== els.awayName) els.awayName.value = game.away_name;
    els.homeLabel.textContent = game.home_name;
    els.awayLabel.textContent = game.away_name;

    applyColors();
    renderLock();

    // Benches: regulars and guests (one-offs for this game) each have their own list.
    const regulars = game.players.filter((p) => !p.guest);
    const guests = game.players.filter((p) => p.guest);
    const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
    const unpicked = (list) => list.filter((p) => !p.team).length;
    els.squadCount.textContent = `${plural(regulars.length, "player")} · ${unpicked(regulars)} unpicked`;
    els.guestCount.textContent = guests.length
      ? `${plural(guests.length, "guest")} · ${unpicked(guests)} unpicked`
      : "One-offs for this game";
    renderBench(els.bench, regulars,
      regulars.length ? "Everyone's been picked 👏" : "No regulars yet. Add them above.");
    renderBench(els.guestBench, guests,
      guests.length ? "All guests picked 👏" : "Anyone just playing this week goes here.");

    // Pitch tokens
    els.tokens.innerHTML = "";
    for (const p of game.players.filter((p) => p.team)) {
      const t = document.createElement("div");
      t.className = `token ${p.team}${p.guest ? " guest" : ""}`;
      t.dataset.id = p.id;
      const top = (p.team === "home" ? 0 : 50) + (p.y ?? 0.5) * 50;
      t.style.left = `${(p.x ?? 0.5) * 100}%`;
      t.style.top = `${top}%`;
      t.innerHTML = `<span class="disc"></span><span class="label"></span>`;
      t.querySelector(".disc").textContent = initials(p.name);
      t.querySelector(".label").textContent = p.name;
      if (p.guest) t.insertAdjacentHTML("beforeend", '<span class="guest-tag" aria-hidden="true">G</span>');
      t.title = `${p.name}${p.guest ? " (guest)" : ""} · double-click to bench`;
      t.addEventListener("pointerdown", (e) => startDrag(e, p, t));
      t.addEventListener("dblclick", () => { if (!isLocked()) movePlayer(p, null); });
      els.tokens.appendChild(t);
    }
  }

  function renderBench(bench, players, emptyText) {
    const benched = players.filter((p) => !p.team);
    bench.innerHTML = "";
    if (!benched.length) {
      const empty = document.createElement("div");
      empty.className = "bench-empty";
      empty.textContent = emptyText;
      bench.appendChild(empty);
    }
    for (const p of benched) {
      const chip = document.createElement("div");
      chip.className = "chip" + (p.guest ? " guest" : "");
      chip.dataset.id = p.id;
      chip.innerHTML = `<span class="avatar"></span><span class="name"></span>
        ${p.guest ? '<span class="guest-pill">Guest</span>' : ""}
        <button class="remove" type="button" aria-label="Remove player" title="Remove player">✕</button>`;
      chip.querySelector(".avatar").textContent = initials(p.name);
      chip.querySelector(".name").textContent = p.name;
      chip.querySelector(".remove").addEventListener("click", () => removePlayer(p));
      chip.addEventListener("pointerdown", (e) => startDrag(e, p, chip));
      bench.appendChild(chip);
    }
  }

  // ------------------------------------------------------------ lock it in
  // Only guards against accidental edits while people look at the teams; anyone can unlock.
  const lockBtn = document.getElementById("lock");
  const isLocked = () => !!(game && game.locked);
  function lockedNudge() { toast("Teams are locked in. Press Unlock to make changes.", true); }

  function renderLock() {
    const locked = isLocked();
    document.body.classList.toggle("is-locked", locked);
    lockBtn.setAttribute("aria-pressed", locked);
    lockBtn.querySelector("span").textContent = locked ? "Unlock" : "Lock it in";
    lockBtn.title = locked ? "Allow changes again" : "Stop accidental changes while people look at the teams";
    lockBtn.disabled = !locked && !game.players.some((p) => p.team);
    for (const id of ["home-name", "away-name", "game-venue"]) document.getElementById(id).readOnly = locked;
    for (const id of ["player-name", "guest-name", "auto-pick", "reset"]) document.getElementById(id).disabled = locked;
    for (const btn of document.querySelectorAll(".add-form button")) btn.disabled = locked;
    if (locked) closePop();
  }

  lockBtn.addEventListener("click", () => {
    const locking = !isLocked();
    game.locked = locking;  // optimistic
    renderLock();
    request("PATCH", "", { locked: locking })
      .then(() => toast(locking ? "Teams locked in 🔒" : "Unlocked. Changes allowed again."))
      .catch(() => {});
  });

  // ------------------------------------------------------------ team colours
  const DEFAULT_COLORS = { home: "#ff8a3d", away: "#4fd1ff" };
  const PRESETS = ["#ff8a3d", "#4fd1ff", "#e63946", "#ffd60a", "#2ecc71",
                   "#9d4edd", "#ff5fa2", "#1d3fbb", "#f4f4f4", "#222222"];

  const hexToRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const mixWhite = (hex, amount) => "#" + hexToRgb(hex)
    .map((c) => Math.round(c + (255 - c) * amount).toString(16).padStart(2, "0")).join("");
  function inkFor(hex) {
    const [r, g, b] = hexToRgb(hex).map((c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.3 ? "#111814" : "#ffffff";
  }
  const colorOf = (team) => (game && game[team + "_color"]) || DEFAULT_COLORS[team];

  function applyColors() {
    const root = document.documentElement.style;
    for (const team of ["home", "away"]) {
      const c = colorOf(team);
      root.setProperty(`--${team}`, c);
      root.setProperty(`--${team}-light`, mixWhite(c, 0.35));
      root.setProperty(`--${team}-ink`, inkFor(c));
    }
  }

  const pop = document.getElementById("color-pop");
  const grid = document.getElementById("color-grid");
  const custom = document.getElementById("color-custom");
  let popTeam = null;

  function setColor(team, color) {
    game[team + "_color"] = color || null;  // optimistic
    applyColors();
    markSelected();
    request("PATCH", "", { [team + "_color"]: color || "" }).catch(() => {});
  }

  function markSelected() {
    if (!popTeam) return;
    const c = colorOf(popTeam);
    for (const b of grid.children) b.classList.toggle("selected", b.dataset.color === c);
    custom.value = c;
  }

  function openPop(btn) {
    popTeam = btn.dataset.team;
    const r = btn.getBoundingClientRect();
    pop.hidden = false;
    pop.style.left = `${Math.min(r.left + window.scrollX, window.scrollX + document.documentElement.clientWidth - pop.offsetWidth - 12)}px`;
    pop.style.top = `${r.bottom + window.scrollY + 10}px`;
    document.querySelectorAll(".team-bar .swatch").forEach((s) => s.setAttribute("aria-expanded", s === btn));
    markSelected();
  }
  function closePop() {
    pop.hidden = true;
    popTeam = null;
    document.querySelectorAll(".team-bar .swatch").forEach((s) => s.setAttribute("aria-expanded", "false"));
  }

  for (const c of PRESETS) {
    const b = document.createElement("button");
    b.type = "button";
    b.dataset.color = c;
    b.style.background = c;
    b.setAttribute("aria-label", c);
    b.addEventListener("click", () => setColor(popTeam, c));
    grid.appendChild(b);
  }
  custom.addEventListener("change", () => setColor(popTeam, custom.value.toLowerCase()));
  document.getElementById("color-reset").addEventListener("click", () => setColor(popTeam, null));
  document.querySelectorAll(".team-bar .swatch").forEach((btn) =>
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (isLocked()) return lockedNudge();
      if (!pop.hidden && popTeam === btn.dataset.team) closePop(); else openPop(btn);
    }));
  document.addEventListener("click", (e) => { if (!pop.hidden && !pop.contains(e.target)) closePop(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !pop.hidden) closePop(); });

  // ------------------------------------------------------------ actions
  function movePlayer(p, team, x, y) {
    return request("PATCH", `/players/${p.id}`, { team, x, y }).catch(() => {});
  }

  function removePlayer(p) {
    request("DELETE", `/players/${p.id}`).then(() => toast(`${p.name} removed`)).catch(() => {});
  }

  function freeSlot(team, size) {
    const taken = teamOf(team);
    const slots = formation(Math.max(5, size || taken.length + 1));
    for (const [sx, sy] of slots) {
      const y = team === "home" ? sy : 1 - sy;
      const clash = taken.some((p) => Math.hypot((p.x ?? .5) - sx, (p.y ?? .5) - y) < 0.12);
      if (!clash) return [sx, y];
    }
    return [0.2 + Math.random() * 0.6, 0.2 + Math.random() * 0.6];
  }

  async function autoPick() {
    const benched = game.players.filter((p) => !p.team).sort(() => Math.random() - 0.5);
    if (!benched.length) return toast("Nobody left on the bench");
    // Final team sizes once everyone's placed, so each side gets one consistent formation.
    const finalSize = { home: teamOf("home").length, away: teamOf("away").length };
    for (let i = 0; i < benched.length; i++) finalSize[finalSize.home <= finalSize.away ? "home" : "away"]++;
    let placed = 0;
    for (const p of benched) {
      // Always top up the smaller side, so an odd number ends up as e.g. 6 v 5.
      const team = teamOf("home").length <= teamOf("away").length ? "home" : "away";
      const [x, y] = freeSlot(team, finalSize[team]);
      await movePlayer(p, team, x, y);
      placed++;
    }
    toast(`Picked ${placed} player${placed === 1 ? "" : "s"}`);
  }

  // ------------------------------------------------------------ drag & drop (pointer events: mouse + touch)
  function zoneAt(cx, cy) {
    const inside = (el) => {
      const r = el.getBoundingClientRect();
      return cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom ? r : null;
    };
    const pr = inside(els.pitch);
    if (pr) {
      const team = cy < pr.top + pr.height / 2 ? "home" : "away";
      const half = els.halves[team].getBoundingClientRect();
      const clamp = (v) => Math.min(0.94, Math.max(0.06, v));
      return { zone: team, x: clamp((cx - half.left) / half.width), y: clamp((cy - half.top) / half.height) };
    }
    if (inside(document.getElementById("roster"))) return { zone: "bench" };
    return null;
  }

  function startDrag(e, player, sourceEl) {
    if (e.button !== 0 || e.target.closest(".remove")) return;
    if (isLocked()) return lockedNudge();
    const startX = e.clientX, startY = e.clientY;
    let ghost = null;
    let lastZone = null;

    // Dropping anywhere on the roster sends the player back to their own list.
    const homeBench = player.guest ? els.guestBench : els.bench;
    const clearHighlights = () => {
      els.bench.classList.remove("drop-target");
      els.guestBench.classList.remove("drop-target");
      for (const h of Object.values(els.halves)) h.classList.remove("drop-target");
    };

    const onMove = (ev) => {
      if (!ghost) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return;
        dragging = true;
        ghost = document.createElement("div");
        ghost.className = "drag-ghost" + (player.team ? " " + player.team : "") + (player.guest ? " guest" : "");
        ghost.innerHTML = `<span class="disc"></span><span class="label"></span>`;
        ghost.querySelector(".disc").textContent = initials(player.name);
        ghost.querySelector(".label").textContent = player.name;
        document.body.appendChild(ghost);
        sourceEl.classList.add("dragging-source");
      }
      ev.preventDefault();
      ghost.style.left = ev.clientX + "px";
      ghost.style.top = ev.clientY + "px";
      const hit = zoneAt(ev.clientX, ev.clientY);
      const zone = hit && hit.zone;
      if (zone !== lastZone) {
        clearHighlights();
        if (zone === "bench") homeBench.classList.add("drop-target");
        else if (zone) els.halves[zone].classList.add("drop-target");
        ghost.className = "drag-ghost" + (zone && zone !== "bench" ? " " + zone : "") + (player.guest ? " guest" : "");
        lastZone = zone;
      }
    };

    const onUp = (ev) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      if (!ghost) return;
      ghost.remove();
      sourceEl.classList.remove("dragging-source");
      clearHighlights();
      dragging = false;
      const hit = ev.type === "pointerup" ? zoneAt(ev.clientX, ev.clientY) : null;
      if (!hit) return;
      if (hit.zone === "bench") {
        if (player.team) movePlayer(player, null);
        return;
      }
      // Optimistic update so the token lands instantly.
      Object.assign(player, { team: hit.zone, x: hit.x, y: hit.y });
      render();
      movePlayer(player, hit.zone, hit.x, hit.y);
    };

    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }

  // ------------------------------------------------------------ wiring
  for (const [formId, inputId, guest] of [["add-form", "player-name", false], ["guest-form", "guest-name", true]]) {
    document.getElementById(formId).addEventListener("submit", (e) => {
      e.preventDefault();
      const input = document.getElementById(inputId);
      const name = input.value.trim();
      if (!name) return;
      input.value = "";
      request("POST", "/players", { name, guest }).catch(() => {});
      input.focus();
    });
  }

  for (const [input, field] of [[els.homeName, "home_name"], [els.awayName, "away_name"]]) {
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") input.blur(); });
    input.addEventListener("change", () => {
      const value = input.value.trim();
      if (!value) { input.value = game[field]; return; }
      request("PATCH", "", { [field]: value }).catch(() => {});
    });
  }

  els.venue.addEventListener("keydown", (e) => {
    if (e.key === "Enter") els.venue.blur();
    if (e.key === "Escape") { els.venue.value = game.venue || ""; els.venue.blur(); }
  });
  els.venue.addEventListener("change", () => {
    const value = els.venue.value.trim();
    if (value === (game.venue || "")) return;
    request("PATCH", "", { venue: value }).then(() => toast(value ? "Location updated" : "Location cleared")).catch(() => {});
  });

  document.getElementById("auto-pick").addEventListener("click", autoPick);

  // Reset: custom confirmation dialog, then every player goes back to their list.
  const openModal = () => { els.modal.hidden = false; document.getElementById("confirm-cancel").focus(); };
  const closeModal = () => { els.modal.hidden = true; };
  document.getElementById("reset").addEventListener("click", () => {
    if (!game.players.some((p) => p.team)) return toast("The pitch is already empty");
    openModal();
  });
  document.getElementById("confirm-cancel").addEventListener("click", closeModal);
  els.modal.addEventListener("click", (e) => { if (e.target === els.modal) closeModal(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !els.modal.hidden) closeModal(); });
  document.getElementById("confirm-ok").addEventListener("click", () => {
    closeModal();
    request("POST", "/reset").then(() => toast("Teams reset. Everyone's back on the bench.")).catch(() => {});
  });

  // ------------------------------------------------------------ copy teams as an image
  // Draws the pitch straight onto a canvas (no screenshot library), then copies the PNG.
  async function renderTeamsImage() {
    await document.fonts.ready;
    const S = 1.5;                       // output scale for crisp text on phones
    const W = 860, PAD = 48;
    const pw = W - PAD * 2, ph = Math.round(pw * 100 / 68);
    const headerH = 130, barH = 64, footH = 56;
    const H = PAD + headerH + barH + ph + barH + footH + PAD / 2;
    const canvas = document.createElement("canvas");
    canvas.width = W * S; canvas.height = H * S;
    const ctx = canvas.getContext("2d");
    ctx.scale(S, S);
    const DISPLAY = '"Barlow Condensed", "Arial Narrow", sans-serif';
    const BODY = 'Inter, system-ui, sans-serif';

    const roundRect = (x, y, w, h, r) => { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); };
    const fit = (text, max) => { let t = text; while (t.length > 1 && ctx.measureText(t).width > max) t = t.slice(0, -2) + "…"; return t; };

    // Background
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, "#0d1f16"); bg.addColorStop(1, "#07130d");
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

    // Header
    let y = PAD;
    ctx.fillStyle = "#eef7f0"; ctx.textBaseline = "top";
    ctx.font = `800 54px ${DISPLAY}`;
    ctx.fillText(fit(game.title.toUpperCase(), W - PAD * 2), PAD, y);
    ctx.fillStyle = "#8fa99a"; ctx.font = `500 24px ${BODY}`;
    const sub = [game.venue, new Date().toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })]
      .filter(Boolean).join("  ·  ");
    ctx.fillText(fit(sub, W - PAD * 2), PAD, y + 66);
    y += headerH;

    const teamBar = (team, top) => {
      const c = colorOf(team);
      ctx.fillStyle = c; ctx.beginPath(); ctx.arc(PAD + 13, top + barH / 2, 13, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = "rgba(255,255,255,0.85)"; ctx.lineWidth = 3; ctx.stroke();
      ctx.textBaseline = "middle"; ctx.fillStyle = "#eef7f0"; ctx.font = `800 36px ${DISPLAY}`;
      const name = game[team + "_name"].toUpperCase();
      ctx.fillText(name, PAD + 40, top + barH / 2 + 1);
    };

    teamBar("home", y);
    y += barH;

    // Pitch
    const px = PAD, py = y;
    ctx.save();
    roundRect(px, py, pw, ph, 24); ctx.clip();
    for (let i = 0; i < 10; i++) {
      ctx.fillStyle = i % 2 ? "#2a7d43" : "#2f8a4a";
      ctx.fillRect(px, py + (ph * i) / 10, pw, ph / 10 + 1);
    }
    const vg = ctx.createRadialGradient(px + pw / 2, py + ph / 2, ph * 0.3, px + pw / 2, py + ph / 2, ph * 0.75);
    vg.addColorStop(0, "rgba(0,0,0,0)"); vg.addColorStop(1, "rgba(0,0,0,0.3)");
    ctx.fillStyle = vg; ctx.fillRect(px, py, pw, ph);
    // Markings, in the same 68 x 100 units as the on-screen SVG
    const ux = pw / 68, uy = ph / 100;
    const X = (v) => px + v * ux, Y = (v) => py + v * uy;
    ctx.strokeStyle = "rgba(255,255,255,0.75)"; ctx.lineWidth = 3;
    const rect = (x, yy, w, h) => ctx.strokeRect(X(x), Y(yy), w * ux, h * uy);
    rect(2, 2, 64, 96);
    ctx.beginPath(); ctx.moveTo(X(2), Y(50)); ctx.lineTo(X(66), Y(50)); ctx.stroke();
    ctx.beginPath(); ctx.ellipse(X(34), Y(50), 8 * ux, 8 * uy, 0, 0, Math.PI * 2); ctx.stroke();
    rect(18, 2, 32, 14); rect(26, 2, 16, 5); rect(18, 84, 32, 14); rect(26, 93, 16, 5);
    ctx.beginPath(); ctx.ellipse(X(34), Y(16), 6 * ux, 3.5 * uy, 0, 0, Math.PI); ctx.stroke();
    ctx.beginPath(); ctx.ellipse(X(34), Y(84), 6 * ux, 3.5 * uy, 0, Math.PI, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = "rgba(255,255,255,0.75)";
    for (const [cx, cy] of [[34, 50], [34, 12], [34, 88]]) { ctx.beginPath(); ctx.arc(X(cx), Y(cy), 4, 0, Math.PI * 2); ctx.fill(); }

    // Players
    const R = 34;
    for (const p of game.players.filter((pl) => pl.team)) {
      const c = colorOf(p.team);
      const cx = px + (p.x ?? 0.5) * pw;
      const cy = py + ((p.team === "home" ? 0 : 0.5) + (p.y ?? 0.5) * 0.5) * ph;
      ctx.save();
      ctx.shadowColor = "rgba(0,0,0,0.35)"; ctx.shadowBlur = 14; ctx.shadowOffsetY = 6;
      const g = ctx.createLinearGradient(cx - R, cy - R, cx + R, cy + R);
      g.addColorStop(0, mixWhite(c, 0.35)); g.addColorStop(1, c);
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
      ctx.strokeStyle = "rgba(255,255,255,0.9)"; ctx.lineWidth = 4; ctx.stroke();
      ctx.fillStyle = inkFor(c); ctx.font = `800 28px ${DISPLAY}`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText(initials(p.name), cx, cy + 1);
      if (p.guest) {
        // Small "G" badge on the disc, matching the on-screen guest marker.
        const bx = cx + R * 0.72, by = cy - R * 0.72, br = 13;
        ctx.fillStyle = "#c6ff3d"; ctx.beginPath(); ctx.arc(bx, by, br, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = "#07130d"; ctx.lineWidth = 3; ctx.stroke();
        ctx.fillStyle = "#0b1a05"; ctx.font = `800 17px ${DISPLAY}`;
        ctx.fillText("G", bx, by + 1);
      }
      ctx.font = `700 17px ${BODY}`;
      const label = fit(p.name, 150), lw = ctx.measureText(label).width + 22;
      ctx.fillStyle = "rgba(5,15,10,0.8)"; roundRect(cx - lw / 2, cy + R + 6, lw, 28, 14); ctx.fill();
      ctx.fillStyle = "#ffffff"; ctx.fillText(label, cx, cy + R + 21);
      ctx.textAlign = "left";
    }
    ctx.restore();
    y += ph;

    teamBar("away", y);
    y += barH;

    // Footer
    ctx.textBaseline = "middle"; ctx.fillStyle = "#c6ff3d"; ctx.font = `800 24px ${DISPLAY}`;
    ctx.fillText("MATCHDAY", PAD, y + footH / 2);
    const bench = game.players.filter((p) => !p.team).map((p) => p.name);
    if (bench.length) {
      ctx.fillStyle = "#8fa99a"; ctx.font = `500 18px ${BODY}`; ctx.textAlign = "right";
      ctx.fillText(fit(`Not picked: ${bench.join(", ")}`, W - PAD * 2 - 160), W - PAD, y + footH / 2);
      ctx.textAlign = "left";
    }

    return new Promise((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Couldn't draw the image"))), "image/png"));
  }

  function downloadBlob(blob) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${game.title.replace(/[^\w-]+/g, "-").replace(/^-|-$/g, "") || "teams"}.png`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  document.getElementById("copy-teams").addEventListener("click", async () => {
    if (!game.players.some((p) => p.team)) return toast("Put some players on the pitch first", true);
    const btn = document.getElementById("copy-teams");
    btn.disabled = true;
    // Safari needs the ClipboardItem created during the click, with the image as a promise.
    const blobPromise = renderTeamsImage();
    try {
      if (!window.ClipboardItem || !navigator.clipboard?.write) throw new Error("no image clipboard");
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blobPromise })]);
      toast("Teams copied as an image. Paste it into the group chat.");
    } catch {
      try {
        downloadBlob(await blobPromise);
        toast("This browser can't copy images, so it's been downloaded instead.");
      } catch (err) {
        toast(err.message || "Couldn't make the image", true);
      }
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById("copy-link").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(location.href);
      toast("Link copied. Share it with the squad.");
    } catch {
      toast("Couldn't copy. Grab it from the address bar.", true);
    }
  });

  // Keep in sync with anyone else editing the same game.
  setInterval(() => { if (!dragging && !pending && !document.hidden) refresh(); }, 4000);

  refresh().then(() => {
    if (!game) return;
    try {
      const key = "matchday.recent";
      const list = JSON.parse(localStorage.getItem(key) || "[]").filter((g) => g.id !== game.id);
      list.unshift({ id: game.id, title: game.title, venue: game.venue });
      localStorage.setItem(key, JSON.stringify(list.slice(0, 12)));
    } catch {}
  });
})();
