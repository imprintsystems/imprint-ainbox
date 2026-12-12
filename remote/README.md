# remote

End-to-end encryption between the inbox on the owner's computer (desktop app, "run it here") and their phone, through our relay, which only sees ciphertext. Used by `backend/src/remote/` (the computer) and by the website (`imprint-ainbox-frontend`, the phone). The construction is written out at the top of `src/index.ts`.

- **Inbox key**: 32 random bytes made on the computer, never sent unwrapped.
- **Pairing a phone**: the owner's 6-digit code, through CPace (a PAKE on ristretto255). The code never leaves the computer, and nothing the relay carries lets anyone test codes offline: each guess is a real attempt, which the computer limits to one every 30 s and reports. After a right proof the computer sends the inbox key, sealed with the pairing key; the phone keeps it. Nothing about the key is stored on our server but its id.
- **Sessions**: fresh X25519 on both sides, authenticated with the inbox key (HMAC), session keys from HKDF over the shared secret salted with the inbox key; frames AES-256-GCM with per-direction counters (no replay, no reordering).
- **Removing a phone**: the computer makes a new inbox key; every phone pairs again with the code.

Libraries: `@noble/curves`, `@noble/hashes`, `@noble/ciphers` (audited, pure JS); CPace is written here on `@noble/curves` (hash-to-curve RFC 9380), not taken from a reviewed CPace library. **Needs an outside security review before real users.**

Limits: the owner chooses the code, so a guessable one (123456) is guessable, at one try every 30 s. The website's code decrypts on the phone, so it must be trusted like any web app. The relay sees which account's phone talks to its computer, when, and how much.
