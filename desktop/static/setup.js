const q = new URLSearchParams(location.search);
const input = document.getElementById("u");
if (input) {
  input.value = q.get("url") ?? "";
  document.getElementById("e").hidden = !q.has("error");
  document.getElementById("f").addEventListener("submit", (e) => {
    e.preventDefault();
    location.href = `syncdaw-setup://go?url=${encodeURIComponent(input.value)}`;
  });
}
const retry = document.getElementById("r");
if (retry) {
  const go = () => (location.href = q.get("url"));
  retry.addEventListener("click", go);
  addEventListener("online", go);
}
