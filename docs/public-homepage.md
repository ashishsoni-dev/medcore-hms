# Public homepage — Phase 1, Step 7A

Reference: approved `02_Public_Homepage.png`. Route `/` now renders the public layout; the reusable component preview is no longer rendered at the root and no additional public routes were introduced. The approved image is reconstructed as responsive HTML, not as a screenshot background. Only the hospital artwork (without UI labels) is cropped from the supplied reference into a local WebP asset, so the design works without external image services. City Care Hospital is fictional and is not used as a database ID or a source of authorization.

The header, hero, eight module cards, and three information panels retain the approved composition while allowing professional layout refinements. The centered content grid uses a maximum width of 1440px, consistent gutters, larger section spacing, a contained hero with locally bundled hospital art, short descriptions on module cards, and a minimal footer. The navigation collapses into a keyboard-accessible menu below 900px; module cards use four columns on desktop, two on tablets, and compact single-column layouts below 480px. Primary mobile controls have a minimum 44px touch target. These are responsive interpretations of the approved design, not new application features. Inter and Lucide reuse the existing design system. Compliance is not certified: the design's "Secure & Compliant" heading is adapted to "Secure by Design". Mobile arrangements are responsive interpretations because separate mobile references were not supplied.

At this checkpoint login/registration, hospital context, user-role information, help and module overview controls open accessible informational dialogs. They do not collect secrets, select privileged roles or open protected layouts. Replace the auth preview actions with `/login` and `/register` links once the routes are implemented in Step 7B. Functional authentication and tenant onboarding remain assigned to their later implementation steps. The existing component preview source remains unreferenced and can be removed once all layouts are verified.

## Check

Run repository formatting, frontend navigation tests, typecheck, lint and build. Open `/` at desktop, 768px, 375px and 320px viewport widths. Verify the mobile menu opens and closes, shows the same navigation and hospital/authentication actions, and closes after following a section link. Confirm both authentication actions, all module dialogs, user roles and help open and close with the keyboard; ensure the underlying page remains usable and there is no horizontal overflow. The hospital illustration should load without internet access. No backend dependencies, database data, credentials or Docker settings are changed.

## Refinement checkpoint

The homepage-only refinement was checked in a static Chromium rendering at 15 widths from 320px to 1920px, including the mobile menu in its open and closed markup states. These checks used mocked framework components and do not replace a real Next.js build or live interaction tests. Confirm the full application build and actual keyboard/dialog/menu behavior before marking this checkpoint complete. No dependency, environment, database or Docker change is required.

## Hero polish checkpoint

The hero uses an inset photographic panel, a soft mint background, more balanced heading and description spacing, and a stronger primary action. The existing fictional hospital artwork is retained locally; the section stacks on tablets and phones, with a proportional image crop and full-width actions on narrow screens. All other homepage sections and preview interactions are preserved. The development-only Next.js indicator is disabled in `frontend/next.config.mjs`; compilation and runtime errors are still reported. No new dependencies, routes, database operations or authentication functionality are introduced.

Verify the homepage on desktop, tablet and mobile; restart Next.js to load the new configuration. Confirm both authentication preview dialogs and the mobile menu still work.

Static Chromium previews (with mocked framework components and a fallback font) passed layout, image loading and hero button geometry checks at 21 viewport widths from 320px to 1920px. A real Next.js build and actual interactive verification remain required.
