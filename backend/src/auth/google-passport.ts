import passport from 'passport';
import type { Request, Response } from 'express';
import type { GoogleFlow } from './google-flow';
/** Isolated Passport strategy: no Passport session; MedCore creates its own session after confirmation. */
export class GooglePassport {
  private readonly auth = new passport.Passport();
  constructor(flow: GoogleFlow) {
    const strategy: passport.Strategy = {
      name: 'medcore-google',
      authenticate(
        this: passport.StrategyCreated<passport.Strategy>,
        req: Request,
      ) {
        void flow.callback(req.headers, req.query).then(
          (valid) => {
            if (valid) this.success({ verified: true });
            else this.fail();
          },
          () => this.fail(),
        );
      },
    };
    this.auth.use('medcore-google', strategy);
  }
  verify(req: Request, res: Response): Promise<boolean> {
    return new Promise((resolve) => {
      this.auth.initialize()(req, res, (error?: unknown) => {
        if (error) {
          resolve(false);
          return;
        }
        this.auth.authenticate(
          'medcore-google',
          { session: false },
          (error: unknown, user: unknown) => resolve(!error && !!user),
        )(req, res, () => resolve(false));
      });
    });
  }
}
