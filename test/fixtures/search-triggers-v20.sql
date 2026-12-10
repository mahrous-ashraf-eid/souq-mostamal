-- The three search triggers and the index definition, exactly as stored in sqlite_master at
-- schema version 20. Captured before migration 21 drops them, so a test can compare the old
-- expression against the new staging path on a corpus instead of trusting a one-off measurement.
-- Captured by team-architect from a database built by the v17 tree's own migrations.
-- v20 user_version: 20

-- trigger listings_fts_ad
CREATE TRIGGER listings_fts_ad AFTER DELETE ON listings BEGIN
        DELETE FROM listings_fts WHERE rowid = old.id;
      END;

-- trigger listings_fts_ai
CREATE TRIGGER listings_fts_ai AFTER INSERT ON listings BEGIN
        INSERT INTO listings_fts(rowid, title, description) VALUES (new.id, REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(LOWER(new.title),'ً',''),'ٌ',''),'ٍ',''),'َ',''),'ُ',''),'ِ',''),'ّ',''),'ْ',''),'ـ',''),'أ','ا'),'إ','ا'),'آ','ا'),'ة','ه'),'ى','ي'),'٠','0'),'١','1'),'٢','2'),'٣','3'),'٤','4'),'٥','5'),'٦','6'),'٧','7'),'٨','8'),'٩','9'),'۰','0'),'۱','1'),'۲','2'),'۳','3'),'۴','4'),'۵','5'),'۶','6'),'۷','7'),'۸','8'),'۹','9'), REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(LOWER(coalesce(new.description,'')),'ً',''),'ٌ',''),'ٍ',''),'َ',''),'ُ',''),'ِ',''),'ّ',''),'ْ',''),'ـ',''),'أ','ا'),'إ','ا'),'آ','ا'),'ة','ه'),'ى','ي'),'٠','0'),'١','1'),'٢','2'),'٣','3'),'٤','4'),'٥','5'),'٦','6'),'٧','7'),'٨','8'),'٩','9'),'۰','0'),'۱','1'),'۲','2'),'۳','3'),'۴','4'),'۵','5'),'۶','6'),'۷','7'),'۸','8'),'۹','9'));
      END;

-- trigger listings_fts_au
CREATE TRIGGER listings_fts_au AFTER UPDATE OF title, description ON listings BEGIN
        DELETE FROM listings_fts WHERE rowid = old.id;
        INSERT INTO listings_fts(rowid, title, description) VALUES (new.id, REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(LOWER(new.title),'ً',''),'ٌ',''),'ٍ',''),'َ',''),'ُ',''),'ِ',''),'ّ',''),'ْ',''),'ـ',''),'أ','ا'),'إ','ا'),'آ','ا'),'ة','ه'),'ى','ي'),'٠','0'),'١','1'),'٢','2'),'٣','3'),'٤','4'),'٥','5'),'٦','6'),'٧','7'),'٨','8'),'٩','9'),'۰','0'),'۱','1'),'۲','2'),'۳','3'),'۴','4'),'۵','5'),'۶','6'),'۷','7'),'۸','8'),'۹','9'), REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(LOWER(coalesce(new.description,'')),'ً',''),'ٌ',''),'ٍ',''),'َ',''),'ُ',''),'ِ',''),'ّ',''),'ْ',''),'ـ',''),'أ','ا'),'إ','ا'),'آ','ا'),'ة','ه'),'ى','ي'),'٠','0'),'١','1'),'٢','2'),'٣','3'),'٤','4'),'٥','5'),'٦','6'),'٧','7'),'٨','8'),'٩','9'),'۰','0'),'۱','1'),'۲','2'),'۳','3'),'۴','4'),'۵','5'),'۶','6'),'۷','7'),'۸','8'),'۹','9'));
      END;

-- table listings_fts
CREATE VIRTUAL TABLE listings_fts USING fts5(title, description, tokenize='trigram');

-- table listings_fts_config
CREATE TABLE 'listings_fts_config'(k PRIMARY KEY, v) WITHOUT ROWID;

-- table listings_fts_content
CREATE TABLE 'listings_fts_content'(id INTEGER PRIMARY KEY, c0, c1);

-- table listings_fts_data
CREATE TABLE 'listings_fts_data'(id INTEGER PRIMARY KEY, block BLOB);

-- table listings_fts_docsize
CREATE TABLE 'listings_fts_docsize'(id INTEGER PRIMARY KEY, sz BLOB);

-- table listings_fts_idx
CREATE TABLE 'listings_fts_idx'(segid, term, pgno, PRIMARY KEY(segid, term)) WITHOUT ROWID;
