/**
 * KeyManager — singleton responsible for all cryptographic key lifecycle
 * operations in NHAI FaceGuard.
 *
 * Keys are stored exclusively in the platform Keychain / Keystore via
 * react-native-keychain. There is NO AsyncStorage fallback: if secure hardware
 * storage is unavailable the module throws so the caller can abort startup
 * gracefully rather than silently falling back to insecure storage.
 *
 * Key inventory
 * ─────────────
 *  Service name                  │ Content
 *  ──────────────────────────────┼──────────────────────────────────────────
 *  nhai_faceguard_db_key         │ 32-byte hex string (SQLite encryption key)
 *  nhai_faceguard_device_key     │ JSON: { publicKey: string, privateKey: string }
 *                                │   (mock ECDSA hex strings for demo)
 */

import * as Keychain from 'react-native-keychain';
import { generateHexKey, hashString, base64Encode } from './CryptoUtils';

// ── Constants ────────────────────────────────────────────────────────────────

const SERVICE_DB_KEY = 'nhai_faceguard_db_key';
const SERVICE_DEVICE_KEY = 'nhai_faceguard_device_key';

/** Username stored alongside the Keychain secret (required by the API). */
const KEYCHAIN_USERNAME = 'nhai_faceguard';

/** Length of the database encryption key in bytes (AES-256). */
const DB_KEY_BYTES = 32;

/**
 * Mock key length in bytes for the simulated ECDSA P-256 key pair.
 * A real P-256 private key is 32 bytes; the uncompressed public key is 65.
 * We use matching lengths here so the demo output looks plausible.
 */
const MOCK_PRIVATE_KEY_BYTES = 32;
const MOCK_PUBLIC_KEY_BYTES = 65;

// ── Types ────────────────────────────────────────────────────────────────────

interface DeviceKeyPair {
  publicKey: string;
  privateKey: string;
}

// ── KeyManager singleton ─────────────────────────────────────────────────────

/**
 * KeyManager is a singleton class. Obtain the instance via `KeyManager.getInstance()`.
 *
 * Call `ensureKey()` during app bootstrap to guarantee the database
 * encryption key exists before opening the SQLite database.
 */
class KeyManager {
  private static instance: KeyManager | null = null;

  /** Cached database key to avoid repeated Keychain reads within a session. */
  private cachedDatabaseKey: string | null = null;

  /** Cached device key pair to avoid repeated Keychain reads within a session. */
  private cachedDeviceKeyPair: DeviceKeyPair | null = null;

  private constructor() {}

  /**
   * Returns the singleton instance of KeyManager, creating it if necessary.
   */
  static getInstance(): KeyManager {
    if (!KeyManager.instance) {
      KeyManager.instance = new KeyManager();
    }
    return KeyManager.instance;
  }

  // ── Private helpers ──────────────────────────────────────────────────────

  /**
   * Attempt to read a secret from Keychain. Returns `null` if no credential
   * exists for the given service. Throws if Keychain is truly unavailable.
   */
  private async readFromKeychain(service: string): Promise<string | null> {
    let result: Keychain.UserCredentials | false;
    try {
      result = await Keychain.getGenericPassword({ service });
    } catch (error) {
      throw new Error(
        `Hardware secure storage unavailable. Cannot run biometric module. (${String(error)})`,
      );
    }

    if (result === false) {
      // No credential stored yet — not an error
      return null;
    }

    return result.password;
  }

  /**
   * Persist a secret to Keychain under the given service name.
   * Throws if the write fails (e.g. device locked, secure enclave error).
   */
  private async writeToKeychain(service: string, secret: string): Promise<void> {
    try {
      await Keychain.setGenericPassword(KEYCHAIN_USERNAME, secret, { service });
    } catch (error) {
      throw new Error(
        `Hardware secure storage unavailable. Cannot run biometric module. (${String(error)})`,
      );
    }
  }

  // ── Public API ───────────────────────────────────────────────────────────

  /**
   * Ensure the database encryption key exists in Keychain.
   *
   * If the key is already present this is a no-op (idempotent). If it does
   * not exist yet, a new 32-byte random hex key is generated and stored.
   *
   * This method MUST be called before `getDatabaseKey()` or before opening
   * the encrypted SQLite database.
   *
   * @throws Error if Keychain / secure storage is unavailable.
   */
  async ensureKey(): Promise<void> {
    const existing = await this.readFromKeychain(SERVICE_DB_KEY);
    if (existing !== null) {
      // Key already provisioned — cache it and return
      this.cachedDatabaseKey = existing;
      return;
    }

    // Generate and persist a fresh AES-256 key
    const newKey = generateHexKey(DB_KEY_BYTES);
    await this.writeToKeychain(SERVICE_DB_KEY, newKey);
    this.cachedDatabaseKey = newKey;
  }

  /**
   * Return the 64-character hex database encryption key.
   *
   * @throws Error if `ensureKey()` has not been called, or if Keychain is
   *         unavailable.
   */
  async getDatabaseKey(): Promise<string> {
    if (this.cachedDatabaseKey !== null) {
      return this.cachedDatabaseKey;
    }

    const key = await this.readFromKeychain(SERVICE_DB_KEY);
    if (key === null) {
      throw new Error(
        'Database key not found. Call ensureKey() during app bootstrap before getDatabaseKey().',
      );
    }

    this.cachedDatabaseKey = key;
    return key;
  }

  /**
   * Return the device key pair, creating it in Keychain if it does not yet
   * exist.
   *
   * For the demo build this generates two random hex strings of P-256-
   * compatible byte lengths (32 bytes private, 65 bytes public). In production
   * replace this with a call to a native module that generates and stores a
   * real ECDSA P-256 key pair inside the Secure Enclave / StrongBox.
   *
   * @throws Error if Keychain is unavailable.
   */
  async getOrCreateDeviceKeyPair(): Promise<DeviceKeyPair> {
    if (this.cachedDeviceKeyPair !== null) {
      return this.cachedDeviceKeyPair;
    }

    const stored = await this.readFromKeychain(SERVICE_DEVICE_KEY);
    if (stored !== null) {
      const parsed: DeviceKeyPair = JSON.parse(stored);
      this.cachedDeviceKeyPair = parsed;
      return parsed;
    }

    // Generate mock ECDSA-length key pair as random hex strings
    const keyPair: DeviceKeyPair = {
      privateKey: generateHexKey(MOCK_PRIVATE_KEY_BYTES),
      publicKey:
        // Uncompressed P-256 public key prefix (0x04) followed by 64 bytes (X + Y)
        '04' + generateHexKey(MOCK_PUBLIC_KEY_BYTES - 1),
    };

    await this.writeToKeychain(SERVICE_DEVICE_KEY, JSON.stringify(keyPair));
    this.cachedDeviceKeyPair = keyPair;
    return keyPair;
  }

  /**
   * Produce a deterministic base64 "signature" for the given payload.
   *
   * Implementation note: this is an HMAC-like construction built from the
   * djb2 hash and the private key, suitable for demo integrity checks only.
   * In production this would call a native Secure Enclave / StrongBox signing
   * operation using the device private key.
   *
   * @param payload UTF-8 string to sign.
   * @returns Base64-encoded mock signature string.
   * @throws Error if the device key pair cannot be retrieved.
   */
  async signPayload(payload: string): Promise<string> {
    const { privateKey } = await this.getOrCreateDeviceKeyPair();

    // HMAC-like: hash(privateKey || payload || privateKey)
    const inner = hashString(privateKey + payload);
    const outer = hashString(inner + privateKey);
    const combined = `${inner}${outer}${hashString(payload)}`;

    // Encode the combined hex digest as base64 via a Uint8Array round-trip
    const bytes = new Uint8Array(combined.length);
    for (let i = 0; i < combined.length; i++) {
      bytes[i] = combined.charCodeAt(i) & 0xff;
    }
    return base64Encode(bytes);
  }
}

// ── Export ───────────────────────────────────────────────────────────────────

export default KeyManager;
