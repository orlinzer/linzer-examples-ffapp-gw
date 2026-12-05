import '@fastify/cookie';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { BlClient, type InternalForwardContext } from '../../client/bl.client';
import { clearAuthCookies } from './auth.controller';
import { AuthGuard, type AuthenticatedFastifyRequest } from './auth.guard';

function forwardCtx(req: AuthenticatedFastifyRequest): InternalForwardContext {
  return {
    requestId: typeof req.headers['x-request-id'] === 'string' ? req.headers['x-request-id'] : req.id,
    traceparent: typeof req.headers['traceparent'] === 'string' ? req.headers['traceparent'] : undefined,
    userId: req.authUser?.sub,
    sessionId: req.authUser?.sid,
    isAdmin: req.authUser?.is_admin,
    clientIp: req.ip || '127.0.0.1',
    userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : 'unknown',
  };
}

@ApiTags('Account & RBAC')
@Controller('api/v1')
export class AccountController {
  constructor(@Inject(BlClient) private readonly blClient: BlClient) {}

  @Get('me')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Return authenticated user profile, memberships & MFA status' })
  @ApiResponse({ status: 200, description: 'Authenticated user profile' })
  getMe(@Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('GET', '/internal/v1/me', { ctx: forwardCtx(req) });
  }

  @Patch('me')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update profile, preferences, notifications or trigger email change' })
  @ApiResponse({ status: 200, description: 'Updated profile' })
  updateMe(@Body() body: unknown, @Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('PATCH', '/internal/v1/me', { body, ctx: forwardCtx(req) });
  }

  @Get('me/sessions')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List active sessions and devices for the current user' })
  @ApiResponse({ status: 200, description: 'Active session list' })
  listSessions(@Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('GET', '/internal/v1/me/sessions', { ctx: forwardCtx(req) });
  }

  @Delete('me/sessions/:id')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Revoke a single device session or use id=all to Sign Out Everywhere' })
  @ApiResponse({ status: 200, description: 'Session(s) revoked' })
  revokeSession(
    @Param('id') id: string,
    @Req() req: AuthenticatedFastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    if (id === 'all' || id === req.authUser?.sid) {
      clearAuthCookies(reply);
    }
    return this.blClient.forwardJson('DELETE', `/internal/v1/me/sessions/${encodeURIComponent(id)}`, {
      ctx: forwardCtx(req),
    });
  }

  @Get('me/identities')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List linked external OAuth identities' })
  @ApiResponse({ status: 200, description: 'Linked identities' })
  listIdentities(@Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('GET', '/internal/v1/me/identities', { ctx: forwardCtx(req) });
  }

  @Post('me/identities')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Link an additional external OAuth identity' })
  @ApiResponse({ status: 201, description: 'Identity linked' })
  linkIdentity(@Body() body: unknown, @Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('POST', '/internal/v1/me/identities', { body, ctx: forwardCtx(req) });
  }

  @Delete('me/identities/:id')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Unlink an external identity (blocks removing sole credential)' })
  @ApiResponse({ status: 200, description: 'Identity unlinked' })
  unlinkIdentity(@Param('id') id: string, @Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('DELETE', `/internal/v1/me/identities/${encodeURIComponent(id)}`, {
      ctx: forwardCtx(req),
    });
  }

  @Post('me/export')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Trigger async BullMQ GDPR JSON/CSV portability export' })
  @ApiResponse({ status: 201, description: 'Export job status returned' })
  startExport(@Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('POST', '/internal/v1/me/export', { body: {}, ctx: forwardCtx(req) });
  }

  @Get('me/export/:id')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Check GDPR export job status & download payloads' })
  @ApiResponse({ status: 200, description: 'GDPR export job result' })
  getExport(@Param('id') id: string, @Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('GET', `/internal/v1/me/export/${encodeURIComponent(id)}`, {
      ctx: forwardCtx(req),
    });
  }

  @Delete('me')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Self-service in-app account deletion & PII purge' })
  @ApiResponse({ status: 200, description: 'Account deleted' })
  async deleteMe(@Req() req: AuthenticatedFastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const res = await this.blClient.forwardJson('DELETE', '/internal/v1/me', { ctx: forwardCtx(req) });
    clearAuthCookies(reply);
    return res;
  }

  @Post('account-deletion/request')
  @HttpCode(200)
  @ApiOperation({ summary: 'Public unauthenticated account deletion confirmation request' })
  @ApiResponse({ status: 200, description: 'Deletion confirmation token dispatched via Mailpit' })
  requestPublicDeletion(@Body() body: unknown, @Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('POST', '/internal/v1/account-deletion/request', {
      body,
      ctx: forwardCtx(req),
    });
  }

  @Post('account-deletion/confirm')
  @HttpCode(200)
  @ApiOperation({ summary: 'Confirm public account deletion request via single-use token' })
  @ApiResponse({ status: 200, description: 'Account deleted via public confirmation flow' })
  async confirmPublicDeletion(
    @Body() body: unknown,
    @Req() req: AuthenticatedFastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const res = await this.blClient.forwardJson('POST', '/internal/v1/account-deletion/confirm', {
      body,
      ctx: forwardCtx(req),
    });
    clearAuthCookies(reply);
    return res;
  }

  @Get('workspaces/:wid/rbac-check')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Verify server-side RBAC/ABAC authorization on a workspace action' })
  @ApiResponse({ status: 200, description: 'Permission allowed' })
  @ApiResponse({ status: 403, description: 'Forbidden by RBAC/ABAC matrix' })
  checkWorkspaceRbac(
    @Param('wid') wid: string,
    @Query('action') action: string,
    @Req() req: AuthenticatedFastifyRequest,
  ) {
    return this.blClient.forwardJson(
      'GET',
      `/internal/v1/workspaces/${encodeURIComponent(wid)}/rbac-check?action=${encodeURIComponent(action || '')}`,
      { ctx: forwardCtx(req) },
    );
  }
}
