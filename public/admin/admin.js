// Admin shell: Google sign-in through Firebase Auth, then an admin check
// against /admins/{lowercase email} in Firestore.
//
// This page only decides what to *show*. The real protection is
// firestore.rules (see isAdmin()) and any Cloud Function you add, which must
// check the caller too.

import { initializeApp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
import {
  connectAuthEmulator,
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import { connectFirestoreEmulator, doc, getDoc, getFirestore } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";

const $ = (id) => document.getElementById(id);
const onLocalhost = ["localhost", "127.0.0.1"].includes(location.hostname);

function show(state) {
  for (const el of document.querySelectorAll("[data-state]")) el.hidden = el.dataset.state !== state;
}

function showError(message) {
  $("error-text").textContent = message;
  show("error");
}

// Hosting serves the project's web config at this reserved URL, so nothing is hard-coded.
async function loadConfig() {
  const res = await fetch("/__/firebase/init.json");
  if (!res.ok) throw new Error(`Couldn't load Firebase config (HTTP ${res.status}).`);
  return res.json();
}

async function isAdmin(db, user) {
  if (!user.email || !user.emailVerified) return false;
  const snap = await getDoc(doc(db, "admins", user.email.toLowerCase()));
  return snap.exists();
}

async function main() {
  const app = initializeApp(await loadConfig());
  const auth = getAuth(app);
  const db = getFirestore(app);
  if (onLocalhost) {
    connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
    connectFirestoreEmulator(db, "127.0.0.1", 8080);
  }

  $("sign-in").addEventListener("click", async () => {
    $("sign-in-error").hidden = true;
    try {
      await signInWithPopup(auth, new GoogleAuthProvider());
    } catch (err) {
      $("sign-in-error").textContent = err.message;
      $("sign-in-error").hidden = false;
    }
  });
  for (const id of ["sign-out", "switch-account"]) $(id).addEventListener("click", () => signOut(auth));

  onAuthStateChanged(auth, async (user) => {
    if (!user) return show("signed-out");
    show("loading");
    try {
      if (await isAdmin(db, user)) {
        $("user-email").textContent = user.email;
        show("dashboard");
      } else {
        $("denied-email").textContent = user.email || "This account";
        show("denied");
      }
    } catch (err) {
      showError(err.message);
    }
  });
}

main().catch((err) => showError(err.message));
