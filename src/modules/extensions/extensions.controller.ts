import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FastifyRequest } from 'fastify';
import { BlClient } from '../../client/bl.client';
import { buildForwardContext } from '../../common/forward-context';
import { AuthGuard, type AuthenticatedFastifyRequest } from '../auth/auth.guard';

@ApiTags('Native Extensions, Geo, Calendar & Attribution (Stage 8)')
@Controller('api/v1')
export class ExtensionsController {
  constructor(@Inject(BlClient) private readonly blClient: BlClient) {}

  @Post('workspaces/:wid/items/:id/location')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Tag workspace item with PostGIS coordinates (FR-UX-013, TEC-023)' })
  tagLocation(
    @Req() req: AuthenticatedFastifyRequest,
    @Param('wid') wid: string,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.blClient.forwardJson(
      'POST',
      `/internal/v1/workspaces/${encodeURIComponent(wid)}/items/${encodeURIComponent(id)}/location`,
      { body, ctx: buildForwardContext(req) },
    );
  }

  @Get('workspaces/:wid/geo/nearby')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Run tenant-scoped PostGIS radius proximity query (FR-UX-013, TEC-023)' })
  nearbyItems(
    @Req() req: AuthenticatedFastifyRequest,
    @Param('wid') wid: string,
    @Query('lat') lat = '37.7749',
    @Query('lng') lng = '-122.4194',
    @Query('radius_km') radiusKm = '10',
  ) {
    return this.blClient.forwardJson(
      'GET',
      `/internal/v1/workspaces/${encodeURIComponent(wid)}/geo/nearby?lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}&radius_km=${encodeURIComponent(radiusKm)}`,
      { ctx: buildForwardContext(req) },
    );
  }

  @Post('workspaces/:wid/calendar/ics')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Generate RFC 5545 .ics calendar payload with RRULE expansion (FR-UX-014)' })
  calendarIcs(
    @Req() req: AuthenticatedFastifyRequest,
    @Param('wid') wid: string,
    @Body() body: unknown,
  ) {
    return this.blClient.forwardJson(
      'POST',
      `/internal/v1/workspaces/${encodeURIComponent(wid)}/calendar/ics`,
      { body, ctx: buildForwardContext(req) },
    );
  }

  @Post('workspaces/:wid/voice/transcribe')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Transcribe voice dictation or audio note (FR-UX-026, TEC-023)' })
  transcribeVoice(
    @Req() req: AuthenticatedFastifyRequest,
    @Param('wid') wid: string,
    @Body() body: unknown,
  ) {
    return this.blClient.forwardJson(
      'POST',
      `/internal/v1/workspaces/${encodeURIComponent(wid)}/voice/transcribe`,
      { body, ctx: buildForwardContext(req) },
    );
  }

  @Post('attribution/create')
  @HttpCode(201)
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create deferred deep-link invite attribution token (FR-COMP-008)' })
  createAttribution(@Req() req: AuthenticatedFastifyRequest, @Body() body: unknown) {
    return this.blClient.forwardJson('POST', '/internal/v1/attribution/create', {
      body,
      ctx: buildForwardContext(req),
    });
  }

  @Post('attribution/claim')
  @HttpCode(200)
  @ApiOperation({ summary: 'Idempotently claim deferred invite/referral attribution token on first launch (FR-COMP-008)' })
  claimAttribution(@Req() req: FastifyRequest, @Body() body: unknown) {
    return this.blClient.forwardJson('POST', '/internal/v1/attribution/claim', {
      body,
      ctx: buildForwardContext(req as AuthenticatedFastifyRequest),
    });
  }
}
