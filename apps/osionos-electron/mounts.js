// Lists the attached databases and attaches a new one; main validates everything again.
const api = window.attachedDatabases;
const list = document.getElementById("mounts");
const form = document.getElementById("attach");
const engine = document.getElementById("engine");
const error = document.getElementById("error");
const storage = document.getElementById("storage");
const status = document.getElementById("status");
const submit = form.querySelector("button");

const cleanError = (e) => String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

function row(mount) {
  const item = document.createElement("li");
  item.append(document.createTextNode(`${mount.label} (${mount.engine})`));
  const detach = Object.assign(document.createElement("button"), { type: "button", textContent: "Detach" });
  detach.setAttribute("aria-label", `Detach ${mount.label}`);
  detach.addEventListener("click", async () => {
    detach.disabled = true;
    try { await api.detach(mount.id); item.remove(); } catch (e) { error.textContent = cleanError(e); detach.disabled = false; }
  });
  item.append(" ", detach);
  return item;
}

function showEngineFields() {
  const isFile = engine.value === "sqlite";
  document.getElementById("network").hidden = isFile;
  document.getElementById("sqlite").hidden = !isFile;
}

api.list().then(({ engines, mounts, sealed, prefill, locked, message }) => {
  for (const name of engines) engine.append(new Option(name, name));
  if (prefill) {
    engine.value = prefill.engine;
    document.getElementById("host").value = prefill.host;
    document.getElementById("port").value = prefill.port;
  }
  engine.addEventListener("change", showEngineFields);
  showEngineFields();
  if (locked) {
    const item = document.createElement("li");
    item.textContent = message;
    list.replaceChildren(item);
    form.querySelector("fieldset").disabled = true;
    submit.disabled = true;
    storage.textContent = "";
    return;
  }
  list.replaceChildren(...mounts.map(row));
  storage.textContent = sealed ? "Passwords are kept in your system keychain."
    : "No system keychain is available: passwords are kept in a file only your account can read.";
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  error.textContent = "";
  status.textContent = "";
  submit.disabled = true;
  submit.textContent = "Testing…";
  const input = Object.fromEntries(new FormData(form));
  try {
    const { mount, tables } = await api.attach(input);
    list.append(row(mount));
    form.reset();
    showEngineFields();
    status.textContent = `Attached ${mount.label}: ${tables} table${tables === 1 ? "" : "s"} found.`;
  } catch (e) {
    error.textContent = cleanError(e);
  } finally {
    submit.disabled = false;
    submit.textContent = "Test and attach";
  }
});
