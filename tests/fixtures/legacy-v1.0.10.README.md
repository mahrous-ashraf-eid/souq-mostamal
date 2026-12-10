# legacy-v1.0.10.sqlite fixture (database IS in the repo)

Used by tests/migration-upgrade.test.mjs. sha256 5bd196edebd526b8ff363fdcf26f334295733a556861a40def73b11d2142a457, 372,736 bytes, PRAGMA user_version = 10.

Provenance, checked 2026-12-10 (read-only): every row is stamped 2026-12-09 20:41:21 and was generated in this project, not exported from a user. 3 users (phones 01000000001-3, names 'بائع قديم', 'مشتري قديم', 'أدمن', pin 's1:x:y', no hash, secret or totp values), 5 listings, 2 offers, 1 conversation, 1 message, and a few single rows; every other table is empty. integrity_check ok. Residual pages: strings compared against a VACUUM INTO copy; the extra strings are old schema text and index names plus one stale synthetic listing row. No emails, URLs, tokens or other phone numbers found by regex over the raw bytes.

Not established: who generated it beyond the test header's statement that it was produced by the shipped code. Read-only opening can create -shm/-wal files beside it; delete them, they are not part of the fixture.
