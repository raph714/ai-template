// OAuth sign-in for the MCP connector (see functions/src/oauth.js). The
// desktop app sends the admin here; they sign in with Google, the server
// checks they're an admin, and the browser goes back to the app with a code.

import { initializeApp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
import { connectAuthEmulator, getAuth, GoogleAuthProvider, signInWithPopup } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";

const $ = (id) => document.getElementById(id);
const params = Object.fromEntries(new URLSearchParams(location.search));

function fail(message) {
  $("error").textContent = message;
  $("error").hidden = false;
}

async function json(res) {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || body.error_description || `HTTP ${res.status}`);
  return body;
}

async function boot() {
  if (params.response_type !== "code" || !params.client_id || !params.redirect_uri) {
    $("text").textContent = "This page is opened by the Claude or ChatGPT app when you add the connector.";
    return;
  }
  let client;
  try {
    client = await json(await fetch(`/oauth/client?${new URLSearchParams({ client_id: params.client_id, redirect_uri: params.redirect_uri })}`));
  } catch (err) {
    $("text").textContent = "";
    fail(err.message);
    return;
  }
  $("title").textContent = `Connect ${client.clientName}`;
  $("text").textContent = `${client.clientName} (${client.redirectHost}) wants to read the event sources and send events to the review queue. Sign in with your admin Google account to allow it.`;

  const app = initializeApp(await json(await fetch("/__/firebase/init.json")));
  const auth = getAuth(app);
  if (["localhost", "127.0.0.1"].includes(location.hostname)) connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });

  $("go").hidden = false;
  $("go").addEventListener("click", async () => {
    $("error").hidden = true;
    $("go").disabled = true;
    try {
      const { user } = await signInWithPopup(auth, provider);
      const { redirect } = await json(
        await fetch("/oauth/approve", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` },
          body: JSON.stringify(params),
        }),
      );
      $("text").textContent = "Done. Returning to the app…";
      $("go").hidden = true;
      location.assign(redirect);
    } catch (err) {
      if (err.code !== "auth/popup-closed-by-user") fail(err.message || String(err));
      $("go").disabled = false;
    }
  });
}

boot();
