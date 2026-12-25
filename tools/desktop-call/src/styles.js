// Extracted inline styles for the desktop call shell.
export const DESKTOP_CALL_STYLES = `
      :root {
        color-scheme: dark;
        --desktop-call-top-safe-area: 32px;
      }

      * {
        box-sizing: border-box;
      }

      [hidden] {
        display: none !important;
      }

      .desktop-call-shell {
        position: relative;
        width: 100%;
        height: 100%;
        overflow: hidden;
        color: #ffffff;
        font-family: "PingFang SC", "SF Pro Display", "Helvetica Neue", sans-serif;
        background:
          radial-gradient(circle at 50% 18%, rgba(111, 120, 138, 0.28), transparent 18%),
          radial-gradient(circle at 50% 88%, rgba(111, 120, 138, 0.2), transparent 28%),
          linear-gradient(180deg, #353a45 0%, #2f343d 100%);
      }

      .desktop-call-shell::before {
        content: "";
        position: absolute;
        top: 44px;
        left: 50%;
        width: min(46vw, 220px);
        height: min(46vw, 220px);
        transform: translateX(-50%);
        border-radius: 50%;
        background: rgba(118, 128, 143, 0.18);
        filter: blur(34px);
        pointer-events: none;
        transition: opacity 180ms ease;
      }

      .desktop-call-shell::after {
        content: "";
        position: absolute;
        left: 50%;
        bottom: -44px;
        width: min(72vw, 420px);
        height: min(72vw, 420px);
        transform: translateX(-50%);
        border-radius: 50%;
        background: rgba(118, 128, 143, 0.14);
        filter: blur(56px);
        pointer-events: none;
        transition: opacity 180ms ease;
      }

      .desktop-call-shell[data-phase="outgoing"][data-media="video"],
      .desktop-call-shell[data-phase="connected"][data-media="video"],
      .desktop-call-shell[data-incoming-preview="true"] {
        background: #000000;
      }

      .desktop-call-shell[data-phase="outgoing"][data-media="video"]::before,
      .desktop-call-shell[data-phase="outgoing"][data-media="video"]::after,
      .desktop-call-shell[data-phase="connected"][data-media="video"]::before,
      .desktop-call-shell[data-phase="connected"][data-media="video"]::after,
      .desktop-call-shell[data-incoming-preview="true"]::before,
      .desktop-call-shell[data-incoming-preview="true"]::after {
        opacity: 0;
      }

      .desktop-call-timer {
        position: relative;
        z-index: 9;
        position: absolute;
        top: calc(var(--desktop-call-top-safe-area) - 26px);
        left: 50%;
        transform: translateX(-50%);
        display: inline-block;
        padding: 0;
        color: rgba(255, 255, 255, 0.96);
        font-size: 18px;
        font-weight: 400;
        letter-spacing: 0.02em;
        text-shadow: 0 2px 10px rgba(0, 0, 0, 0.28);
      }

      .desktop-call-window-action {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 36px;
        height: 36px;
        padding: 0;
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 12px;
        background: rgba(6, 9, 13, 0.42);
        backdrop-filter: blur(18px);
        color: rgba(255, 255, 255, 0.94);
        cursor: pointer;
        transition:
          background-color 180ms ease,
          border-color 180ms ease,
          transform 180ms ease;
      }

      .desktop-call-window-action:hover,
      .desktop-call-window-action:focus-visible {
        background: rgba(12, 16, 23, 0.64);
        border-color: rgba(255, 255, 255, 0.2);
        transform: translateY(-1px);
      }

      .desktop-call-window-action:focus-visible {
        outline: none;
      }

      .desktop-call-window-action svg {
        width: 18px;
        height: 18px;
      }

      .desktop-call-window-action[data-action="toggle-fullscreen"] svg,
      .desktop-call-window-action[data-action="toggle-compact-mode"] svg {
        width: 22px;
        height: 22px;
      }

      .desktop-call-window-actions {
        position: absolute;
        top: calc(var(--desktop-call-top-safe-area) + 14px);
        right: 18px;
        z-index: 10;
        display: flex;
        flex-direction: column;
        gap: 8px;
        align-items: flex-end;
      }

      .desktop-call-window-action-stack {
        display: flex;
        flex-direction: column;
        gap: 8px;
        align-items: flex-end;
      }

      .desktop-call-hero {
        position: absolute;
        inset: 0;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        padding: calc(var(--desktop-call-top-safe-area) + 18px) 28px 154px;
        text-align: center;
        z-index: 2;
      }

      .desktop-call-backdrop {
        position: absolute;
        inset: 0;
        overflow: hidden;
        background-position: center;
        background-size: cover;
        background-repeat: no-repeat;
        pointer-events: none;
      }

      .desktop-call-backdrop::before {
        content: "";
        position: absolute;
        inset: -6%;
        background: inherit;
        background-position: center;
        background-size: cover;
        background-repeat: no-repeat;
        transform: scale(1.08);
        filter: blur(18px) saturate(0.88);
      }

      .desktop-call-backdrop::after {
        content: "";
        position: absolute;
        inset: 0;
        background:
          linear-gradient(180deg, rgba(12, 15, 22, 0.44) 0%, rgba(12, 15, 22, 0.62) 100%),
          radial-gradient(circle at 50% 46%, rgba(17, 20, 28, 0.1) 0%, rgba(17, 20, 28, 0.52) 82%);
      }

      .desktop-call-hero-backdrop {
        z-index: 0;
      }

      .desktop-call-hero-content,
      .desktop-call-video-overlay-card {
        position: relative;
        z-index: 1;
      }

      .desktop-call-hero-content {
        display: flex;
        flex-direction: column;
        align-items: center;
        width: min(100%, 560px);
      }

      .desktop-call-loading {
        position: relative;
        display: grid;
        place-items: center;
        width: 132px;
        height: 132px;
        border-radius: 999px;
        background:
          radial-gradient(circle at 50% 50%, rgba(255, 255, 255, 0.16) 0%, rgba(255, 255, 255, 0.05) 52%, rgba(255, 255, 255, 0.02) 100%);
        box-shadow:
          0 18px 46px rgba(0, 0, 0, 0.28),
          inset 0 1px 0 rgba(255, 255, 255, 0.08);
      }

      .desktop-call-loading-ring,
      .desktop-call-loading-ring::before {
        position: absolute;
        inset: 0;
        border-radius: inherit;
        content: "";
      }

      .desktop-call-loading-ring {
        border: 2px solid rgba(255, 255, 255, 0.08);
        border-top-color: rgba(255, 255, 255, 0.9);
        animation: desktop-call-loading-spin 1200ms linear infinite;
      }

      .desktop-call-loading-ring::before {
        inset: 12px;
        border: 1px solid rgba(255, 255, 255, 0.1);
        opacity: 0.72;
        animation: desktop-call-loading-pulse 1800ms ease-in-out infinite;
      }

      .desktop-call-loading-core {
        position: relative;
        display: inline-flex;
        gap: 8px;
        align-items: center;
        justify-content: center;
        padding: 0 4px;
      }

      .desktop-call-loading-dot {
        width: 9px;
        height: 9px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.92);
        box-shadow: 0 0 14px rgba(255, 255, 255, 0.16);
        animation: desktop-call-loading-dot 1200ms ease-in-out infinite;
      }

      .desktop-call-loading-dot:nth-child(2) {
        animation-delay: 160ms;
      }

      .desktop-call-loading-dot:nth-child(3) {
        animation-delay: 320ms;
      }

      @keyframes desktop-call-loading-spin {
        from {
          transform: rotate(0deg);
        }
        to {
          transform: rotate(360deg);
        }
      }

      @keyframes desktop-call-loading-pulse {
        0%,
        100% {
          opacity: 0.32;
          transform: scale(0.94);
        }
        50% {
          opacity: 0.82;
          transform: scale(1);
        }
      }

      @keyframes desktop-call-loading-dot {
        0%,
        80%,
        100% {
          opacity: 0.35;
          transform: translateY(0) scale(0.88);
        }
        40% {
          opacity: 1;
          transform: translateY(-3px) scale(1.02);
        }
      }

      .desktop-call-avatar {
        position: relative;
        display: grid;
        place-items: center;
        width: 118px;
        height: 118px;
        border-radius: 999px;
        background: linear-gradient(180deg, #505762 0%, #474d58 100%);
        border: 1px solid rgba(255, 255, 255, 0.08);
        overflow: hidden;
        box-shadow: 0 18px 46px rgba(0, 0, 0, 0.28);
      }

      .desktop-call-avatar[data-size="large"] {
        width: 132px;
        height: 132px;
      }

      .desktop-call-avatar img {
        width: 100%;
        height: 100%;
        object-fit: cover;
      }

      .desktop-call-avatar-initials {
        font-size: 34px;
        font-weight: 700;
        letter-spacing: 0.04em;
        color: rgba(255, 255, 255, 0.92);
      }

      .desktop-call-name {
        margin-top: 28px;
        font-size: clamp(36px, 6vw, 48px);
        font-weight: 700;
        letter-spacing: 0.01em;
        text-align: center;
      }

      .desktop-call-headline {
        margin-top: 28px;
        font-size: 18px;
        font-weight: 500;
        color: rgba(255, 255, 255, 0.92);
        text-align: center;
      }

      .desktop-call-subline {
        max-width: 460px;
        margin-top: 12px;
        color: rgba(255, 255, 255, 0.6);
        font-size: 14px;
        line-height: 1.6;
        text-align: center;
      }

      .desktop-call-notice {
        position: absolute;
        left: 50%;
        top: 54%;
        transform: translate(-50%, -50%);
        z-index: 5;
        max-width: calc(100% - 44px);
        padding: 11px 18px;
        border-radius: 999px;
        background: rgba(8, 11, 16, 0.42);
        border: 1px solid rgba(255, 255, 255, 0.12);
        backdrop-filter: blur(18px);
        color: rgba(255, 255, 255, 0.92);
        font-size: 14px;
        text-align: center;
        line-height: 1.5;
      }

      .desktop-call-hero-notice {
        position: static;
        transform: none;
        margin-top: 20px;
      }

      .desktop-call-video-scene {
        position: absolute;
        inset: 0;
        overflow: hidden;
        background: #000000;
        z-index: 1;
      }

      .desktop-call-remote-status {
        position: absolute;
        top: calc(var(--desktop-call-top-safe-area) + 108px);
        right: 18px;
        display: flex;
        flex-direction: column;
        gap: 8px;
        align-items: flex-end;
        z-index: 9;
        max-width: min(280px, calc(100% - 36px));
      }

      .desktop-call-status-chip {
        padding: 8px 12px;
        border-radius: 999px;
        background: rgba(8, 11, 16, 0.58);
        border: 1px solid rgba(255, 255, 255, 0.1);
        backdrop-filter: blur(18px);
        color: rgba(255, 255, 255, 0.9);
        font-size: 12px;
        line-height: 1.35;
        text-align: center;
      }

      .desktop-call-video-remote,
      .desktop-call-video-local {
        position: absolute;
        inset: 0;
        overflow: hidden;
        background: #060707;
      }

      .desktop-call-video-remote {
        inset: 0;
      }

      .desktop-call-video-local {
        top: calc(var(--desktop-call-top-safe-area) + 14px);
        left: 18px;
        width: min(28vw, 260px);
        height: min(21vw, 196px);
        border-radius: 20px;
        border: 1px solid rgba(255, 255, 255, 0.16);
        box-shadow: 0 18px 36px rgba(0, 0, 0, 0.42);
        z-index: 6;
      }

      .desktop-call-video-local::after {
        content: "";
        position: absolute;
        inset: 0;
        background: linear-gradient(
          180deg,
          rgba(10, 14, 18, 0.1) 0%,
          rgba(10, 14, 18, 0.18) 100%
        );
        pointer-events: none;
      }

      .desktop-call-shell[data-incoming-preview="true"] .desktop-call-video-local {
        top: 0;
        left: 0;
        width: 100%;
        height: 100%;
        border-radius: 0;
        border: 0;
        box-shadow: none;
        z-index: 1;
      }

      .desktop-call-shell[data-incoming-preview="true"] .desktop-call-video-local::after {
        background: linear-gradient(
          180deg,
          rgba(20, 24, 30, 0.44) 0%,
          rgba(20, 24, 30, 0.28) 38%,
          rgba(20, 24, 30, 0.58) 100%
        );
      }

      .desktop-call-video-surface {
        width: 100%;
        height: 100%;
      }

      .desktop-call-video-remote .desktop-call-video-surface video {
        width: 100%;
        height: 100%;
        object-fit: contain;
      }

      .desktop-call-video-local .desktop-call-video-surface video {
        width: 100%;
        height: 100%;
        object-fit: cover;
      }

      .desktop-call-shell[data-incoming-preview="true"] .desktop-call-video-surface video {
        filter: saturate(0.94) brightness(0.92);
      }

      .desktop-call-video-overlay {
        position: absolute;
        inset: 0;
        display: grid;
        place-items: center;
        padding: 32px;
        z-index: 3;
      }

      .desktop-call-video-overlay-card {
        display: grid;
        justify-items: center;
        gap: 16px;
        padding: 0;
        text-align: center;
      }

      .desktop-call-remote-backdrop {
        z-index: 0;
      }

      .desktop-call-video-title {
        font-size: clamp(26px, 4vw, 34px);
        font-weight: 600;
        line-height: 1.15;
      }

      .desktop-call-video-subtitle {
        color: rgba(255, 255, 255, 0.76);
        font-size: 14px;
        text-align: center;
      }

      .desktop-call-local-label {
        position: absolute;
        left: 10px;
        bottom: 10px;
        padding: 5px 10px;
        border-radius: 999px;
        background: rgba(8, 11, 16, 0.6);
        border: 1px solid rgba(255, 255, 255, 0.08);
        color: rgba(255, 255, 255, 0.9);
        font-size: 12px;
        z-index: 7;
      }

      .desktop-call-controls {
        position: absolute;
        left: 50%;
        bottom: 28px;
        transform: translateX(-50%);
        width: calc(100% - 36px);
        display: flex;
        justify-content: center;
        z-index: 10;
      }

      .desktop-call-action-row,
      .desktop-call-live-row {
        display: flex;
        gap: 24px;
        align-items: flex-end;
        justify-content: center;
        flex-wrap: wrap;
      }

      .desktop-call-button {
        display: grid;
        justify-items: center;
        gap: 8px;
        min-width: 78px;
        padding: 0;
        border: 0;
        background: transparent;
        color: #ffffff;
        font: inherit;
        cursor: pointer;
        transition: opacity 180ms ease;
      }

      .desktop-call-button:hover .desktop-call-button-icon,
      .desktop-call-button:focus-visible .desktop-call-button-icon {
        transform: translateY(-1px);
      }

      .desktop-call-button:disabled {
        cursor: default;
      }

      .desktop-call-button[data-disabled="true"] {
        opacity: 0.64;
      }

      .desktop-call-button-icon {
        display: grid;
        place-items: center;
        width: 62px;
        height: 62px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.18);
        color: rgba(255, 255, 255, 0.98);
        border: 1px solid rgba(255, 255, 255, 0.08);
        box-shadow: 0 12px 28px rgba(0, 0, 0, 0.26);
        transition:
          transform 180ms ease,
          background-color 180ms ease,
          color 180ms ease,
          border-color 180ms ease;
      }

      .desktop-call-button-icon svg {
        width: 26px;
        height: 26px;
      }

      .desktop-call-button[data-tone="positive"] .desktop-call-button-icon {
        background: #49c56b;
        color: #ffffff;
      }

      .desktop-call-button[data-tone="danger"] .desktop-call-button-icon {
        background: #f55360;
        color: #ffffff;
      }

      .desktop-call-button[data-active="true"][data-tone="neutral"] .desktop-call-button-icon {
        background: rgba(255, 255, 255, 0.96);
        color: #1b1f27;
        border-color: rgba(255, 255, 255, 0.98);
      }

      .desktop-call-button[data-expanded="true"] .desktop-call-button-icon {
        border-color: rgba(255, 255, 255, 0.42);
        box-shadow: 0 16px 30px rgba(0, 0, 0, 0.34);
      }

      .desktop-call-button-label {
        max-width: 78px;
        color: rgba(255, 255, 255, 0.76);
        font-size: 11px;
        font-weight: 500;
        letter-spacing: 0.01em;
        line-height: 1.35;
        text-align: center;
      }

      .desktop-call-button[data-tone="positive"] .desktop-call-button-label,
      .desktop-call-button[data-tone="danger"] .desktop-call-button-label,
      .desktop-call-button[data-active="true"][data-tone="neutral"] .desktop-call-button-label {
        color: rgba(255, 255, 255, 0.96);
      }

      .desktop-call-compact-controls {
        position: absolute;
        left: 50%;
        bottom: 16px;
        transform: translateX(-50%);
        z-index: 12;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 12px;
        width: calc(100% - 18px);
      }

      .desktop-call-compact-row {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 10px;
        width: 100%;
      }

      .desktop-call-compact-button {
        display: grid;
        place-items: center;
        padding: 0;
        border: 0;
        background: transparent;
        color: #ffffff;
        cursor: pointer;
      }

      .desktop-call-compact-button:disabled {
        cursor: default;
      }

      .desktop-call-compact-button-icon {
        display: grid;
        place-items: center;
        width: 38px;
        height: 38px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.2);
        color: rgba(255, 255, 255, 0.98);
        border: 1px solid rgba(255, 255, 255, 0.08);
        box-shadow: 0 8px 18px rgba(0, 0, 0, 0.26);
        transition:
          transform 180ms ease,
          background-color 180ms ease,
          color 180ms ease,
          border-color 180ms ease;
      }

      .desktop-call-compact-button:hover .desktop-call-compact-button-icon,
      .desktop-call-compact-button:focus-visible .desktop-call-compact-button-icon {
        transform: translateY(-1px);
      }

      .desktop-call-compact-button-icon svg {
        width: 18px;
        height: 18px;
      }

      .desktop-call-compact-button[data-tone="danger"] .desktop-call-compact-button-icon {
        background: #f55360;
        color: #ffffff;
      }

      .desktop-call-compact-button[data-active="true"][data-tone="neutral"] .desktop-call-compact-button-icon {
        background: rgba(255, 255, 255, 0.96);
        color: #1b1f27;
        border-color: rgba(255, 255, 255, 0.98);
      }

      .desktop-call-shell[data-size-mode="compact"] {
        background:
          radial-gradient(circle at 50% 20%, rgba(111, 120, 138, 0.18), transparent 30%),
          linear-gradient(180deg, #353a45 0%, #2f343d 100%);
      }

      .desktop-call-shell[data-size-mode="compact"][data-media="video"][data-compact-primary-video="remote"],
      .desktop-call-shell[data-size-mode="compact"][data-media="video"][data-compact-primary-video="local"] {
        background: #000000;
      }

      .desktop-call-shell[data-size-mode="compact"]::before,
      .desktop-call-shell[data-size-mode="compact"]::after {
        opacity: 0;
      }

      .desktop-call-shell[data-size-mode="compact"] .desktop-call-window-actions {
        top: calc(var(--desktop-call-top-safe-area) - 22px);
        right: 10px;
        gap: 6px;
      }

      .desktop-call-shell[data-size-mode="compact"] .desktop-call-window-action {
        width: 30px;
        height: 30px;
        border-radius: 11px;
        backdrop-filter: blur(14px);
      }

      .desktop-call-shell[data-size-mode="compact"] .desktop-call-window-action svg {
        width: 16px;
        height: 16px;
      }

      .desktop-call-shell[data-size-mode="compact"] .desktop-call-hero {
        padding: calc(var(--desktop-call-top-safe-area) + 24px) 18px 112px;
      }

      .desktop-call-shell[data-size-mode="compact"] .desktop-call-hero-content {
        width: 100%;
      }

      .desktop-call-shell[data-size-mode="compact"] .desktop-call-avatar,
      .desktop-call-shell[data-size-mode="compact"] .desktop-call-avatar[data-size="large"] {
        width: 64px;
        height: 64px;
        box-shadow: 0 12px 28px rgba(0, 0, 0, 0.24);
      }

      .desktop-call-shell[data-size-mode="compact"] .desktop-call-loading {
        width: 74px;
        height: 74px;
        box-shadow: 0 12px 28px rgba(0, 0, 0, 0.24);
      }

      .desktop-call-shell[data-size-mode="compact"] .desktop-call-loading-ring::before {
        inset: 8px;
      }

      .desktop-call-shell[data-size-mode="compact"] .desktop-call-loading-core {
        gap: 5px;
      }

      .desktop-call-shell[data-size-mode="compact"] .desktop-call-loading-dot {
        width: 6px;
        height: 6px;
      }

      .desktop-call-shell[data-size-mode="compact"] .desktop-call-avatar-initials {
        font-size: 24px;
      }

      .desktop-call-shell[data-size-mode="compact"] .desktop-call-name {
        margin-top: 14px;
        font-size: 15px;
        font-weight: 600;
        line-height: 1.35;
        max-width: 100%;
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .desktop-call-shell[data-size-mode="compact"] .desktop-call-video-remote .desktop-call-video-surface video,
      .desktop-call-shell[data-size-mode="compact"] .desktop-call-video-local .desktop-call-video-surface video {
        object-fit: cover;
      }

      .desktop-call-shell[data-size-mode="compact"] .desktop-call-video-local {
        top: 0;
        left: 0;
        width: 100%;
        height: 100%;
        border-radius: 0;
        border: 0;
        box-shadow: none;
        z-index: 2;
      }

      .desktop-call-shell[data-size-mode="compact"] .desktop-call-video-local::after {
        background: linear-gradient(
          180deg,
          rgba(16, 20, 24, 0.16) 0%,
          rgba(16, 20, 24, 0.34) 100%
        );
      }

      .desktop-call-device-popover {
        position: absolute;
        left: 50%;
        bottom: 126px;
        transform: translateX(-50%);
        width: min(360px, calc(100% - 32px));
        padding: 16px;
        border-radius: 20px;
        z-index: 11;
        background: rgba(10, 13, 18, 0.88);
        border: 1px solid rgba(255, 255, 255, 0.08);
        box-shadow: 0 22px 40px rgba(0, 0, 0, 0.36);
        backdrop-filter: blur(22px);
      }

      .desktop-call-device-popover-hover-bridge {
        position: absolute;
        left: 50%;
        bottom: 74px;
        transform: translateX(-50%);
        width: min(420px, calc(100% - 20px));
        height: 72px;
        z-index: 10;
        background: transparent;
      }

      .desktop-call-device-title {
        margin-bottom: 12px;
        font-size: 14px;
        font-weight: 600;
        color: rgba(255, 255, 255, 0.92);
      }

      .desktop-call-device-toggle {
        width: 100%;
        margin-bottom: 12px;
        min-height: 42px;
        padding: 0 14px;
        border: 0;
        border-radius: 14px;
        background: rgba(255, 255, 255, 0.08);
        color: rgba(255, 255, 255, 0.96);
        text-align: left;
        font: inherit;
        cursor: pointer;
      }

      .desktop-call-device-list {
        display: grid;
        gap: 12px;
      }

      .desktop-call-device-item {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        width: 100%;
        min-height: 44px;
        padding: 0 14px;
        border: 1px solid rgba(255, 255, 255, 0.08);
        border-radius: 14px;
        background: rgba(255, 255, 255, 0.05);
        color: rgba(255, 255, 255, 0.92);
        font: inherit;
        cursor: pointer;
      }

      .desktop-call-device-item[data-selected="true"] {
        border-color: rgba(255, 255, 255, 0.28);
        background: rgba(255, 255, 255, 0.14);
      }

      .desktop-call-device-item-name {
        color: rgba(255, 255, 255, 0.92);
        font-size: 12px;
      }

      .desktop-call-device-item-check {
        flex: none;
        color: rgba(255, 255, 255, 0.66);
        font-size: 11px;
      }

      .desktop-call-device-empty {
        color: rgba(255, 255, 255, 0.6);
        font-size: 12px;
        line-height: 1.5;
      }

      @media (max-width: 720px) {
        .desktop-call-name {
          margin-top: 24px;
          font-size: 34px;
        }

        .desktop-call-headline {
          margin-top: 22px;
          font-size: 17px;
        }

        .desktop-call-video-local {
          top: calc(var(--desktop-call-top-safe-area) + 10px);
          left: 14px;
          width: 148px;
          height: 112px;
        }

        .desktop-call-controls {
          bottom: 18px;
          width: calc(100% - 20px);
        }

        .desktop-call-action-row,
        .desktop-call-live-row {
          gap: 18px;
        }

        .desktop-call-button-icon {
          width: 58px;
          height: 58px;
        }

        .desktop-call-device-popover {
          bottom: 108px;
        }

        .desktop-call-device-popover-hover-bridge {
          bottom: 62px;
          height: 64px;
        }

        .desktop-call-remote-status {
          top: calc(var(--desktop-call-top-safe-area) + 100px);
          right: 12px;
        }

        .desktop-call-timer {
          top: calc(var(--desktop-call-top-safe-area) - 32px);
          left: 50%;
          font-size: 16px;
        }

        .desktop-call-window-actions {
          top: calc(var(--desktop-call-top-safe-area) + 8px);
          right: 12px;
        }

        .desktop-call-window-action {
          width: 34px;
          height: 34px;
          border-radius: 11px;
        }
      }

      @media (max-width: 420px) and (max-height: 700px) {
        .desktop-call-device-popover {
          bottom: 154px;
          width: min(332px, calc(100% - 16px));
          padding: 14px;
        }

        .desktop-call-device-popover-hover-bridge {
          bottom: 62px;
          width: min(360px, calc(100% - 12px));
          height: 104px;
        }
      }
`;
