import { Controller, Get, Inject, Optional, Query, Req } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { PublicConfigResponse, SystemMetaResponse } from '@ffapp/contracts';
import type { FastifyRequest } from 'fastify';
import { BlClient } from '../../client/bl.client';
import { JwksVerifierService } from '../auth/jwks-verifier.service';

@ApiTags('System')
@Controller('api/v1')
export class MetaController {
  constructor(
    @Inject(BlClient) private readonly blClient: BlClient,
    @Optional() @Inject(JwksVerifierService) private readonly jwksVerifier?: JwksVerifierService,
  ) {}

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
  async getConfig(
    @Req() req: FastifyRequest & { cookies?: Record<string, string | undefined> },
    @Query('subject_id') querySubjectId?: string,
  ): Promise<PublicConfigResponse> {
    let subjectId = querySubjectId;
    if (!subjectId && this.jwksVerifier) {
      const authHeader = req.headers.authorization;
      const token =
        typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
          ? authHeader.slice(7).trim()
          : req.cookies?.['ffapp_access'];
      if (token) {
        const claims = await this.jwksVerifier.verifyToken(token).catch(() => null);
        subjectId = claims?.sub;
      }
    }
    return this.blClient.getConfig(
      {
        requestId: typeof req.headers['x-request-id'] === 'string' ? req.headers['x-request-id'] : undefined,
        traceparent: typeof req.headers['traceparent'] === 'string' ? req.headers['traceparent'] : undefined,
      },
      subjectId,
    );
  }
}
