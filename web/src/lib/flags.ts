// v1 shows one unified inbox, labels, filters and the reply box's button. The rest of the product
// (Jobs, Hand off, shadow mode, sample deals, Memory's other tabs) stays in the code behind this flag:
// build with VITE_IMPRINT_FULL=true, or run localStorage.setItem("imprint:full", "1") in the browser.
export const FULL = import.meta.env.VITE_IMPRINT_FULL === "true" || (typeof localStorage !== "undefined" && localStorage.getItem("imprint:full") === "1");
