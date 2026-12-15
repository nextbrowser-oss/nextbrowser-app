# macOS signing in CI

macOS builds are signed with the TrustedClicks Technology OU Apple Developer
team. The expected identity is
`Developer ID Application: TrustedClicks Technology OU (Y8B6MZWW9C)`.
The certificate is valid until 2027-12-31; apps signed before then keep working
after it expires, but new builds need a renewed certificate in the secrets below.

`package-macos.yml` runs on the GitHub-hosted `macos-15` runner. With
`developer_id_signing` it creates a temporary keychain, imports the Developer ID
certificate and private key from repository secrets, adds Apple's Developer ID G2
intermediate, stores a `notarytool` profile from an App Store Connect API key in
the same keychain, and deletes the keychain when the job ends.

Repository Actions secrets:

| Secret | Value |
| --- | --- |
| `MAC_CERT_P12_BASE64` | Base64 of the Developer ID Application certificate and private key exported as `.p12` |
| `MAC_CERT_P12_PASSWORD` | Password chosen when exporting the `.p12` |
| `APPLE_API_KEY_P8` | Contents of the App Store Connect API key file `AuthKey_<id>.p8` |
| `APPLE_API_KEY_ID` | Key ID of that API key |
| `APPLE_API_ISSUER` | Issuer ID shown above the App Store Connect key list |

Creating them:

1. Keychain Access → login → My Certificates → right-click the Developer ID
   Application certificate → Export → `.p12` with a password.
2. App Store Connect → Users and Access → Integrations → App Store Connect API →
   Team Keys → generate a key with the Developer role and download the `.p8`
   (Apple allows one download).
3. From the repository checkout:

   ```bash
   base64 -i developer-id.p12 | gh secret set MAC_CERT_P12_BASE64
   gh secret set MAC_CERT_P12_PASSWORD
   gh secret set APPLE_API_KEY_P8 < AuthKey_XXXXXXXXXX.p8
   gh secret set APPLE_API_KEY_ID
   gh secret set APPLE_API_ISSUER
   ```

   `gh secret set` without input prompts for the value. Delete the exported
   `.p12` and keep the `.p8` somewhere safe afterwards.

Both installer workflows use `package-macos.yml`. `Build installers` defaults to
an explicitly ad-hoc test candidate; enable `developer_id_signing` to sign.
`Release` always signs and fails early when a secret is missing. Windows and macOS
builds upload artifacts first; the single publication job depends on both
succeeding and checks the signed macOS evidence/source/version/checksums before
uploading.

Each push to `main` also builds an Intel desktop test installer on
`macos-15-intel`. To build a branch manually, open **Actions → Build installers
→ Run workflow** and select **macos-intel-test**. Download the DMG from the
`NextBrowser-macOS-Intel-test-<commit>` artifact. CI mounts the DMG and opens
the packaged app on Intel. This ad-hoc build is for desktop UI testing.
Testing a local browser profile also requires Intel builds of nextctl and
the selected browser runtime.

`scripts/macos-signing.mjs` verifies the identity/private key with a temporary
signing probe and checks notarization authorization, then builds with
`CSC_KEYCHAIN` and the notarization profile. It requires Developer ID signing,
hardened runtime and notarization. `CSC_LINK`/Apple account environment variables
are excluded from the build subprocess; the keychain is the only credential
source.

The signed app is included in both ZIP and DMG. The final DMG is submitted to
Apple and stapled, then both extracted copies of the app are verified against
the same signed code hash/version, Gatekeeper, and stapling checks. DMG stapling
changes its bytes: updater SHA512/size and external blockmaps are regenerated
afterward. `macos-signing-evidence.json` and `macos-SHA256SUMS` describe the final
artifacts. An ad-hoc candidate records `production_ready: false` instead.

Apple's distribution workflow is documented in
[Packaging Mac software for distribution](https://developer.apple.com/documentation/xcode/packaging-mac-software-for-distribution)
and [Customizing the notarization workflow](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow).

Local verification: `node --test scripts/macos-signing.node.mjs` checks signature
rejection, keychain-only environment selection, final updater hashes/blockmaps,
and malformed metadata. These tests do not validate a real certificate or Apple
submission; a signed `Build installers` run and a clean-Mac install/update check
are still required before production readiness.
