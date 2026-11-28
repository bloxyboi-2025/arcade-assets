(() => {
  const FONT_MAP = {
    system: "system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif",
    mono: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
    cyber: "Orbitron, Eurostile, Bank Gothic, ui-monospace, sans-serif",
    sans: "Inter, Montserrat, Avenir Next, Segoe UI, sans-serif",
    serif: "Georgia, Times New Roman, serif",
    retro: "Courier New, Lucida Console, monospace"  };
  const VALID_GRIDS = ["squares", "circles", "triangles", "hex", "scanlines", "none"];
  const THEME_PRESETS = {
    "cyber-purple": { accent_color: "#d8b4fe", title_color: "#f3e8ff", bg_color: "#030206", outline_color: "#d8b4fe", font_family: "system", grid_style: "squares" },
    "matrix-green": { accent_color: "#4ade80", title_color: "#bbf7d0", bg_color: "#020704", outline_color: "#4ade80", font_family: "mono", grid_style: "circles" },
    "synth-pink": { accent_color: "#f472b6", title_color: "#fbcfe8", bg_color: "#07020a", outline_color: "#f472b6", font_family: "cyber", grid_style: "triangles" },
    "ice-cyan": { accent_color: "#67e8f9", title_color: "#cffafe", bg_color: "#02060a", outline_color: "#67e8f9", font_family: "sans", grid_style: "hex" },
    "clean-dark": { accent_color: "#c084fc", title_color: "#f8fafc", bg_color: "#08080c", outline_color: "#334155", font_family: "sans", grid_style: "none" }
  };

  if (typeof window.renderGamesList === "function" && !window.renderGamesList._dedupWrapped) {
    const origRender = window.renderGamesList;
    let renderLock = Promise.resolve();
    const dedupRender = function (...args) {
      renderLock = renderLock.then(async () => { syncGenreSidebarCounts(); return await origRender.apply(this, args); }).catch(() => {});
      return renderLock;
    };
    dedupRender._dedupWrapped = true;
    window.renderGamesList = dedupRender;
    renderGamesList = dedupRender;
  }

  function applyThemeSettings(st) {
    const ac = /^#[0-9a-fA-F]{6}$/.test(st?.accent_color || "") ? st.accent_color : "#d8b4fe";
    const ti = /^#[0-9a-fA-F]{6}$/.test(st?.title_color || "") ? st.title_color : "#f3e8ff";
    const bg = /^#[0-9a-fA-F]{6}$/.test(st?.bg_color || "") ? st.bg_color : "#030206";
    const ol = /^#[0-9a-fA-F]{6}$/.test(st?.outline_color || "") ? st.outline_color : "#d8b4fe";
    const ff = Object.prototype.hasOwnProperty.call(FONT_MAP, st?.font_family) ? st.font_family : "system";
    const gs = VALID_GRIDS.includes(st?.grid_style) ? st.grid_style : "squares";
    const root = document.documentElement;
    root.style.setProperty("--arcade-accent", ac);
    root.style.setProperty("--arcade-title", ti);
    root.style.setProperty("--arcade-bg", bg);
    root.style.setProperty("--arcade-outline", ol);
    root.style.setProperty("--arcade-font", FONT_MAP[ff]);
    root.dataset.gridStyle = gs;
    for (const id of ["setting-accent-color", "setting-accent-hex"]) { const el = document.getElementById(id); if (el) el.value = ac; }
    for (const id of ["setting-title-color", "setting-title-hex"]) { const el = document.getElementById(id); if (el) el.value = ti; }
    for (const id of ["setting-bg-color", "setting-bg-hex"]) { const el = document.getElementById(id); if (el) el.value = bg; }
    for (const id of ["setting-outline-color", "setting-outline-hex"]) { const el = document.getElementById(id); if (el) el.value = ol; }
    const fsel = document.getElementById("setting-font-family"); if (fsel) fsel.value = ff;
    const gsel = document.getElementById("setting-grid-style"); if (gsel) gsel.value = gs;
  }

  async function loadUserSettings() {
    const u = (typeof loadSession === "function" ? (await loadSession())?.username : null) || "bloxy";
    const lbl = document.getElementById("settings-user-label");
    if (lbl) lbl.textContent = "Profile: " + u + " (saves/" + u + "/settings.toml)";
    try { const r = await fetch("/api/settings?username=" + encodeURIComponent(u), { cache: "no-store" }); if (r.ok) applyThemeSettings((await r.json()).settings); } catch {}
  }

  function syncGenreSidebarCounts() {
    const sidebar = document.getElementById("genre-sidebar");
    const games = Array.isArray(window.allGames) ? window.allGames : (typeof allGames !== "undefined" && Array.isArray(allGames) ? allGames : []);
    if (!sidebar || !games.length) return;
    const classify = (g) => {
      const raw = String(g?.genre || "").trim();
      if (raw) return raw;
      const n = (String(g?.gameName || g?.name || "") + " " + String(g?.type || "")).toLowerCase();
      if (/sonic|mario|geometry|dash|hanger|platform|jump|celeste|vex/.test(n)) return "Platformer";
      if (/ragdoll|wheels|archer|shoot|fight|stick|action|physics|gun|combat/.test(n)) return "Action & Physics";
      if (/temple|run|subway|flappy|pacman|tetris|snake|arcade|slope/.test(n)) return "Arcade & Runner";
      if (/bloons|td|tower|bitlife|sim|tycoon|chess|strategy|papa|manage/.test(n)) return "Strategy & Sim";
      return "Adventure";
    };
    const counts = { All: games.length, "All Titles": games.length };
    for (const g of games) { const cat = classify(g); counts[cat] = (counts[cat] || 0) + 1; }
    sidebar.querySelectorAll(".genre-tab, [data-genre]").forEach((btn) => {
      const key = btn.dataset.genre || btn.textContent.replace(/[0-9]+/g, "").trim();
      const badge = btn.querySelector(".genre-count, span:last-child");
      if (badge && Object.prototype.hasOwnProperty.call(counts, key)) badge.textContent = String(counts[key]);
    });
  }
  window.applyThemeSettings = applyThemeSettings;
  window.loadUserSettings = loadUserSettings;

  function initThemeSettingsUI() {
    const ac = document.getElementById("setting-accent-color"), ah = document.getElementById("setting-accent-hex");
    const ti = document.getElementById("setting-title-color"), th = document.getElementById("setting-title-hex");
    const bg = document.getElementById("setting-bg-color"), bh = document.getElementById("setting-bg-hex");
    const ol = document.getElementById("setting-outline-color"), oh = document.getElementById("setting-outline-hex");
    const ff = document.getElementById("setting-font-family"), gs = document.getElementById("setting-grid-style");
    const st = document.getElementById("settings-status");
    const live = () => applyThemeSettings({ accent_color: ac?.value, title_color: ti?.value, bg_color: bg?.value, outline_color: ol?.value, font_family: ff?.value, grid_style: gs?.value });
    ac?.addEventListener("input", live); ti?.addEventListener("input", live); bg?.addEventListener("input", live); ol?.addEventListener("input", live);
    ff?.addEventListener("change", live); gs?.addEventListener("change", live);
    ah?.addEventListener("change", () => { if (/^#[0-9a-fA-F]{6}$/.test(ah.value.trim()) && ac) { ac.value = ah.value.trim(); live(); } });
    th?.addEventListener("change", () => { if (/^#[0-9a-fA-F]{6}$/.test(th.value.trim()) && ti) { ti.value = th.value.trim(); live(); } });
    bh?.addEventListener("change", () => { if (/^#[0-9a-fA-F]{6}$/.test(bh.value.trim()) && bg) { bg.value = bh.value.trim(); live(); } });
    oh?.addEventListener("change", () => { if (/^#[0-9a-fA-F]{6}$/.test(oh.value.trim()) && ol) { ol.value = oh.value.trim(); live(); } });
    document.querySelectorAll(".preset-chip").forEach((btn) => btn.addEventListener("click", () => { const p = THEME_PRESETS[btn.dataset.preset]; if (p) { applyThemeSettings(p); if (st) st.textContent = "Previewing preset (click Save Settings to persist)"; } }));
    document.getElementById("reset-settings-btn")?.addEventListener("click", () => { applyThemeSettings({}); if (st) st.textContent = "Reset to defaults (click Save Settings)"; });
    document.getElementById("save-settings-btn")?.addEventListener("click", async () => {
      const u = (typeof loadSession === "function" ? (await loadSession())?.username : null) || "bloxy";
      if (st) st.textContent = "Saving...";
      try { const r = await fetch("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: u, settings: { accent_color: ac?.value, title_color: ti?.value, bg_color: bg?.value, outline_color: ol?.value, font_family: ff?.value, grid_style: gs?.value } }) }); const o = await r.json(); if (!r.ok) throw new Error(o.error || "Failed"); applyThemeSettings(o.settings); if (st) st.textContent = "Saved to saves/" + u + "/settings.toml"; } catch (e) { if (st) st.textContent = e.message; }
    });
    loadUserSettings();
  }

  if (document.readyState === "loading") { document.addEventListener("DOMContentLoaded", initThemeSettingsUI); } else { initThemeSettingsUI(); }
})();
