import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Req,
  Res,
  Query,
} from '@nestjs/common';
import type {
  AuthSession,
  VerificationChallenge,
  CurrentUser,
  PublicHospital,
  DashboardSummary,
} from '@medcore/types';
import { AuthRuntime } from './auth-runtime';
import { AuthFlow, Roles } from './roles.guard';
import { authorizedResource } from './authorized-resource';
import { schedulingDashboardRequested } from '../dashboard/scheduling-dashboard';
import { readCoreDashboard } from '../dashboard/care-dashboard';
import {
  AuthHttpError,
  authCookie,
  bearer,
  cookieNames,
  header,
  invalidRequest,
  ok,
  readCookie,
  unauthorized,
  type AuthRequest,
  type AuthResponse,
} from './http-policy';
import {
  emptyDto,
  forgotDto,
  loginDto,
  registerDto,
  resetDto,
  verificationDto,
} from './auth-dto';
import {
  normalizeEmail,
  normalizePhone,
  registrationInput,
} from './account-input';
import type { ChallengeDelivery } from './account-challenges';
import type { SessionGrant } from './session-service';
import {
  isAuthId,
  isOpaqueSecret,
  isPasswordInput,
  passwordIssue,
  type ChallengeKind,
} from './auth-secrets';
import { OTP_RESEND_SECONDS, OTP_SECONDS } from './auth-config';
import { RECOVERY_RESPONSE } from './challenge-policy';
import type { Request, Response } from 'express';
import {
  googleAction,
  GOOGLE_FLOW_SECONDS,
  GOOGLE_COMPLETE_SECONDS,
} from './google-policy';
import {
  googleCookie,
  googleFlowCookie,
  hasRefreshCookie,
} from './google-flow';

@Controller()
export class AuthController {
  constructor(private readonly runtime: AuthRuntime) {}
  private context(req: AuthRequest) {
    if (!req.authContext) throw new Error('Missing request context');
    return req.authContext;
  }
  private cookies(req: AuthRequest) {
    return readCookie(req.headers, cookieNames(this.runtime.config).refresh);
  }
  private grant(
    res: AuthResponse,
    grant: SessionGrant,
    user: CurrentUser,
    clearGoogle = false,
  ): AuthSession {
    const remaining = Math.max(
      0,
      Math.floor((grant.session.expiresAtMs - Date.now()) / 1000),
    );
    res.setHeader('Set-Cookie', [
      authCookie(
        this.runtime.config,
        cookieNames(this.runtime.config).refresh,
        grant.refreshToken,
        remaining,
      ),
      ...(clearGoogle ? [googleCookie(this.runtime.config, '', 0)] : []),
    ]);
    return { accessToken: grant.accessToken, expiresIn: 900, user };
  }
  private ensureDelivery(purpose: ChallengeKind = 'EMAIL_VERIFICATION', contact?: string): void {
    if (!this.runtime.delivery.method(purpose, contact))
      throw new AuthHttpError(
        503,
        'ONLINE_SERVICE_REQUIRED',
        'Online verification delivery is not configured.',
      );
    this.runtime.delivery.ensureAvailable(purpose, contact);
  }
  private async deliver(
    delivery: ChallengeDelivery | null,
  ): Promise<VerificationChallenge> {
    if (!delivery)
      throw new AuthHttpError(
        429,
        'CHALLENGE_UNAVAILABLE',
        'Verification is unavailable or rate limited. Try again later.',
      );
    const method = this.runtime.delivery.method(delivery.purpose, delivery.contact);
    if (!method) throw new AuthHttpError(503, 'ONLINE_SERVICE_REQUIRED', 'Verification delivery is unavailable for this demonstration address.');
    await this.runtime.delivery.send(delivery);
    return {
      challengeId: delivery.challengeId,
      channel: delivery.purpose === 'PHONE_VERIFICATION' ? 'PHONE' : 'EMAIL',
      expiresAt: delivery.expiresAt.toISOString(),
      resendAvailableAt: new Date(
        delivery.expiresAt.getTime() -
          (OTP_SECONDS - OTP_RESEND_SECONDS) * 1000,
      ).toISOString(),
      delivery: method,
    };
  }
  @Get('csrf')
  @AuthFlow()
  csrf(@Req() req: AuthRequest, @Res({ passthrough: true }) res: AuthResponse) {
    const origin = header(req.headers, 'origin');
    // Same-origin browser GET fetches omit Origin. Fetch Metadata is browser-controlled.
    // Never accept an explicit foreign/null Origin or relax write-request validation.
    const sameOriginFetch =
      req.headers.origin === undefined &&
      header(req.headers, 'sec-fetch-site') === 'same-origin' &&
      ['cors', 'same-origin'].includes(header(req.headers, 'sec-fetch-mode') ?? '') &&
      header(req.headers, 'sec-fetch-dest') === 'empty';
    if (origin !== this.runtime.config.allowedOrigin && !sameOriginFetch)
      throw new AuthHttpError(403, 'ORIGIN_DENIED', 'Request origin denied.');
    const issued = this.runtime.csrf.issue(req.headers);
    res.setHeader('Set-Cookie', [issued.cookie]);
    return ok({ csrfToken: issued.token });
  }
  @Get('hospitals/public')
  @AuthFlow()
  async hospitals(@Query() query: Record<string, unknown>) {
    if (
      Object.keys(query).some((k) => !['page', 'limit', 'search'].includes(k))
    )
      invalidRequest();
    const positive = (v: unknown, fallback: number, max: number) => {
      if (v === undefined) return fallback;
      if (
        typeof v !== 'string' ||
        !/^\d{1,6}$/.test(v) ||
        Number(v) < 1 ||
        Number(v) > max
      )
        invalidRequest();
      return Number(v);
    };
    const page = positive(query.page, 1, 100000),
      limit = positive(query.limit, 20, 100);
    const search = query.search === undefined ? '' : query.search;
    if (
      typeof search !== 'string' ||
      search.length > 120 ||
      search.includes('\0')
    )
      invalidRequest();
    const [row] = await this.runtime.db.$transaction(
      (tx) => tx.$queryRaw<{ total: number; items: PublicHospital[] }[]>`
      WITH found AS (SELECT h."id",h."name",coalesce(a.city,'') AS city FROM "Hospital" h LEFT JOIN LATERAL (SELECT "city" FROM "Address" WHERE "hospitalId"=h."id" AND "kind"='HOSPITAL' ORDER BY "createdAt","id" LIMIT 1) a ON true WHERE h."status"='VERIFIED' AND (position(lower(${search}) in lower(h."name"))>0 OR position(lower(${search}) in lower(coalesce(a.city,'')))>0)),
      selected AS (SELECT * FROM found ORDER BY name,id OFFSET ${(page - 1) * limit} LIMIT ${limit})
      SELECT (SELECT count(*)::int FROM found) AS total,coalesce(jsonb_agg(to_jsonb(selected) ORDER BY name,id),'[]'::jsonb) AS items FROM selected`,
    );
    return {
      success: true,
      data: row.items,
      meta: {
        page,
        limit,
        total: row.total,
        totalPages: Math.ceil(row.total / limit),
      },
    };
  }
  // Technical OAuth bootstrap and completion; the nine JSON auth contracts are unchanged.
  @Get('auth/google')
  @AuthFlow()
  googleStatus() {
    return ok({ enabled: !!this.runtime.google });
  }
  @Post('auth/google')
  @HttpCode(200)
  @AuthFlow()
  async google(
    @Body() body: unknown,
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: AuthResponse,
  ) {
    const flow = this.runtime.google;
    if (!flow)
      throw new AuthHttpError(
        503,
        'ONLINE_SERVICE_REQUIRED',
        'Google sign-in is not configured.',
      );
    const action = googleAction(body);
    if (!action) invalidRequest();
    if (hasRefreshCookie(this.runtime.config, req.headers))
      throw new AuthHttpError(
        409,
        'SESSION_EXISTS',
        'Sign out before switching accounts.',
      );
    if (action.action === 'complete') {
      const completed = await flow.complete(req.headers);
      if (!completed)
        throw new AuthHttpError(
          400,
          'GOOGLE_FAILED',
          'Google sign-in could not be completed.',
        );
      const result = await this.runtime.accounts.loginGoogle(
        completed.identity,
        completed.link,
        this.context(req),
      );
      if (!result)
        throw new AuthHttpError(
          401,
          'GOOGLE_FAILED',
          'Google sign-in could not be completed.',
        );
      const session = this.grant(res, result.grant, result.user, true);
      return ok({ session });
    }
    const link =
      action.action === 'link'
        ? await this.runtime.accounts.googleLinkProof(
            action.email,
            action.password,
          )
        : null;
    if (action.action === 'link' && !link) unauthorized();
    const started = await flow.start(link);
    res.setHeader('Set-Cookie', [
      googleCookie(this.runtime.config, started.flow, GOOGLE_FLOW_SECONDS),
    ]);
    return ok({ authorizationUrl: started.authorizationUrl });
  }
  @Get('auth/google/callback')
  @AuthFlow()
  async googleCallback(@Req() req: Request, @Res() res: Response) {
    const flow = this.runtime.google,
      strategy = this.runtime.googlePassport;
    let valid = false;
    try {
      if (flow && strategy) valid = await strategy.verify(req, res);
    } catch {
      /* never expose provider errors or query data */
    }
    const browserFlow = googleFlowCookie(this.runtime.config, req.headers);
    if (valid && browserFlow)
      res.setHeader('Set-Cookie', [
        googleCookie(this.runtime.config, browserFlow, GOOGLE_COMPLETE_SECONDS),
      ]);
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.redirect(
      303,
      `${this.runtime.config.allowedOrigin}/login?reason=${valid ? 'google-ready' : 'google-failed'}`,
    );
  }
  @Post('auth/register')
  @AuthFlow()
  async register(@Body() body: unknown, @Req() req: AuthRequest) {
    const dto = registerDto(body);
    const registration = registrationInput(dto);
    if (!registration) invalidRequest();
    this.ensureDelivery('EMAIL_VERIFICATION', registration.email);
    const result = await this.runtime.accounts
      .challenges(this.context(req))
      .register(dto);
    if (!result)
      throw new AuthHttpError(
        409,
        'REGISTRATION_UNAVAILABLE',
        'Registration could not be completed. Check your details or sign in.',
      );
    return ok(await this.deliver(result));
  }
  @Post('auth/login')
  @HttpCode(200)
  @AuthFlow()
  async login(
    @Body() body: unknown,
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: AuthResponse,
  ) {
    const dto = loginDto(body);
    if (!normalizeEmail(dto.email) || !isPasswordInput(dto.password))
      invalidRequest();
    // Do not silently replace a different active cookie family from another browser tab.
    if (this.cookies(req))
      throw new AuthHttpError(
        409,
        'SESSION_EXISTS',
        'A browser session exists. Sign out before switching accounts.',
      );
    const result = await this.runtime.accounts.login(
      dto.email,
      dto.password,
      this.context(req),
      () => this.ensureDelivery('EMAIL_VERIFICATION', normalizeEmail(dto.email) ?? undefined),
    );
    if (result.status === 'invalid') unauthorized();
    if (result.status === 'verification')
      return ok({
        status: 'VERIFICATION_REQUIRED',
        challenge: await this.deliver(result.delivery),
      } as const);
    return ok({
      status: 'AUTHENTICATED',
      session: this.grant(
        res,
        result.grant,
        result.user,
        !!googleFlowCookie(this.runtime.config, req.headers),
      ),
    } as const);
  }
  @Post('auth/refresh')
  @HttpCode(200)
  @AuthFlow()
  async refresh(
    @Body() body: unknown,
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: AuthResponse,
  ) {
    emptyDto(body);
    const result = await this.runtime.accounts.refresh(
      this.cookies(req),
      this.context(req),
    );
    if (!result) {
      res.setHeader('Set-Cookie', [
        authCookie(
          this.runtime.config,
          cookieNames(this.runtime.config).refresh,
          '',
          0,
        ),
      ]);
      unauthorized();
    }
    return ok(
      this.grant(
        res,
        result.grant,
        result.user,
        !!googleFlowCookie(this.runtime.config, req.headers),
      ),
    );
  }
  @Post('auth/forgot-password')
  @HttpCode(200)
  @AuthFlow()
  async forgot(@Body() body: unknown, @Req() req: AuthRequest) {
    const dto = forgotDto(body);
    this.ensureDelivery('PASSWORD_RESET');
    const contact = normalizeEmail(dto.email);
    if (contact && !this.runtime.delivery.method('PASSWORD_RESET', contact))
      return ok({ accepted: true }, RECOVERY_RESPONSE);
    const result = await this.runtime.accounts
      .challenges(this.context(req))
      .forgotPassword(dto.email);
    if (result.delivery) {
      try {
        await this.runtime.delivery.send(result.delivery);
      } catch {
        /* retain generic recovery response even on delivery failure */
      }
    }
    return ok({ accepted: true }, RECOVERY_RESPONSE);
  }
  @Post('auth/reset-password')
  @HttpCode(200)
  @AuthFlow()
  async reset(
    @Body() body: unknown,
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: AuthResponse,
  ) {
    const dto = resetDto(body);
    const [id, secret, extra] = dto.token.split('.');
    if (
      extra !== undefined ||
      !isAuthId(id) ||
      !isOpaqueSecret(secret) ||
      passwordIssue(dto.password)
    )
      invalidRequest();
    if (
      !(await this.runtime.accounts
        .challenges(this.context(req))
        .resetPassword(id, secret, dto.password))
    )
      throw new AuthHttpError(
        400,
        'INVALID_CHALLENGE',
        'Invalid or expired recovery challenge.',
      );
    // Do not clear an unrelated device's cookie; every old session for the reset account was revoked.
    res.setHeader('Cache-Control', 'no-store');
    return ok({ accepted: true });
  }
  @Post('auth/verify-email')
  @HttpCode(200)
  @AuthFlow()
  async email(@Body() body: unknown, @Req() req: AuthRequest) {
    const dto = verificationDto(body, false);
    if (!isAuthId(dto.challengeId)) invalidRequest();
    const challenges = this.runtime.accounts.challenges(this.context(req));
    if (dto.action === 'resend') {
      this.ensureDelivery();
      return ok({
        status: 'CHALLENGE',
        challenge: await this.deliver(
          await challenges.resend(dto.challengeId, 'EMAIL_VERIFICATION'),
        ),
      } as const);
    }
    if (!/^\d{6}$/.test(dto.otp)) invalidRequest();
    if (!(await challenges.verifyEmail(dto.challengeId, dto.otp)))
      throw new AuthHttpError(
        400,
        'INVALID_CHALLENGE',
        'Invalid or expired verification challenge.',
      );
    return ok({ status: 'VERIFIED' } as const);
  }
  @Post('auth/verify-phone')
  @HttpCode(200)
  @AuthFlow()
  async phone(@Body() body: unknown, @Req() req: AuthRequest) {
    const dto = verificationDto(body, true);
    const context = this.context(req);
    if (
      dto.action === 'request'
        ? !normalizePhone(dto.phone)
        : !isAuthId(dto.challengeId) ||
          (dto.action === 'verify' && !/^\d{6}$/.test(dto.otp))
    )
      invalidRequest();
    const result = await this.runtime.accounts.authorized(
      bearer(req.headers),
      async (tx, account) => {
        const challenges = this.runtime.accounts.challenges(context, tx);
        const id = account.profile.id;
        if (dto.action === 'request') {
          if (normalizePhone(dto.phone) !== normalizePhone(account.row.phone))
            throw new AuthHttpError(
              400,
              'INVALID_PHONE',
              'Use the phone already associated with your account.',
            );
          this.ensureDelivery('PHONE_VERIFICATION');
          return {
            kind: 'delivery' as const,
            delivery: await challenges.issueForAuthorizedAccount(
              id,
              'PHONE_VERIFICATION',
            ),
          };
        }
        if (dto.action === 'resend') {
          this.ensureDelivery('PHONE_VERIFICATION');
          return {
            kind: 'delivery' as const,
            delivery: await challenges.resend(
              dto.challengeId,
              'PHONE_VERIFICATION',
              id,
            ),
          };
        }
        return {
          kind: 'verify' as const,
          verified: await challenges.verifyPhone(id, dto.challengeId, dto.otp),
        };
      },
    );
    if (!result) unauthorized();
    if (result.kind === 'delivery')
      return ok({
        status: 'CHALLENGE',
        challenge: await this.deliver(result.delivery),
      } as const);
    if (!result.verified)
      throw new AuthHttpError(
        400,
        'INVALID_CHALLENGE',
        'Invalid or expired verification challenge.',
      );
    return ok({ status: 'VERIFIED' } as const);
  }
  @Post('auth/logout')
  @HttpCode(200)
  @AuthFlow()
  async logout(
    @Body() body: unknown,
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: AuthResponse,
  ) {
    emptyDto(body);
    await this.runtime.accounts.logout(
      this.cookies(req),
      bearer(req.headers),
      this.context(req),
    );
    const names = cookieNames(this.runtime.config);
    res.setHeader('Set-Cookie', [
      authCookie(this.runtime.config, names.refresh, '', 0),
      authCookie(this.runtime.config, names.flow, '', 0),
      ...(googleFlowCookie(this.runtime.config, req.headers)
        ? [googleCookie(this.runtime.config, '', 0)]
        : []),
    ]);
    return ok({ accepted: true });
  }
  @Get('dashboard')
  @Roles('GET /dashboard')
  async dashboard(@Query() raw: unknown, @Req() req: AuthRequest) {
    const includeCore = schedulingDashboardRequested(raw);
    if (includeCore === null) invalidRequest();
    return authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      'GET /dashboard',
      async (tx, actor) => {
        const core = includeCore ? await readCoreDashboard(tx, actor) : null;
        const summary: DashboardSummary = {
          role: actor.role,
          widgets: [
            { key: 'account', state: 'AVAILABLE' },
            { key: 'module-data', state: 'DEFERRED' },
            ...(core
              ? [{ key: 'clinical-core', state: 'AVAILABLE' as const }]
              : []),
          ],
          ...(core ? { core } : {}),
        };
        return ok(summary);
      },
    );
  }
  @Get('auth/me')
  @Roles('GET /auth/me')
  async me(@Req() req: AuthRequest) {
    return ok(
      await authorizedResource(
        this.runtime.accounts,
        bearer(req.headers),
        'GET /auth/me',
        async (_tx, actor) => actor,
      ),
    );
  }
}
