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

  @Get('apple-app-site-association')
  @Header('content-type', 'application/json; charset=utf-8')
  @ApiOperation({ summary: 'iOS Universal Links and WebCredentials discovery manifest (TEC-019, FR-COMP-008)' })
  @ApiResponse({ status: 200, description: 'Apple App Site Association JSON' })
  appleAppSiteAssociation() {
    return {
      applinks: {
        apps: [],
        details: [
          {
            appID: 'TEAMID0001.com.linzerhub.app',
            paths: ['/hub/*', '/workspaces/*', '/items/*', '/invite/*'],
          },
        ],
      },
      webcredentials: {
        apps: ['TEAMID0001.com.linzerhub.app'],
      },
    };
  }

  @Get('assetlinks.json')
  @Header('content-type', 'application/json; charset=utf-8')
  @ApiOperation({ summary: 'Android App Links and Credential Manager Digital Asset Links (TEC-019, FR-COMP-008)' })
  @ApiResponse({ status: 200, description: 'Android Digital Asset Links JSON array' })
  assetLinksJson() {
    return [
      {
        relation: ['delegate_permission/common.handle_all_urls', 'delegate_permission/common.get_login_creds'],
        target: {
          namespace: 'android_app',
          package_name: 'com.linzerhub.app',
          sha256_cert_fingerprints: [
            '00:00:00:00:00:00:00:00:00:00:00:00:00:00:00:00:00:00:00:00:00:00:00:00:00:00:00:00:00:00:00:00',
          ],
        },
      },
    ];
  }
}
