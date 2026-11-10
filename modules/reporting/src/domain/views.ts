// M13 custom report builder (UC-233): validation of a saved-view definition. A user never writes SQL; they pick a base dataset and whitelisted fields,
// and the server compiles that to a parameterized query. This file only validates and normalizes the definition; compiling and running it, and storing it, are pending (M13-OD-04).
export interface DatasetDef {
  label: string;
  /** Fields a view may select, filter on or group by. */
  fields: Record<string, { label: string; type: 'text' | 'number' | 'date'; permission?: string }>;
  measures: readonly string[];
}

export const DATASETS: Record<string, DatasetDef> = {
  sales_lines: {
    label: 'Sales lines',
    fields: {
      date: { label: 'Invoice date', type: 'date' },
      branch: { label: 'Branch', type: 'text' },
      product: { label: 'Product', type: 'text' },
      category: { label: 'Category', type: 'text' },
      brand: { label: 'Brand', type: 'text' },
      customer: { label: 'Customer', type: 'text', permission: 'customer.view' },
      village: { label: 'Village', type: 'text' },
      cashier: { label: 'Cashier', type: 'text' },
      quantity: { label: 'Quantity', type: 'number' },
      value: { label: 'Taxable value', type: 'number' },
      discount: { label: 'Discount', type: 'number' },
      cost: { label: 'Cost', type: 'number', permission: 'reports.financial' },
      margin: { label: 'Margin', type: 'number', permission: 'reports.financial' },
    },
    measures: ['quantity', 'value', 'discount', 'cost', 'margin'],
  },
  purchase_lines: {
    label: 'Purchase lines',
    fields: {
      date: { label: 'Bill date', type: 'date' },
      branch: { label: 'Branch', type: 'text' },
      supplier: { label: 'Supplier', type: 'text' },
      product: { label: 'Product', type: 'text' },
      brand: { label: 'Brand', type: 'text' },
      quantity: { label: 'Quantity', type: 'number' },
      value: { label: 'Value', type: 'number' },
    },
    measures: ['quantity', 'value'],
  },
  stock: {
    label: 'Stock',
    fields: {
      branch: { label: 'Branch', type: 'text' },
      warehouse: { label: 'Warehouse', type: 'text' },
      product: { label: 'Product', type: 'text' },
      category: { label: 'Category', type: 'text' },
      expiry: { label: 'Expiry date', type: 'date' },
      quantity: { label: 'Quantity', type: 'number' },
      value: { label: 'Stock value', type: 'number', permission: 'reports.financial' },
    },
    measures: ['quantity', 'value'],
  },
  receivables: {
    label: 'Receivables',
    fields: {
      branch: { label: 'Branch', type: 'text' },
      customer: { label: 'Customer', type: 'text', permission: 'customer.view' },
      village: { label: 'Village', type: 'text' },
      due_date: { label: 'Due date', type: 'date' },
      outstanding: { label: 'Outstanding', type: 'number' },
    },
    measures: ['outstanding'],
  },
};

export const OPERATORS = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'contains'] as const;
export type Operator = (typeof OPERATORS)[number];
export interface ViewDefinition {
  dataset: string;
  columns: string[];
  filters?: { field: string; op: Operator; value: string | number }[];
  groupBy?: string[];
  sort?: { field: string; dir: 'asc' | 'desc' }[];
  limit?: number;
}

/** Returns field errors (empty when valid). `permissions` hides fields the person may not see. */
export function validateView(v: unknown, permissions: readonly string[]): string[] {
  const errs: string[] = [];
  if (typeof v !== 'object' || v === null) return ['definition must be an object'];
  const d = v as Partial<ViewDefinition>;
  const ds = typeof d.dataset === 'string' ? DATASETS[d.dataset] : undefined;
  if (!ds) return [`dataset must be one of ${Object.keys(DATASETS).join(', ')}`];
  const may = (f: string): boolean => {
    const def = ds.fields[f];
    return def !== undefined && (def.permission === undefined || permissions.includes(def.permission));
  };
  const field = (f: unknown, where: string): void => {
    if (typeof f !== 'string' || !Object.prototype.hasOwnProperty.call(ds.fields, f)) errs.push(`${where}: unknown field`);
    else if (!may(f)) errs.push(`${where}: ${f} needs a permission you do not have`);
  };
  if (!Array.isArray(d.columns) || d.columns.length === 0 || d.columns.length > 30) errs.push('columns: 1 to 30 fields are required');
  else d.columns.forEach((c, i) => field(c, `columns[${i}]`));
  for (const [i, f] of (d.filters ?? []).entries()) {
    field(f?.field, `filters[${i}].field`);
    if (!OPERATORS.includes(f?.op as Operator)) errs.push(`filters[${i}].op: must be one of ${OPERATORS.join(', ')}`);
    else if (f.op === 'contains' && ds.fields[f.field]?.type !== 'text') errs.push(`filters[${i}].op: contains works on text fields only`);
    if (typeof f?.value !== 'string' && typeof f?.value !== 'number') errs.push(`filters[${i}].value: must be text or a number`);
    else if (ds.fields[f.field]?.type === 'number' && typeof f.value !== 'number') errs.push(`filters[${i}].value: must be a number`);
  }
  if ((d.filters?.length ?? 0) > 20) errs.push('filters: at most 20');
  for (const [i, g] of (d.groupBy ?? []).entries()) {
    field(g, `groupBy[${i}]`);
    if (typeof g === 'string' && ds.measures.includes(g)) errs.push(`groupBy[${i}]: a measure cannot be grouped`);
  }
  if (d.groupBy?.length)
    for (const [i, c] of (d.columns ?? []).entries())
      if (!d.groupBy.includes(c) && !ds.measures.includes(c)) errs.push(`columns[${i}]: with grouping, columns must be grouped fields or measures`);
  for (const [i, s] of (d.sort ?? []).entries()) {
    field(s?.field, `sort[${i}].field`);
    if (s?.dir !== 'asc' && s?.dir !== 'desc') errs.push(`sort[${i}].dir: asc or desc`);
  }
  if (d.limit !== undefined && (!Number.isInteger(d.limit) || d.limit < 1 || d.limit > 5000)) errs.push('limit: a whole number from 1 to 5000');
  return errs;
}
