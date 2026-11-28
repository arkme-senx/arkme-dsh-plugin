# Arkme DSH plugin repository guidance

- Before aligning product behavior across clients, read `docs/feature-parity/INDEX.md`, the matching specification, and `PARITY_SPEC:` source headers.
- For non-trivial product, contract, or real-device fixes, update the matching versioned parity specification and index in the same change; add first-line `PARITY_SPEC:` comments to 2–6 primary source anchors.
- Use the latest `origin/dev` for routine features and fixes, preserving other worktrees and uncommitted changes. Follow feature → dev → master for an authorized release.
- Distinguish source tests, a local Web preview with the desktop login, installed-client verification, and production release. Real-account checks must not send messages or mutate business data without authorization.
- Keep desktop cold startup independent of DSH. Resolve login-shell PATH only while loading or launching DSH; preserve the user's real toolchain ahead of bundled shims.
