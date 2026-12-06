(function () {
  const form = document.getElementById("create-form");
  const toast = document.getElementById("toast");

  function showToast(msg, isError) {
    toast.textContent = msg;
    toast.className = "toast show" + (isError ? " error" : "");
    clearTimeout(showToast.t);
    showToast.t = setTimeout(() => (toast.className = "toast"), 2800);
  }

  // Recently created/visited games live only in this browser.
  function loadRecent() {
    try { return JSON.parse(localStorage.getItem("matchday.recent") || "[]"); }
    catch { return []; }
  }

  function renderRecent() {
    const items = loadRecent();
    if (!items.length) return;
    const list = document.getElementById("recent-list");
    list.innerHTML = "";
    items.slice(0, 6).forEach((g) => {
      const a = document.createElement("a");
      a.className = "recent-item";
      a.href = "/game/" + g.id;
      const strong = document.createElement("strong");
      strong.textContent = g.title;
      const span = document.createElement("span");
      span.textContent = g.venue || "No location set";
      a.append(strong, span);
      list.appendChild(a);
    });
    document.getElementById("recent").hidden = false;
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = document.getElementById("create-btn");
    btn.disabled = true;
    const data = new FormData(form);
    const body = {
      title: data.get("title") || "",
      venue: data.get("venue") || null,
    };
    try {
      const res = await fetch("/api/games", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error("Could not create the game");
      const game = await res.json();
      window.location.href = "/game/" + game.id;
    } catch (err) {
      showToast(err.message, true);
      btn.disabled = false;
    }
  });

  renderRecent();
})();
