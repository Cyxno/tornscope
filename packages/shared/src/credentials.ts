/**
 * AUD-41 (2.17.0): the single StoredCredential shape. The api and worker
 * contexts each carried a byte-identical copy of this interface (verified
 * before the move); both now import it from here so the encrypted-credential
 * column shape can never drift between the two processes. Structurally
 * identical to the payload `EncryptionService.decrypt` accepts.
 */
export interface StoredCredential {
  encryptedKey: string;
  iv: string;
  authTag: string;
}
