// Cloud Functions entry point. See docs/EVENT_DATA_SPEC.md.
import { setGlobalOptions } from "firebase-functions/v2";
import { onCall, onRequest } from "firebase-functions/v2/https";
import { handleAdminCall } from "./src/admin-api.js";
import { handleHttp } from "./src/http.js";
import { IG_TOKEN } from "./src/instagram.js";

setGlobalOptions({ region: "us-central1", maxInstances: 5 });

// Events API, MCP connector and OAuth, behind Hosting rewrites.
export const api = onRequest({ timeoutSeconds: 120, memory: "512MiB", secrets: [IG_TOKEN] }, handleHttp);

// Everything the admin dashboard writes, including site builds and publishing.
// Includes the server sweep (src/sweep.js), which reads Instagram too.
export const admin = onCall({ timeoutSeconds: 300, memory: "512MiB", secrets: [IG_TOKEN] }, handleAdminCall);
