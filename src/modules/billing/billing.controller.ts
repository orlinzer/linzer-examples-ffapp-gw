import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { BlClient } from '../../client/bl.client';
import { buildForwardContext } from '../../common/forward-context';
import { AuthGuard, type AuthenticatedFastifyRequest } from '../auth/auth.guard';
import { JwksVerifierService } from '../auth/jwks-verifier.service';

@ApiTags('Billing, Quotas & Ad-Policy (Stage 5)')
@Controller('api/v1')
export class BillingController {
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

  @Get('billing/catalog')
  @ApiOperation({ summary: 'Fetch localized dynamic billing plans catalog & regional VAT metadata (FR-BILL-010)' })
  async getCatalog(
    @Req() req: AuthenticatedFastifyRequest,
    @Query('currency') currency?: string,
    @Query('country') country?: string,
  ) {
    await this.attachOptionalAuth(req);
    const params = new URLSearchParams();
    if (currency) params.set('currency', currency);
    if (country) params.set('country', country);
    const qs = params.toString() ? `?${params.toString()}` : '';
    return this.blClient.forwardJson('GET', `/internal/v1/billing/catalog${qs}`, { ctx: buildForwardContext(req) });
  }

  @Get('billing/plans')
  @ApiOperation({ summary: 'Alias for dynamic billing plans catalog (FR-BILL-010)' })
  getPlans(
    @Req() req: AuthenticatedFastifyRequest,
    @Query('currency') currency?: string,
    @Query('country') country?: string,
  ) {
    return this.getCatalog(req, currency, country);
  }

  @Post('billing/promo/validate')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Validate promotional coupon code (FR-BILL-005)' })
  validatePromo(@Req() req: AuthenticatedFastifyRequest, @Body() body: unknown) {
    return this.blClient.forwardJson('POST', '/internal/v1/billing/promo/validate', {
      body,
      ctx: buildForwardContext(req),
    });
  }

  @Post('workspaces/:wid/billing/preview')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Preview itemized checkout subtotal, promo discount, VAT/tax & cancellation terms (FR-BILL-004)' })
  previewCheckout(@Req() req: AuthenticatedFastifyRequest, @Param('wid') wid: string, @Body() body: unknown) {
    return this.blClient.forwardJson('POST', `/internal/v1/workspaces/${encodeURIComponent(wid)}/billing/preview`, {
      body,
      ctx: buildForwardContext(req),
    });
  }

  @Post('workspaces/:wid/billing/checkout')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Execute workspace subscription checkout & synchronize entitlement (FR-BILL-001/002)' })
  checkout(@Req() req: AuthenticatedFastifyRequest, @Param('wid') wid: string, @Body() body: unknown) {
    return this.blClient.forwardJson('POST', `/internal/v1/workspaces/${encodeURIComponent(wid)}/billing/checkout`, {
      body,
      ctx: buildForwardContext(req),
    });
  }

  @Post('workspaces/:wid/billing/portal')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Generate Stripe portal & native OS subscription management URLs (FR-BILL-003)' })
  portal(@Req() req: AuthenticatedFastifyRequest, @Param('wid') wid: string) {
    return this.blClient.forwardJson('POST', `/internal/v1/workspaces/${encodeURIComponent(wid)}/billing/portal`, {
      body: {},
      ctx: buildForwardContext(req),
    });
  }

  @Post('workspaces/:wid/billing/restore')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Restore purchases / reconcile store receipt against authoritative backend (FR-BILL-002/003)' })
  restore(@Req() req: AuthenticatedFastifyRequest, @Param('wid') wid: string, @Body() body: unknown) {
    return this.blClient.forwardJson('POST', `/internal/v1/workspaces/${encodeURIComponent(wid)}/billing/restore`, {
      body,
      ctx: buildForwardContext(req),
    });
  }

  @Get('workspaces/:wid/entitlements')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Read authoritative cross-platform workspace entitlement & quota meters (ARC-007)' })
  getEntitlements(@Req() req: AuthenticatedFastifyRequest, @Param('wid') wid: string) {
    return this.blClient.forwardJson('GET', `/internal/v1/workspaces/${encodeURIComponent(wid)}/entitlements`, {
      ctx: buildForwardContext(req),
    });
  }

  @Get('workspaces/:wid/usage')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Read live workspace quota meters with 80%/100% flags (FR-BILL-007)' })
  getUsage(@Req() req: AuthenticatedFastifyRequest, @Param('wid') wid: string) {
    return this.blClient.forwardJson('GET', `/internal/v1/workspaces/${encodeURIComponent(wid)}/usage`, {
      ctx: buildForwardContext(req),
    });
  }

  @Get('referrals')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Fetch user referral code and attribution reward summary (FR-BILL-005)' })
  getReferrals(@Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('GET', '/internal/v1/referrals', { ctx: buildForwardContext(req) });
  }

  @Post('referrals/attribute')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Attribute referral idempotently once per referee account (FR-BILL-005)' })
  attributeReferral(@Req() req: AuthenticatedFastifyRequest, @Body() body: unknown) {
    return this.blClient.forwardJson('POST', '/internal/v1/referrals/attribute', {
      body,
      ctx: buildForwardContext(req),
    });
  }

  @Post('webhooks/stripe')
  @HttpCode(200)
  @ApiOperation({ summary: 'Signed & deduplicated Stripe billing webhook handler (FR-BILL-002/006/009)' })
  stripeWebhook(@Req() req: AuthenticatedFastifyRequest, @Body() body: unknown) {
    return this.forwardBillingWebhook('stripe', req, body);
  }

  @Post('webhooks/apple')
  @HttpCode(200)
  @ApiOperation({ summary: 'Signed & deduplicated App Store Server Notifications V2 handler (FR-BILL-009)' })
  appleWebhook(@Req() req: AuthenticatedFastifyRequest, @Body() body: unknown) {
    return this.forwardBillingWebhook('apple', req, body);
  }

  @Post('webhooks/google-play')
  @HttpCode(200)
  @ApiOperation({ summary: 'Signed & deduplicated Google Play RTDN billing webhook handler (FR-BILL-009)' })
  playWebhook(@Req() req: AuthenticatedFastifyRequest, @Body() body: unknown) {
    return this.forwardBillingWebhook('google-play', req, body);
  }

  private forwardBillingWebhook(provider: 'stripe' | 'apple' | 'google-play', req: AuthenticatedFastifyRequest, body: unknown) {
    const sig = typeof req.headers['x-billing-signature'] === 'string' ? req.headers['x-billing-signature'] : '';
    return this.blClient.forwardJson('POST', `/internal/v1/webhooks/billing/${provider}`, {
      body,
      ctx: buildForwardContext(req),
      extraHeaders: sig ? { 'x-billing-signature': sig } : undefined,
    });
  }

  @Get('ads/config')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Evaluate test ad unit visibility honoring Pro ad-free, CMP consent & COPPA/GDPR-K (FR-BILL-011/012)' })
  getAdConfig(
    @Req() req: AuthenticatedFastifyRequest,
    @Query('tenant_id') tenantId?: string,
    @Query('consent_advertising') consentAd?: string,
    @Query('underage') underage?: string,
  ) {
    const params = new URLSearchParams();
    if (tenantId) params.set('tenant_id', tenantId);
    if (consentAd) params.set('consent_advertising', consentAd);
    if (underage) params.set('underage', underage);
    return this.blClient.forwardJson('GET', `/internal/v1/ads/config?${params.toString()}`, {
      ctx: buildForwardContext(req),
    });
  }

  @Post('ads/ssv')
  @HttpCode(200)
  @ApiOperation({ summary: 'Server-side verification (SSV) HMAC callback for rewarded test ads (FR-BILL-012)' })
  verifyAdSsv(@Req() req: AuthenticatedFastifyRequest, @Body() body: unknown) {
    return this.blClient.forwardJson('POST', '/internal/v1/ads/ssv', {
      body,
      ctx: buildForwardContext(req),
    });
  }

  @Post('dev/simulators/billing-event')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Dev-only billing lifecycle & quota simulator (returns 404 in production, TEC-003)' })
  runBillingSim(@Req() req: AuthenticatedFastifyRequest, @Body() body: unknown) {
    return this.blClient.forwardJson('POST', '/internal/v1/dev/simulators/billing-event', {
      body,
      ctx: buildForwardContext(req),
    });
  }
}
