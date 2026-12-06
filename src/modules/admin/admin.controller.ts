import { Controller, Get, Inject, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { BlClient } from '../../client/bl.client';
import { buildForwardContext } from '../../common/forward-context';
import { AuthGuard, type AuthenticatedFastifyRequest } from '../auth/auth.guard';

@ApiTags('Admin Console (Stage 3: Users, Workspaces & Hash-Chained Audit Logs)')
@Controller('api/v1/admin')
@UseGuards(AuthGuard)
@ApiBearerAuth()
export class AdminController {
  constructor(@Inject(BlClient) private readonly blClient: BlClient) {}

  @Get('users')
  @ApiOperation({ summary: 'System Admin: list active platform users' })
  listUsers(@Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('GET', '/internal/v1/admin/users', { ctx: buildForwardContext(req) });
  }

  @Get('workspaces')
  @ApiOperation({ summary: 'System Admin: list active tenant workspaces' })
  listWorkspaces(@Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('GET', '/internal/v1/admin/workspaces', { ctx: buildForwardContext(req) });
  }

  @Get('audit-logs')
  @ApiOperation({ summary: 'System Admin: inspect hash-chained audit logs' })
  listAuditLogs(@Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('GET', '/internal/v1/admin/audit-logs', { ctx: buildForwardContext(req) });
  }

  @Get('audit-logs/verify')
  @ApiOperation({ summary: 'System Admin: cryptographically verify audit_logs SHA-256 hash chain' })
  verifyAuditChain(@Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('GET', '/internal/v1/admin/audit-logs/verify', {
      ctx: buildForwardContext(req),
    });
  }
}
