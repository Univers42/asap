"use strict";
// The backend the app starts on launch: the docker compose suite (the LOCAL edition, or the dev
// checkout). The files edition starts none.
const path = require("node:path");
const os = require("node:os");
const { spawn } = require("node:child_process");

function trackBinocleHome() {
  return process.env.TRACK_BINOCLE_HOME
    || path.join(os.homedir(), "Documents", "ft_transcendence");
}

// Best-effort: bring the local suite up so opening the app starts the backend.
function bootSuite() {
  // LOCAL edition: the installer points OSIONOS_LOCAL_COMPOSE at the bundled
  // docker-compose.local.yml and we bring up only the lean `local` profile (HTTP).
  // Otherwise (dev repo) fall back to the full `dev` profile in the repo checkout.
  const localCompose = process.env.OSIONOS_LOCAL_COMPOSE;
  const cwd = localCompose ? path.dirname(localCompose) : trackBinocleHome();
  const args = localCompose
    ? ["compose", "-f", localCompose, "--profile", "local", "up", "-d"]
    : ["compose", "--profile", "dev", "up", "-d"];
  try {

    const child = spawn("docker", args, { cwd, detached: true, stdio: "ignore" }); // NOSONAR: the user's own docker, found on their PATH with their rights; no fixed path fits Linux, rootless and Windows

    child.on("error", () => {}); // docker missing / no compose -> the app just shows offline
    child.unref();
  } catch { /* ignore */ }
}

module.exports = { bootSuite };
