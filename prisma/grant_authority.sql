-- Optional isolated service group. Never grant to ordinary runtime clients.
GRANT EXECUTE ON FUNCTION poggle.local_authority(uuid,boolean) TO poggle_authority_reader;
