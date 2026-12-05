// Where things live.
// APP_URL: the web app people open (sign-in, invites, return after connecting
//   a service or paying).
// API_URL: this server. OAuth callbacks (registered with Google, Microsoft
//   and Oura), the native "connected" page and the Health endpoint stay here,
//   so moving the web app never means re-registering callbacks. The iPhone
//   app calls this address directly (src/main.tsx API_BASE).
export const APP_URL = (process.env.APP_URL || "https://app.gethernest.com").replace(/\/$/, "");
export const API_URL = (process.env.API_URL || "https://hernest-v2.vercel.app").replace(/\/$/, "");
