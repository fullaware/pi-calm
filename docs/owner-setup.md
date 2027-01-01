# Owner one-time setup — the only console clicks, ever

End users never touch a console. The owner does these clicks **once**, so that
every user after that sees Google's ordinary consent screen instead of an
org block.

1. Open <https://console.cloud.google.com/auth/overview?project=pensive-1>
2. **Audience** → select **External** → **Save**.
3. Back on the overview page: **Publish app** (moves the consent screen from
   *Testing* to *In production*) and confirm the dialog.
4. Done. Users sign in through pi-calm and see "pi-calm wants access…".

Notes:

- The app stays **unverified** unless you run Google's verification
  (optional and slow). Unverified apps with sensitive scopes show the
  "Google hasn't verified this app" interstitial once — Advanced → Continue.
  That is the same screen mainstream consumer apps show; users accept it
  routinely.
- Do **not** touch redirect URIs: the broker's callback is already
  registered and must stay byte-identical.
- Nothing here is per-user. After this, adding users is free: they click
  **Sign in** in pi-calm and approve in their browser.