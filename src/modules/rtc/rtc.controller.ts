import { Body, Controller, Get, HttpCode, Inject, Param, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { BlClient } from '../../client/bl.client';
import { buildForwardContext } from '../../common/forward-context';
import { AuthGuard, type AuthenticatedFastifyRequest } from '../auth/auth.guard';

@ApiTags('WebRTC Real-Time Rooms (Stage 7B)')
@Controller('api/v1/workspaces/:wid/rtc')
@UseGuards(AuthGuard)
@ApiBearerAuth()
export class RtcController {
  constructor(@Inject(BlClient) private readonly blClient: BlClient) {}

  @Get('rooms')
  @ApiOperation({ summary: 'List active WebRTC rooms in workspace (FR-RTC-003)' })
  listRooms(@Req() req: AuthenticatedFastifyRequest, @Param('wid') wid: string) {
    return this.blClient.forwardJson('GET', `/internal/v1/workspaces/${encodeURIComponent(wid)}/rtc/rooms`, {
      ctx: buildForwardContext(req),
    });
  }

  @Post('rooms')
  @ApiOperation({ summary: 'Create a WebRTC room mapped to LiveKit SFU & coturn (ARC-012)' })
  createRoom(@Req() req: AuthenticatedFastifyRequest, @Param('wid') wid: string, @Body() body: unknown) {
    return this.blClient.forwardJson('POST', `/internal/v1/workspaces/${encodeURIComponent(wid)}/rtc/rooms`, {
      body,
      ctx: buildForwardContext(req),
    });
  }

  @Post('rooms/:id/token')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Issue LiveKit room JWT, ephemeral coturn HMAC credentials & late-joiner recording banner (ARC-012, FR-RTC-005)',
  })
  issueJoinToken(
    @Req() req: AuthenticatedFastifyRequest,
    @Param('wid') wid: string,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.blClient.forwardJson(
      'POST',
      `/internal/v1/workspaces/${encodeURIComponent(wid)}/rtc/rooms/${encodeURIComponent(id)}/token`,
      { body, ctx: buildForwardContext(req) },
    );
  }

  @Post('rooms/:id/recording-consent')
  @HttpCode(200)
  @ApiOperation({ summary: 'Record or revoke explicit participant consent for recording or AI transcription (FR-RTC-005)' })
  recordConsent(
    @Req() req: AuthenticatedFastifyRequest,
    @Param('wid') wid: string,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.blClient.forwardJson(
      'POST',
      `/internal/v1/workspaces/${encodeURIComponent(wid)}/rtc/rooms/${encodeURIComponent(id)}/recording-consent`,
      { body, ctx: buildForwardContext(req) },
    );
  }

  @Post('rooms/:id/recording')
  @HttpCode(200)
  @ApiOperation({ summary: 'Start or stop room recording/transcription (requires 100% active participant consent)' })
  toggleRecording(
    @Req() req: AuthenticatedFastifyRequest,
    @Param('wid') wid: string,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.blClient.forwardJson(
      'POST',
      `/internal/v1/workspaces/${encodeURIComponent(wid)}/rtc/rooms/${encodeURIComponent(id)}/recording`,
      { body, ctx: buildForwardContext(req) },
    );
  }

  @Post('rooms/:id/qos')
  @HttpCode(200)
  @ApiOperation({ summary: 'Report WebRTC getStats() QoS sample and receive adaptive simulcast / ICE restart guidance (NFR-PERF-004)' })
  ingestQos(
    @Req() req: AuthenticatedFastifyRequest,
    @Param('wid') wid: string,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.blClient.forwardJson(
      'POST',
      `/internal/v1/workspaces/${encodeURIComponent(wid)}/rtc/rooms/${encodeURIComponent(id)}/qos`,
      { body, ctx: buildForwardContext(req) },
    );
  }

  @Post('rooms/:id/leave')
  @HttpCode(200)
  @ApiOperation({ summary: 'Leave an active WebRTC room' })
  leaveRoom(
    @Req() req: AuthenticatedFastifyRequest,
    @Param('wid') wid: string,
    @Param('id') id: string,
  ) {
    return this.blClient.forwardJson(
      'POST',
      `/internal/v1/workspaces/${encodeURIComponent(wid)}/rtc/rooms/${encodeURIComponent(id)}/leave`,
      { body: {}, ctx: buildForwardContext(req) },
    );
  }

  @Post('rooms/:id/end')
  @HttpCode(200)
  @ApiOperation({ summary: 'End a WebRTC room session for all participants' })
  endRoom(
    @Req() req: AuthenticatedFastifyRequest,
    @Param('wid') wid: string,
    @Param('id') id: string,
  ) {
    return this.blClient.forwardJson(
      'POST',
      `/internal/v1/workspaces/${encodeURIComponent(wid)}/rtc/rooms/${encodeURIComponent(id)}/end`,
      { body: {}, ctx: buildForwardContext(req) },
    );
  }
}
