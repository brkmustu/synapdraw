import React, { useEffect, useRef, useState } from "react";

import {
  CloseIcon,
  ExternalLinkIcon,
  RetryIcon,
  checkIcon,
} from "@excalidraw/excalidraw/components/icons";
import { useI18n } from "@excalidraw/excalidraw/i18n";

import { useAtomValue } from "../app-jotai";

import {
  logoutMatrixSession,
  matrixAuthStateAtom,
  openMatrixAuthModal,
  openMatrixProfileModal,
  refreshMatrixSession,
} from "./matrixAuthStore";

import "./matrixAuth.scss";

export const MatrixLogoIcon: React.FC = () => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M5 3H3v18h2" />
    <path d="M19 3h2v18h-2" />
    <path d="M7.5 16V8l4.5 5 4.5-5v8" />
  </svg>
);

function getInitials(name: string): string {
  const parts = (name || "M").trim().split(/\s+/);
  if (parts.length >= 2) {
    return `${parts[0][0] || ""}${parts[1][0] || ""}`.toUpperCase();
  }
  return (parts[0] || "M").slice(0, 2).toUpperCase();
}

export const MatrixAuthButton: React.FC = () => {
  const { t } = useI18n();
  const authState = useAtomValue(matrixAuthStateAtom);
  const [isPopoverOpen, setIsPopoverOpen] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isPopoverOpen) {
      return;
    }
    const ownerDoc = containerRef.current?.ownerDocument;
    if (!ownerDoc) {
      return;
    }

    const handleClickOutside = (event: MouseEvent) => {
      if (
        containerRef.current &&
        event.target instanceof Node &&
        !containerRef.current.contains(event.target)
      ) {
        setIsPopoverOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setIsPopoverOpen(false);
      }
    };

    ownerDoc.addEventListener("mousedown", handleClickOutside);
    ownerDoc.addEventListener("keydown", handleKeyDown);
    return () => {
      ownerDoc.removeEventListener("mousedown", handleClickOutside);
      ownerDoc.removeEventListener("keydown", handleKeyDown);
    };
  }, [isPopoverOpen]);

  const ownerWin =
    containerRef.current?.ownerDocument?.defaultView ?? undefined;

  if (authState.status === "authenticating") {
    return (
      <div ref={containerRef} className="matrix-auth-wrapper">
        <button
          type="button"
          className="tabs-action-btn matrix-auth-btn matrix-auth-btn--loading"
          disabled
        >
          <span className="matrix-btn-icon">
            <MatrixLogoIcon />
          </span>
          <span>{t("sdlc.matrixAuth.authenticating")}</span>
        </button>
      </div>
    );
  }

  if (!authState.session || !authState.account) {
    return (
      <div ref={containerRef} className="matrix-auth-wrapper">
        <button
          type="button"
          className="tabs-action-btn matrix-auth-btn"
          onClick={() => openMatrixAuthModal("login")}
          title={t("sdlc.matrixAuth.signInTitle")}
          data-testid="matrix-auth-signin-btn"
        >
          <span className="matrix-btn-icon">
            <MatrixLogoIcon />
          </span>
          <span>{t("sdlc.matrixAuth.signInBtn")}</span>
        </button>
      </div>
    );
  }

  const { session, account } = authState;
  const registeredDate = new Date(account.registeredAt).toLocaleDateString();

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      await refreshMatrixSession(ownerWin);
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleSignOut = async () => {
    setIsPopoverOpen(false);
    await logoutMatrixSession(ownerWin);
  };

  return (
    <div ref={containerRef} className="matrix-auth-wrapper">
      <button
        type="button"
        className={`tabs-action-btn matrix-auth-btn matrix-auth-btn--authenticated ${
          isPopoverOpen ? "tabs-action-btn--active" : ""
        }`}
        onClick={() => setIsPopoverOpen((prev) => !prev)}
        title={`${account.displayName} (${session.matrixUserId})`}
        data-testid="matrix-auth-account-btn"
      >
        {account.avatarDataUrl ? (
          <img
            src={account.avatarDataUrl}
            alt={account.displayName}
            className="matrix-avatar-img"
          />
        ) : (
          <span
            className="matrix-avatar-fallback"
            style={{ backgroundColor: account.avatarColor }}
          >
            {getInitials(account.displayName)}
          </span>
        )}
        <span className="matrix-account-name">{account.displayName}</span>
        <span className="matrix-online-dot" aria-hidden="true" />
      </button>

      {isPopoverOpen && (
        <div
          className="matrix-account-popover Island"
          role="dialog"
          aria-label={t("sdlc.matrixAuth.accountMenuTitle")}
        >
          <div className="matrix-popover-header">
            <div className="matrix-popover-identity">
              {account.avatarDataUrl ? (
                <img
                  src={account.avatarDataUrl}
                  alt={account.displayName}
                  className="matrix-popover-avatar"
                />
              ) : (
                <div
                  className="matrix-popover-avatar matrix-popover-avatar--fallback"
                  style={{ backgroundColor: account.avatarColor }}
                >
                  {getInitials(account.displayName)}
                </div>
              )}
              <div className="matrix-popover-meta">
                <div className="matrix-popover-displayname">
                  {account.displayName}
                </div>
                <div
                  className="matrix-popover-mxid"
                  title={session.matrixUserId}
                >
                  {session.matrixUserId}
                </div>
                <div className="matrix-popover-badges">
                  <span className="matrix-pill matrix-pill--role">
                    {account.roleLabel}
                  </span>
                  <span className="matrix-pill matrix-pill--verified">
                    {checkIcon}
                    <span>{session.serverName}</span>
                  </span>
                </div>
              </div>
            </div>
            <button
              type="button"
              className="matrix-popover-close"
              onClick={() => setIsPopoverOpen(false)}
              title={t("sdlc.common.close")}
            >
              {CloseIcon}
            </button>
          </div>

          <div className="matrix-popover-submeta">
            <span>
              {t("sdlc.matrixAuth.registeredSince")} {registeredDate}
            </span>
          </div>

          <div className="matrix-popover-actions">
            <button
              type="button"
              className="matrix-popover-action"
              onClick={() => {
                setIsPopoverOpen(false);
                openMatrixProfileModal();
              }}
            >
              <span>{t("sdlc.matrixAuth.editProfileAction")}</span>
            </button>

            {session.accountManagementUri && (
              <a
                className="matrix-popover-action"
                href={session.accountManagementUri}
                target="_blank"
                rel="noopener noreferrer"
              >
                <span>{t("sdlc.matrixAuth.manageAccountAction")}</span>
                <span className="action-icon">{ExternalLinkIcon}</span>
              </a>
            )}

            {session.refreshToken && (
              <button
                type="button"
                className="matrix-popover-action"
                onClick={handleRefresh}
                disabled={isRefreshing}
              >
                <span>{t("sdlc.matrixAuth.refreshSessionAction")}</span>
                <span className="action-icon">{RetryIcon}</span>
              </button>
            )}

            <button
              type="button"
              className="matrix-popover-action matrix-popover-action--danger"
              onClick={handleSignOut}
              data-testid="matrix-auth-signout-btn"
            >
              <span>{t("sdlc.matrixAuth.signOutAction")}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
