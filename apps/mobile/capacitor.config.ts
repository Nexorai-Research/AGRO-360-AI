// Capacitor config. The shell loads the hosted PWA (apps/web) from server.url; www/ is only a fallback page.
// Env: AGRO360_SERVER_URL  the web app origin (default https://app.agro360.example, a placeholder the owner must set)
//      AGRO360_DEV=1       dev only: allows plain http (cleartext) for an emulator talking to the dev machine (http://10.0.2.2:5173)
const dev = process.env.AGRO360_DEV === '1';
const url = process.env.AGRO360_SERVER_URL ?? (dev ? 'http://10.0.2.2:5173' : 'https://app.agro360.example');

const config = {
  appId: 'com.medhavya.agro360', // PLACEHOLDER: owner to confirm before any store release (cannot change later)
  appName: 'Agro 360',
  webDir: 'www',
  server: {
    url,
    androidScheme: 'https',
    cleartext: dev && url.startsWith('http://'), // never true unless AGRO360_DEV=1
  },
  android: { allowMixedContent: false },
};

export default config;
