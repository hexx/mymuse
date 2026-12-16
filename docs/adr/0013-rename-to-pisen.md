# Rename the app to pisen

The app is renamed from `mymuse` to `pisen`, and the agent itself from **Muse** to **Pisen**. All surfaces move together: the package and Worker (`pisen`), the GitHub repository (`hexx/pisen`), the config file (`pisen.config.json`), the secret names (`PISEN_TOKEN`, `PISEN_CONFIG`, `PISEN_CALLBACK`), storage prefixes (`pisen:`), browser storage keys, the extension and type names, and the prompt and dashboard text.

The new repository and ADR-0013 are the living record; earlier ADRs keep their original wording as history.

## Consequences

- Worker secrets must be registered again on the new `pisen` Worker (`PISEN_TOKEN`, `PISEN_CONFIG`, `PISEN_CALLBACK`, and the existing `GOOGLE_*` values). The old `mymuse` Worker is left for the operator to delete.
- No state or compatibility shim is carried over: the `Pisen` Durable Object starts empty. `wrangler.jsonc` deletes the old `Muse` class and creates `Pisen`, and the old `mymuse:` storage keys and `muse` Memory scope are not read.
- `MYMUSE_*` variables, the `mymuse.config.json` path, `.mymuse/`, and the old `localStorage` key are ignored rather than aliased.
- The Google OAuth token file default moves to `.pisen/worker-tokens.json`; the OAuth client display name in Google Cloud Console is optional and unchanged.
