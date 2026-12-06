import { Controller, Get, HttpCode, Inject, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { BlClient } from '../../client/bl.client';
import { buildForwardContext } from '../../common/forward-context';
import { AuthGuard, type AuthenticatedFastifyRequest } from '../auth/auth.guard';
import { RealtimeService } from './realtime.service';

@ApiTags('Realtime WebSocket & SSE')
@Controller('api/v1')
export class RealtimeController {
  constructor(
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
    @Inject(BlClient) private readonly blClient: BlClient,
  ) {}

  @Post('auth/ws-ticket')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Issue short-lived (60s) ticket for WebSocket Desktop/Mobile connections' })
  issueTicket(@Req() req: AuthenticatedFastifyRequest) {
    return this.realtime.issueWsTicket(req.authUser!.sub, req.authUser!.is_admin);
  }

  @Get('workspaces/:wid/events')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Server-Sent Events fallback stream for workspace updates' })
  async streamEvents(
    @Req() req: AuthenticatedFastifyRequest,
    @Res() reply: FastifyReply,
    @Param('wid') wid: string,
  ) {
    await this.blClient.forwardJson(
      'GET',
      `/internal/v1/workspaces/${encodeURIComponent(wid)}/rbac-check?action=workspace:read`,
      { ctx: buildForwardContext(req) },
    );

    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
    });
    reply.raw.write(': connected\n\n');

    const unsubscribe = this.realtime.subscribeSse(wid, (ev) => {
      reply.raw.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
    });
    const pingTimer = setInterval(() => {
      reply.raw.write(': ping\n\n');
    }, 25_000);

    req.raw.on('close', () => {
      clearInterval(pingTimer);
      unsubscribe();
    });
  }
}
