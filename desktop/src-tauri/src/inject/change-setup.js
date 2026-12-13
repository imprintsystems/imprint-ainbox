// Run by the app on every page its window shows (main.rs, main_window). On a server's sign-in page,
// whatever version that server runs, a button back to the app's setup: signed out of a server, it is
// the way to this computer's inbox or to another server. The inbox's own link (web/src/root.tsx,
// data-change-setup) wins when the server has it.
(() => {
  if (window.top !== window || location.protocol === "tauri:" || location.hostname === "127.0.0.1") return;
  const ID = "ainbox-change-setup";
  const add = () => {
    const form = document.querySelector("form[data-signin]");
    if (!form || document.querySelector("[data-change-setup]") || document.getElementById(ID)) return;
    const b = document.createElement("button");
    b.id = ID;
    b.type = "button";
    b.textContent = "Change setup…";
    b.style.cssText = "display:block;margin:20px auto 0;padding:8px 16px;border-radius:999px;border:1px solid currentColor;background:none;color:inherit;opacity:.75;font:inherit;font-size:13px;cursor:pointer";
    b.addEventListener("click", () => window.__TAURI_INTERNALS__?.invoke("app_change_setup"));
    form.after(b);
  };
  new MutationObserver(add).observe(document, { childList: true, subtree: true });
})();
