// M02 UC-028 / UC-029 / UC-034: roles, the permission matrix and approval limits.
import { api } from '../api.js';
import { action, badge, confirmDialog, formDialog, h, page, section, toast } from '../ui.js';

const LIMITS = [
  ['line_discount_pct', 'Line discount (%)'],
  ['bill_discount_pct', 'Bill discount (%)'],
  ['price_override_pct', 'Price override (%)'],
  ['credit_override_amount', 'Credit override (amount)'],
  ['po_value_without_approval', 'Purchase order without approval (amount)'],
  ['stock_adjustment_value', 'Stock adjustment (amount)'],
  ['cash_refund_amount', 'Cash refund (amount)'],
  ['credit_limit_amount', 'Credit limit you may set (amount)'],
];

export async function rolesPage(ctx) {
  const root = h('div');
  let selected = null;

  async function load() {
    const [roles, perms] = await Promise.all([api('GET', '/roles'), api('GET', '/permissions')]);
    if (!selected || !roles.items.some((r) => r.id === selected)) selected = roles.items[0]?.id ?? null;
    const role = roles.items.find((r) => r.id === selected);
    const list = h(
      'ul',
      { class: 'role-list' },
      roles.items.map((r) =>
        h(
          'li',
          {},
          h(
            'button',
            { class: `role-pick${r.id === selected ? ' on' : ''}`, onClick: () => ((selected = r.id), load()) },
            h('span', {}, r.name),
            h(
              'small',
              { class: 'muted' },
              String(r.assignedUsers),
              ' ',
              r.assignedUsers === 1 ? 'user' : 'users',
              r.isSystem ? ' - ' : '',
              r.isSystem ? 'system' : '',
            ),
          ),
        ),
      ),
    );
    root.replaceChildren(
      page(
        'Roles & permissions',
        'System roles are fixed. To change what a role can do, clone it and edit the copy. You can only grant permissions you hold yourself.',
        h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', onClick: () => create(roles.items) }, 'New role')),
        h('div', { class: 'split' }, list, role ? detail(role, perms.items) : h('p', { class: 'empty' }, 'No roles.')),
      ),
    );
  }

  async function create(roles) {
    await formDialog({
      title: 'New role',
      fields: [
        { name: 'name', label: 'Role name', required: true },
        {
          name: 'cloneFrom',
          label: 'Start from',
          type: 'select',
          options: [{ value: '', label: 'Empty role' }, ...roles.map((r) => ({ value: r.id, label: r.name }))],
        },
      ],
      submit: async (v) => {
        const r = await api('POST', '/roles', { body: v.cloneFrom ? { name: v.name, cloneFromRoleId: v.cloneFrom } : { name: v.name } });
        selected = r.id;
        toast('Role created');
      },
    }).then((r) => r && load());
  }

  function detail(role, allPerms) {
    const have = new Set(role.permissions);
    const checks = new Map();
    // group by the area (first part) only: grouping by two parts made 'product.create' a group of itself with the same legend and label
    const groups = Map.groupBy(allPerms, (p) => p.code.split('.')[0]);
    const matrix = h(
      'div',
      { class: 'matrix' },
      [...groups].map(([g, items]) =>
        h(
          'fieldset',
          {},
          h('legend', {}, g),
          items.map((p) => {
            const box = h('input', {
              type: 'checkbox',
              checked: have.has(p.code) ? true : null, // a permission you do not hold yourself cannot be granted (the server refuses it); unless the role already has it, the box is locked and says why
              disabled: role.isSystem || !p.enabled || (!have.has(p.code) && !ctx.perms.includes(p.code)) || null,
              title: !have.has(p.code) && !ctx.perms.includes(p.code) ? 'You do not hold this permission yourself, so you cannot grant it' : undefined,
            });
            checks.set(p.code, box);
            return h(
              'label',
              { class: 'check' },
              box,
              h('span', {}, p.code),
              p.description ? h('small', {}, p.enabled ? p.description : `${p.description} (module not in your plan)`) : null,
            );
          }),
        ),
      ),
    );
    const limitInputs = {};
    const limits = h(
      'div',
      { class: 'limits' },
      LIMITS.map(([key, label]) => {
        const input = h('input', {
          type: 'text',
          inputmode: 'decimal',
          value: role.limits[key] ?? '',
          disabled: role.isSystem || null,
          placeholder: 'not set',
        });
        limitInputs[key] = input;
        return h('label', { class: 'field' }, h('span', {}, label), input);
      }),
    );
    return h(
      'div',
      { class: 'role-detail' },
      section(
        role.name,
        role.isSystem ? badge('System role - read only', 'off') : null,
        h('h3', {}, 'Permissions'),
        matrix,
        role.isSystem
          ? null
          : action(
              'Save permissions',
              async () => {
                const codes = [...checks].filter(([, b]) => b.checked).map(([c]) => c);
                await api('PUT', `/roles/${role.id}/permissions`, { version: role.version, body: { permissions: codes } });
                toast('Permissions saved');
              },
              { cls: 'btn primary', after: load },
            ),
      ),
      section(
        'Approval limits',
        h(
          'p',
          { class: 'muted' },
          'Above these values a second person with the approval permission must decide. An empty limit means the calling screen decides (open decision M02-OD-15).',
        ),
        limits,
        role.isSystem
          ? null
          : action(
              'Save limits',
              async () => {
                const out = {};
                for (const [k] of LIMITS) if (limitInputs[k].value.trim() !== '') out[k] = limitInputs[k].value.trim();
                // limits are replaced as a set, so the version from the permissions save may have moved on
                const fresh = (await api('GET', '/roles')).items.find((r) => r.id === role.id);
                await api('PUT', `/roles/${role.id}/limits`, { version: fresh.version, body: { limits: out } });
                toast('Limits saved');
              },
              { cls: 'btn primary', after: load },
            ),
      ),
      role.isSystem
        ? null
        : action(
            'Delete role',
            async () => {
              if (await confirmDialog('Delete role', `Delete "${role.name}"? Only roles with no users can be deleted.`, 'Delete')) {
                await api('DELETE', `/roles/${role.id}`);
                toast('Role deleted');
                selected = null;
                await load();
              }
            },
            { cls: 'btn small danger' },
          ),
    );
  }

  ctx.mount(root);
  await load();
}
