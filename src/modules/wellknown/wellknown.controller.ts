import { Controller, Get, Header, Inject } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { JwksResponse } from '@ffapp/contracts';
import { JwksVerifierService } from '../auth/jwks-verifier.service';

@ApiTags('WellKnown')
@Controller('.well-known')
export class WellKnownController {
  constructor(@Inject(JwksVerifierService) private readonly jwksVerifier: JwksVerifierService) {}

  @Get('security.txt')
  @Header('content-type', 'text/plain; charset=utf-8')
  @ApiOperation({ summary: 'RFC 9116 security disclosure contact metadata' })
  @ApiResponse({ status: 200, description: 'security.txt content' })
  securityTxt(): string {
    return [
      'Contact: mailto:security@linzerhub.local',
      'Expires: 2027-12-31T23:59:59.000Z',
      'Preferred-Languages: en, he',
      'Canonical: https://localhost:8443/.well-known/security.txt',
      '',
    ].join('\n');
  }

  @Get('jwks.json')
  @Header('content-type', 'application/json; charset=utf-8')
  @ApiOperation({ summary: 'Public Ed25519 JWKS verification key set' })
  @ApiResponse({ status: 200, description: 'JWKS public key list' })
  async jwks(): Promise<JwksResponse> {
    try {
      return await this.jwksVerifier.refreshKeys();
    } catch {
      return { keys: [] };
    }
  }
}
