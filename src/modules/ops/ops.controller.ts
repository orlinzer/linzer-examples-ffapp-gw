import {
  Body,
  Controller,
  Get,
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
import { ClientVersionGuard } from '../../common/client-version.guard';
import { buildForwardContext } from '../../common/forward-context';
import { AuthGuard, type AuthenticatedFastifyRequest } from '../auth/auth.guard';

@ApiTags('Operations, Flags, Analytics & Replays (Stage 6)')
@Controller('api/v1')
@UseGuards(AuthGuard)
@ApiBearerAuth()
export class OpsController {
  constructor(
    @Inject(BlClient) private readonly blClient: BlClient,
    @Inject(ClientVersionGuard) private readonly clientVersionGuard: ClientVersionGuard,
  ) {}

  @Post('analytics/events')
  @ApiOperation({ summary: 'Ingest consent-gated, PII-scrubbed product analytics event (NFR-PRV-004)' })
  trackEvent(@Req() req: AuthenticatedFastifyRequest, @Body() body: unknown) {
    return this.blClient.forwardJson('POST', '/internal/v1/analytics/events', {
      body,
      ctx: buildForwardContext(req),
    });
  }

  @Post('replays')
  @ApiOperation({ summary: 'Ingest consent-gated, PII-masked session replay segment (NFR-PRV-004)' })
  createReplay(@Req() req: AuthenticatedFastifyRequest, @Body() body: unknown) {
    return this.blClient.forwardJson('POST', '/internal/v1/replays', {
      body,
      ctx: buildForwardContext(req),
    });
  }

  @Get('admin/flags')
  @ApiOperation({ summary: 'System Admin: list persisted feature flags and rollout percentages' })
  listFlags(@Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('GET', '/internal/v1/admin/flags', {
      ctx: buildForwardContext(req),
    });
  }

  @Patch('admin/flags/:key')
  @ApiOperation({ summary: 'System Admin: update feature flag rollout/enabled status and invalidate cache' })
  updateFlag(
    @Req() req: AuthenticatedFastifyRequest,
    @Param('key') key: string,
    @Body() body: unknown,
  ) {
    return this.blClient.forwardJson('PATCH', `/internal/v1/admin/flags/${encodeURIComponent(key)}`, {
      body,
      ctx: buildForwardContext(req),
    });
  }

  @Put('admin/min-versions')
  @ApiOperation({ summary: 'System Admin: update minimum supported client versions for 426 force-update gate' })
  async updateMinVersions(@Req() req: AuthenticatedFastifyRequest, @Body() body: unknown) {
    const res = await this.blClient.forwardJson('PUT', '/internal/v1/admin/min-versions', {
      body,
      ctx: buildForwardContext(req),
    });
    this.clientVersionGuard.invalidateCache();
    return res;
  }

  @Get('admin/analytics/summary')
  @ApiOperation({ summary: 'System Admin: view aggregated analytics event summary' })
  getAnalyticsSummary(@Req() req: AuthenticatedFastifyRequest, @Query('days') days?: string) {
    const qs = days ? `?days=${encodeURIComponent(days)}` : '';
    return this.blClient.forwardJson('GET', `/internal/v1/admin/analytics/summary${qs}`, {
      ctx: buildForwardContext(req),
    });
  }

  @Get('admin/replays')
  @ApiOperation({ summary: 'System Admin: inspect PII-masked session replay metadata and sanitized events' })
  listReplays(@Req() req: AuthenticatedFastifyRequest, @Query('limit') limit?: string) {
    const qs = limit ? `?limit=${encodeURIComponent(limit)}` : '';
    return this.blClient.forwardJson('GET', `/internal/v1/admin/replays${qs}`, {
      ctx: buildForwardContext(req),
    });
  }

  @Post('admin/retention/run')
  @ApiOperation({ summary: 'System Admin: run database retention cleanup job (NFR-PRV-003)' })
  runRetention(@Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('POST', '/internal/v1/admin/retention/run', {
      body: {},
      ctx: buildForwardContext(req),
    });
  }
}
