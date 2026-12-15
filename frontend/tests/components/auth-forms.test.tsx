import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { LoginForm, RecoveryForm, RegisterForm, VerificationForm } from '../../components/auth/auth-forms';
import type { HospitalPage } from '../../lib/auth-client';
import type { VerificationChallenge } from '@medcore/types';

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  onAuthChanged: vi.fn(),
  unsubscribe: vi.fn(),
  api: {
    googleAvailable: vi.fn(),
    login: vi.fn(),
    hospitals: vi.fn(),
    register: vi.fn(),
    forgot: vi.fn(),
    reset: vi.fn(),
    pendingChallenge: vi.fn(),
    verifyEmail: vi.fn(),
    clearChallenge: vi.fn(),
  },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.push, replace: mocks.replace }),
}));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a>,
  useLinkStatus: () => ({ pending: false }),
}));
// Keep the real error mapping and validators; replace only the transport and
// browser session subscription. These tests never contact an API or provider.
vi.mock('../../lib/auth-client', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../lib/auth-client')>(),
  authClient: () => mocks.api,
  onAuthChanged: mocks.onAuthChanged,
}));

const hospitalId = '12345678-1234-1234-1234-123456789abc';
const challengeId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const hospitalPage: HospitalPage = {
  items: [{ id: hospitalId, name: 'Fictional Care Hospital', city: 'Demo City' }],
  page: 1, totalPages: 1, total: 1,
};
const email = 'fictional@example.test';
const password = 'Fictional123!';

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label, { exact: true }), { target: { value } });
}
function button(name: string) {
  return screen.getByRole<HTMLButtonElement>('button', { name });
}
function submit(name: string) {
  const form = button(name).form;
  if (!form) throw new Error('Expected a real form');
  // Deliberately bypass native validation to exercise application validation.
  fireEvent.submit(form);
}
async function renderLogin() {
  await act(async () => { render(<LoginForm />); });
}
async function fillRegistration(confirmation = password, consent = true) {
  render(<RegisterForm />);
  await screen.findByRole('option', { name: 'Fictional Care Hospital · Demo City' });
  fill('Full name', 'Fictional Patient');
  fill('Email address', email);
  fill('Date of birth', '2000-02-29');
  fill('Sex', 'unknown');
  fill('Hospital', hospitalId);
  fill('Password', password);
  fill('Confirm password', confirmation);
  if (consent) fireEvent.click(screen.getByRole('checkbox'));
}
function challenge(overrides: Partial<VerificationChallenge> = {}): VerificationChallenge {
  return {
    challengeId,
    channel: 'EMAIL',
    expiresAt: new Date(Date.now() + 600_000).toISOString(),
    resendAvailableAt: new Date(Date.now() + 300_000).toISOString(),
    delivery: 'LOCAL_RESTRICTED',
    ...overrides,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.onAuthChanged.mockReturnValue(mocks.unsubscribe);
  mocks.api.googleAvailable.mockResolvedValue(false);
  mocks.api.hospitals.mockResolvedValue(hospitalPage);
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('Unexpected network request'))));
});
afterEach(() => {
  try {
    cleanup();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

describe('real authentication forms', () => {
  test('login rejects malformed email and does not expose unavailable Google actions', async () => {
    await renderLogin();
    fill('Email address', 'invalid');
    fill('Password', password);
    submit('Sign in');
    expect(screen.getByRole('alert').textContent).toContain('Enter a valid email and password');
    expect(mocks.api.login).not.toHaveBeenCalled();
    expect(button('Continue with Google').disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Link Google using entered credentials' })).toBeNull();
  });

  test('password visibility toggle preserves exact input and never submits', async () => {
    await renderLogin();
    const field = screen.getByLabelText<HTMLInputElement>('Password', { exact: true });
    fill('Password', ' exact fictional password ');
    expect(field.type).toBe('password');
    fireEvent.click(button('Show password'));
    expect(field.type).toBe('text');
    expect(field.value).toBe(' exact fictional password ');
    expect(button('Hide password').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(button('Hide password'));
    expect(field.type).toBe('password');
    expect(mocks.api.login).not.toHaveBeenCalled();
  });

  test('login blocks duplicate submission and routes only a returned verification requirement', async () => {
    let resolve!: (value: { status: 'VERIFICATION_REQUIRED' }) => void;
    mocks.api.login.mockImplementation(() => new Promise((done) => { resolve = done; }));
    await renderLogin();
    fill('Email address', email);
    fill('Password', ' exact fictional password ');
    const form = button('Sign in').form!;
    fireEvent.submit(form);
    expect(button('Signing in…').disabled).toBe(true);
    fireEvent.submit(form);
    expect(mocks.api.login).toHaveBeenCalledTimes(1);
    expect(mocks.api.login).toHaveBeenCalledWith({ email, password: ' exact fictional password ' });
    expect(mocks.push).not.toHaveBeenCalled();
    await act(async () => { resolve({ status: 'VERIFICATION_REQUIRED' }); });
    expect(mocks.push).toHaveBeenCalledExactlyOnceWith('/verify');
    expect(screen.getByLabelText<HTMLInputElement>('Password', { exact: true }).value).toBe('');
  });

  test('login displays safe failure feedback and clears the submitted password', async () => {
    mocks.api.login.mockRejectedValue(new Error('fictional-private-diagnostic'));
    await renderLogin();
    fill('Email address', email);
    fill('Password', password);
    fireEvent.click(button('Sign in'));
    expect((await screen.findByRole('alert')).textContent).toBe('The service is unavailable. Please try again.');
    expect(screen.queryByText(/fictional-private-diagnostic/)).toBeNull();
    expect(screen.getByLabelText<HTMLInputElement>('Password', { exact: true }).value).toBe('');
    expect(button('Sign in').disabled).toBe(false);
    expect(mocks.push).not.toHaveBeenCalled();
  });

  test('registration rejects mismatched passwords and missing consent', async () => {
    await fillRegistration('Different123!', false);
    submit('Register account');
    expect(screen.getByRole('alert').textContent).toBe('Passwords do not match.');
    fill('Confirm password', password);
    submit('Register account');
    expect(screen.getByRole('alert').textContent).toBe('Select a verified hospital and confirm consent.');
    expect(mocks.api.register).not.toHaveBeenCalled();
  });

  test('registration sends the exact patient fields after hospital selection and consent', async () => {
    mocks.api.register.mockResolvedValue({});
    await fillRegistration();
    fill('Mobile number (optional)', '123');
    submit('Register account');
    expect(screen.getByRole('alert').textContent).toContain('optional phone number');
    expect(mocks.api.register).not.toHaveBeenCalled();
    fill('Mobile number (optional)', '');
    fireEvent.click(button('Register account'));
    await waitFor(() => expect(mocks.push).toHaveBeenCalledExactlyOnceWith('/verify'));
    expect(mocks.api.register).toHaveBeenCalledExactlyOnceWith({
      hospitalId, name: 'Fictional Patient', email, dateOfBirth: '2000-02-29',
      sex: 'unknown', password, consent: true,
    });
  });

  test('hospital directory failure requires explicit retry and selection', async () => {
    mocks.api.hospitals.mockRejectedValueOnce(new Error('fictional-private-diagnostic'));
    render(<RegisterForm />);
    expect((await screen.findByRole('alert')).textContent).toContain('The service is unavailable.');
    expect(button('Register account').disabled).toBe(true);
    expect(screen.getByLabelText<HTMLSelectElement>('Hospital', { exact: true }).disabled).toBe(true);
    expect(mocks.api.hospitals).toHaveBeenCalledTimes(1);
    fireEvent.click(button('Retry'));
    await screen.findByRole('option', { name: 'Fictional Care Hospital · Demo City' });
    expect(mocks.api.hospitals).toHaveBeenCalledTimes(2);
    expect(button('Register account').disabled).toBe(true);
    expect(mocks.api.register).not.toHaveBeenCalled();
  });

  test('recovery validates input and uses generic eligibility feedback', async () => {
    mocks.api.forgot.mockResolvedValue({});
    render(<RecoveryForm />);
    fill('Registered email address', 'invalid');
    submit('Request recovery');
    expect(screen.getByRole('alert').textContent).toBe('Enter a valid email address.');
    expect(mocks.api.forgot).not.toHaveBeenCalled();
    fill('Registered email address', email);
    fireEvent.click(button('Request recovery'));
    expect((await screen.findByRole('status')).textContent).toContain('If the account is eligible');
    expect(mocks.api.forgot).toHaveBeenCalledExactlyOnceWith(email);
  });

  test('reset rejects incomplete tokens and clears sensitive fields when changing mode', () => {
    render(<RecoveryForm />);
    fireEvent.click(button('I have a reset or activation token'));
    fill('Recovery or activation token', 'incomplete-fictional-token');
    fill('New password', password);
    fill('Confirm new password', password);
    submit('Reset password');
    expect(screen.getByRole('alert').textContent).toContain('complete reset or activation token');
    expect(mocks.api.reset).not.toHaveBeenCalled();
    fireEvent.click(button('Return to recovery form'));
    fireEvent.click(button('I have a reset or activation token'));
    expect(screen.getByLabelText<HTMLInputElement>('Recovery or activation token').value).toBe('');
    expect(screen.getByLabelText<HTMLInputElement>('New password', { exact: true }).value).toBe('');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('OTP preserves leading zeroes, gates submission and honors the resend cooldown', async () => {
    mocks.api.pendingChallenge.mockReturnValue(challenge());
    mocks.api.verifyEmail.mockResolvedValue({ status: 'VERIFIED' });
    render(<VerificationForm />);
    await screen.findByLabelText('Verification code');
    expect(button('Resend code').disabled).toBe(true);
    expect(button('Verify & continue').disabled).toBe(true);
    fill('Verification code', '00a0012');
    expect(screen.getByLabelText<HTMLInputElement>('Verification code').value).toBe('000012');
    fireEvent.click(button('Verify & continue'));
    await screen.findByText('Your email is verified.');
    expect(mocks.api.verifyEmail).toHaveBeenCalledExactlyOnceWith({ action: 'verify', challengeId, otp: '000012' });
    expect(screen.queryByLabelText('Verification code')).toBeNull();
    fireEvent.click(button('Continue to sign in'));
    expect(mocks.replace).toHaveBeenCalledExactlyOnceWith('/login');
  });

  test('expired OTP cannot verify or resend and clears the pending challenge on departure', async () => {
    mocks.api.pendingChallenge.mockReturnValue(challenge({ expiresAt: new Date(Date.now() - 60_000).toISOString() }));
    render(<VerificationForm />);
    await screen.findByText('Code expired');
    expect(screen.getByLabelText<HTMLInputElement>('Verification code').disabled).toBe(true);
    expect(button('Verify & continue').disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Resend code' })).toBeNull();
    fireEvent.click(button('Return to sign in'));
    expect(mocks.api.clearChallenge).toHaveBeenCalledTimes(1);
    expect(mocks.replace).toHaveBeenCalledExactlyOnceWith('/login');
    expect(mocks.api.verifyEmail).not.toHaveBeenCalled();
  });
});
