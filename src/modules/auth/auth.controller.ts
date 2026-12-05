import '@fastify/cookie';
import crypto from 'node:crypto';
import type { AuthTokenResponse } from '@ffapp/contracts';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { BlClient, type InternalForwardContext } from '../../client/bl.client';
import { AuthGuard, type AuthenticatedFastifyRequest } from './auth.guard';
import { RateLimit } from './rate-limit.guard';

function buildForwardCtx(req: AuthenticatedFastifyRequest): InternalForwardContext {
  return {
    requestId: typeof req.headers['x-request-id'] === 'string' ? req.headers['x-request-id'] : req.id,
    traceparent: typeof req.headers['traceparent'] === 'string' ? req.headers['traceparent'] : undefined,
    userId: req.authUser?.sub,
    sessionId: req.authUser?.sid,
    isAdmin: req.authUser?.is_admin,
    clientIp: req.ip || '127.0.0.1',
    userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : 'unknown',
  };
}

function isSecureCookie(req: AuthenticatedFastifyRequest): boolean {
  const proto = req.headers['x-forwarded-proto'];
  return proto === 'https' || req.protocol === 'https';
}

export function setAuthCookies(reply: FastifyReply, req: AuthenticatedFastifyRequest, auth: AuthTokenResponse): void {
  const secure = isSecureCookie(req);
  reply.setCookie('ffapp_access', auth.access_token, {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/',
    maxAge: auth.expires_in,
  });
  if (auth.refresh_token) {
    reply.setCookie('ffapp_refresh', auth.refresh_token, {
      httpOnly: true,
      secure,
      sameSite: 'lax',
      path: '/api/v1/auth',
      maxAge: 30 * 24 * 60 * 60,
    });
  }
  const csrf = auth.csrf_token || crypto.randomBytes(24).toString('base64url');
  reply.setCookie('ffapp_csrf', csrf, {
    httpOnly: false,
    secure,
    sameSite: 'lax',
    path: '/',
    maxAge: 30 * 24 * 60 * 60,
  });
}

export function clearAuthCookies(reply: FastifyReply): void {
  reply.clearCookie('ffapp_access', { path: '/' });
  reply.clearCookie('ffapp_refresh', { path: '/api/v1/auth' });
  reply.clearCookie('ffapp_csrf', { path: '/' });
}

@ApiTags('Auth')
@Controller('api/v1/auth')
export class AuthController {
  constructor(@Inject(BlClient) private readonly blClient: BlClient) {}

  @Get('csrf')
  @ApiOperation({ summary: 'Issue CSRF double-submit cookie token' })
  @ApiResponse({ status: 200, description: 'CSRF token set' })
  csrf(@Req() req: AuthenticatedFastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const token = crypto.randomBytes(24).toString('base64url');
    reply.setCookie('ffapp_csrf', token, {
      httpOnly: false,
      secure: isSecureCookie(req),
      sameSite: 'lax',
      path: '/',
      maxAge: 24 * 60 * 60,
    });
    return { csrf_token: token };
  }

  @Post('register')
  @RateLimit({ max: 20, windowSec: 60 })
  @ApiOperation({ summary: 'Register user with Argon2id password & email verification' })
  @ApiResponse({ status: 201, description: 'Registered and authenticated' })
  async register(
    @Body() body: unknown,
    @Req() req: AuthenticatedFastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<AuthTokenResponse> {
    const res = await this.blClient.forwardJson<AuthTokenResponse>('POST', '/internal/v1/auth/register', {
      body,
      ctx: buildForwardCtx(req),
    });
    setAuthCookies(reply, req, res);
    return res;
  }

  @Post('login')
  @HttpCode(200)
  @RateLimit({ max: 20, windowSec: 60 })
  @ApiOperation({ summary: 'Sign in with email/password + optional TOTP/recovery code' })
  @ApiResponse({ status: 200, description: 'Authenticated session issued' })
  async login(
    @Body() body: unknown,
    @Req() req: AuthenticatedFastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<AuthTokenResponse> {
    const res = await this.blClient.forwardJson<AuthTokenResponse>('POST', '/internal/v1/auth/login', {
      body,
      ctx: buildForwardCtx(req),
    });
    setAuthCookies(reply, req, res);
    return res;
  }

  @Post('refresh')
  @HttpCode(200)
  @RateLimit({ max: 60, windowSec: 60 })
  @ApiOperation({ summary: 'Rotate refresh token (revokes entire session family on reuse)' })
  @ApiResponse({ status: 200, description: 'Rotated access & refresh tokens' })
  async refresh(
    @Body() body: { refresh_token?: string } | undefined,
    @Req() req: AuthenticatedFastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<AuthTokenResponse> {
    const refreshToken = body?.refresh_token || req.cookies?.['ffapp_refresh'] || '';
    const res = await this.blClient.forwardJson<AuthTokenResponse>('POST', '/internal/v1/auth/refresh', {
      body: { refresh_token: refreshToken },
      ctx: buildForwardCtx(req),
    });
    setAuthCookies(reply, req, res);
    return res;
  }

  @Post('logout')
  @HttpCode(200)
  @ApiOperation({ summary: 'Revoke current session and clear cookies' })
  @ApiResponse({ status: 200, description: 'Logged out cleanly' })
  async logout(
    @Body() body: { refresh_token?: string } | undefined,
    @Req() req: AuthenticatedFastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const refreshToken = body?.refresh_token || req.cookies?.['ffapp_refresh'];
    const res = await this.blClient.forwardJson('POST', '/internal/v1/auth/logout', {
      body: { refresh_token: refreshToken },
      ctx: buildForwardCtx(req),
    });
    clearAuthCookies(reply);
    return res;
  }

  @Post('guest')
  @ApiOperation({ summary: 'Create unauthenticated guest workspace session' })
  @ApiResponse({ status: 201, description: 'Guest session issued' })
  async guest(
    @Body() body: unknown,
    @Req() req: AuthenticatedFastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<AuthTokenResponse> {
    const res = await this.blClient.forwardJson<AuthTokenResponse>('POST', '/internal/v1/auth/guest', {
      body: body ?? {},
      ctx: buildForwardCtx(req),
    });
    setAuthCookies(reply, req, res);
    return res;
  }

  @Post('guest/migrate')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Upgrade active guest user to registered account atomically' })
  @ApiResponse({ status: 200, description: 'Guest migrated cleanly' })
  async migrateGuest(
    @Body() body: unknown,
    @Req() req: AuthenticatedFastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<AuthTokenResponse> {
    const res = await this.blClient.forwardJson<AuthTokenResponse>('POST', '/internal/v1/auth/guest/migrate', {
      body,
      ctx: buildForwardCtx(req),
    });
    setAuthCookies(reply, req, res);
    return res;
  }

  @Post('verify-email')
  @HttpCode(200)
  @ApiOperation({ summary: 'Verify account email token' })
  @ApiResponse({ status: 200, description: 'Email verified' })
  verifyEmail(@Body() body: unknown, @Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('POST', '/internal/v1/auth/verify-email', {
      body,
      ctx: buildForwardCtx(req),
    });
  }

  @Post('password-reset/request')
  @HttpCode(200)
  @RateLimit({ max: 10, windowSec: 60 })
  @ApiOperation({ summary: 'Request expiring single-use password reset token via Mailpit' })
  @ApiResponse({ status: 200, description: 'Reset email queued' })
  requestPasswordReset(@Body() body: unknown, @Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('POST', '/internal/v1/auth/password-reset/request', {
      body,
      ctx: buildForwardCtx(req),
    });
  }

  @Post('password-reset/confirm')
  @HttpCode(200)
  @ApiOperation({ summary: 'Reset password and invalidate all existing sessions' })
  @ApiResponse({ status: 200, description: 'Password reset & sessions revoked' })
  confirmPasswordReset(@Body() body: unknown, @Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('POST', '/internal/v1/auth/password-reset/confirm', {
      body,
      ctx: buildForwardCtx(req),
    });
  }

  @Post('sms-otp/request')
  @HttpCode(200)
  @RateLimit({ max: 15, windowSec: 60 })
  @ApiOperation({ summary: 'Normalize phone to E.164 & dispatch velocity-capped SMS OTP' })
  @ApiResponse({ status: 200, description: 'SMS OTP dispatched to dev sink' })
  requestSmsOtp(@Body() body: unknown, @Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('POST', '/internal/v1/auth/sms-otp/request', {
      body,
      ctx: buildForwardCtx(req),
    });
  }

  @Post('sms-otp/verify')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Verify E.164 SMS OTP code for authenticated user' })
  @ApiResponse({ status: 200, description: 'Phone verified' })
  verifySmsOtp(@Body() body: unknown, @Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('POST', '/internal/v1/auth/sms-otp/verify', {
      body,
      ctx: buildForwardCtx(req),
    });
  }

  @Post('mfa/totp/setup')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Generate encrypted TOTP secret & single-use recovery codes' })
  @ApiResponse({ status: 200, description: 'TOTP setup secret & recovery codes returned' })
  setupTotp(@Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('POST', '/internal/v1/auth/mfa/totp/setup', {
      body: {},
      ctx: buildForwardCtx(req),
    });
  }

  @Post('mfa/totp/verify')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Activate pending TOTP MFA enrollment' })
  @ApiResponse({ status: 200, description: 'MFA activated' })
  verifyTotp(@Body() body: unknown, @Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('POST', '/internal/v1/auth/mfa/totp/verify', {
      body,
      ctx: buildForwardCtx(req),
    });
  }

  @Post('mfa/totp/disable')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Disable TOTP MFA with current code' })
  @ApiResponse({ status: 200, description: 'MFA disabled' })
  disableTotp(@Body() body: unknown, @Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('POST', '/internal/v1/auth/mfa/totp/disable', {
      body,
      ctx: buildForwardCtx(req),
    });
  }

  @Post('mfa/recovery/regenerate')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Regenerate hashed single-use MFA recovery codes' })
  @ApiResponse({ status: 200, description: 'New recovery codes generated' })
  regenerateRecoveryCodes(@Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('POST', '/internal/v1/auth/mfa/recovery/regenerate', {
      body: {},
      ctx: buildForwardCtx(req),
    });
  }

  @Post('passkeys/register/options')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Issue WebAuthn Passkey registration challenge' })
  @ApiResponse({ status: 200, description: 'Passkey registration options issued' })
  passkeyRegisterOptions(@Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('POST', '/internal/v1/auth/passkeys/register/options', {
      body: {},
      ctx: buildForwardCtx(req),
    });
  }

  @Post('passkeys/register/verify')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Register WebAuthn Passkey public credential' })
  @ApiResponse({ status: 200, description: 'Passkey registered' })
  passkeyRegisterVerify(@Body() body: unknown, @Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('POST', '/internal/v1/auth/passkeys/register/verify', {
      body,
      ctx: buildForwardCtx(req),
    });
  }

  @Post('passkeys/login/options')
  @HttpCode(200)
  @ApiOperation({ summary: 'Issue WebAuthn Passkey sign-in challenge' })
  @ApiResponse({ status: 200, description: 'Passkey login options issued' })
  passkeyLoginOptions(@Body() body: unknown, @Req() req: AuthenticatedFastifyRequest) {
    return this.blClient.forwardJson('POST', '/internal/v1/auth/passkeys/login/options', {
      body,
      ctx: buildForwardCtx(req),
    });
  }

  @Post('passkeys/login/verify')
  @HttpCode(200)
  @ApiOperation({ summary: 'Verify Passkey signature and establish session' })
  @ApiResponse({ status: 200, description: 'Passkey sign-in succeeded' })
  async passkeyLoginVerify(
    @Body() body: unknown,
    @Req() req: AuthenticatedFastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<AuthTokenResponse> {
    const res = await this.blClient.forwardJson<AuthTokenResponse>('POST', '/internal/v1/auth/passkeys/login/verify', {
      body,
      ctx: buildForwardCtx(req),
    });
    setAuthCookies(reply, req, res);
    return res;
  }

  @Get('oauth/:provider/start')
  @ApiOperation({ summary: 'Start OAuth 2.0 / Mock OIDC PKCE authorization flow' })
  @ApiResponse({ status: 200, description: 'PKCE authorization URL & signed state' })
  startOAuth(
    @Param('provider') provider: string,
    @Query('redirect_to') redirectTo: string | undefined,
    @Query('code_challenge') codeChallenge: string | undefined,
    @Req() req: AuthenticatedFastifyRequest,
  ) {
    const qs = new URLSearchParams();
    if (redirectTo) qs.set('redirect_to', redirectTo);
    if (codeChallenge) qs.set('code_challenge', codeChallenge);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.blClient.forwardJson('GET', `/internal/v1/auth/oauth/${encodeURIComponent(provider)}/start${suffix}`, {
      ctx: buildForwardCtx(req),
    });
  }

  @Post('oauth/:provider/callback')
  @HttpCode(200)
  @ApiOperation({ summary: 'Complete OAuth 2.0 / Mock OIDC PKCE callback' })
  @ApiResponse({ status: 200, description: 'OAuth session established' })
  async completeOAuth(
    @Param('provider') provider: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedFastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<AuthTokenResponse> {
    const res = await this.blClient.forwardJson<AuthTokenResponse>(
      'POST',
      `/internal/v1/auth/oauth/${encodeURIComponent(provider)}/callback`,
      {
        body,
        ctx: buildForwardCtx(req),
      },
    );
    setAuthCookies(reply, req, res);
    return res;
  }
}
