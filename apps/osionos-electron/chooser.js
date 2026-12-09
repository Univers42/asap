// Renders the profiles as radio buttons; "Another server" takes a URL main validates again.
const choices = document.getElementById("choices");
const custom = document.getElementById("custom-url");
const error = document.getElementById("error");

function radio(name, label, detail, checked) {
  const row = document.createElement("label");
  row.className = "choice";
  const input = Object.assign(document.createElement("input"), { type: "radio", name: "profile", value: name, checked });
  row.append(input, document.createTextNode(label));
  if (detail) row.append(Object.assign(document.createElement("small"), { textContent: detail }));
  return row;
}

window.serverChooser.list().then(({ active, presets, custom: customOrigin }) => {
  for (const p of presets) choices.append(radio(p.name, p.label, p.url || "no server needed", p.name === active));
  choices.append(radio("custom", "Another server", customOrigin, active === "custom"));
  custom.value = customOrigin;
  custom.addEventListener("input", () => { choices.querySelector('input[value="custom"]').checked = true; });
});

document.getElementById("servers").addEventListener("submit", async (event) => {
  event.preventDefault();
  error.textContent = "";
  const picked = choices.querySelector('input[name="profile"]:checked');
  if (!picked) { error.textContent = "Pick a server."; return; }
  try {
    await window.serverChooser.choose(picked.value, picked.value === "custom" ? custom.value : undefined);
  } catch (e) {
    error.textContent = String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
  }
});
