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
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { BlClient } from '../../client/bl.client';
import { buildForwardContext } from '../../common/forward-context';
import { AuthGuard, type AuthenticatedFastifyRequest } from '../auth/auth.guard';
import { JwksVerifierService } from '../auth/jwks-verifier.service';

@ApiTags('Security, Notifications, Compliance & Support (Stage 4)')
@Controller('api/v1')
export class Stage4Controller {
  constructor(
    @Inject(BlClient) private readonly blClient: BlClient,
    @Inject(JwksVerifierService) private readonly jwksVerifier: JwksVerifierService,
  ) {}

  private async attachOptionalAuth(req: AuthenticatedFastifyRequest): Promise<void> {
    if (req.authUser) return;
    const authHeader = req.headers.authorization;
    const token =
      typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : req.cookies?.['ffapp_access'];
    if (!token) return;
    const claims = await this.jwksVerifier.verifyToken(token).catch(() => null);
    if (claims) {
      req.authUser = claims;
    }
  }

  @Get('consent')
  @ApiOperation({ summary: 'Read current cookie & privacy consent choices' })
  async getConsent(@Req() req: AuthenticatedFastifyRequest, @Query('anon_subject_id') anonId?: string) {
    await this.attachOptionalAuth(req);
    const qs = anonId ? `?anon_subject_id=${encodeURIComponent(anonId)}` : '';
    return this.blClient.forwardJson('GET', `/internal/v1/consent${qs}`, { ctx: buildForwardContext(req) });
  }

  @Put('consent')
  @ApiOperation({ summary: 'Persist granular cookie & tracking consent choices' })
  async upsertConsent(@Req() req: AuthenticatedFastifyRequest, @Body() body: unknown) {
    await this.attachOptionalAuth(req);
    return this.blClient.forwardJson('PUT', '/internal/v1/consent', { body, ctx: buildForwardContext(req) });
  }

  @Get('legal/current')
  @ApiOperation({ summary: 'Fetch active Terms of Service & Privacy Policy documents and acceptance state' })
  async getLegalCurrent(@Req() req: AuthenticatedFastifyRequest) {
    await this.attachOptionalAuth(req);
    return this.blClient.forwardJson('GET', '/internal/v1/legal/current', { ctx: buildForwardContext(req) });
  }

  @Post('legal/accept')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Accept current legal document versions with audit record' })
  acceptLegal(@Req() req: AuthenticatedFastifyRequest, @Body() body: unknown) {
    return this.blClient.forwardJson('POST', '/internal/v1/legal/accept', { body, ctx: buildForwardContext(req) });
  }

  @Get('licenses')
  @ApiOperation({ summary: 'List open-source software attribution & SBOM entries' })
  getLicenses(@Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('GET', '/internal/v1/licenses', { ctx: buildForwardContext(req) });
  }

  @Post('reports')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Submit a UGC safety/abuse moderation report' })
  createReport(@Req() req: AuthenticatedFastifyRequest, @Body() body: unknown) {
    return this.blClient.forwardJson('POST', '/internal/v1/reports', { body, ctx: buildForwardContext(req) });
  }

  @Post('users/:uid/block')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Block a user from interactions' })
  blockUser(@Req() req: AuthenticatedFastifyRequest, @Param('uid') uid: string) {
    return this.blClient.forwardJson('POST', `/internal/v1/users/${encodeURIComponent(uid)}/block`, {
      body: {},
      ctx: buildForwardContext(req),
    });
  }

  @Delete('users/:uid/block')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Unblock a user' })
  unblockUser(@Req() req: AuthenticatedFastifyRequest, @Param('uid') uid: string) {
    return this.blClient.forwardJson('DELETE', `/internal/v1/users/${encodeURIComponent(uid)}/block`, {
      ctx: buildForwardContext(req),
    });
  }

  @Post('support/tickets')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Submit a support ticket with automatic trace_id & runtime metadata' })
  createSupportTicket(@Req() req: AuthenticatedFastifyRequest, @Body() body: unknown) {
    return this.blClient.forwardJson('POST', '/internal/v1/support/tickets', {
      body,
      ctx: buildForwardContext(req),
    });
  }

  @Get('faq')
  @ApiOperation({ summary: 'Search localized Help Center FAQ articles via PostgreSQL full-text search' })
  searchFaq(@Req() req: AuthenticatedFastifyRequest, @Query('q') q?: string, @Query('locale') locale?: string) {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (locale) params.set('locale', locale);
    const qs = params.toString();
    return this.blClient.forwardJson('GET', `/internal/v1/faq${qs ? `?${qs}` : ''}`, {
      ctx: buildForwardContext(req),
    });
  }

  @Get('status')
  @ApiOperation({ summary: 'Public platform status & incident history feed' })
  getPublicStatus(@Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('GET', '/internal/v1/status', { ctx: buildForwardContext(req) });
  }

  @Get('notifications')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List persistent in-app notification inbox & unread badge count' })
  listNotifications(@Req() req: AuthenticatedFastifyRequest, @Query('unread_only') unreadOnly?: string) {
    const qs = unreadOnly ? `?unread_only=${encodeURIComponent(unreadOnly)}` : '';
    return this.blClient.forwardJson('GET', `/internal/v1/notifications${qs}`, { ctx: buildForwardContext(req) });
  }

  @Patch('notifications/:nid')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Mark single notification read or unread' })
  markNotificationRead(@Req() req: AuthenticatedFastifyRequest, @Param('nid') nid: string, @Body() body: unknown) {
    return this.blClient.forwardJson('PATCH', `/internal/v1/notifications/${encodeURIComponent(nid)}`, {
      body,
      ctx: buildForwardContext(req),
    });
  }

  @Post('notifications/read-all')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Mark all unread inbox notifications as read' })
  markAllRead(@Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('POST', '/internal/v1/notifications/read-all', {
      body: {},
      ctx: buildForwardContext(req),
    });
  }

  @Get('notifications/preferences')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get notification channel rules, quiet hours, and RFC 8058 unsubscribe URL' })
  getNotifPrefs(@Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('GET', '/internal/v1/notifications/preferences', {
      ctx: buildForwardContext(req),
    });
  }

  @Put('notifications/preferences')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update notification channel rules, quiet hours, and marketing opt-out' })
  updateNotifPrefs(@Req() req: AuthenticatedFastifyRequest, @Body() body: unknown) {
    return this.blClient.forwardJson('PUT', '/internal/v1/notifications/preferences', {
      body,
      ctx: buildForwardContext(req),
    });
  }

  @Get('push-tokens/vapid-public-key')
  @ApiOperation({ summary: 'Fetch runtime Web Push VAPID public key' })
  getVapidKey(@Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('GET', '/internal/v1/push-tokens/vapid-public-key', {
      ctx: buildForwardContext(req),
    });
  }

  @Get('push-tokens')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List registered device push tokens for authenticated user' })
  listPushTokens(@Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('GET', '/internal/v1/push-tokens', { ctx: buildForwardContext(req) });
  }

  @Post('push-tokens')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Register Web Push (VAPID) / APNs / FCM token' })
  registerPushToken(@Req() req: AuthenticatedFastifyRequest, @Body() body: unknown) {
    return this.blClient.forwardJson('POST', '/internal/v1/push-tokens', { body, ctx: buildForwardContext(req) });
  }

  @Delete('push-tokens/:tid')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Revoke a device push token' })
  revokePushToken(@Req() req: AuthenticatedFastifyRequest, @Param('tid') tid: string) {
    return this.blClient.forwardJson('DELETE', `/internal/v1/push-tokens/${encodeURIComponent(tid)}`, {
      ctx: buildForwardContext(req),
    });
  }

  @Post('unsubscribe/:token')
  @HttpCode(200)
  @ApiOperation({ summary: 'RFC 8058 one-click email unsubscribe endpoint without authentication required' })
  oneClickUnsubscribe(@Req() req: AuthenticatedFastifyRequest, @Param('token') token: string) {
    return this.blClient.forwardJson('POST', `/internal/v1/unsubscribe/${encodeURIComponent(token)}`, {
      body: {},
      ctx: buildForwardContext(req),
    });
  }

  @Post('webhooks/email-bounce')
  @HttpCode(200)
  @ApiOperation({ summary: 'Signed inbound email hard-bounce webhook with replay deduplication' })
  emailBounceWebhook(@Req() req: AuthenticatedFastifyRequest, @Body() body: unknown) {
    const sig = typeof req.headers['x-webhook-signature'] === 'string' ? req.headers['x-webhook-signature'] : '';
    return this.blClient.forwardJson('POST', '/internal/v1/webhooks/email-bounce', {
      body,
      ctx: buildForwardContext(req),
      extraHeaders: sig ? { 'x-webhook-signature': sig } : undefined,
    });
  }

  @Post('webhooks/inbound')
  @HttpCode(200)
  @ApiOperation({ summary: 'Signed inbound provider webhook with HMAC verification & replay deduplication' })
  inboundWebhook(@Req() req: AuthenticatedFastifyRequest, @Body() body: unknown) {
    const sig = typeof req.headers['x-webhook-signature'] === 'string' ? req.headers['x-webhook-signature'] : '';
    return this.blClient.forwardJson('POST', '/internal/v1/webhooks/inbound', {
      body,
      ctx: buildForwardContext(req),
      extraHeaders: sig ? { 'x-webhook-signature': sig } : undefined,
    });
  }

  @Post('dev/simulators/push')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Dev-only push/channel fallback simulator (disabled in production)' })
  simPush(@Req() req: AuthenticatedFastifyRequest, @Body() body: unknown) {
    return this.blClient.forwardJson('POST', '/internal/v1/dev/simulators/push', {
      body,
      ctx: buildForwardContext(req),
    });
  }

  @Post('dev/simulators/email-bounce')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Dev-only email hard-bounce simulator (disabled in production)' })
  simEmailBounce(@Req() req: AuthenticatedFastifyRequest, @Body() body: unknown) {
    return this.blClient.forwardJson('POST', '/internal/v1/dev/simulators/email-bounce', {
      body,
      ctx: buildForwardContext(req),
    });
  }

  @Get('workspaces/:wid/api-keys')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List scoped API keys for workspace' })
  listApiKeys(@Req() req: AuthenticatedFastifyRequest, @Param('wid') wid: string) {
    return this.blClient.forwardJson('GET', `/internal/v1/workspaces/${encodeURIComponent(wid)}/api-keys`, {
      ctx: buildForwardContext(req),
    });
  }

  @Post('workspaces/:wid/api-keys')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create scoped revocable workspace API key' })
  createApiKey(@Req() req: AuthenticatedFastifyRequest, @Param('wid') wid: string, @Body() body: unknown) {
    return this.blClient.forwardJson('POST', `/internal/v1/workspaces/${encodeURIComponent(wid)}/api-keys`, {
      body,
      ctx: buildForwardContext(req),
    });
  }

  @Delete('workspaces/:wid/api-keys/:kid')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Revoke workspace API key' })
  revokeApiKey(@Req() req: AuthenticatedFastifyRequest, @Param('wid') wid: string, @Param('kid') kid: string) {
    return this.blClient.forwardJson(
      'DELETE',
      `/internal/v1/workspaces/${encodeURIComponent(wid)}/api-keys/${encodeURIComponent(kid)}`,
      { ctx: buildForwardContext(req) },
    );
  }

  @Get('workspaces/:wid/webhooks')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List outbound webhooks for workspace' })
  listWebhooks(@Req() req: AuthenticatedFastifyRequest, @Param('wid') wid: string) {
    return this.blClient.forwardJson('GET', `/internal/v1/workspaces/${encodeURIComponent(wid)}/webhooks`, {
      ctx: buildForwardContext(req),
    });
  }

  @Post('workspaces/:wid/webhooks')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create outbound SSRF-protected HMAC webhook' })
  createWebhook(@Req() req: AuthenticatedFastifyRequest, @Param('wid') wid: string, @Body() body: unknown) {
    return this.blClient.forwardJson('POST', `/internal/v1/workspaces/${encodeURIComponent(wid)}/webhooks`, {
      body,
      ctx: buildForwardContext(req),
    });
  }

  @Patch('workspaces/:wid/webhooks/:whid')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update outbound webhook configuration' })
  updateWebhook(
    @Req() req: AuthenticatedFastifyRequest,
    @Param('wid') wid: string,
    @Param('whid') whid: string,
    @Body() body: unknown,
  ) {
    return this.blClient.forwardJson(
      'PATCH',
      `/internal/v1/workspaces/${encodeURIComponent(wid)}/webhooks/${encodeURIComponent(whid)}`,
      { body, ctx: buildForwardContext(req) },
    );
  }

  @Delete('workspaces/:wid/webhooks/:whid')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Delete outbound webhook' })
  deleteWebhook(@Req() req: AuthenticatedFastifyRequest, @Param('wid') wid: string, @Param('whid') whid: string) {
    return this.blClient.forwardJson(
      'DELETE',
      `/internal/v1/workspaces/${encodeURIComponent(wid)}/webhooks/${encodeURIComponent(whid)}`,
      { ctx: buildForwardContext(req) },
    );
  }

  @Get('admin/moderation')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'System Admin: list UGC moderation queue' })
  adminModeration(@Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('GET', '/internal/v1/admin/moderation', { ctx: buildForwardContext(req) });
  }

  @Post('admin/moderation/:id/resolve')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'System Admin: resolve or dismiss a UGC report' })
  adminResolveModeration(@Req() req: AuthenticatedFastifyRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.blClient.forwardJson('POST', `/internal/v1/admin/moderation/${encodeURIComponent(id)}/resolve`, {
      body,
      ctx: buildForwardContext(req),
    });
  }

  @Get('admin/dlq')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'System Admin: list failed dead-letter queue jobs' })
  adminDlq(@Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('GET', '/internal/v1/admin/dlq', { ctx: buildForwardContext(req) });
  }

  @Post('admin/dlq/:id/replay')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'System Admin: replay a failed DLQ job' })
  adminReplayDlq(@Req() req: AuthenticatedFastifyRequest, @Param('id') id: string) {
    return this.blClient.forwardJson('POST', `/internal/v1/admin/dlq/${encodeURIComponent(id)}/replay`, {
      body: {},
      ctx: buildForwardContext(req),
    });
  }
}
