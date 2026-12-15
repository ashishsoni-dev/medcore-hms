'use client';

import Link from 'next/link';
import { NavigationPending } from '../shared/navigation-pending';
import { useRouter } from 'next/navigation';
import {
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type FormEvent,
  type ReactNode,
} from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  Eye,
  EyeOff,
  Info,
  KeyRound,
  LockKeyhole,
  LogIn,
  Mail,
  ShieldCheck,
  UserPlus,
} from 'lucide-react';
import { Button } from '../ui/button';
import { Input, Label, Select } from '../ui/input';
import { normalizeOtp, passwordIssue } from '../../lib/auth-preview';
import {
  loginSchema,
  registrationSchema,
  recoverySchema,
  resetSchema,
  verifySchema,
  resendSchema,
  phoneRequestSchema,
} from '../../lib/auth-validation';

import {
  authClient,
  authErrorMessage,
  AuthClientError,
  onAuthChanged,
  type HospitalPage,
} from '../../lib/auth-client';
import type { VerificationChallenge } from '@medcore/types';
const passwordHint =
  'At least 8 characters, with a letter, a number and a special character.';

function Panel({
  title,
  description,
  icon,
  children,
}: {
  title: string;
  description: string;
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="auth-panel" aria-labelledby="auth-title">
      <div className="auth-panel-heading">
        <span className="auth-panel-icon" aria-hidden="true">
          {icon}
        </span>
        <h1 id="auth-title">{title}</h1>
        <p>{description}</p>
      </div>
      <div className="auth-notice">
        <Info aria-hidden="true" />
        <p>
          {process.env.NODE_ENV !== 'production' || process.env.NEXT_PUBLIC_MEDCORE_LOCAL_DEMO === 'true' ? (
            <><strong>Local demonstration.</strong> Use fictional details only. Email and phone codes are available through the restricted local inbox; no external messages are sent.</>
          ) : (
            <><strong>Fictional demonstration.</strong> Use fictional details only. Real email delivery is restricted to approved test addresses. Other supported demonstration challenges use the private operator inbox; SMS is not sent externally.</>
          )}
        </p>
      </div>
      {children}
    </section>
  );
}

function Field({
  label,
  id,
  children,
  hint,
}: {
  label: string;
  id: string;
  children: ReactNode;
  hint?: string;
}) {
  return (
    <div className="auth-field">
      <Label className="auth-label" htmlFor={id}>
        {label}
      </Label>
      {children}
      {hint && (
        <p id={`${id}-hint`} className="auth-hint">
          {hint}
        </p>
      )}
    </div>
  );
}

function TextField({
  id,
  label,
  hint,
  ...props
}: ComponentProps<typeof Input> & {
  id: string;
  label: string;
  hint?: string;
}) {
  return (
    <Field id={id} label={label} hint={hint}>
      <Input
        {...props}
        id={id}
        className="auth-input"
        aria-describedby={hint ? `${id}-hint` : undefined}
      />
    </Field>
  );
}

function PasswordField({
  id,
  label,
  value,
  onChange,
  newPassword = false,
  showHint = false,
  disabled = false,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  newPassword?: boolean;
  showHint?: boolean;
  disabled?: boolean;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <Field id={id} label={label} hint={showHint ? passwordHint : undefined}>
      <div className="auth-password-wrap">
        <Input
          id={id}
          className="auth-input auth-password-input"
          type={visible ? 'text' : 'password'}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          disabled={disabled}
          autoComplete={newPassword ? 'new-password' : 'current-password'}
          required
          maxLength={72}
          placeholder={
            newPassword ? 'Create a password' : 'Enter your password'
          }
          aria-describedby={showHint ? `${id}-hint` : undefined}
        />
        <button
          type="button"
          disabled={disabled}
          className="auth-password-toggle"
          aria-label={`${visible ? 'Hide' : 'Show'} ${label.toLowerCase()}`}
          aria-pressed={visible}
          onClick={() => setVisible((old) => !old)}
        >
          {visible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
        </button>
      </div>
    </Field>
  );
}

function Feedback({ error, message }: { error: string; message: string }) {
  return (
    <>
      {error && (
        <p className="auth-feedback auth-error" role="alert">
          {error}
        </p>
      )}
      {message && (
        <p className="auth-feedback" role="status">
          {message}
        </p>
      )}
    </>
  );
}

function SignInLink() {
  return (
    <p className="auth-bottom-link">
      <Link href="/login">
        <ArrowLeft aria-hidden="true" /> Back to sign in
        <NavigationPending className="ml-1" />
      </Link>
    </p>
  );
}

function useSubmission() {
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const clear = () => {
    setError('');
    setMessage('');
  };
  async function run(
    work: () => Promise<void>,
    action: Parameters<typeof authErrorMessage>[1] = 'general',
  ) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    clear();
    try {
      await work();
    } catch (failure) {
      setError(authErrorMessage(failure, action));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  return { busy, error, message, setError, setMessage, clear, run };
}
const field = (data: FormData, key: string) => String(data.get(key) ?? '');

export function LoginForm({
  expired = false,
  googleResult,
}: {
  expired?: boolean;
  googleResult?: 'ready' | 'failed';
}) {
  const router = useRouter();
  const [password, setPassword] = useState('');
  const [email, setEmail] = useState('');
  const [googleEnabled, setGoogleEnabled] = useState(false);
  const [googleFinished, setGoogleFinished] = useState(false);
  const s = useSubmission();
  useEffect(() => {
    let active = true;
    async function availability() {
      try {
        const enabled = await authClient().googleAvailable();
        if (active) setGoogleEnabled(enabled);
      } catch {
        if (active) setGoogleEnabled(false);
      }
    }
    void availability();
    return () => {
      active = false;
    };
  }, []);
  function beginGoogle(link: boolean) {
    if (!googleEnabled || s.busy) return;
    const request = link ? loginSchema.safeParse({ email, password }) : null;
    if (request && !request.success) {
      s.setError(
        'Enter your verified account email and current password to link Google.',
      );
      return;
    }
    const credentials = request?.success ? request.data : undefined;
    void s.run(async () => {
      try {
        const url = await authClient().startGoogle(credentials);
        window.location.assign(url);
      } finally {
        setPassword('');
      }
    }, 'login');
  }
  function finishGoogle() {
    if (s.busy || googleFinished || !googleEnabled) return;
    setGoogleFinished(true);
    void s.run(async () => {
      await authClient().completeGoogle();
      window.location.replace('/dashboard');
    }, 'login');
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const request = loginSchema.safeParse({ email: field(data, 'email'), password });
    if (!request.success) {
      s.setError('Enter a valid email and password (maximum 72 UTF-8 bytes).');
      return;
    }
    void s.run(async () => {
      try {
        const result = await authClient().login(request.data);
        if (result.status === 'VERIFICATION_REQUIRED') router.push('/verify');
        else window.location.replace('/dashboard'); // clear any pre-authentication Next.js router cache
      } finally {
        setPassword('');
      }
    }, 'login');
  }
  return (
    <Panel
      title="Welcome back"
      description="Sign in to your MedCore HMS account. Your access is determined by your assigned role."
      icon={<LogIn />}
    >
      {expired && (
        <p className="auth-feedback mb-3" role="status">
          Your session expired or is no longer valid. Please sign in again.
        </p>
      )}
      <form
        className="auth-form"
        method="post"
        autoComplete="off"
        onSubmit={submit}
        onChange={s.clear}
        aria-busy={s.busy}
      >
        <TextField
          id="login-email"
          name="email"
          label="Email address"
          type="email"
          autoComplete="email"
          placeholder="you@example.com"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          required
          maxLength={254}
          disabled={s.busy}
        />
        <PasswordField
          id="login-password"
          label="Password"
          value={password}
          onChange={setPassword}
          disabled={s.busy}
        />
        <div className="auth-form-link">
          <Link href="/password-recovery">
            Forgot password?
            <NavigationPending className="ml-1" />
          </Link>
        </div>
        <Button type="submit" className="auth-primary" disabled={s.busy}>
          <LogIn aria-hidden="true" /> {s.busy ? 'Signing in…' : 'Sign in'}{' '}
          <ArrowRight className="auth-submit-arrow" aria-hidden="true" />
        </Button>
        <Feedback error={s.error} message={s.message} />
      </form>
      <div className="auth-divider">
        <span>or</span>
      </div>
      {googleResult === 'failed' && (
        <p className="auth-feedback auth-error" role="alert">
          Google sign-in was cancelled, expired or could not be verified. Try
          again or use your password.
        </p>
      )}
      {googleResult === 'ready' && !googleFinished && (
        <>
          <p className="auth-hint auth-center" role="status">
            Complete the verified Google request in this browser. Your existing
            MedCore account must be linked.
          </p>
          <Button
            type="button"
            className="auth-primary"
            disabled={!googleEnabled || s.busy}
            onClick={finishGoogle}
          >
            Finish Google sign-in
            <ArrowRight />
          </Button>
        </>
      )}
      <Button
        type="button"
        className="auth-secondary"
        variant="outline"
        disabled={!googleEnabled || s.busy}
        onClick={() => beginGoogle(false)}
      >
        <span className="auth-google-mark" aria-hidden="true">
          G
        </span>{' '}
        Continue with Google
      </Button>
      {googleEnabled ? (
        <>
          <Button
            type="button"
            variant="outline"
            className="auth-secondary"
            disabled={s.busy}
            onClick={() => beginGoogle(true)}
          >
            Link Google using entered credentials
          </Button>
          <p className="auth-hint auth-center">
            First-time linking requires your existing verified account email and
            current password. Google must confirm the same email.
          </p>
        </>
      ) : (
        <p className="auth-hint auth-center">
          Google sign-in requires online configuration.
        </p>
      )}
      <p className="auth-bottom-link">
        New to MedCore?{' '}
        <Link href="/register">
          Create a patient account
          <NavigationPending className="ml-1" />
        </Link>
      </p>
    </Panel>
  );
}

export function RegisterForm() {
  const router = useRouter();
  const s = useSubmission();
  const [today, setToday] = useState<string | undefined>(undefined);
  useEffect(() => {
    setToday(
      new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date()),
    );
  }, []);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [query, setQuery] = useState({ page: 1, search: '', attempt: 0 });
  const [hospitalPage, setHospitalPage] = useState<HospitalPage | null>(null);
  const [hospitalError, setHospitalError] = useState('');
  const [hospitalId, setHospitalId] = useState('');
  useEffect(() => {
    let active = true;
    Promise.resolve()
      .then(() => authClient().hospitals(query.page, query.search))
      .then((result) => {
        if (active) setHospitalPage(result);
      })
      .catch((error) => {
        if (active) setHospitalError(authErrorMessage(error));
      });
    return () => {
      active = false;
    };
  }, [query]);
  function findHospitals(page: number, search = query.search) {
    setHospitalId('');
    setHospitalPage(null);
    setHospitalError('');
    setQuery((previous) => ({ page, search, attempt: previous.attempt + 1 }));
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    s.clear();
    const issue = passwordIssue(password);
    const data = new FormData(event.currentTarget);
    if (issue || password !== confirm) {
      s.setError(issue ?? 'Passwords do not match.');
      return;
    }
    if (
      !hospitalPage?.items.some((item) => item.id === hospitalId) ||
      data.get('consent') !== 'on'
    ) {
      s.setError('Select a verified hospital and confirm consent.');
      return;
    }
    const phone = field(data, 'phone').trim();
    const request = registrationSchema().safeParse({
      hospitalId,
      name: field(data, 'name'),
      email: field(data, 'email'),
      dateOfBirth: field(data, 'dob'),
      sex: field(data, 'sex'),
      ...(phone ? { phone } : {}),
      password,
      consent: true,
    });
    if (!request.success) {
      s.setError('Check your name, email, date of birth, sex and optional phone number.');
      return;
    }
    void s.run(async () => {
      try {
        await authClient().register(request.data);
        router.push('/verify');
      } finally {
        setPassword('');
        setConfirm('');
      }
    });
  }
  return (
    <Panel
      title="Create your patient account"
      description="Register to access your own appointments and hospital services."
      icon={<UserPlus />}
    >
      <div className="auth-context">
        <Building2 aria-hidden="true" />
        <p>
          Hospital staff and administrator accounts are created by authorized
          administrators.{' '}
          <Link href="/login">
            Staff sign in
            <NavigationPending className="ml-1" />
          </Link>
          .
        </p>
      </div>
      <form
        className="auth-form"
        method="post"
        autoComplete="off"
        onSubmit={submit}
        onChange={s.clear}
        aria-busy={s.busy}
      >
        <div className="auth-field-grid">
          <TextField
            id="register-name"
            name="name"
            label="Full name"
            autoComplete="name"
            placeholder="Full name"
            required
            maxLength={120}
            disabled={s.busy}
          />
          <TextField
            id="register-email"
            name="email"
            label="Email address"
            type="email"
            autoComplete="email"
            placeholder="you@example.com"
            required
            maxLength={254}
            disabled={s.busy}
          />
        </div>
        <div className="auth-field-grid">
          <TextField
            id="register-dob"
            name="dob"
            label="Date of birth"
            type="date"
            autoComplete="bday"
            required
            min="1900-01-01"
            max={today}
            disabled={s.busy}
          />
          <Field id="register-sex" label="Sex">
            <Select
              id="register-sex"
              name="sex"
              className="auth-input"
              defaultValue=""
              required
              disabled={s.busy}
            >
              <option value="" disabled>
                Select
              </option>
              <option value="female">Female</option>
              <option value="male">Male</option>
              <option value="other">Other</option>
              <option value="unknown">Prefer not to say</option>
            </Select>
          </Field>
        </div>
        <TextField
          id="register-phone"
          name="phone"
          label="Mobile number (optional)"
          type="tel"
          autoComplete="tel"
          placeholder="Enter mobile number"
          maxLength={25}
          disabled={s.busy}
        />
        <Field
          id="register-hospital"
          label="Hospital"
          hint="Only currently verified hospitals from the API are available."
        >
          <div className="auth-hospital-search">
            <Input
              aria-label="Search verified hospitals"
              type="search"
              placeholder="Find hospital or city"
              value={searchInput}
              maxLength={120}
              disabled={s.busy}
              onChange={(e) => setSearchInput(e.target.value)}
            />
            <Button
              variant="outline"
              type="button"
              disabled={s.busy}
              onClick={() => findHospitals(1, searchInput.trim())}
            >
              Search
            </Button>
          </div>
          <Select
            id="register-hospital"
            className="auth-input"
            value={hospitalId}
            onChange={(e) => setHospitalId(e.target.value)}
            required
            disabled={s.busy || !hospitalPage?.items.length}
            aria-describedby="register-hospital-hint"
          >
            <option value="" disabled>
              {hospitalError
                ? 'Hospital list unavailable'
                : !hospitalPage
                  ? 'Loading verified hospitals…'
                  : hospitalPage.items.length
                    ? 'Select a hospital'
                    : 'No verified hospitals available'}
            </option>
            {hospitalPage?.items.map((item) => (
              <option value={item.id} key={item.id}>
                {item.name}
                {item.city ? ` · ${item.city}` : ''}
              </option>
            ))}
          </Select>
          {hospitalError && (
            <div className="auth-feedback auth-error" role="alert">
              {hospitalError}{' '}
              <Button
                size="sm"
                variant="outline"
                type="button"
                onClick={() => findHospitals(query.page)}
              >
                Retry
              </Button>
            </div>
          )}
          {hospitalPage && !hospitalPage.items.length && (
            <p className="auth-hint" role="status">
              {query.search
                ? 'No matching verified hospitals. Try another search.'
                : 'Registration opens after a hospital is verified by an administrator.'}
            </p>
          )}
          {!!hospitalPage && hospitalPage.totalPages > 1 && (
            <div className="auth-hospital-search">
              <Button
                size="sm"
                variant="outline"
                type="button"
                disabled={s.busy || query.page <= 1}
                onClick={() => findHospitals(query.page - 1)}
              >
                Previous
              </Button>
              <span className="auth-hint">
                {query.page} / {hospitalPage.totalPages}
              </span>
              <Button
                size="sm"
                variant="outline"
                type="button"
                disabled={s.busy || query.page >= hospitalPage.totalPages}
                onClick={() => findHospitals(query.page + 1)}
              >
                Next
              </Button>
            </div>
          )}
        </Field>
        <div className="auth-field-grid">
          <PasswordField
            id="register-password"
            label="Password"
            value={password}
            onChange={setPassword}
            newPassword
            showHint
            disabled={s.busy}
          />
          <PasswordField
            id="register-confirm"
            label="Confirm password"
            value={confirm}
            onChange={setConfirm}
            newPassword
            disabled={s.busy}
          />
        </div>
        <label className="auth-consent">
          <input name="consent" type="checkbox" required disabled={s.busy} />
          <span>
            I consent to creating a fictional patient account and processing the
            entered demonstration details.
          </span>
        </label>
        <Button
          type="submit"
          className="auth-primary"
          disabled={s.busy || !hospitalId || !hospitalPage}
        >
          <UserPlus aria-hidden="true" />
          {s.busy ? 'Registering…' : 'Register account'}
          <ArrowRight className="auth-submit-arrow" aria-hidden="true" />
        </Button>
        <Feedback error={s.error} message={s.message} />
      </form>
      <p className="auth-bottom-link">
        Already have an account?{' '}
        <Link href="/login">
          Sign in
          <NavigationPending className="ml-1" />
        </Link>
      </p>
    </Panel>
  );
}

export function RecoveryForm() {
  const [reset, setReset] = useState(false);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [token, setToken] = useState('');
  const s = useSubmission();
  const [finished, setFinished] = useState(false);
  function changeMode() {
    setReset((value) => !value);
    setPassword('');
    setConfirm('');
    setToken('');
    setFinished(false);
    s.clear();
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    s.clear();
    const data = new FormData(event.currentTarget);
    if (!reset) {
      const request = recoverySchema.safeParse({ email: field(data, 'email') });
      if (!request.success) {
        s.setError('Enter a valid email address.');
        return;
      }
      void s.run(async () => {
        await authClient().forgot(request.data.email);
        s.setMessage(
          'If the account is eligible, recovery instructions have been issued. In local mode, use the restricted operator inbox.',
        );
      });
      return;
    }
    const issue = passwordIssue(password);
    if (issue || password !== confirm) {
      s.setError(issue ?? 'Passwords do not match.');
      return;
    }
    const request = resetSchema.safeParse({ token: token.trim(), password });
    if (!request.success) {
      s.setError(
        'Enter the complete reset or activation token from the authorized message.',
      );
      return;
    }
    void s.run(async () => {
      try {
        await authClient().reset(request.data);
        setFinished(true);
        s.setMessage(
          'Password saved. Any previous sessions have been revoked. Sign in again.',
        );
      } finally {
        setPassword('');
        setConfirm('');
        setToken('');
      }
    }, 'reset');
  }
  return (
    <Panel
      title={reset ? 'Set a new password' : 'Forgot your password?'}
      description={
        reset
          ? 'Use the single-use recovery or staff activation token from your authorized message.'
          : 'Enter the email address associated with your account to request recovery instructions.'
      }
      icon={reset ? <KeyRound /> : <LockKeyhole />}
    >
      <form
        key={String(reset)}
        method="post"
        autoComplete="off"
        className="auth-form"
        onSubmit={submit}
        onChange={s.clear}
        aria-busy={s.busy}
      >
        {reset ? (
          <>
            <TextField
              id="reset-token"
              label="Recovery or activation token"
              type="password"
              autoComplete="off"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="Paste the authorized token"
              maxLength={80}
              required
              disabled={s.busy || finished}
              hint="Use your authorized email or private demonstration inbox; never share the token or paste it into a URL."
            />
            <PasswordField
              id="reset-password"
              label="New password"
              value={password}
              onChange={setPassword}
              newPassword
              showHint
              disabled={s.busy || finished}
            />
            <PasswordField
              id="reset-confirm"
              label="Confirm new password"
              value={confirm}
              onChange={setConfirm}
              newPassword
              disabled={s.busy || finished}
            />
          </>
        ) : (
          <TextField
            id="recovery-email"
            name="email"
            label="Registered email address"
            type="email"
            autoComplete="email"
            placeholder="you@example.com"
            required
            maxLength={254}
            disabled={s.busy}
          />
        )}
        <Button
          type="submit"
          className="auth-primary"
          disabled={s.busy || finished}
        >
          {reset ? (
            <KeyRound aria-hidden="true" />
          ) : (
            <Mail aria-hidden="true" />
          )}
          {s.busy
            ? 'Please wait…'
            : reset
              ? 'Reset password'
              : 'Request recovery'}
          <ArrowRight className="auth-submit-arrow" aria-hidden="true" />
        </Button>
        <Feedback error={s.error} message={s.message} />
      </form>
      <button
        className="auth-text-button"
        type="button"
        disabled={s.busy}
        onClick={changeMode}
      >
        {reset
          ? 'Return to recovery form'
          : 'I have a reset or activation token'}
      </button>
      <SignInLink />
    </Panel>
  );
}

export function VerificationForm({ phone = false }: { phone?: boolean }) {
  const router = useRouter();
  const s = useSubmission();
  const [challenge, setChallenge] = useState<VerificationChallenge | null>(
    null,
  );
  const [otp, setOtp] = useState('');
  const [contact, setContact] = useState('');
  const [now, setNow] = useState(0);
  const [ready, setReady] = useState(false);
  const [phoneAuthorized, setPhoneAuthorized] = useState(false);
  const [completed, setCompleted] = useState(false);
  const [loadError, setLoadError] = useState('');
  useEffect(() => {
    let active = true;
    let changed = false;
    const client = () => authClient();
    async function prepare() {
      try {
        if (phone) {
          const user = await client().currentUser();
          if (!active || changed) return;
          setPhoneAuthorized(true);
          if (user.phoneVerified) setCompleted(true);
        }
        const pending = client().pendingChallenge();
        if (active && !changed)
          setChallenge(
            pending?.channel === (phone ? 'PHONE' : 'EMAIL') ? pending : null,
          );
      } catch (failure) {
        if (!active || changed) return;
        if (
          failure instanceof AuthClientError &&
          failure.status === 401 &&
          phone
        ) {
          window.location.replace('/login?reason=session-expired');
          return;
        }
        setLoadError(authErrorMessage(failure));
      } finally {
        if (active && !changed) setReady(true);
      }
    }
    void prepare();
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    const unsubscribe = onAuthChanged(() => {
      changed = true;
      setChallenge(null);
      setOtp('');
      setContact('');
      setPhoneAuthorized(false);
      setCompleted(false);
      setReady(true);
      setLoadError(
        'The browser session changed. Restart verification from your account.',
      );
    });
    return () => {
      active = false;
      unsubscribe();
      window.clearInterval(timer);
    };
  }, [phone]);
  const expired = !!challenge && now >= Date.parse(challenge.expiresAt);
  const cooldown = challenge
    ? Math.max(
        0,
        Math.ceil((Date.parse(challenge.resendAvailableAt) - now) / 1000),
      )
    : 0;
  const valid = phone ? phoneAuthorized : true;
  function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!challenge || !valid || expired) return;
    const parsed = verifySchema.safeParse({ action: 'verify', challengeId: challenge.challengeId, otp });
    if (!parsed.success) {
      s.setError('Enter the six-digit verification code.');
      return;
    }
    const request = parsed.data;
    void s.run(async () => {
      try {
        const client = authClient();
        const result = phone
          ? await client.verifyPhone(request)
          : await client.verifyEmail(request);
        if (result.status !== 'VERIFIED')
          throw new AuthClientError(503, 'INVALID_RESPONSE');
        setChallenge(null);
        setCompleted(true);
        s.setMessage(
          phone
            ? 'Phone verified successfully.'
            : 'Email verified. You can now sign in.',
        );
      } finally {
        setOtp('');
      }
    }, 'verify');
  }
  function resend() {
    if (!challenge || !valid || expired || cooldown > 0 || s.busy) return;
    const parsed = resendSchema.safeParse({ action: 'resend', challengeId: challenge.challengeId });
    if (!parsed.success) {
      s.setError('Restart verification from your account.');
      return;
    }
    const request = parsed.data;
    void s.run(async () => {
      const client = authClient();
      const result = phone
        ? await client.verifyPhone(request)
        : await client.verifyEmail(request);
      if (result.status !== 'CHALLENGE')
        throw new AuthClientError(503, 'INVALID_RESPONSE');
      setChallenge(result.challenge);
      setNow(Date.now());
      setOtp('');
      s.setMessage('A new verification code has been issued.');
    }, 'verify');
  }
  function requestPhone(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!phoneAuthorized) return;
    const request = phoneRequestSchema.safeParse({ action: 'request', phone: contact });
    if (!request.success) {
      s.setError('Enter a valid phone number.');
      return;
    }
    void s.run(async () => {
      const result = await authClient().verifyPhone(request.data);
      if (result.status !== 'CHALLENGE')
        throw new AuthClientError(503, 'INVALID_RESPONSE');
      setContact('');
      setChallenge(result.challenge);
      setNow(Date.now());
      s.setMessage(
        'Verification code issued to the saved phone in the local inbox.',
      );
    }, 'verify');
  }
  return (
    <Panel
      title={phone ? 'Verify your phone' : 'Verify your identity'}
      description="Enter the six-digit verification code issued for your authorized challenge."
      icon={<ShieldCheck />}
    >
      {!ready ? (
        <p className="auth-feedback" role="status">
          Checking verification session…
        </p>
      ) : loadError ? (
        <p className="auth-feedback auth-error" role="alert">
          {loadError}
        </p>
      ) : completed ? (
        <>
          <p className="auth-feedback" role="status">
            {phone ? 'Your phone is verified.' : 'Your email is verified.'}
          </p>
          <Button
            type="button"
            className="auth-primary"
            onClick={() =>
              phone
                ? window.location.replace('/dashboard')
                : router.replace('/login')
            }
          >
            {phone ? 'Return to dashboard' : 'Continue to sign in'}
            <ArrowRight />
          </Button>
        </>
      ) : valid && challenge ? (
        <>
          <div className="auth-context">
            <Mail aria-hidden="true" />
            <p>
              <strong>
                {phone ? 'Phone verification' : 'Email verification'}
              </strong>
              <br />
              {challenge.delivery === 'LOCAL_RESTRICTED'
                ? 'Retrieve the code privately using the restricted local operator inbox.'
                : challenge.delivery === 'QUEUED'
                  ? 'Check your approved email inbox for the verification code.'
                  : 'Delivery is unavailable.'}
            </p>
          </div>
          <form
            method="post"
            autoComplete="off"
            className="auth-form"
            onSubmit={verify}
            aria-busy={s.busy}
          >
            <Field
              id="verify-otp"
              label="Verification code"
              hint="Enter exactly six digits. Do not share your code."
            >
              <Input
                id="verify-otp"
                className="auth-input auth-otp-input"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                value={otp}
                onChange={(event) => {
                  setOtp(normalizeOtp(event.target.value));
                  s.clear();
                }}
                required
                disabled={expired || s.busy}
                placeholder="000000"
                aria-describedby="verify-otp-hint"
              />
            </Field>
            <div className="auth-resend-row">
              <span>
                {expired
                  ? 'Code expired'
                  : cooldown > 0
                    ? `Resend in ${cooldown}s`
                    : 'You can request a new code'}
              </span>
              {expired ? (
                <button
                  type="button"
                  disabled={s.busy}
                  onClick={() => {
                    authClient().clearChallenge();
                    setChallenge(null);
                    setOtp('');
                    if (!phone) router.replace('/login');
                  }}
                >
                  {phone ? 'Request new challenge' : 'Return to sign in'}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={s.busy || cooldown > 0}
                  onClick={resend}
                >
                  Resend code
                </button>
              )}
            </div>
            <Button
              type="submit"
              className="auth-primary"
              disabled={s.busy || expired || otp.length !== 6}
            >
              <ShieldCheck aria-hidden="true" />
              {s.busy ? 'Verifying…' : 'Verify & continue'}
              <ArrowRight className="auth-submit-arrow" aria-hidden="true" />
            </Button>
          </form>
        </>
      ) : phone && phoneAuthorized ? (
        <form
          className="auth-form"
          method="post"
          onSubmit={requestPhone}
          aria-busy={s.busy}
        >
          <TextField
            id="verify-phone"
            type="tel"
            label="Phone saved on your account"
            value={contact}
            onChange={(e) => setContact(e.target.value)}
            maxLength={25}
            required
            disabled={s.busy}
            hint="The server only permits the phone already associated with your account."
          />
          <Button type="submit" className="auth-primary" disabled={s.busy}>
            Request verification code
          </Button>
        </form>
      ) : (
        <p className="auth-feedback" role="status">
          No active challenge. Sign in or register to start verification. If you
          reloaded the page, request a new challenge after the cooldown.
        </p>
      )}
      <Feedback error={s.error} message={s.message} />
      {phone ? (
        <p className="auth-bottom-link">
          <Link href="/dashboard">
            Back to dashboard
            <NavigationPending className="ml-1" />
          </Link>
        </p>
      ) : (
        <SignInLink />
      )}
    </Panel>
  );
}
