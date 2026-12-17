// Cloud Functions entry point. Add your own functions here.
import { setGlobalOptions } from "firebase-functions/v2";
import { onRequest } from "firebase-functions/v2/https";

setGlobalOptions({ region: "us-central1", maxInstances: 5 });

// Served at /api/** through a Hosting rewrite (see firebase.json).
export const api = onRequest((req, res) => {
  if (req.path === "/api/health") {
    res.json({ ok: true });
    return;
  }
  res.status(404).json({ error: "Not found" });
});
