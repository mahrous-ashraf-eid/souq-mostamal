# souq-v20 fixture (database NOT included)

The database file is deliberately not in the repo or the archive. Its contents have not been verified as all synthetic and free of private data, and a hash proves identity, not safety.

- Identity: souq-fixture-v20-e40b6a81-4345da25.db, sha256 e40b6a81d9ba41fb2d737fefc1d6a197470d63740ca53c7c7d4e93285348aa23, 516,096 bytes.
- Shape: PRAGMA user_version = 20; no sales table; 3 users, 2 listings, 1 offer; listings has sold_at; offers has counter_amount and the *_minor columns.
- Provenance check for any copy: PRAGMA user_version; SELECT sql FROM sqlite_master.
- To use it, a person who owns the file places it here and checks the sha256 first. Nothing in the suite depends on it.
