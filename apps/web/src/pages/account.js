// M02 UC-031 sessions, UC-033 preferences, UC-398 devices: everything a signed-in person manages about themselves.
import { api } from '../api.js';
import { claims, logout } from '../auth.js';
import { getLang, LANGS } from '../i18n.js';
import { LOOK_PERMISSION, shopLookPicker } from '../platform-ui.js';
import { plainText, action, badge, confirmDialog, fmtDate, formDialog, setDatePrefs, h, page, place, section, table, toast } from '../ui.js';
import { accountDashboard } from './setup-dashboards.js';
import { viewSwitch } from './view-switch.js';

/** The session this browser is signed in with (the sign-in token's session id). */
const sessionOf = () => {
  try {
    return claims()?.sid ?? null;
  } catch {
    return null;
  }
};
const APPS = { 'agro360-web': 'Web app', 'agro360-mobile': 'Mobile app', 'agro360-pos': 'Billing app' };
const appName = (id) => (id ? (APPS[id] ?? id) : '-');

export async function accountPage(ctx) {
  const root = h('div');

  const view = viewSwitch('Account', () => load());
  const SUBTITLE = 'Your preferences, the places you are signed in, and your registered devices.';

  async function load() {
    if (view.on)
      return root.replaceChildren(
        page(
          'My account',
          SUBTITLE,
          view.tabs(),
          view.body(() => accountDashboard(ctx, view.back)),
        ),
      );
    const mySession = sessionOf();
    const [prefs, sessions, devices] = await Promise.all([
      api('GET', '/me/preferences'),
      api('GET', '/auth/sessions').catch((e) => ({ items: [], error: e.message })),
      api('GET', '/devices'),
    ]);

    const prefInputs = {};
    const field = (name, label, el) => {
      prefInputs[name] = el;
      return h('label', { class: 'field' }, h('span', {}, label), el);
    };
    const sel = (opts, cur) =>
      h(
        'select',
        {},
        opts.map(([v, l]) => h('option', { value: v, selected: v === cur || null }, l)),
      );
    const form = h(
      'div',
      { class: 'grid2 pref-grid' },
      field('displayName', 'Display name', h('input', { type: 'text', value: prefs.displayName })),
      field(
        'language',
        'Language',
        // every language the header offers, with the one in use now selected: the header and this list always agree
        sel(LANGS, getLang()),
      ),
      field(
        'dateFormat',
        'Date format',
        sel(
          [
            ['DD/MM/YYYY', 'DD/MM/YYYY'],
            ['MM/DD/YYYY', 'MM/DD/YYYY'],
            ['YYYY-MM-DD', 'YYYY-MM-DD'],
          ],
          prefs.dateFormat,
        ),
      ),
      field('printer', 'Default printer', h('input', { type: 'text', value: prefs.printer ?? '', placeholder: 'e.g. Counter-1 80mm' })),
    );

    root.replaceChildren(
      page(
        'My account',
        SUBTITLE,
        view.tabs(),
        section(
          'Preferences',
          form,
          ctx.perms.includes(LOOK_PERMISSION) ? shopLookPicker(ctx.userSub) : null,
          h('p', { class: 'muted small' }, 'Language here and in the box at the top of the page are the same setting.'), // AUX-107
          action(
            'Save preferences',
            async () => {
              const body = {};
              for (const [k, el] of Object.entries(prefInputs)) body[k] = el.value.trim() === '' && k === 'printer' ? null : el.value.trim();
              const saved = await api('PUT', '/me/preferences', { body });
              setDatePrefs({ dateFormat: saved.dateFormat });
              // a new language is applied at once: the whole screen, the menu and the header selector change, and it stays after a reload
              if (saved.language && saved.language !== getLang()) await ctx.applyLanguage(saved.language);
              toast('Preferences saved');
            },
            { cls: 'btn primary', after: load },
          ),
        ),
        section(
          'Where you are signed in',
          sessions.error
            ? h('p', { class: 'muted' }, 'Your signed-in devices cannot be listed right now. Please try again later, or ask your franchise admin.')
            : null,
          table(
            [
              { title: 'Started', render: (s) => fmtDate(s.startedAt) },
              {
                title: 'Last active',
                render: (s) => h('span', {}, fmtDate(s.lastAccessAt), s.id === mySession ? h('span', {}, ' ', badge('This device', 'ok')) : ''),
              },
              { title: 'Location', render: (s) => place(s) },
              // the sign-in service reports the app the session belongs to, not the browser (AUX-106)
              { title: 'App', render: (s) => appName(s.browser) },
              {
                title: '',
                render: (s) =>
                  s.id === mySession
                    ? h('span', { class: 'muted small' }, 'Signed in here')
                    : action('Sign out', () => api('DELETE', `/auth/sessions/${s.id}`).then(() => toast('Session ended')), { after: load }),
              },
            ],
            // newest first, this device at the top (AUX-105)
            [...(sessions.items ?? [])].sort(
              (a, b) => (b.id === mySession) - (a.id === mySession) || String(b.lastAccessAt ?? '').localeCompare(String(a.lastAccessAt ?? '')),
            ),
            'No other sessions.',
          ),
          action(
            'Sign out everywhere',
            async () => {
              if (await confirmDialog('Sign out everywhere', 'All your sessions, including this one, will end.', 'Sign out')) {
                await api('POST', '/auth/logout-all');
                logout();
              }
            },
            { cls: 'btn danger' },
          ),
        ),
        // only a Franchise Admin (who can manage roles) sees this: it switches their own login off, and the platform console can switch it back on
        ctx.perms.includes('identity.role.manage')
          ? section(
              'Deactivate my account',
              h(
                'p',
                { class: 'muted' },
                'Switches your own login off. You are signed out at once and cannot sign in again until the platform administrator activates your account. Your franchise data is not deleted.',
              ),
              action('Deactivate my account', deactivateMe, { cls: 'btn danger' }),
            )
          : null,
        section(
          'My devices',
          h('p', { class: 'muted' }, 'A registered device identifies a till or phone. Revoking is permanent: register it again to use it later.'),
          table(
            [
              { title: 'Name', render: (d) => plainText(d.name) },
              { title: 'Type', render: (d) => d.platform },
              { title: 'Registered', render: (d) => fmtDate(d.registeredAt) },
              { title: 'Last seen', render: (d) => fmtDate(d.lastSeenAt) },
              { title: 'Status', render: (d) => badge(d.status, d.status === 'REGISTERED' ? 'ok' : 'off') },
              {
                title: '',
                render: (d) =>
                  d.status === 'REGISTERED'
                    ? action(
                        'Revoke',
                        async () => {
                          const r = await formDialog({
                            title: `Revoke ${plainText(d.name)}`,
                            fields: [{ name: 'reason', label: 'Reason', required: true, hint: 'At least 5 characters' }],
                            submitLabel: 'Revoke',
                            submit: (v) => api('POST', `/devices/${d.id}:revoke`, { body: { reason: v.reason } }),
                          });
                          if (r) toast('Device revoked');
                        },
                        { cls: 'btn small danger', after: load },
                      )
                    : null,
              },
            ],
            devices.items,
            'No devices registered.',
          ),
          h('button', { class: 'btn', onClick: () => registerDevice().then(load) }, 'Register this device'),
        ),
      ),
    );
  }

  /** Three confirmations in a row, each with its own message; stopping at any of them leaves the account as it is. */
  async function deactivateMe() {
    const steps = [
      ['Deactivate your account?', 'This switches your login off. You will be signed out and will not be able to sign in again on your own.', 'Continue'],
      [
        'Are you really sure?',
        'While your account is off nobody in your franchise can use the admin screens (users, roles, settings). Only the platform administrator can switch it on again.',
        'Yes, I am sure',
      ],
      ['Last confirmation', 'Press the red button to deactivate your account now. You will be signed out immediately.', 'Deactivate my account'],
    ];
    for (const [title, text, label] of steps) if (!(await confirmDialog(title, text, label))) return;
    await api('POST', '/me/deactivate-account', { body: { confirmations: 3 } });
    toast('Your account is deactivated');
    setTimeout(() => logout(), 900);
  }

  async function registerDevice() {
    let created = null;
    await formDialog({
      title: 'Register device',
      fields: [
        { name: 'name', label: 'Device name', required: true, hint: 'e.g. Counter 1 till' },
        { name: 'platform', label: 'Type', type: 'select', options: ['WEB', 'ANDROID', 'IOS', 'POS_TERMINAL', 'DESKTOP'].map((v) => ({ value: v, label: v })) },
      ],
      submit: async (v) => {
        created = await api('POST', '/devices', { body: v });
      },
    });
    if (created?.deviceKey) {
      await formDialog({
        title: 'Copy your device key now',
        intro: 'This key is shown only once and cannot be recovered. Store it in the device; if it is lost, revoke this device and register a new one.',
        fields: [{ name: 'key', label: 'Device key', value: created.deviceKey }],
        submitLabel: 'I have saved it',
      });
    }
  }

  ctx.mount(root);
  await load();
}
