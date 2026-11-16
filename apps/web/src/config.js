// Runtime settings. Defaults match the local docker stack only; a deployment overrides them by serving a different /src/config.js.
// The host follows the page's own host, so the same file works on localhost and when a phone opens the laptop's LAN address.
const host = location.hostname || 'localhost';
export const config = {
  apiBase: `http://${host}:4000/api/v1`,
  issuer: `http://${host}:8081/realms/agro360`,
  clientId: 'agro360-web',
  redirectUri: `${location.origin}/`,
};
