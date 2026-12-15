# Phase 1 — Authentication layouts

Step 7B implements the four existing public authentication routes using a shared route-group layout and the Teal Mint system. References: approved screenshots 03–06, Roadmap v1.1 Phase 1 pages 01–04, and the existing authentication API contracts.

| Route                | Layout                                                                                                                                                                  |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/login`             | One email/password form for all nine roles; disabled Google option with configuration notice; registration and recovery links.                                          |
| `/register`          | Patient-only account, demographics and fictional hospital selection; password confirmation; demonstration consent. Staff provisioning remains administrator-controlled. |
| `/password-recovery` | Recovery and reset-form preview states within one route; no token accepted or email sent.                                                                               |
| `/verify`            | Six-digit email OTP layout preview; no authorized challenge, resend disabled; channel and destination will be server-controlled.                                        |

The homepage authentication controls now link to these routes. The approved hospital artwork and shared brand are reused locally. The mobile layout prioritizes the form and places the introduction below it. There are no new dependencies, schema changes or additional application pages.

## Boundaries

The forms are explicitly non-operational previews: no network requests, sensitive values in URLs, storage, session creation, privilege selection, simulated success, or real account changes. Input names are intentionally absent until the connected submit handlers are implemented; the form method is POST as a fallback. Only fictional details may be entered. Browser validation, password visibility, password confirmation and OTP normalization are preview interactions, not security enforcement.

Step 8 must connect the existing typed API contracts, enforce server-side validation, secure session and challenge management, load verified hospitals, implement authorized email/phone challenge states, cooldown/error handling, account recovery, and route protection. No real OTP or reset credential should be logged. Google and external delivery remain unavailable until configured in their planned phases. The reference staff-registration choice is removed per the roadmap. Demonstration consent is not production terms or a privacy policy; real consent text must be provided and reviewed before production.
