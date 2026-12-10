import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { BlClient } from '../../client/bl.client';
import { buildForwardContext } from '../../common/forward-context';
import { AuthGuard, type AuthenticatedFastifyRequest } from '../auth/auth.guard';
import { RateLimit } from '../auth/rate-limit.guard';

@ApiTags('AI Assistant & Tenant RAG (Stage 7A)')
@Controller('api/v1/workspaces/:wid/ai')
@UseGuards(AuthGuard)
@ApiBearerAuth()
export class AiController {
  constructor(@Inject(BlClient) private readonly blClient: BlClient) {}

  @Get('settings')
  @ApiOperation({ summary: 'Return active AI inference provider disclosure, EU AI Act Art 50 notice & token quota' })
  getSettings(@Req() req: AuthenticatedFastifyRequest, @Param('wid') wid: string) {
    return this.blClient.forwardJson('GET', `/internal/v1/workspaces/${encodeURIComponent(wid)}/ai/settings`, {
      ctx: buildForwardContext(req),
    });
  }

  @Get('threads')
  @ApiOperation({ summary: 'List AI conversation threads for current user and workspace' })
  listThreads(@Req() req: AuthenticatedFastifyRequest, @Param('wid') wid: string) {
    return this.blClient.forwardJson('GET', `/internal/v1/workspaces/${encodeURIComponent(wid)}/ai/threads`, {
      ctx: buildForwardContext(req),
    });
  }

  @Get('threads/:tid')
  @ApiOperation({ summary: 'Load ordered messages and citations for an AI thread' })
  getThreadMessages(
    @Req() req: AuthenticatedFastifyRequest,
    @Param('wid') wid: string,
    @Param('tid') tid: string,
  ) {
    return this.blClient.forwardJson(
      'GET',
      `/internal/v1/workspaces/${encodeURIComponent(wid)}/ai/threads/${encodeURIComponent(tid)}`,
      { ctx: buildForwardContext(req) },
    );
  }

  @Delete('threads/:tid')
  @ApiOperation({ summary: 'Permanently delete an AI chat thread and message history (NFR-PRV-002 / FR-AI-002)' })
  deleteThread(
    @Req() req: AuthenticatedFastifyRequest,
    @Param('wid') wid: string,
    @Param('tid') tid: string,
  ) {
    return this.blClient.forwardJson(
      'DELETE',
      `/internal/v1/workspaces/${encodeURIComponent(wid)}/ai/threads/${encodeURIComponent(tid)}`,
      { ctx: buildForwardContext(req) },
    );
  }

  @Get('approvals')
  @ApiOperation({ summary: 'List HITL tool approval requests for workspace AI assistant' })
  listApprovals(@Req() req: AuthenticatedFastifyRequest, @Param('wid') wid: string) {
    return this.blClient.forwardJson('GET', `/internal/v1/workspaces/${encodeURIComponent(wid)}/ai/approvals`, {
      ctx: buildForwardContext(req),
    });
  }

  @Post('approvals/:aid')
  @ApiOperation({ summary: 'Approve or reject a pending HITL write tool call (FR-AI-003)' })
  decideApproval(
    @Req() req: AuthenticatedFastifyRequest,
    @Param('wid') wid: string,
    @Param('aid') aid: string,
    @Body() body: unknown,
  ) {
    return this.blClient.forwardJson(
      'POST',
      `/internal/v1/workspaces/${encodeURIComponent(wid)}/ai/approvals/${encodeURIComponent(aid)}`,
      { body, ctx: buildForwardContext(req) },
    );
  }

  @Post('messages/:mid/feedback')
  @ApiOperation({ summary: 'Submit thumbs-up (+1) or thumbs-down (-1) quality feedback (FR-AI-005)' })
  submitFeedback(
    @Req() req: AuthenticatedFastifyRequest,
    @Param('wid') wid: string,
    @Param('mid') mid: string,
    @Body() body: unknown,
  ) {
    return this.blClient.forwardJson(
      'POST',
      `/internal/v1/workspaces/${encodeURIComponent(wid)}/ai/messages/${encodeURIComponent(mid)}/feedback`,
      { body, ctx: buildForwardContext(req) },
    );
  }

  @Post('reindex')
  @ApiOperation({ summary: 'Re-index workspace items into pgvector + FTS chunks' })
  reindex(@Req() req: AuthenticatedFastifyRequest, @Param('wid') wid: string) {
    return this.blClient.forwardJson('POST', `/internal/v1/workspaces/${encodeURIComponent(wid)}/ai/reindex`, {
      body: {},
      ctx: buildForwardContext(req),
    });
  }

  @Post('chat')
  @RateLimit({ max: 20, windowSec: 60 })
  @ApiProduces('text/event-stream')
  @ApiOperation({ summary: 'Stream tenant-isolated RAG AI response over SSE with provenance & citations (FR-AI-001/004/005)' })
  async streamChat(
    @Req() req: AuthenticatedFastifyRequest,
    @Res() reply: FastifyReply,
    @Param('wid') wid: string,
    @Body() body: unknown,
  ) {
    const stream = await this.blClient.forwardSsePost(
      `/internal/v1/workspaces/${encodeURIComponent(wid)}/ai/chat`,
      body,
      buildForwardContext(req),
    );

    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      'x-accel-buffering': 'no',
    });

    let closed = false;
    req.raw.on('close', () => {
      closed = true;
    });

    for await (const chunk of stream) {
      if (closed) break;
      reply.raw.write(chunk);
    }

    if (!closed) {
      reply.raw.end();
    }
  }
}
