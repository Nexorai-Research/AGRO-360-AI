// GET /ops/metrics (UC-278): Prometheus text, protected by a bearer token that only the platform team holds (METRICS_TOKEN). Without a configured token the route does not exist (404),
// so a forgotten setting never exposes it. It sits outside the permission system on purpose: it describes the process, not a franchise.
import { Controller, Get, Inject, NotFoundException, Req, Res } from '@nestjs/common';
import { Public } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { render, tokenOk } from './metrics.ts';
import { METRICS_TOKEN } from './tokens.ts';

@Controller('ops')
export class OpsController {
  private readonly token: string | null;
  constructor(@Inject(METRICS_TOKEN) token: string | null) {
    this.token = token;
  }
  @Public() @Get('metrics') metrics(
    @Req() req: AuthedRequest,
    @Res() res: { status(n: number): { send(b: string): void }; setHeader(k: string, v: string): void },
  ) {
    if (!this.token) throw new NotFoundException();
    const h = req.headers.authorization;
    const presented = (Array.isArray(h) ? h[0] : h)?.replace(/^Bearer\s+/i, '');
    if (!tokenOk(presented, this.token)) {
      res.setHeader('WWW-Authenticate', 'Bearer');
      res.status(401).send('unauthorized\n');
      return;
    }
    res.setHeader('content-type', 'text/plain; version=0.0.4; charset=utf-8');
    res.status(200).send(render());
  }
}
