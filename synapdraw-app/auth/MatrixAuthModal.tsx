import React, { useEffect, useRef, useState } from "react";

import {
  CloseIcon,
  LockedIcon,
  alertTriangleIcon,
  checkIcon,
} from "@excalidraw/excalidraw/components/icons";
import { useI18n } from "@excalidraw/excalidraw/i18n";

import { useAtomValue } from "../app-jotai";

import { MatrixLogoIcon } from "./MatrixAuthButton";
import {
  clearMatrixAuthError,
  closeMatrixAuthModal,
  getMatrixOAuthConfig,
  matrixAuthStateAtom,
  startMatrixOAuthFlow,
} from "./matrixAuthStore";
import { discoverMatrixServer, isLoopbackUrl } from "./matrixOAuthClient";

import "./matrixAuth.scss";

import type { MatrixAuthMode, MatrixDiscoveredServer } from "./types";

interface MatrixAuthModalProps {
  isGateMode?: boolean;
}

export const MatrixAuthModal: React.FC<MatrixAuthModalProps> = ({
  isGateMode = false,
}) => {
  const { t } = useI18n();
  const authState = useAtomValue(matrixAuthStateAtom);
  const modalRef = useRef<HTMLDivElement | null>(null);

  const isVisible = isGateMode || authState.isAuthModalOpen;

  const [mode, setMode] = useState<MatrixAuthMode>(authState.authModalMode);
  const [homeserver, setHomeserver] = useState("matrix.org");
  const [clientIdOverride, setClientIdOverride] = useState("");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [isDiscovering, setIsDiscovering] = useState(false);
  const [discovered, setDiscovered] = useState<MatrixDiscoveredServer | null>(
    null,
  );
  const [localError, setLocalError] = useState<string | null>(null);
  const [copiedRedirect, setCopiedRedirect] = useState(false);
  const [redirectUri, setRedirectUri] = useState(
    "http://localhost:3005/auth/matrix/callback",
  );

  useEffect(() => {
    setMode(authState.authModalMode);
  }, [authState.authModalMode]);

  useEffect(() => {
    if (!isVisible) {
      return;
    }
    const ownerDoc = modalRef.current?.ownerDocument;
    const ownerWin = ownerDoc?.defaultView ?? undefined;
    const config = getMatrixOAuthConfig(ownerWin);
    setHomeserver((prev) => prev || config.defaultHomeserver);
    setRedirectUri(config.redirectUri);
    if (config.staticClientId) {
      setClientIdOverride((prev) => prev || config.staticClientId || "");
    }

    if (isGateMode || !ownerDoc) {
      return;
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        closeMatrixAuthModal();
      }
    };
    ownerDoc.addEventListener("keydown", handleKeyDown);
    return () => {
      ownerDoc.removeEventListener("keydown", handleKeyDown);
    };
  }, [isVisible, isGateMode]);

  if (!isVisible) {
    return null;
  }

  const ownerWin = modalRef.current?.ownerDocument?.defaultView ?? undefined;
  const isSubmitting = authState.status === "authenticating";
  const displayError = localError || authState.error;
  const loopbackDetected = isLoopbackUrl(redirectUri);

  const handleTestDiscovery = async () => {
    if (!ownerWin) {
      return;
    }
    setLocalError(null);
    clearMatrixAuthError();
    setIsDiscovering(true);
    setDiscovered(null);
    try {
      const info = await discoverMatrixServer(
        homeserver,
        ownerWin.fetch.bind(ownerWin),
      );
      setDiscovered(info);
    } catch (err) {
      setLocalError(
        err instanceof Error
          ? err.message
          : "Failed to discover Matrix server.",
      );
    } finally {
      setIsDiscovering(false);
    }
  };

  const handleCopyRedirect = async () => {
    try {
      await ownerWin?.navigator?.clipboard?.writeText(redirectUri);
      setCopiedRedirect(true);
      ownerWin?.setTimeout(() => setCopiedRedirect(false), 1800);
    } catch {
      // Clipboard API may be unavailable in restricted contexts
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ownerWin) {
      return;
    }
    setLocalError(null);
    clearMatrixAuthError();
    try {
      await startMatrixOAuthFlow({
        homeserver,
        mode,
        clientIdOverride,
        ownerWindow: ownerWin,
      });
    } catch (err) {
      if (err instanceof Error && err.message) {
        setLocalError(err.message);
      }
    }
  };

  return (
    <div
      ref={modalRef}
      className={`new-workspace-modal-overlay matrix-auth-overlay ${
        isGateMode ? "matrix-auth-gate" : ""
      }`}
      onClick={() => {
        if (!isGateMode && !isSubmitting) {
          closeMatrixAuthModal();
        }
      }}
    >
      <div
        className="new-workspace-modal matrix-auth-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="matrix-auth-modal-title"
      >
        <div className="new-workspace-modal__header matrix-auth-modal__header">
          <div className="matrix-modal-title-group">
            <span className="matrix-modal-emblem">
              <MatrixLogoIcon />
            </span>
            <div>
              <h3 id="matrix-auth-modal-title">
                {t("sdlc.matrixAuth.modalTitle")}
              </h3>
              {isGateMode && (
                <div className="matrix-gate-subtitle">
                  <span className="matrix-gate-pill">
                    {LockedIcon}
                    <span>{t("sdlc.matrixAuth.gateBadge")}</span>
                  </span>
                  <span>{t("sdlc.matrixAuth.gateSubtitle")}</span>
                </div>
              )}
            </div>
          </div>

          {!isGateMode && (
            <button
              type="button"
              className="modal-close-btn"
              onClick={closeMatrixAuthModal}
              disabled={isSubmitting}
              title={t("sdlc.common.close")}
            >
              {CloseIcon}
            </button>
          )}
        </div>

        <form onSubmit={handleSubmit}>
          <div className="new-workspace-modal__body matrix-auth-modal__body">
            {/* Mode Switcher: Sign In vs Register */}
            <div className="matrix-mode-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={mode === "login"}
                className={`matrix-mode-tab ${
                  mode === "login" ? "matrix-mode-tab--active" : ""
                }`}
                onClick={() => setMode("login")}
              >
                {t("sdlc.matrixAuth.tabLogin")}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === "register"}
                className={`matrix-mode-tab ${
                  mode === "register" ? "matrix-mode-tab--active" : ""
                }`}
                onClick={() => setMode("register")}
              >
                {t("sdlc.matrixAuth.tabRegister")}
              </button>
            </div>

            <p className="matrix-mode-desc">
              {mode === "register"
                ? t("sdlc.matrixAuth.registerDesc")
                : t("sdlc.matrixAuth.loginDesc")}
            </p>

            {/* Homeserver Input + Test Discovery */}
            <div className="form-group">
              <label htmlFor="matrix-homeserver-input">
                {t("sdlc.matrixAuth.homeserverLabel")}
              </label>
              <div className="matrix-homeserver-row">
                <input
                  id="matrix-homeserver-input"
                  type="text"
                  value={homeserver}
                  onChange={(e) => {
                    setHomeserver(e.target.value);
                    setDiscovered(null);
                  }}
                  placeholder={t("sdlc.matrixAuth.homeserverPlaceholder")}
                  disabled={isSubmitting}
                  autoFocus
                />
                <button
                  type="button"
                  className="btn-secondary matrix-discover-btn"
                  onClick={handleTestDiscovery}
                  disabled={isDiscovering || isSubmitting}
                >
                  {isDiscovering
                    ? t("sdlc.matrixAuth.testingServerBtn")
                    : t("sdlc.matrixAuth.testServerBtn")}
                </button>
              </div>
              <div className="matrix-quick-chips">
                <button
                  type="button"
                  className={`matrix-chip ${
                    homeserver.trim() === "matrix.org"
                      ? "matrix-chip--active"
                      : ""
                  }`}
                  onClick={() => {
                    setHomeserver("matrix.org");
                    setDiscovered(null);
                  }}
                >
                  matrix.org
                </button>
              </div>
            </div>

            {/* Discovered Server Capabilities Summary */}
            {discovered && (
              <div className="matrix-discovery-card">
                <div className="matrix-discovery-row">
                  <strong>{t("sdlc.matrixAuth.discoveredIssuer")}</strong>
                  <span>{discovered.metadata.issuer}</span>
                </div>
                <div className="matrix-discovery-badges">
                  <span className="matrix-cap-badge matrix-cap-badge--ok">
                    {checkIcon}
                    <span>{t("sdlc.matrixAuth.pkceSupported")}</span>
                  </span>

                  {discovered.metadata.registration_endpoint ? (
                    <span className="matrix-cap-badge matrix-cap-badge--ok">
                      {checkIcon}
                      <span>{t("sdlc.matrixAuth.dcrSupported")}</span>
                    </span>
                  ) : (
                    <span className="matrix-cap-badge matrix-cap-badge--warn">
                      {alertTriangleIcon}
                      <span>{t("sdlc.matrixAuth.staticClientRequired")}</span>
                    </span>
                  )}

                  {discovered.metadata.prompt_values_supported?.includes(
                    "create",
                  ) ? (
                    <span className="matrix-cap-badge matrix-cap-badge--ok">
                      {checkIcon}
                      <span>{t("sdlc.matrixAuth.registrationSupported")}</span>
                    </span>
                  ) : (
                    <span className="matrix-cap-badge">
                      <span>{t("sdlc.matrixAuth.registrationFallback")}</span>
                    </span>
                  )}
                </div>
              </div>
            )}

            {/* Advanced OAuth Settings */}
            <div className="matrix-advanced-section">
              <button
                type="button"
                className="matrix-advanced-toggle"
                onClick={() => setShowAdvanced((prev) => !prev)}
                aria-expanded={showAdvanced}
              >
                <span>{showAdvanced ? "▾" : "▸"}</span>
                <span>{t("sdlc.matrixAuth.advancedToggle")}</span>
              </button>

              {showAdvanced && (
                <div className="matrix-advanced-panel">
                  <div className="form-group">
                    <label htmlFor="matrix-client-id-input">
                      {t("sdlc.matrixAuth.clientIdLabel")}
                    </label>
                    <input
                      id="matrix-client-id-input"
                      type="text"
                      value={clientIdOverride}
                      onChange={(e) => setClientIdOverride(e.target.value)}
                      placeholder={t("sdlc.matrixAuth.clientIdPlaceholder")}
                      disabled={isSubmitting}
                    />
                  </div>

                  <div className="form-group">
                    <label>{t("sdlc.matrixAuth.redirectUriLabel")}</label>
                    <div className="matrix-redirect-row">
                      <code className="matrix-redirect-code">
                        {redirectUri}
                      </code>
                      <button
                        type="button"
                        className="btn-secondary matrix-copy-btn"
                        onClick={handleCopyRedirect}
                      >
                        {copiedRedirect
                          ? t("sdlc.matrixAuth.copiedBtn")
                          : t("sdlc.matrixAuth.copyBtn")}
                      </button>
                    </div>
                  </div>

                  {loopbackDetected && (
                    <div className="matrix-localhost-hint">
                      <span className="hint-icon">{alertTriangleIcon}</span>
                      <span>{t("sdlc.matrixAuth.localhostHint")}</span>
                    </div>
                  )}
                </div>
              )}
            </div>

            {displayError && (
              <div className="matrix-auth-error" role="alert">
                <span className="error-icon">{alertTriangleIcon}</span>
                <span>{displayError}</span>
              </div>
            )}
          </div>

          <div className="new-workspace-modal__footer">
            {!isGateMode && (
              <button
                type="button"
                className="btn-secondary"
                onClick={closeMatrixAuthModal}
                disabled={isSubmitting}
              >
                {t("sdlc.common.cancel")}
              </button>
            )}
            <button
              type="submit"
              className="btn-primary matrix-submit-btn"
              disabled={isSubmitting}
            >
              {isSubmitting
                ? t("sdlc.matrixAuth.submitting")
                : mode === "register"
                ? t("sdlc.matrixAuth.submitRegister")
                : t("sdlc.matrixAuth.submitLogin")}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
