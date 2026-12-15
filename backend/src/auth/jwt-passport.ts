import passport from 'passport';
import type { Request, Response } from 'express';
import type { CurrentUser } from '@medcore/types';
import { bearer } from './http-policy';
import type { AccountAuth } from './account-auth';

/** Passport strategy using the existing strict JWT verifier and live Redis/database validation. */
export class JwtPassport {
  private readonly auth = new passport.Passport();
  constructor(accounts: Pick<AccountAuth, 'me'>) {
    const strategy: passport.Strategy = {
      name: 'medcore-jwt',
      authenticate(
        this: passport.StrategyCreated<passport.Strategy>,
        req: Request,
      ) {
        const token = bearer(req.headers);
        if (!token) {
          this.fail();
          return;
        }
        void accounts.me(token).then(
          (user) => {
            if (user) this.success(user);
            else this.fail();
          },
          () => this.error(new Error('Authentication unavailable')),
        );
      },
    };
    this.auth.use('medcore-jwt', strategy);
  }
  verify(req: Request, res: Response): Promise<CurrentUser | null> {
    return new Promise((resolve, reject) => {
      this.auth.initialize()(req, res, (error?: unknown) => {
        if (error) {
          reject(new Error('Authentication unavailable'));
          return;
        }
        this.auth.authenticate(
          'medcore-jwt',
          { session: false },
          (failure: unknown, user: unknown) => {
            if (failure) reject(new Error('Authentication unavailable'));
            else
              resolve(
                user && typeof user === 'object' ? (user as CurrentUser) : null,
              );
          },
        )(req, res, () => resolve(null));
      });
    });
  }
}
