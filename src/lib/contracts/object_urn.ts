/** Shared object identifier syntax. Keep this module free of runtime adapters. */
export const OBJECT_URN_PATTERN =
  /^urn:admetos:([a-z][a-z0-9-]*[a-z0-9]):([a-z][a-z0-9_]{0,39}):([A-Za-z0-9._~-]{1,128})$/;
