// The OpenAPI description of the public API (UC-272: "OpenAPI spec generated from code"). The controller takes each route's scope from this table, and a test compares the document
// with the routes the server really answers, so the document cannot drift from the code.
import { SCOPE_TITLES } from './apikey.ts';
import type { Scope } from './apikey.ts';

export interface PublicRoute {
  path: string;
  scope: Scope;
  summary: string;
  query: { name: string; description: string }[];
}
const PAGE = [
  { name: 'limit', description: 'Page size (whole number)' },
  { name: 'offset', description: 'Rows to skip' },
];
export const PUBLIC_ROUTES: Record<'products' | 'stock' | 'invoices', PublicRoute> = {
  products: { path: '/products', scope: 'catalogue.read', summary: 'Active products (no costs)', query: [{ name: 'q', description: 'Search text' }, ...PAGE] },
  stock: {
    path: '/stock',
    scope: 'stock.read',
    summary: 'Stock on hand by warehouse and batch (no values)',
    query: [{ name: 'skuId', description: 'One product' }, { name: 'branchId', description: 'One branch' }, ...PAGE],
  },
  invoices: {
    path: '/invoices',
    scope: 'sales.read',
    summary: 'Invoices (no customer names)',
    query: [
      { name: 'from', description: 'First invoice date (YYYY-MM-DD)' },
      { name: 'to', description: 'Last invoice date (YYYY-MM-DD)' },
      { name: 'branchId', description: 'One branch' },
      ...PAGE,
    ],
  },
};

export function buildOpenApi(version = '1.0.0'): Record<string, unknown> {
  const paths: Record<string, unknown> = {};
  for (const r of Object.values(PUBLIC_ROUTES))
    paths[r.path] = {
      get: {
        summary: r.summary,
        description: `Needs the API key scope ${r.scope} (${SCOPE_TITLES[r.scope]}).`,
        security: [{ ApiKey: [r.scope] }],
        parameters: r.query.map((q) => ({ name: q.name, in: 'query', required: false, description: q.description, schema: { type: 'string' } })),
        responses: {
          '200': { description: 'The rows asked for' },
          '401': { description: 'The API key is missing, wrong, revoked, expired or used from an address it may not be used from' },
          '403': { description: 'The key does not have the scope this call needs, or the franchise is not active' },
          '429': { description: 'More calls than the key allows a minute; wait for Retry-After seconds' },
        },
      },
    };
  return {
    openapi: '3.0.3',
    info: {
      title: 'AGRO 360 AI public API',
      version,
      description: 'Read-only, versioned. Authenticate with the X-Api-Key header. Every response carries X-RateLimit-Limit and X-RateLimit-Remaining.',
    },
    servers: [{ url: '/api/v1/public/v1' }],
    components: { securitySchemes: { ApiKey: { type: 'apiKey', in: 'header', name: 'X-Api-Key' } } },
    paths,
  };
}
