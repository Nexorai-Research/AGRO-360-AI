// Runtime settings. Defaults match the local docker stack only; a deployment overrides them by serving a different /src/config.js.
export const config = {
  apiBase: 'http://localhost:4000/api/v1',
  issuer: 'http://localhost:8081/realms/agro360',
  clientId: 'agro360-web',
  redirectUri: `${location.origin}/`,
};
