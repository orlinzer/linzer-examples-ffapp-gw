import { Controller, Get, Inject, Req } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { PublicConfigResponse, SystemMetaResponse } from '@ffapp/contracts';
import type { FastifyRequest } from 'fastify';
import { BlClient } from '../../client/bl.client';

@ApiTags('System')
@Controller('api/v1')
export class MetaController {
  constructor(@Inject(BlClient) private readonly blClient: BlClient) {}

  @Get('meta')
  @ApiOperation({ summary: 'Return live Linzer Hub architecture and seed summary via Business Logic' })
  @ApiResponse({ status: 200, description: 'Verified system metadata' })
  async getMeta(@Req() req: FastifyRequest): Promise<SystemMetaResponse> {
    return this.blClient.getMeta({
      requestId: typeof req.headers['x-request-id'] === 'string' ? req.headers['x-request-id'] : undefined,
      traceparent: typeof req.headers['traceparent'] === 'string' ? req.headers['traceparent'] : undefined,
    });
  }

  @Get('config')
  @ApiOperation({ summary: 'Return centralized feature flags, min client versions, and active legal versions' })
  @ApiResponse({ status: 200, description: 'Public remote configuration' })
  async getConfig(@Req() req: FastifyRequest): Promise<PublicConfigResponse> {
    return this.blClient.getConfig({
      requestId: typeof req.headers['x-request-id'] === 'string' ? req.headers['x-request-id'] : undefined,
      traceparent: typeof req.headers['traceparent'] === 'string' ? req.headers['traceparent'] : undefined,
    });
  }
}
