// Main's box for where a program opens: the owner types the address here; main validates it again.
const api = window.opensAsBox;
const form = document.getElementById("choose");
const address = document.getElementById("address");
const error = document.getElementById("error");
const buttons = form.querySelectorAll("button");

const cleanError = (e) => String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

async function answer(value) {
  error.textContent = "";
  for (const button of buttons) button.disabled = true;
  try { await api.answer(value); } catch (e) { error.textContent = cleanError(e); }
  for (const button of buttons) button.disabled = false;
}

api.state().then(({ name, current }) => {
  document.getElementById("name").textContent = name;
  document.title = `Open ${name}`;
  document.getElementById("current").textContent = current.kind === "web"
    ? `Opens inside at ${current.origin}.` : "Opens as the program on this computer.";
  if (current.kind === "web") address.value = current.origin;
  address.focus();
}).catch((e) => { error.textContent = cleanError(e); });

form.addEventListener("submit", (event) => { event.preventDefault(); answer({ address: address.value }); });
document.getElementById("program").addEventListener("click", () => answer("program"));
document.getElementById("cancel").addEventListener("click", () => answer("cancel"));
document.addEventListener("keydown", (event) => { if (event.key === "Escape") answer("cancel"); });
