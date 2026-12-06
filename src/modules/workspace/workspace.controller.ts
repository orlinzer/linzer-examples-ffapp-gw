import {
  BadRequestException,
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
  Res,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { BlClient } from '../../client/bl.client';
import { buildForwardContext } from '../../common/forward-context';
import { AuthGuard, type AuthenticatedFastifyRequest } from '../auth/auth.guard';
import { IdempotencyInterceptor } from './idempotency.interceptor';

@ApiTags('Workspaces, Items, Media & Collaboration')
@Controller('api/v1')
export class WorkspaceController {
  constructor(@Inject(BlClient) private readonly blClient: BlClient) {}

  @Get('changelog')
  @ApiOperation({ summary: 'Release What is New changelog feed' })
  getChangelog(@Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('GET', '/internal/v1/changelog', { ctx: buildForwardContext(req) });
  }

  @Get('public/workspaces/:slug')
  @ApiOperation({ summary: 'Public workspace hub & public items feed for SSR/SEO' })
  getPublicHub(@Req() req: AuthenticatedFastifyRequest, @Param('slug') slug: string) {
    return this.blClient.forwardJson('GET', `/internal/v1/public/workspaces/${encodeURIComponent(slug)}`, {
      ctx: buildForwardContext(req),
    });
  }

  @Get('workspaces')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List workspaces the authenticated user belongs to' })
  listWorkspaces(@Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('GET', '/internal/v1/workspaces', { ctx: buildForwardContext(req) });
  }

  @Post('workspaces')
  @UseGuards(AuthGuard)
  @UseInterceptors(IdempotencyInterceptor)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create a multi-tenant workspace' })
  createWorkspace(@Req() req: AuthenticatedFastifyRequest, @Body() body: Record<string, unknown>) {
    return this.blClient.forwardJson('POST', '/internal/v1/workspaces', { body, ctx: buildForwardContext(req) });
  }

  @Patch('workspaces/:wid')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update workspace metadata or public hub visibility' })
  updateWorkspace(
    @Req() req: AuthenticatedFastifyRequest,
    @Param('wid') wid: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.blClient.forwardJson('PATCH', `/internal/v1/workspaces/${wid}`, {
      body,
      ctx: buildForwardContext(req),
    });
  }

  @Delete('workspaces/:wid')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Soft-delete a workspace' })
  deleteWorkspace(@Req() req: AuthenticatedFastifyRequest, @Param('wid') wid: string) {
    return this.blClient.forwardJson('DELETE', `/internal/v1/workspaces/${wid}`, { ctx: buildForwardContext(req) });
  }

  @Post('workspaces/:wid/invites')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create an expiring workspace membership invite' })
  inviteMember(
    @Req() req: AuthenticatedFastifyRequest,
    @Param('wid') wid: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.blClient.forwardJson('POST', `/internal/v1/workspaces/${wid}/invites`, {
      body,
      ctx: buildForwardContext(req),
    });
  }

  @Post('invites/:token/accept')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Accept a workspace invitation token' })
  acceptInvite(@Req() req: AuthenticatedFastifyRequest, @Param('token') token: string) {
    return this.blClient.forwardJson('POST', `/internal/v1/invites/${encodeURIComponent(token)}/accept`, {
      body: {},
      ctx: buildForwardContext(req),
    });
  }

  @Get('workspaces/:wid/items')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Search and cursor-paginate workspace items' })
  listItems(
    @Req() req: AuthenticatedFastifyRequest,
    @Param('wid') wid: string,
    @Query() query: Record<string, string | undefined>,
  ) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined) qs.set(k, v);
    }
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.blClient.forwardJson('GET', `/internal/v1/workspaces/${wid}/items${suffix}`, {
      ctx: buildForwardContext(req),
    });
  }

  @Post('workspaces/:wid/items')
  @UseGuards(AuthGuard)
  @UseInterceptors(IdempotencyInterceptor)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create a workspace item with sanitized Markdown and Idempotency-Key support' })
  async createItem(
    @Req() req: AuthenticatedFastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('wid') wid: string,
    @Body() body: Record<string, unknown>,
  ) {
    const item = await this.blClient.forwardJson<{ etag?: string }>('POST', `/internal/v1/workspaces/${wid}/items`, {
      body,
      ctx: buildForwardContext(req),
    });
    if (item?.etag) reply.header('etag', item.etag);
    return item;
  }

  @Get('workspaces/:wid/items/:id')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Fetch item detail and ETag' })
  async getItem(
    @Req() req: AuthenticatedFastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('wid') wid: string,
    @Param('id') id: string,
  ) {
    const item = await this.blClient.forwardJson<{ etag?: string }>(
      'GET',
      `/internal/v1/workspaces/${wid}/items/${id}`,
      { ctx: buildForwardContext(req) },
    );
    if (item?.etag) reply.header('etag', item.etag);
    return item;
  }

  @Patch('workspaces/:wid/items/:id')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update workspace item enforcing optimistic ETag (If-Match -> 412)' })
  async updateItem(
    @Req() req: AuthenticatedFastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('wid') wid: string,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
  ) {
    const ifMatch = typeof req.headers['if-match'] === 'string' ? req.headers['if-match'] : undefined;
    const updated = await this.blClient.forwardJson<{ etag?: string }>(
      'PATCH',
      `/internal/v1/workspaces/${wid}/items/${id}`,
      {
        body,
        ctx: buildForwardContext(req),
        extraHeaders: ifMatch ? { 'if-match': ifMatch } : undefined,
      },
    );
    if (updated?.etag) reply.header('etag', updated.etag);
    return updated;
  }

  @Delete('workspaces/:wid/items/:id')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Soft-delete item to workspace Recycle Bin' })
  softDeleteItem(@Req() req: AuthenticatedFastifyRequest, @Param('wid') wid: string, @Param('id') id: string) {
    return this.blClient.forwardJson('DELETE', `/internal/v1/workspaces/${wid}/items/${id}`, {
      ctx: buildForwardContext(req),
    });
  }

  @Get('workspaces/:wid/trash')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List soft-deleted items in workspace Recycle Bin' })
  listTrash(@Req() req: AuthenticatedFastifyRequest, @Param('wid') wid: string) {
    return this.blClient.forwardJson('GET', `/internal/v1/workspaces/${wid}/trash`, {
      ctx: buildForwardContext(req),
    });
  }

  @Post('workspaces/:wid/items/:id/restore')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Restore soft-deleted item from Trash' })
  restoreItem(@Req() req: AuthenticatedFastifyRequest, @Param('wid') wid: string, @Param('id') id: string) {
    return this.blClient.forwardJson('POST', `/internal/v1/workspaces/${wid}/items/${id}/restore`, {
      body: {},
      ctx: buildForwardContext(req),
    });
  }

  @Delete('workspaces/:wid/trash')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Permanently empty workspace Recycle Bin' })
  emptyTrash(@Req() req: AuthenticatedFastifyRequest, @Param('wid') wid: string) {
    return this.blClient.forwardJson('DELETE', `/internal/v1/workspaces/${wid}/trash`, {
      ctx: buildForwardContext(req),
    });
  }

  @Get('workspaces/:wid/saved-searches')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List saved search presets' })
  listSavedSearches(@Req() req: AuthenticatedFastifyRequest, @Param('wid') wid: string) {
    return this.blClient.forwardJson('GET', `/internal/v1/workspaces/${wid}/saved-searches`, {
      ctx: buildForwardContext(req),
    });
  }

  @Post('workspaces/:wid/saved-searches')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Save a search filter preset' })
  createSavedSearch(
    @Req() req: AuthenticatedFastifyRequest,
    @Param('wid') wid: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.blClient.forwardJson('POST', `/internal/v1/workspaces/${wid}/saved-searches`, {
      body,
      ctx: buildForwardContext(req),
    });
  }

  @Delete('workspaces/:wid/saved-searches/:sid')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Delete a saved search preset' })
  deleteSavedSearch(
    @Req() req: AuthenticatedFastifyRequest,
    @Param('wid') wid: string,
    @Param('sid') sid: string,
  ) {
    return this.blClient.forwardJson('DELETE', `/internal/v1/workspaces/${wid}/saved-searches/${sid}`, {
      ctx: buildForwardContext(req),
    });
  }

  @Get('workspaces/:wid/items/:id/comments')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List threaded item comments' })
  listComments(@Req() req: AuthenticatedFastifyRequest, @Param('wid') wid: string, @Param('id') id: string) {
    return this.blClient.forwardJson('GET', `/internal/v1/workspaces/${wid}/items/${id}/comments`, {
      ctx: buildForwardContext(req),
    });
  }

  @Post('workspaces/:wid/items/:id/comments')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Post item comment with @mentions' })
  createComment(
    @Req() req: AuthenticatedFastifyRequest,
    @Param('wid') wid: string,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.blClient.forwardJson('POST', `/internal/v1/workspaces/${wid}/items/${id}/comments`, {
      body,
      ctx: buildForwardContext(req),
    });
  }

  @Get('workspaces/:wid/items/:id/reactions')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List item emoji reactions' })
  listReactions(@Req() req: AuthenticatedFastifyRequest, @Param('wid') wid: string, @Param('id') id: string) {
    return this.blClient.forwardJson('GET', `/internal/v1/workspaces/${wid}/items/${id}/reactions`, {
      ctx: buildForwardContext(req),
    });
  }

  @Post('workspaces/:wid/items/:id/reactions')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Toggle item reaction emoji' })
  toggleReaction(
    @Req() req: AuthenticatedFastifyRequest,
    @Param('wid') wid: string,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.blClient.forwardJson('POST', `/internal/v1/workspaces/${wid}/items/${id}/reactions`, {
      body,
      ctx: buildForwardContext(req),
    });
  }

  @Get('workspaces/:wid/items/:id/activity')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List chronological item activity stream' })
  listActivity(@Req() req: AuthenticatedFastifyRequest, @Param('wid') wid: string, @Param('id') id: string) {
    return this.blClient.forwardJson('GET', `/internal/v1/workspaces/${wid}/items/${id}/activity`, {
      ctx: buildForwardContext(req),
    });
  }

  @Get('workspaces/:wid/items/:id/pdf')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Export workspace item as ISO-32000 PDF' })
  async exportPdf(
    @Req() req: AuthenticatedFastifyRequest,
    @Res() reply: FastifyReply,
    @Param('wid') wid: string,
    @Param('id') id: string,
  ) {
    const raw = await this.blClient.forwardRaw('GET', `/internal/v1/workspaces/${wid}/items/${id}/pdf`, {
      ctx: buildForwardContext(req),
    });
    reply.header('content-type', 'application/pdf');
    reply.header('content-disposition', `attachment; filename="item-${id}.pdf"`);
    reply.send(raw.buffer);
  }

  @Post('users/:uid/follow')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Follow user for follower-visibility items' })
  followUser(@Req() req: AuthenticatedFastifyRequest, @Param('uid') uid: string) {
    return this.blClient.forwardJson('POST', `/internal/v1/users/${uid}/follow`, {
      body: {},
      ctx: buildForwardContext(req),
    });
  }

  @Delete('users/:uid/follow')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Unfollow user' })
  unfollowUser(@Req() req: AuthenticatedFastifyRequest, @Param('uid') uid: string) {
    return this.blClient.forwardJson('DELETE', `/internal/v1/users/${uid}/follow`, {
      ctx: buildForwardContext(req),
    });
  }

  @Post('workspaces/:wid/media/presign')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create quarantined media upload target' })
  presignMedia(
    @Req() req: AuthenticatedFastifyRequest,
    @Param('wid') wid: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.blClient.forwardJson('POST', `/internal/v1/workspaces/${wid}/media/presign`, {
      body,
      ctx: buildForwardContext(req),
    });
  }

  @Put('workspaces/:wid/media/:id/upload')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Upload raw media bytes into MinIO quarantine bucket' })
  async uploadMedia(
    @Req() req: AuthenticatedFastifyRequest,
    @Param('wid') wid: string,
    @Param('id') id: string,
    @Body() raw: unknown,
  ) {
    const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(typeof raw === 'string' ? raw : '');
    if (buf.length === 0) {
      throw new BadRequestException('Empty media upload body.');
    }
    const contentType = typeof req.headers['content-type'] === 'string' ? req.headers['content-type'] : 'application/octet-stream';
    const res = await this.blClient.forwardRaw('PUT', `/internal/v1/workspaces/${wid}/media/${id}/upload`, {
      body: buf,
      contentType,
      ctx: buildForwardContext(req),
    });
    return JSON.parse(res.buffer.toString('utf8')) as unknown;
  }

  @Post('workspaces/:wid/media/:id/complete')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Trigger BullMQ media quarantine scan, EXIF strip & BlurHash generation' })
  completeMedia(@Req() req: AuthenticatedFastifyRequest, @Param('wid') wid: string, @Param('id') id: string) {
    return this.blClient.forwardJson('POST', `/internal/v1/workspaces/${wid}/media/${id}/complete`, {
      body: {},
      ctx: buildForwardContext(req),
    });
  }

  @Get('workspaces/:wid/media')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List media assets for workspace or item' })
  listMedia(
    @Req() req: AuthenticatedFastifyRequest,
    @Param('wid') wid: string,
    @Query('item_id') itemId?: string,
  ) {
    const qs = itemId ? `?item_id=${encodeURIComponent(itemId)}` : '';
    return this.blClient.forwardJson('GET', `/internal/v1/workspaces/${wid}/media${qs}`, {
      ctx: buildForwardContext(req),
    });
  }

  @Get('workspaces/:wid/media/:id/download')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Download clean malware-scanned & EXIF-stripped media (403 while quarantined or infected)' })
  async downloadMedia(
    @Req() req: AuthenticatedFastifyRequest,
    @Res() reply: FastifyReply,
    @Param('wid') wid: string,
    @Param('id') id: string,
  ) {
    const raw = await this.blClient.forwardRaw('GET', `/internal/v1/workspaces/${wid}/media/${id}/download`, {
      ctx: buildForwardContext(req),
    });
    const ct = raw.headers['content-type'];
    const cd = raw.headers['content-disposition'];
    if (typeof ct === 'string') reply.header('content-type', ct);
    if (typeof cd === 'string') reply.header('content-disposition', cd);
    reply.send(raw.buffer);
  }

  @Post('workspaces/:wid/imports')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Queue async CSV/JSON bulk item import via BullMQ' })
  createImport(
    @Req() req: AuthenticatedFastifyRequest,
    @Param('wid') wid: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.blClient.forwardJson('POST', `/internal/v1/workspaces/${wid}/imports`, {
      body,
      ctx: buildForwardContext(req),
    });
  }

  @Get('jobs/:id')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Poll async BullMQ import/export job status & progress' })
  getJob(@Req() req: AuthenticatedFastifyRequest, @Param('id') id: string) {
    return this.blClient.forwardJson('GET', `/internal/v1/jobs/${id}`, {
      ctx: buildForwardContext(req),
    });
  }
}
