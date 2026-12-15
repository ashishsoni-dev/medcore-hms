import type { CurrentUser, Id, IsoDateTime, Notification } from './models';

export interface HealthResponse {
  status: 'ok';
  service: 'medcore-api';
}

export interface ApiSuccess<T> {
  success: true;
  data: T;
  message: string;
}

export interface ApiFailure {
  success: false;
  error: {
    code: string;
    message: string;
    fields?: Record<string, string[]>;
  };
}

export interface PaginationQuery {
  page?: number;
  limit?: number;
  search?: string;
}

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface ApiPage<T> {
  success: true;
  data: T[];
  meta: PaginationMeta;
}

/** Unread count is scoped to the full inbox, independent of the selected filters. */
export interface NotificationInboxPage extends ApiPage<Notification> {
  unreadCount: number;
}

export type ApiResult<T> = ApiSuccess<T> | ApiFailure;
export type PaginatedResult<T> = ApiPage<T> | ApiFailure;

export interface RegisterRequest {
  hospitalId: Id;
  name: string;
  email: string;
  password: string;
  phone?: string;
  dateOfBirth: string;
  sex: string;
  consent: true;
}

export interface LoginRequest {
  email: string;
  password: string;
}

export interface VerificationChallenge {
  challengeId: Id;
  channel: 'EMAIL' | 'PHONE';
  expiresAt: IsoDateTime;
  resendAvailableAt: IsoDateTime;
  delivery: 'LOCAL_RESTRICTED' | 'QUEUED' | 'UNAVAILABLE';
}

export type VerificationRequest =
  | { action: 'verify'; challengeId: Id; otp: string }
  | { action: 'resend'; challengeId: Id };

export type PhoneVerificationRequest =
  VerificationRequest | { action: 'request'; phone: string };

export type VerificationResponse =
  | { status: 'VERIFIED' }
  | { status: 'CHALLENGE'; challenge: VerificationChallenge };

/** Refresh token is never part of the JSON body; it is a cookie. */
export interface AuthSession {
  accessToken: string;
  expiresIn: 900;
  user: CurrentUser;
}

export type LoginResponse =
  | { status: 'AUTHENTICATED'; session: AuthSession }
  | { status: 'VERIFICATION_REQUIRED'; challenge: VerificationChallenge };

export interface ForgotPasswordRequest {
  email: string;
}

export interface ResetPasswordRequest {
  token: string;
  password: string;
}

export interface CsrfResponse {
  csrfToken: string;
}

/** Binary response is a wire-format description, not an uploaded object. */
export interface BinaryResponse {
  contentType: string;
  fileName: string;
}

export interface MultipartFile {
  field: 'file';
}

export interface Endpoint<Request, Response> {
  request: Request;
  response: Response;
}

export type EmptyRequest = Record<string, never>;
export type Ack = { accepted: true };
