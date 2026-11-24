import React, { useEffect, useRef, useState } from "react";

import { CloseIcon, checkIcon } from "@excalidraw/excalidraw/components/icons";
import { useI18n } from "@excalidraw/excalidraw/i18n";

import { useAtomValue } from "../app-jotai";

import {
  closeMatrixProfileModal,
  completeAccountOnboarding,
  matrixAuthStateAtom,
} from "./matrixAuthStore";

import "./matrixAuth.scss";

import type { ParticipantRole } from "../workspace/types";

const ROLE_DEFAULT_LABELS: Record<ParticipantRole, string> = {
  developer: "Full-Stack Developer",
  pm: "Project Manager",
  po: "Product Owner",
  architect: "System Architect",
  designer: "UI/UX Designer",
  qa: "QA / Test Engineer",
};

const COLOR_SWATCHES = [
  "#6965db",
  "#0ca678",
  "#1c7ed6",
  "#e64980",
  "#f59f00",
  "#7950f2",
];

export const MatrixProfileModal: React.FC = () => {
  const { t } = useI18n();
  const authState = useAtomValue(matrixAuthStateAtom);
  const modalRef = useRef<HTMLDivElement | null>(null);

  const account = authState.account;
  const session = authState.session;
  const isVisible =
    authState.isProfileModalOpen && Boolean(account) && Boolean(session);

  const [displayName, setDisplayName] = useState("");
  const [role, setRole] = useState<ParticipantRole>("developer");
  const [roleLabel, setRoleLabel] = useState("Full-Stack Developer");
  const [avatarColor, setAvatarColor] = useState("#6965db");

  useEffect(() => {
    if (account) {
      setDisplayName(account.displayName);
      setRole(account.role);
      setRoleLabel(account.roleLabel || ROLE_DEFAULT_LABELS[account.role]);
      setAvatarColor(account.avatarColor || "#6965db");
    }
  }, [account, isVisible]);

  useEffect(() => {
    if (!isVisible) {
      return;
    }
    const ownerDoc = modalRef.current?.ownerDocument;
    if (!ownerDoc) {
      return;
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        closeMatrixProfileModal();
      }
    };
    ownerDoc.addEventListener("keydown", handleKeyDown);
    return () => {
      ownerDoc.removeEventListener("keydown", handleKeyDown);
    };
  }, [isVisible]);

  if (!isVisible || !account || !session) {
    return null;
  }

  const isOnboarding = authState.showOnboardingModal;
  const ownerWin = modalRef.current?.ownerDocument?.defaultView ?? undefined;

  const handleRoleChange = (nextRole: ParticipantRole) => {
    const prevDefault = ROLE_DEFAULT_LABELS[role];
    setRole(nextRole);
    if (!roleLabel.trim() || roleLabel === prevDefault) {
      setRoleLabel(ROLE_DEFAULT_LABELS[nextRole]);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    completeAccountOnboarding(
      {
        displayName,
        role,
        roleLabel,
        avatarColor,
      },
      ownerWin,
    );
  };

  return (
    <div
      ref={modalRef}
      className="new-workspace-modal-overlay"
      onClick={closeMatrixProfileModal}
    >
      <div
        className="new-workspace-modal matrix-profile-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="matrix-profile-modal-title"
      >
        <div className="new-workspace-modal__header">
          <h3 id="matrix-profile-modal-title">
            {isOnboarding
              ? t("sdlc.matrixAuth.onboardingTitle")
              : t("sdlc.matrixAuth.editProfileTitle")}
          </h3>
          <button
            type="button"
            className="modal-close-btn"
            onClick={closeMatrixProfileModal}
            title={t("sdlc.common.close")}
          >
            {CloseIcon}
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="new-workspace-modal__body">
            <div className="matrix-verified-card">
              {account.avatarDataUrl ? (
                <img
                  src={account.avatarDataUrl}
                  alt={displayName || account.displayName}
                  className="matrix-verified-avatar"
                />
              ) : (
                <div
                  className="matrix-verified-avatar matrix-verified-avatar--fallback"
                  style={{ backgroundColor: avatarColor }}
                >
                  {(displayName || account.displayName || "M")
                    .slice(0, 2)
                    .toUpperCase()}
                </div>
              )}
              <div className="matrix-verified-info">
                <div className="matrix-verified-badge">
                  {checkIcon}
                  <span>{t("sdlc.matrixAuth.verifiedBadge")}</span>
                </div>
                <div className="matrix-verified-mxid">
                  {session.matrixUserId}
                </div>
              </div>
            </div>

            {isOnboarding && (
              <p className="matrix-mode-desc">
                {t("sdlc.matrixAuth.onboardingDesc")}
              </p>
            )}

            <div className="form-group">
              <label htmlFor="matrix-profile-name">
                {t("sdlc.matrixAuth.displayNameLabel")}
              </label>
              <input
                id="matrix-profile-name"
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                required
                autoFocus
              />
            </div>

            <div className="matrix-profile-grid">
              <div className="form-group">
                <label htmlFor="matrix-profile-role">
                  {t("sdlc.matrixAuth.roleLabel")}
                </label>
                <select
                  id="matrix-profile-role"
                  value={role}
                  onChange={(e) =>
                    handleRoleChange(e.target.value as ParticipantRole)
                  }
                >
                  <option value="developer">
                    {t("sdlc.matrixAuth.roleDeveloper")}
                  </option>
                  <option value="pm">{t("sdlc.matrixAuth.rolePm")}</option>
                  <option value="po">{t("sdlc.matrixAuth.rolePo")}</option>
                  <option value="architect">
                    {t("sdlc.matrixAuth.roleArchitect")}
                  </option>
                  <option value="designer">
                    {t("sdlc.matrixAuth.roleDesigner")}
                  </option>
                  <option value="qa">{t("sdlc.matrixAuth.roleQa")}</option>
                </select>
              </div>

              <div className="form-group">
                <label htmlFor="matrix-profile-role-label">
                  {t("sdlc.matrixAuth.roleTitleLabel")}
                </label>
                <input
                  id="matrix-profile-role-label"
                  type="text"
                  value={roleLabel}
                  onChange={(e) => setRoleLabel(e.target.value)}
                />
              </div>
            </div>

            <div className="form-group">
              <label>{t("sdlc.matrixAuth.accentColorLabel")}</label>
              <div className="matrix-swatch-row">
                {COLOR_SWATCHES.map((color) => (
                  <button
                    key={color}
                    type="button"
                    className={`matrix-swatch ${
                      avatarColor === color ? "matrix-swatch--active" : ""
                    }`}
                    style={{ backgroundColor: color }}
                    onClick={() => setAvatarColor(color)}
                    aria-label={color}
                  />
                ))}
              </div>
            </div>
          </div>

          <div className="new-workspace-modal__footer">
            <button
              type="button"
              className="btn-secondary"
              onClick={closeMatrixProfileModal}
            >
              {t("sdlc.common.cancel")}
            </button>
            <button type="submit" className="btn-primary">
              {isOnboarding
                ? t("sdlc.matrixAuth.saveProfileBtn")
                : t("sdlc.matrixAuth.saveChangesBtn")}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
