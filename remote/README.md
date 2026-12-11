# remote

End-to-end encryption between the inbox on the owner's computer (desktop app, "run it here") and their phone, through our relay, which only sees ciphertext. Used by `backend/src/remote/` (the computer) and by the website (`imprint-ainbox-frontend`, the phone). The construction is written out at the top of `src/index.ts`.

- **Inbox key**: 32 random bytes made on the computer, never sent unwrapped.
- **Inbox password** (like Bitwarden's master password): Argon2id (64 MiB, 3 passes) → a key that wraps the inbox key (AES-256-GCM). Only the wrapped key goes to our server; a phone unwraps it with the password once and keeps the key.
- **Sessions**: fresh X25519 on both sides, authenticated with the inbox key (HMAC), session keys from HKDF over the shared secret salted with the inbox key; frames AES-256-GCM with per-direction counters (no replay, no reordering).
- **Removing a phone**: the computer makes a new inbox key; every phone types the password again.

Libraries: `@noble/curves`, `@noble/hashes`, `@noble/ciphers` (audited, pure JS), `hash-wasm` (Argon2id). **Needs an outside security review before real users.**

Limits: weak passwords can be guessed offline by whoever holds the wrapped key (us); `passwordProblem` sets a floor (12 characters). The website's code decrypts on the phone, so it must be trusted like any web app. The relay sees which account's phone talks to its computer, when, and how much.
