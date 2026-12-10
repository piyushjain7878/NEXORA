# Offline password blocklist

`ncsc-100k-passwords.txt` is the UK National Cyber Security Centre's list of the 100,000 most
common passwords seen in breach corpora, as published in SecLists:

- Source:
  `https://raw.githubusercontent.com/danielmiessler/SecLists/master/Passwords/Common-Credentials/100k-most-used-passwords-NCSC.txt`
- Licence: SecLists is MIT-licensed.
- Fetched with the command recorded in the Phase 1 plan:
  `curl -fsSL -o server/src/modules/auth/data/ncsc-100k-passwords.txt <source>`.

The server loads it once at startup. Passwords are compared after NFKC normalisation and
lower-casing, so `Password123` and `password123` are the same entry. The list is never sent to a
network service: checks are offline (NIST SP 800-63B §3.1.1.2).

- Fetched 2026-12-10: 99,840 lines, SHA-256
  `c2e5696882c603b76bb67a47ee970897e5a76fc4c3f5547abe3d0ca340c576e0`.

Most entries are shorter than the 15-character minimum, so length alone rejects them. 331 entries
are 15 characters or longer, for example keyboard walks such as `1q2w3e4r5t6y7u8i` and numeric
runs such as `123456789987654321`. Descending and keyboard sequences are blocked only when they
appear here (owner decision 2026-12-10).
