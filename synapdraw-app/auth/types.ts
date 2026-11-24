import type { ParticipantRole } from "../workspace/types";

export type MatrixAuthMode = "login" | "register";

export type MatrixProtocolVersion = "v1" | "msc2965";

export interface MatrixAuthMetadata {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint?: string;
  revocation_endpoint?: string;
  userinfo_endpoint?: string;
  account_management_uri?: string;
  account_management_actions_supported?: string[];
  code_challenge_methods_supported?: string[];
  response_types_supported?: string[];
  grant_types_supported?: string[];
  scopes_supported?: string[];
  prompt_values_supported?: string[];
}

export interface MatrixDiscoveredServer {
  serverName: string;
  homeserverUrl: string;
  protocolVersion: MatrixProtocolVersion;
  metadata: MatrixAuthMetadata;
  loginHint?: string;
}

export interface MatrixDynamicClientRecord {
  clientId: string;
  issuer: string;
  redirectUri: string;
  registeredAt: number;
  isStatic?: boolean;
}

export interface MatrixPendingAuthTransaction {
  state: string;
  codeVerifier: string;
  redirectUri: string;
  clientId: string;
  serverName: string;
  homeserverUrl: string;
  issuer: string;
  tokenEndpoint: string;
  revocationEndpoint?: string;
  accountManagementUri?: string;
  deviceId: string;
  scope: string;
  mode: MatrixAuthMode;
  createdAt: number;
  returnToUrl: string;
}

export interface MatrixTokenSet {
  accessToken: string;
  refreshToken?: string;
  tokenType: string;
  expiresAt?: number;
  scope?: string;
  idToken?: string;
}

export interface MatrixUserProfile {
  userId: string;
  deviceId: string;
  displayName?: string;
  avatarMxcUrl?: string;
  avatarDataUrl?: string;
}

export interface SynapDrawMatrixAccount {
  matrixUserId: string;
  serverName: string;
  homeserverUrl: string;
  displayName: string;
  avatarMxcUrl?: string;
  avatarDataUrl?: string;
  role: ParticipantRole;
  roleLabel: string;
  avatarColor: string;
  registeredAt: number;
  lastLoginAt: number;
  onboarded: boolean;
}

export interface MatrixAuthSession {
  matrixUserId: string;
  serverName: string;
  homeserverUrl: string;
  issuer: string;
  clientId: string;
  deviceId: string;
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  scope: string;
  tokenEndpoint: string;
  revocationEndpoint?: string;
  accountManagementUri?: string;
  loggedInAt: number;
  isNewRegistration: boolean;
}

export type MatrixAuthStatus =
  | "anonymous"
  | "authenticating"
  | "authenticated"
  | "error";

export interface MatrixAuthState {
  status: MatrixAuthStatus;
  session: MatrixAuthSession | null;
  account: SynapDrawMatrixAccount | null;
  error: string | null;
  isAuthModalOpen: boolean;
  authModalMode: MatrixAuthMode;
  isProfileModalOpen: boolean;
  showOnboardingModal: boolean;
}

export interface MatrixOAuthConfig {
  defaultHomeserver: string;
  redirectPath: string;
  redirectUri: string;
  staticClientId?: string;
  clientUri?: string;
  requireAuth: boolean;
}
