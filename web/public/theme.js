// Runs before the first paint so the page never flashes the wrong theme.
try {
  const t = localStorage.getItem("theme");
  if (t === "light" || t === "dark") document.documentElement.dataset.theme = t;
} catch {
  // Storage is blocked; the system theme applies.
}
