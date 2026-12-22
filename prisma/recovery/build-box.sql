-- Private recovery area. No grants to application roles. Do not expose as live notes.
CREATE SCHEMA poggle_recovery;
REVOKE ALL ON SCHEMA poggle_recovery FROM PUBLIC;
CREATE TABLE poggle_recovery.boxes (
  organization text NOT NULL CHECK(length(organization) BETWEEN 1 AND 128),
  owner_subject text NOT NULL CHECK(length(owner_subject) BETWEEN 1 AND 128),
  revision text NOT NULL CHECK(revision ~ '^[a-f0-9]{64}$'),
  box_id uuid NOT NULL, guide_id uuid NOT NULL,
  archive bytea NOT NULL CHECK (octet_length(archive) BETWEEN 1 AND 26214400),
  captured_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(organization,owner_subject,revision),
  CHECK(encode(sha256(archive),'hex')=revision)
);
CREATE TABLE poggle_recovery.folders (
  organization text NOT NULL,owner_subject text NOT NULL,revision text NOT NULL,
  folder_id uuid NOT NULL,name text NOT NULL CHECK(length(name)>0),
  PRIMARY KEY(organization,owner_subject,revision,folder_id),
  UNIQUE(organization,owner_subject,revision,name),
  FOREIGN KEY(organization,owner_subject,revision) REFERENCES poggle_recovery.boxes
);
CREATE TABLE poggle_recovery.pages (
  organization text NOT NULL,owner_subject text NOT NULL,revision text NOT NULL,
  note_id uuid NOT NULL, folder_id uuid, source_id text NOT NULL, parent_id text,
  title text NOT NULL, body text NOT NULL, source_version bigint NOT NULL CHECK(source_version>=0),
  content_sha256 text NOT NULL,
  PRIMARY KEY(organization,owner_subject,revision,note_id),
  UNIQUE(organization,owner_subject,revision,source_id),
  CHECK ((source_id='start')=(folder_id IS NULL)),
  CHECK (encode(sha256(convert_to(body,'UTF8')),'hex')=content_sha256),
  FOREIGN KEY(organization,owner_subject,revision) REFERENCES poggle_recovery.boxes,
  FOREIGN KEY(organization,owner_subject,revision,folder_id) REFERENCES poggle_recovery.folders,
  FOREIGN KEY(organization,owner_subject,revision,parent_id)
    REFERENCES poggle_recovery.pages(organization,owner_subject,revision,source_id) DEFERRABLE INITIALLY DEFERRED
);
ALTER TABLE poggle_recovery.boxes ADD FOREIGN KEY(organization,owner_subject,revision,guide_id)
  REFERENCES poggle_recovery.pages DEFERRABLE INITIALLY DEFERRED;
REVOKE ALL ON ALL TABLES IN SCHEMA poggle_recovery FROM PUBLIC;
