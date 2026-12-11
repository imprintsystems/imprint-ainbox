// The inbox's screens as a library, for the other clients that show the same inbox (the website that
// reaches the desktop app through the relay). They import this file and ./styles.css, alias "@" to
// this package's src/, and decide where `fetch("/api/...")` goes.
export { App } from "./components/app";
export { SIGNED_OUT, type Me } from "./lib/api";
