// M15 UC-264 smart multilingual product search. GET /ai/search/products?q= finds catalogue products by English, Hindi, Marathi or Hinglish words (sound key, aliases, typo tolerance) and says WHY
// each one matched. Anyone who may view products may search. The franchise admin manages the franchise's own aliases; the seeded default aliases are read-only. No model is used: the ranking
// is deterministic and explainable.
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import { DomainError } from '#kernel';
import type { Pool } from '#db';
import { listSearchableProducts } from '#catalogue';
import { addAlias, assertAiAllowed, listAliases, logInvocation, rankProducts, setAliasActive } from '#ai';
import { RequirePermission, singleValued } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { CrmBase } from './agri.controller.ts';
import { PG_POOL } from './tokens.ts';

interface Res {
  status(n: number): unknown;
  setHeader(k: string, v: string): void;
}
const obj = (b: unknown): Record<string, unknown> => (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
const bad = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });

@Controller()
export class AiSearchController extends CrmBase {
  constructor(@Inject(PG_POOL) pool: Pool) {
    super(pool);
  }

  @Get('ai/search/products')
  @RequirePermission('product.view')
  search(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ q?: string; limit?: string }>(q, ['q', 'limit']);
    if (!f.q || !f.q.trim()) throw bad('q', 'is required');
    const limit = f.limit === undefined ? 20 : Number(f.limit);
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.product_search');
      const products = await listSearchableProducts(tx);
      const byId = new Map(products.map((p) => [p.id, p]));
      const r = await rankProducts(
        tx,
        f.q!,
        products.map((p) => ({ id: p.id, fields: { name: p.name, localName: p.localName, code: p.code, brand: p.brand, category: p.category, crop: p.crop } })),
        limit,
      );
      await logInvocation(tx, {
        tool: 'ai.product_search',
        outcome: 'OK',
        input: { q: r.query },
        output: { hits: r.items.length },
        summary: `${r.items.length} products found`,
      });
      return {
        query: r.query,
        method: r.method,
        items: r.items.map((h) => {
          const p = byId.get(h.id)!;
          return { id: p.id, code: p.code, name: p.name, localName: p.localName, brand: p.brand, category: p.category, score: h.score, because: h.because };
        }),
      };
    });
  }

  /** The franchise's own aliases and the seeded defaults. */
  @Get('ai/search/aliases')
  @RequirePermission('product.view')
  aliases(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listAliases(tx, true) }));
  }

  @Post('ai/search/aliases')
  @RequirePermission('ai.governance.manage')
  add(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'ai.search_alias.add', (tx) => addAlias(tx, obj(body)));
  }

  /** Switches one of the franchise's own aliases off or on. */
  @Post('ai/search/aliases/:id/active')
  @HttpCode(200)
  @RequirePermission('ai.governance.manage')
  active(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    if (typeof b.active !== 'boolean') throw bad('active', 'true or false');
    const v = Number(b.expectedVersion);
    if (!Number.isInteger(v) || v < 1) throw bad('expectedVersion', 'is required (the version you saw)');
    return this.write(req, res, 'ai.search_alias.set_active', (tx) => setAliasActive(tx, id, b.active as boolean, v), { id });
  }
}
